import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeTempCcc, type TempDir } from '../../helpers/temp-dir.js'
import { runGrep } from '../../../src/tools/serenity-bash/grep-command.js'
import { GREP_MAX_FILE_BYTES } from '../../../src/tools/serenity-bash/grep-types.js'
import {
  GREP_SCOPE_DEFAULT_LIMITS,
  GREP_SCOPE_EXIT_CODE,
  GREP_SCOPE_MAX_BYTES,
  GREP_SCOPE_MAX_FILES,
  GREP_SCOPE_REPORT_TOP,
  formatBytes,
  formatGrepScopeReport,
} from '../../../src/tools/serenity-bash/grep-scope.js'

let tc: TempDir
let root: string

const A = 'alpha one\n'
const B = 'alpha two\n'
const C = 'alpha three\n'

beforeEach(() => {
  tc = makeTempCcc('grep-scope-', 'home-serenity\n')
  root = tc.path
  tc.write('docs/a.txt', A)
  tc.write('docs/b.txt', B)
  tc.write('docs/sub/c.txt', C)
  tc.write('node_modules/dep.txt', 'alpha dep\n')
})
afterEach(() => {
  tc.cleanup()
})

function env() {
  return { root, exec: {}, ctx: {} } as never
}

describe('grep 范围闸：超上限直接拒绝并给候选分布', () => {
  it('限内照常扫（默认上限下不触发）', async () => {
    const r = await runGrep({ pattern: 'alpha', path: 'docs' }, env(), { rgPath: null })
    expect(r.__exit).toBe(0)
    expect(r.text).toContain('docs/a.txt:1: alpha one')
  })

  it('候选文件数超上限：不扫、exit 2、给分布与指引；引擎无关（两条路同形）', async () => {
    const viaJs = await runGrep(
      { pattern: 'alpha', path: 'docs' },
      env(),
      { rgPath: null, scopeLimits: { maxFiles: 2 } },
    )
    const viaDefault = await runGrep(
      { pattern: 'alpha', path: 'docs' },
      env(),
      { scopeLimits: { maxFiles: 2 } },
    )
    expect(viaJs).toEqual(viaDefault)
    expect(viaJs.__exit).toBe(GREP_SCOPE_EXIT_CODE)
    expect(viaJs.text).toContain(
      'grep: SCOPE_LIMIT: NOT searched — 3 candidate files under docs exceed the limit (2 files / 64.0 MB).',
    )
    expect(viaJs.text).toContain('distribution by top entry (files):')
    expect(viaJs.text).toContain('docs/sub')
    expect(viaJs.text).toContain('docs/*')
    expect(viaJs.text).toContain('narrow the path')
    expect(viaJs.text).not.toContain('docs/a.txt:1:')
  })

  it('--include / --exclude / --exclude-dir 剪枝后可通过（候选数进了限内）', async () => {
    const byExcludeDir = await runGrep(
      { pattern: 'alpha', path: 'docs', excludeDir: ['sub'] },
      env(),
      { rgPath: null, scopeLimits: { maxFiles: 2 } },
    )
    expect(byExcludeDir.__exit).toBe(0)
    expect(byExcludeDir.text).toContain('docs/a.txt:1')

    const byInclude = await runGrep(
      { pattern: 'alpha', path: 'docs', include: 'a.txt' },
      env(),
      { rgPath: null, scopeLimits: { maxFiles: 1 } },
    )
    expect(byInclude.__exit).toBe(0)

    const byExclude = await runGrep(
      { pattern: 'alpha', path: 'docs', exclude: ['a.txt'] },
      env(),
      { rgPath: null, scopeLimits: { maxFiles: 2 } },
    )
    expect(byExclude.__exit).toBe(0)
    expect(byExclude.text).not.toContain('docs/a.txt')
  })

  it('根目标：隐藏文件计入；--all 才会把跳过目录计入', async () => {
    const withoutAll = await runGrep(
      { pattern: 'alpha' },
      env(),
      { rgPath: null, scopeLimits: { maxFiles: 3 } },
    )
    expect(withoutAll.__exit).toBe(GREP_SCOPE_EXIT_CODE)
    expect(withoutAll.text).toContain('4 candidate files under . exceed the limit (3 files / 64.0 MB).')
    expect(withoutAll.text).toContain('./*')
    expect(withoutAll.text).not.toContain('node_modules')

    const withAll = await runGrep(
      { pattern: 'alpha', all: true },
      env(),
      { rgPath: null, scopeLimits: { maxFiles: 3 } },
    )
    expect(withAll.__exit).toBe(GREP_SCOPE_EXIT_CODE)
    expect(withAll.text).toContain('5 candidate files under .')
    expect(withAll.text).toContain('node_modules')
  })

  it('字节超上限：按 ≤2MB 候选口径并给 files / bytes 分布；边界与上限相等可通过', async () => {
    const total = Buffer.byteLength(A) + Buffer.byteLength(B) + Buffer.byteLength(C)
    const over = await runGrep(
      { pattern: 'alpha', path: 'docs' },
      env(),
      { rgPath: null, scopeLimits: { maxFiles: 100, maxBytes: total - 1 } },
    )
    expect(over.__exit).toBe(GREP_SCOPE_EXIT_CODE)
    expect(over.text).toContain('distribution by top entry (files / bytes):')
    expect(over.text).toContain(
      `3 candidate files, ${total} B under docs exceed the limit (100 files / ${total - 1} B).`,
    )
    expect(over.text).toContain('docs/*')

    const atLimit = await runGrep(
      { pattern: 'alpha', path: 'docs' },
      env(),
      { rgPath: null, scopeLimits: { maxFiles: 100, maxBytes: total } },
    )
    expect(atLimit.__exit).toBe(0)

    // 超 2MB 的文件扫描器本来就不读 ⇒ 不进字节口径（但仍是目录候选）
    writeFileSync(join(root, 'docs', 'huge.bin'), Buffer.alloc(GREP_MAX_FILE_BYTES + 1, 0x61))
    const withHuge = await runGrep(
      { pattern: 'alpha', path: 'docs' },
      env(),
      { rgPath: null, scopeLimits: { maxFiles: 100, maxBytes: total } },
    )
    expect(withHuge.__exit).toBe(0)
    const tightCount = await runGrep(
      { pattern: 'alpha', path: 'docs' },
      env(),
      { rgPath: null, scopeLimits: { maxFiles: 3 } },
    )
    expect(tightCount.__exit).toBe(GREP_SCOPE_EXIT_CODE)
    expect(tightCount.text).toContain('4 candidate files under docs')
  })

  it('符号链接不计入候选', async () => {
    symlinkSync(join(root, 'docs', 'a.txt'), join(root, 'docs', 'link.txt'))
    const r = await runGrep(
      { pattern: 'alpha', path: 'docs' },
      env(),
      { rgPath: null, scopeLimits: { maxFiles: 3 } },
    )
    expect(r.__exit).toBe(0)
    expect(r.text).toContain('docs/a.txt:1')
  })

  it('单文件目标不经范围闸', async () => {
    const r = await runGrep(
      { pattern: 'alpha', path: 'docs/a.txt' },
      env(),
      { rgPath: null, scopeLimits: { maxFiles: 0, maxBytes: 0 } },
    )
    expect(r.__exit).toBe(0)
    expect(r.text).toContain('docs/a.txt:1: alpha one')
  })

  it('分布超过 REPORT_TOP 条时截断并标 (+N more entries)', async () => {
    for (let i = 0; i < GREP_SCOPE_REPORT_TOP + 2; i += 1) {
      tc.write(`many/d${String(i).padStart(2, '0')}/f.txt`, 'alpha x\n')
    }
    const r = await runGrep(
      { pattern: 'alpha', path: 'many' },
      env(),
      { rgPath: null, scopeLimits: { maxFiles: 5 } },
    )
    expect(r.__exit).toBe(GREP_SCOPE_EXIT_CODE)
    expect(r.text).toContain(`${GREP_SCOPE_REPORT_TOP + 2} candidate files under many`)
    expect(r.text).toContain('(+2 more entries)')
    const entryLines = r.text.split('\n').filter((line) => line.includes('  many/d'))
    expect(entryLines.length).toBe(GREP_SCOPE_REPORT_TOP)
  })
})

describe('grep 范围闸：格式化与默认上限', () => {
  it('formatBytes 四档', () => {
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(2048)).toBe('2 KB')
    expect(formatBytes(1024 * 1024 * 2)).toBe('2.0 MB')
    expect(formatBytes(1024 ** 3 * 3)).toBe('3.00 GB')
  })

  it('默认上限：20000 文件 / 64 MiB，最多列 12 条', () => {
    expect(GREP_SCOPE_MAX_FILES).toBe(20000)
    expect(GREP_SCOPE_MAX_BYTES).toBe(64 * 1024 * 1024)
    expect(GREP_SCOPE_DEFAULT_LIMITS).toEqual({
      maxFiles: GREP_SCOPE_MAX_FILES,
      maxBytes: GREP_SCOPE_MAX_BYTES,
    })
    expect(GREP_SCOPE_REPORT_TOP).toBe(12)
    expect(GREP_SCOPE_EXIT_CODE).toBe(2)
  })

  it('字节超限报告：说清未搜索、总量、上限、分布与指引', () => {
    const text = formatGrepScopeReport({
      exceeded: 'bytes',
      files: 3,
      bytes: 2048,
      limits: { maxFiles: 10, maxBytes: 1024 },
      targets: ['docs'],
      entries: [
        { name: 'docs/*', files: 2, bytes: 1024 },
        { name: 'docs/x', files: 1, bytes: 1024 },
      ],
      omitted: 5,
    })
    expect(text).toContain('3 candidate files, 2 KB under docs exceed the limit (10 files / 1 KB).')
    expect(text).toContain('distribution by top entry (files / bytes):')
    expect(text).toContain('docs/*')
    expect(text).toContain('docs/x')
    expect(text).toContain('(+5 more entries)')
    expect(text).toContain('The scan would read every candidate file from disk')
  })

  it('文件数超限报告：列文件数分布，不带字节列', () => {
    const text = formatGrepScopeReport({
      exceeded: 'files',
      files: 7,
      limits: { maxFiles: 5, maxBytes: GREP_SCOPE_MAX_BYTES },
      targets: ['docs', 'other'],
      entries: [
        { name: 'docs/a', files: 4 },
        { name: 'other/b', files: 2 },
      ],
      omitted: 0,
    })
    expect(text).toContain('7 candidate files under docs, other exceed the limit (5 files / 64.0 MB).')
    expect(text).toContain('distribution by top entry (files):')
    expect(text).toContain('docs/a')
    expect(text).toContain('other/b')
    expect(text).not.toContain('more entries')
  })
})
