/**
 * safe-bash.test.ts — safe_bash v1（有限 bash 替身）的解析/翻译/执行/守卫/渲染。
 * 判据来源：docs/safe-bash-design.md ＋ 2026-12-16 owner 令「出入尽量和原本 bash tool 一致」。
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { makeTempCcc, makeTempDir, type TempDir } from './helpers/temp-dir.js'
import { runSafeBash, renderSafeBashOutcome, type SafeBashOutcome, type SafeBashRunOptions } from '../src/tools/safe-bash/service.js'
import { parseSafeBash } from '../src/tools/safe-bash/parse.js'
import { translateCall } from '../src/tools/safe-bash/translate.js'
import {
  SAFE_BASH_COMMANDS,
  SAFE_BASH_COMMAND_NAMES,
  safeBashHelpText,
  safeBashToolDescription,
} from '../src/tools/safe-bash/registry.js'
import { translateCall as tr } from '../src/tools/safe-bash/translate.js'

let t: TempDir
let root: string
let outside: TempDir | null = null

beforeEach(() => {
  t = makeTempCcc('hooks-safebash-')
  root = t.path
  t.write('docs/a.md', 'hello')
  t.write('docs/sub/b.md', 'world')
  t.write('notes.txt', 'note')
  outside = null
})

afterEach(() => {
  t.cleanup()
  outside?.cleanup()
  outside = null
})

function run(script: string, overrides: Partial<SafeBashRunOptions> = {}): SafeBashOutcome {
  return runSafeBash(script, { root, safeModeOn: false, blacklist: [], trajectoryConstraint: null, ...overrides })
}

function expectRejected(script: string, re: RegExp): void {
  const o = run(script)
  expect(o.exitCode, `「${script}」应被拒`).not.toBe(0)
  expect(o.stderr).toMatch(re)
}

// ── 1. 受限语法：只接受一条简单命令 + 字面量参数 ─────────────────────────────

describe('safe-bash 受限语法（fail-closed：整条拒、不执行半条）', () => {
  it.each([
    ['ls | cat', /pipeline/i],
    ['ls > out.txt', /redirection/i],
    ['ls >> out.txt', /redirection/i],
    ['ls < in.txt', /redirection/i],
    ['ls && pwd', /command list|multiple/i],
    ['ls || pwd', /command list|multiple/i],
    ['ls; pwd', /multiple/i],
    ['pwd\nls', /multiple/i],
    ['ls $(pwd)', /expansion|globbing/i],
    ['ls `pwd`', /expansion|globbing/i],
    ['ls $HOME', /expansion|globbing/i],
    ['ls ${HOME}', /expansion|globbing/i],
    ['ls *.md', /expansion|globbing/i],
    ['ls *', /expansion|globbing/i],
    ['A=1 ls', /assignment/i],
    ['if true; then pwd; fi', /compound/i],
    ['for f in a b; do pwd; done', /compound/i],
    ['pwd &', /background/i],
    ['(pwd)', /subshell/i],
    ['{ pwd; }', /brace/i],
    ['ls "unterminated', /syntax error/i],
    ['', /empty command/i],
  ])('拒收 %j（%s）', (script, re) => {
    expectRejected(script, re)
  })

  it('未知命令 → exit 127 且列出支持命令', () => {
    const o = run('echo hi')
    expect(o.exitCode).toBe(127)
    expect(o.stderr).toContain('unknown command: echo')
    expect(o.stderr).toContain('pwd')
  })

  it('引号与反斜杠转义的字面量可用', () => {
    const parsed = parseSafeBash('ls "docs"')
    expect(parsed).toEqual({ ok: true, call: { name: 'ls', args: ['docs'] } })
    const single = parseSafeBash("ls 'a b'")
    expect(single).toEqual({ ok: true, call: { name: 'ls', args: ['a b'] } })
    // 入参含通配字符的路径即使被引号包住也拒绝（design §5：无 glob 语义，直接拒）
    const glob = run('ls "*.md"')
    expect(glob.exitCode).not.toBe(0)
    expect(glob.stderr).toMatch(/globbing is not supported/i)
  })

  it('脚本超过字节上限 → LIMIT_EXCEEDED', () => {
    const o = run(`pwd ${' '.repeat(9000)}`)
    expect(o.exitCode).toBe(2)
    expect(o.stderr).toContain('LIMIT_EXCEEDED')
  })

  it('命令名带路径（/bin/ls）不在命令表 → 未知命令', () => {
    const o = run('/bin/ls')
    expect(o.exitCode).toBe(127)
    expect(o.stderr).toContain('unknown command: /bin/ls')
  })
})

// ── 2. 翻译表：字面量调用 → 标准 IR ──────────────────────────────────────────

describe('safe-bash 翻译表（命令 → IR）', () => {
  it('每条命令都有翻译器（注册表与实现同集合）', () => {
    const VALID: Record<string, string[]> = {
      pwd: [],
      realpath: ['docs'],
      test: ['-e', 'docs'],
      ls: [],
      tree: [],
      relpath: ['docs'],
      mkdir: ['-p', 'tmp'],
      rm: ['notes.txt'],
      mv: ['a', 'b'],
      cp: ['a', 'b'],
      touch: ['t'],
      reveal: ['docs'],
      info: ['docs'],
      find: ['-name', '*.md'],
      help: [],
    }
    expect(Object.keys(VALID).sort()).toEqual([...SAFE_BASH_COMMAND_NAMES].sort())
    for (const [name, args] of Object.entries(VALID)) {
      expect(translateCall({ name, args }).ok, `${name} 应有翻译器`).toBe(true)
    }
  })

  it.each([
    [{ name: 'pwd', args: [] }, { op: 'root' }],
    [{ name: 'realpath', args: ['docs'] }, { op: 'resolve', target: 'docs' }],
    [{ name: 'test', args: ['-e', 'docs'] }, { op: 'exists', target: 'docs' }],
    [{ name: 'ls', args: [] }, { op: 'list' }],
    [{ name: 'ls', args: ['docs'] }, { op: 'list', target: 'docs' }],
    [{ name: 'tree', args: ['-L', '2', '--files-only', 'docs'] }, { op: 'tree', target: 'docs', depth: 2, only: 'files' }],
    [{ name: 'tree', args: ['--dirs-only'] }, { op: 'tree', only: 'dirs' }],
    [{ name: 'relpath', args: ['docs/a.md'] }, { op: 'relative', target: 'docs/a.md' }],
    [{ name: 'mkdir', args: ['-p', 'x', 'y'] }, { op: 'mkdir', targets: ['x', 'y'], recursive: true }],
    [{ name: 'mkdir', args: ['x'] }, { op: 'mkdir', targets: ['x'], recursive: false }],
    [{ name: 'rm', args: ['-r', 'docs'] }, { op: 'rm', targets: ['docs'], recursive: true, dryRun: false }],
    [{ name: 'rm', args: ['-rf', 'docs'] }, { op: 'rm', targets: ['docs'], recursive: true, dryRun: false }],
    [{ name: 'rm', args: ['--dry-run', 'notes.txt'] }, { op: 'rm', targets: ['notes.txt'], recursive: false, dryRun: true }],
    [{ name: 'mv', args: ['a', 'b'] }, { op: 'mv', src: 'a', dst: 'b' }],
    [{ name: 'cp', args: ['-r', 'docs', 'docs2'] }, { op: 'cp', src: 'docs', dst: 'docs2', recursive: true }],
    [{ name: 'touch', args: ['t.txt'] }, { op: 'touch', target: 't.txt' }],
    [{ name: 'reveal', args: ['docs'] }, { op: 'reveal', target: 'docs' }],
    [{ name: 'info', args: ['docs/a.md'] }, { op: 'info', target: 'docs/a.md' }],
    [{ name: 'find', args: ['.', '-name', '*.md', '--maxdepth', '2', '--absolute'] },
      { op: 'find', target: '.', pattern: '*.md', maxDepth: 2, absolute: true }],
    [{ name: 'help', args: [] }, { op: 'help' }],
  ])('翻译 %j', (call, ir) => {
    const r = tr(call)
    expect(r).toEqual({ ok: true, ir })
  })

  it.each([
    [{ name: 'pwd', args: ['x'] }, /takes no arguments/],
    [{ name: 'ls', args: ['a', 'b'] }, /usage/i],
    [{ name: 'tree', args: ['-L', '0'] }, /-L must be an integer/i],
    [{ name: 'tree', args: ['-L', '11'] }, /-L must be an integer/i],
    [{ name: 'tree', args: ['-L', 'abc'] }, /-L must be an integer/i],
    [{ name: 'tree', args: ['--files-only', '--dirs-only'] }, /mutually exclusive/i],
    [{ name: 'test', args: ['-f', 'docs'] }, /usage/i],
    [{ name: 'mkdir', args: [] }, /usage/i],
    [{ name: 'rm', args: [] }, /usage/i],
    [{ name: 'mv', args: ['a'] }, /usage/i],
    [{ name: 'cp', args: ['a'] }, /usage/i],
    [{ name: 'find', args: [] }, /-name/i],
    [{ name: 'find', args: ['-name', 'x', '--maxdepth', '999'] }, /--maxdepth/i],
    [{ name: 'ls', args: ['--color=auto'] }, /unsupported option/i],
    [{ name: 'help', args: ['x'] }, /takes no arguments/],
  ])('参数非法 %j', (call, re) => {
    const r = tr(call)
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.failure.code).toBe('INVALID_ARGS')
      expect(r.failure.message).toMatch(re)
    }
  })
})

// ── 3. 执行（与 container_fs 同语义；输出按 bash tool 形态） ─────────────────

describe('safe-bash 执行', () => {
  it('pwd → CCC 根', () => {
    const o = run('pwd')
    expect(o.exitCode).toBe(0)
    expect(o.stdout).toBe(`${root}\n`)
    expect(o.stderr).toBe('')
  })

  it('ls [path] → 每行一个名字；空目录 → 空输出', () => {
    expect(run('ls docs').stdout).toBe('a.md\nsub\n')
    const empty = t.mkdir('empty')
    const o = run('ls empty')
    expect(o.exitCode).toBe(0)
    expect(o.stdout).toBe('')
    expect(renderSafeBashOutcome(o)).toBe('(no output)')
    void empty
  })

  it('test -e → 存在 0 / 不存在 1（无输出，同 bash）', () => {
    expect(run('test -e docs/a.md')).toEqual({ stdout: '', stderr: '', exitCode: 0 })
    expect(run('test -e nope')).toEqual({ stdout: '', stderr: '', exitCode: 1 })
  })

  it('realpath / relpath', () => {
    expect(run('realpath docs/a.md').stdout).toBe(`${resolve(root, 'docs', 'a.md')}\n`)
    expect(run('relpath docs/a.md').stdout).toBe('docs/a.md\n')
  })

  it('tree（-L / --files-only / --dirs-only）', () => {
    expect(run('tree -L 1 docs').stdout).toBe('.\na.md\nsub/\n')
    expect(run('tree --files-only docs').stdout).toBe('.\na.md\n')
    expect(run('tree --dirs-only docs').stdout).toBe('.\nsub/\n')
  })

  it('info', () => {
    const o = run('info docs/a.md')
    expect(o.exitCode).toBe(0)
    expect(o.stdout).toContain('type: file')
    expect(o.stdout).toContain('size: 5')
  })

  it('find -name / --absolute', () => {
    const rel = run("find docs -name '*.md'")
    expect(rel.exitCode).toBe(0)
    expect(rel.stdout).toBe('docs/a.md\ndocs/sub/b.md\n')
    const abs = run("find docs -name '*.md' --absolute")
    expect(abs.stdout).toContain(resolve(root, 'docs', 'a.md'))
  })

  it('mkdir -p 建父目录；不带 -p 父目录不存在 → 报错退出 1', () => {
    const ok = run('mkdir -p x/y/z')
    expect(ok.exitCode).toBe(0)
    expect(existsSync(join(root, 'x', 'y', 'z'))).toBe(true)
    const bad = run('mkdir q/w')
    expect(bad.exitCode).toBe(1)
    expect(bad.stderr).toMatch(/parent directory does not exist/i)
    expect(existsSync(join(root, 'q'))).toBe(false)
  })

  it('touch / cp / mv / rm 的盘上结果', () => {
    expect(run('touch new.txt').exitCode).toBe(0)
    expect(existsSync(join(root, 'new.txt'))).toBe(true)

    const cp = run('cp docs/a.md copy.md')
    expect(cp.exitCode).toBe(0)
    expect(readFileSync(join(root, 'copy.md'), 'utf-8')).toBe('hello')

    const dirCp = run('cp docs docs2')
    expect(dirCp.exitCode).toBe(1)
    expect(dirCp.stderr).toMatch(/source is a directory/i)
    expect(run('cp -r docs docs2').exitCode).toBe(0)
    expect(existsSync(join(root, 'docs2', 'sub', 'b.md'))).toBe(true)

    expect(run('mv copy.md moved.md').exitCode).toBe(0)
    expect(existsSync(join(root, 'moved.md'))).toBe(true)

    const rm = run('rm moved.md')
    expect(rm.exitCode).toBe(0)
    expect(existsSync(join(root, 'moved.md'))).toBe(false)

    const dry = run('rm --dry-run notes.txt')
    expect(dry.exitCode).toBe(0)
    expect(dry.stdout).toContain('[DRY-RUN]')
    expect(existsSync(join(root, 'notes.txt'))).toBe(true)

    // 非空目录不带 -r → [SKIP] 归 stderr、退出码 1；带 -r 删除
    const dirRm = run('rm docs')
    expect(dirRm.exitCode).toBe(1)
    expect(dirRm.stderr).toContain('[SKIP] directory not empty')
    expect(run('rm -r docs').exitCode).toBe(0)
    expect(existsSync(join(root, 'docs'))).toBe(false)
  })

  it('不存在的路径 → 命令失败（stderr + 非零退出码，不是抛异常）', () => {
    const o = run('ls nope')
    expect(o.exitCode).toBe(1)
    expect(o.stderr).toMatch(/does not exist/i)
  })

  it('help 列出全部支持命令（注册表生成）', () => {
    const o = run('help')
    expect(o.exitCode).toBe(0)
    for (const c of SAFE_BASH_COMMANDS) expect(o.stdout).toContain(c.usage)
  })

  it('workdir：相对根解析；越界/非目录 → 拒绝', () => {
    expect(run('ls', { workdir: 'docs' }).stdout).toBe('a.md\nsub\n')
    expect(run('pwd', { workdir: 'docs' }).stdout).toBe(`${resolve(root, 'docs')}\n`)
    const escape = run('ls', { workdir: '../' })
    expect(escape.exitCode).toBe(2)
    expect(escape.stderr).toMatch(/workdir escapes the CCC root/i)
    const notDir = run('ls', { workdir: 'notes.txt' })
    expect(notDir.exitCode).toBe(2)
    expect(notDir.stderr).toMatch(/not a directory/i)
  })
})

// ── 4. 路径守卫（与 container_fs / guards 同一套规则） ───────────────────────

describe('safe-bash 路径守卫', () => {
  it('根外绝对路径与 .. 逃逸 → PATH_DENIED（exit 126）', () => {
    const abs = run('ls /etc')
    expect(abs.exitCode).toBe(126)
    expect(abs.stderr).toMatch(/path escape blocked/i)
    const rel = run('ls ../../etc')
    expect(rel.exitCode).toBe(126)
    expect(rel.stderr).toMatch(/path escape blocked/i)
  })

  it('凭据硬名单：localstore.json 任何读写都拒', () => {
    t.write('localstore.json', '{}')
    const o = run('ls localstore.json')
    expect(o.exitCode).toBe(126)
    expect(o.stderr).toMatch(/sensitive credential file/i)
  })

  it('治理文件保护：写 .serenity 拒、读放行', () => {
    const write = run('touch .serenity')
    expect(write.exitCode).toBe(126)
    expect(write.stderr).toMatch(/reserved for the user/i)
    expect(run('test -e .serenity').exitCode).toBe(0)
  })

  it('mech-registry 聚合档与 references 祖先目录：rm -r 拒', () => {
    t.write('.opencode/skills/test/references/mech-registry.json', '{}')
    const o = run('rm -r .opencode/skills/test/references')
    expect(o.exitCode).toBe(126)
    expect(o.stderr).toMatch(/ancestor of the ACC-managed mech-registry\.json/i)
  })

  it('safeMode.blacklist 只拦写、不拦读', () => {
    t.write('locked/keep.txt', 'x')
    const blacklist = [{ pattern: 'locked/' }]
    expect(run('ls locked', { blacklist }).exitCode).toBe(0)
    const w = run('touch locked/x.txt', { blacklist })
    expect(w.exitCode).toBe(126)
    expect(w.stderr).toMatch(/blacklist blocked/i)
  })

  it('安全模式下 safe_bash 自身不被 shell 屏蔽表误伤', () => {
    const o = run('pwd', { safeModeOn: true })
    expect(o.exitCode).toBe(0)
  })

  it('symlink 逃逸：读/写目标经 symlink 指到根外 → 拒', () => {
    outside = makeTempDir('hooks-safebash-out-')
    writeFileSync(join(outside.path, 'secret.txt'), 's')
    symlinkSync(outside.path, join(root, 'link'))
    const read = run('ls link')
    expect(read.exitCode).toBe(126)
    expect(read.stderr).toMatch(/via symlink/i)
    const write = run('touch link/new.txt')
    expect(write.exitCode).toBe(126)
    expect(write.stderr).toMatch(/via symlink/i)
  })

  it('轨迹写白名单：写越出 declared writes → 拒；写内 → 放行', () => {
    const tc = {
      tools: ['safe_bash'],
      writes: ['docs'],
    } as unknown as SafeBashRunOptions['trajectoryConstraint']
    const inside = run('touch docs/ok.txt', { trajectoryConstraint: tc })
    expect(inside.exitCode).toBe(0)
    const outsideW = run('touch notes.txt', { trajectoryConstraint: tc })
    expect(outsideW.exitCode).toBe(126)
    expect(outsideW.stderr).toMatch(/write outside this trajectory's declared write scope/i)
  })
})

// ── 5. 渲染（与 dsh-tool-bash 的 renderResult 同形） ─────────────────────────

describe('safe-bash 输出渲染（bash tool 同形）', () => {
  it.each([
    [{ stdout: '', stderr: '', exitCode: 0 }, '(no output)'],
    [{ stdout: 'hi\n', stderr: '', exitCode: 0 }, 'hi\n'],
    [{ stdout: 'out', stderr: 'err', exitCode: 1 }, 'out\n[stderr]\nerr\n[exit code: 1]'],
    [{ stdout: '', stderr: 'oops', exitCode: 127 }, '[stderr]\noops\n[exit code: 127]'],
    [{ stdout: 'out\n', stderr: '', exitCode: 2 }, 'out\n[exit code: 2]'],
  ])('渲染 %j', (outcome, expected) => {
    expect(renderSafeBashOutcome(outcome as SafeBashOutcome)).toBe(expected)
  })
})

// ── 6. 自描述（单一真相源） ──────────────────────────────────────────────────

describe('safe-bash 自描述', () => {
  it('description 与 help 都从注册表生成，覆盖每条命令', () => {
    const desc = safeBashToolDescription()
    const help = safeBashHelpText()
    for (const name of SAFE_BASH_COMMAND_NAMES) {
      expect(desc, `description 缺 ${name}`).toContain(name)
      expect(help, `help 缺 ${name}`).toContain(name)
    }
    for (const c of SAFE_BASH_COMMANDS) expect(help).toContain(c.usage)
  })
})
