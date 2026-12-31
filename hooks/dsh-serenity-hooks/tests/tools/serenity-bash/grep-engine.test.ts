import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeTempCcc, type TempDir } from '../../helpers/temp-dir.js'
import { runGrep } from '../../../src/tools/serenity-bash/grep-command.js'
import { grepOneFileJs } from '../../../src/tools/serenity-bash/grep-js.js'
import { resolveRipgrepPath } from '../../../src/tools/serenity-bash/grep-rg.js'
import { GREP_LINE_MAX, clipGrepLine } from '../../../src/tools/serenity-bash/grep-types.js'

let tc: TempDir
let root: string

beforeEach(() => {
  tc = makeTempCcc('grep-engine-', 'home-serenity\n')
  root = tc.path
  tc.write('docs/a.ts', 'const alpha = 1\nconst Beta = 2\n')
  tc.write('docs/b.md', 'alpha in md\n')
  tc.write('docs/nomatch.txt', 'nothing here\n')
  tc.write('docs/lines.txt', 'one\nalpha two\nthree alpha four\nfive alpha six\nend\n')
  tc.write('docs/crlf.txt', 'alpha one\r\nbeta\r\n')
  tc.write('docs/uni.txt', '中文 alpha\n')
  tc.write('docs/fixed.txt', 'a.b here\naxb here\n')
  tc.write('docs/with space.txt', 'alpha spaced\n')
  tc.write('docs/dash.txt', '-alpha leading dash\n')
  tc.write('docs/long.txt', `${'x'.repeat(GREP_LINE_MAX + 50)} alpha tail\n`)
  tc.write('docs/skip/x.ts', 'alpha skip dir\n')
  tc.write('node_modules/x.ts', 'alpha dep\n')
  tc.write('.git/HEAD', 'ref: alpha\n')
  tc.write('docs/.hidden/h.ts', 'alpha hidden\n')
  writeFileSync(join(root, 'docs', 'bin.dat'), Buffer.from('alpha\u0000binary', 'utf-8'))
})
afterEach(() => {
  tc.cleanup()
})

function env(extra: Record<string, unknown> = {}) {
  return { root, exec: {}, ctx: {}, ...extra } as never
}

const rgPath = existsSync('/usr/bin/rg') ? '/usr/bin/rg' : null

const cases: Array<[string, Record<string, unknown>]> = [
  ['basic dir', { pattern: 'alpha', path: 'docs' }],
  ['bre pipe alternation', { pattern: 'alpha\\|Beta', path: 'docs/a.ts' }],
  ['root', { pattern: 'alpha' }],
  ['all', { pattern: 'alpha', path: 'docs', all: true }],
  ['include', { pattern: 'alpha', path: 'docs', include: '*.ts' }],
  ['exclude', { pattern: 'alpha', path: 'docs', exclude: ['b.md'] }],
  ['excludeDir', { pattern: 'alpha', path: 'docs', excludeDir: ['skip'] }],
  ['ignore case', { pattern: 'ALPHA', path: 'docs', ignoreCase: true }],
  ['invert', { pattern: 'alpha', path: 'docs/lines.txt', invertMatch: true }],
  ['count file', { pattern: 'alpha', path: 'docs/lines.txt', count: true }],
  ['count dir', { pattern: 'alpha', path: 'docs', count: true }],
  ['count noFilename', { pattern: 'alpha', path: 'docs', count: true, noFilename: true }],
  ['filesWith', { pattern: 'Beta', path: 'docs', filesWithMatches: true }],
  ['filesWithout', { pattern: 'Beta', path: 'docs', filesWithoutMatch: true }],
  ['onlyMatching', { pattern: 'al\\w+', path: 'docs/lines.txt', onlyMatching: true }],
  ['word', { pattern: 'alph', path: 'docs/lines.txt', word: true }],
  ['lineRegexp', { pattern: 'one', path: 'docs/lines.txt', lineRegexp: true }],
  ['multi patterns', { patterns: ['one', 'five'], path: 'docs/lines.txt' }],
  ['maxCount', { pattern: 'alpha', path: 'docs/lines.txt', maxCount: 1 }],
  ['context', { pattern: 'five', path: 'docs/lines.txt', beforeContext: 1, afterContext: 1 }],
  ['context dir', { pattern: 'alpha', path: 'docs', beforeContext: 1, afterContext: 1 }],
  ['invert + context', { pattern: 'alpha', path: 'docs/lines.txt', invertMatch: true, beforeContext: 1, afterContext: 1 }],
  ['context + count', { pattern: 'alpha', path: 'docs/lines.txt', beforeContext: 1, afterContext: 1, count: true }],
  ['noFilename', { pattern: 'alpha', path: 'docs/lines.txt', noFilename: true }],
  ['quiet hit', { pattern: 'alpha', path: 'docs/lines.txt', quiet: true }],
  ['quiet miss', { pattern: 'zzz', path: 'docs', quiet: true }],
  ['max', { pattern: 'alpha', path: 'docs', max: 1 }],
  ['fixed', { pattern: 'a.b', path: 'docs/fixed.txt', fixed: true }],
  ['binary skipped', { pattern: 'alpha', path: 'docs/bin.dat' }],
  ['binary text', { pattern: 'alpha', path: 'docs', text: true }],
  ['crlf', { pattern: 'one$', path: 'docs/crlf.txt' }],
  ['unicode', { pattern: 'alpha', path: 'docs/uni.txt', onlyMatching: true }],
  ['multi paths', { pattern: 'alpha', paths: ['docs/a.ts', 'docs/b.md'] }],
  ['context ignored by onlyMatching', { pattern: 'alpha', path: 'docs/lines.txt', onlyMatching: true, beforeContext: 1 }],
  ['invert + onlyMatching', { pattern: 'alpha', path: 'docs/lines.txt', invertMatch: true, onlyMatching: true }],
  ['empty-capable pattern', { pattern: 'x*', path: 'docs/lines.txt' }],
  ['lookahead', { pattern: 'a(?=lpha)', path: 'docs/lines.txt' }],
  ['binaryFiles binary', { pattern: 'alpha', path: 'docs', binaryFiles: 'binary' }],
  ['maxCount 0', { pattern: 'alpha', path: 'docs/lines.txt', maxCount: 0 }],
  ['filesWithout bad glob fallback', { pattern: 'alpha', path: 'docs', include: '[ab].ts' }],
  ['invert + count', { pattern: 'alpha', path: 'docs/lines.txt', invertMatch: true, count: true }],
  ['invert + filesWith', { pattern: 'alpha', path: 'docs', invertMatch: true, filesWithMatches: true }],
  ['invert + filesWithout', { pattern: 'alpha', path: 'docs', invertMatch: true, filesWithoutMatch: true }],
  ['maxCount + context', { pattern: 'alpha', path: 'docs/lines.txt', maxCount: 1, beforeContext: 1, afterContext: 1 }],
  ['word + fixed multi', { patterns: ['alpha', 'a.b'], path: 'docs', word: true, fixed: true }],
  ['excludeDir wildcard', { pattern: 'alpha', path: 'docs', excludeDir: ['sk?p'] }],
  ['include wildcard', { pattern: 'alpha', path: 'docs', include: '?i*.txt' }],
  ['leading dash pattern', { pattern: '-alpha', path: 'docs/dash.txt' }],
  ['explicit file + include mismatch', { pattern: 'alpha', path: 'docs/a.ts', include: '*.md' }],
  ['explicit file + exclude match', { pattern: 'alpha', path: 'docs/a.ts', exclude: ['a.ts'] }],
  ['space path', { pattern: 'alpha', path: 'docs/with space.txt' }],
  ['word pattern unicode', { pattern: '\\w+', path: 'docs/uni.txt', onlyMatching: true }],
  ['context noFilename', { pattern: 'five', path: 'docs/lines.txt', beforeContext: 1, afterContext: 1, noFilename: true }],
  ['onlyMatching multiple per line', { pattern: 'a', path: 'docs/lines.txt', onlyMatching: true }],
  ['filesWithout + include', { pattern: 'alpha', path: 'docs', filesWithoutMatch: true, include: '*.txt' }],
  ['maxCount + onlyMatching', { pattern: 'a', path: 'docs/lines.txt', maxCount: 2, onlyMatching: true }],
  ['maxCount + count', { pattern: 'alpha', path: 'docs/lines.txt', maxCount: 1, count: true }],
  ['long line clipped', { pattern: 'alpha', path: 'docs/long.txt' }],
  ['long line onlyMatching', { pattern: 'alpha', path: 'docs/long.txt', onlyMatching: true }],
]

describe.skipIf(rgPath === null)('grep ripgrep 引擎与 JS 扫描器逐字一致', () => {
  for (const [name, args] of cases) {
    it(name, async () => {
      const viaRg = await runGrep(args, env(), { rgPath: rgPath! })
      const viaJs = await runGrep(args, env(), { rgPath: null })
      expect(viaRg).toEqual(viaJs)
    })
  }
})

describe.skipIf(rgPath === null)('grep ripgrep 边界行为（二进制 / 路径含换行）', () => {
  it('NUL 在 8192 内外与多命中提前停：rg 文本模式与 JS 逐字一致', async () => {
    writeFileSync(
      join(root, 'docs', 'bin-near.dat'),
      Buffer.concat([Buffer.from(`alpha\n${'x'.repeat(4000)}`, 'utf8'), Buffer.from([0]), Buffer.from('alpha tail\n', 'utf8')]),
    )
    writeFileSync(
      join(root, 'docs', 'bin-far.dat'),
      Buffer.concat([Buffer.from(`alpha\n${'x'.repeat(9000)}`, 'utf8'), Buffer.from([0]), Buffer.from('alpha tail\n', 'utf8')]),
    )
    const many = 'alpha line\n'.repeat(1400)
    writeFileSync(
      join(root, 'docs', 'bin-many.dat'),
      Buffer.concat([Buffer.from(many.slice(0, 6000), 'utf8'), Buffer.from([0]), Buffer.from(many.slice(6000), 'utf8')]),
    )
    for (const path of ['docs/bin-near.dat', 'docs/bin-far.dat', 'docs/bin-many.dat']) {
      const viaRg = await runGrep({ pattern: 'alpha', path }, env(), { rgPath: rgPath! })
      const viaJs = await runGrep({ pattern: 'alpha', path }, env(), { rgPath: null })
      expect(viaRg).toEqual(viaJs)
    }
    expect((await runGrep({ pattern: 'alpha', path: 'docs/bin-near.dat' }, env(), { rgPath: rgPath! })).__exit).toBe(1)
    const far = await runGrep({ pattern: 'alpha', path: 'docs/bin-far.dat' }, env(), { rgPath: rgPath! })
    expect(far.__exit).toBe(0)
    expect(far.text).toContain('docs/bin-far.dat:1: alpha')
  })

  it('路径含换行：纯文本解析报错后回退 JS，结果仍逐字一致', async () => {
    mkdirSync(join(root, 'docs', 'nl'), { recursive: true })
    writeFileSync(join(root, 'docs', 'nl', 'a\nb.txt'), 'alpha here\n')
    const viaRg = await runGrep({ pattern: 'alpha', path: 'docs/nl' }, env(), { rgPath: rgPath! })
    const viaJs = await runGrep({ pattern: 'alpha', path: 'docs/nl' }, env(), { rgPath: null })
    expect(viaRg).toEqual(viaJs)
    expect(viaRg.__exit).toBe(0)
  })
})

describe('grep 回退路径', () => {
  it('JS 单文件实现与 clipGrepLine：超过行上限截断并以省略号收尾', async () => {
    const outcome = await grepOneFileJs(join(root, 'docs', 'lines.txt'), 'docs/lines.txt', {
      patterns: ['alpha'], ignoreCase: false, fixed: false, word: false, lineRegexp: false,
      invert: false, count: false, filesWithMatches: false, filesWithoutMatch: false,
      onlyMatching: false, quiet: false, noFilename: false, maxCount: undefined,
      before: 0, after: 0, max: 200, text: false, binaryFiles: 'without-match', all: false,
      noMessages: false, includeRaw: [], excludeRaw: [], excludeDirRaw: [],
      include: [], exclude: [], excludeDir: [],
      testRegex: /alpha/, matchRegex: /alpha/g,
    })
    expect(outcome.matched).toBe(true)
    expect(outcome.lines.length).toBe(3)
    expect(clipGrepLine('a'.repeat(GREP_LINE_MAX))).toBe('a'.repeat(GREP_LINE_MAX))
    expect(clipGrepLine('a'.repeat(GREP_LINE_MAX + 1))).toBe(`${'a'.repeat(GREP_LINE_MAX)}…`)
  })

  it('无 rg（rgPath null）走 JS 扫描器', async () => {
    const r = await runGrep({ pattern: 'alpha', path: 'docs' }, env(), { rgPath: null })
    expect(r.__exit).toBe(0)
    expect(r.text).toContain('docs/a.ts:1: const alpha = 1')
  })

  it('PATH 里没有 rg 时回落 JS 扫描器', async () => {
    const oldPath = process.env.PATH
    process.env.PATH = join(root, 'empty-path')
    mkdirSync(join(root, 'empty-path'), { recursive: true })
    try {
      expect(await resolveRipgrepPath()).toBeNull()
      const r = await runGrep({ pattern: 'alpha', path: 'docs' }, env())
      expect(r.__exit).toBe(0)
      expect(r.text).toContain('docs/a.ts:1: const alpha = 1')
    } finally {
      process.env.PATH = oldPath
    }
  })

  it('rg 不可执行/不存在 ⇒ 回落 JS 扫描器', async () => {
    const r = await runGrep({ pattern: 'alpha', path: 'docs' }, env(), { rgPath: join(root, 'no-such-rg') })
    expect(r.__exit).toBe(0)
    expect(r.text).toContain('docs/a.ts:1: const alpha = 1')
  })

  it('rg 非零退出（2）⇒ 回落 JS 扫描器而不是当成无命中', async () => {
    const fake = join(root, 'fake-rg-exit2.sh')
    writeFileSync(fake, '#!/bin/sh\nexit 2\n', { mode: 0o755 })
    const r = await runGrep({ pattern: 'alpha', path: 'docs' }, env(), { rgPath: fake })
    expect(r.__exit).toBe(0)
    expect(r.text).toContain('docs/a.ts:1: const alpha = 1')
  })

  it('rg 拒绝 JS 正则（lookaround）⇒ 回落 JS 仍给出正确结果', async () => {
    const r = await runGrep({ pattern: 'a(?=lpha)', path: 'docs/lines.txt' }, env(), { rgPath: rgPath ?? undefined })
    expect(r.__exit).toBe(0)
    expect(r.text).toContain('docs/lines.txt:2: alpha two')
  })

  it('GNU 习惯的 `\\|` 当作或（与 JS 的 `|` 等价，rg 与 JS 两条路都命中）', async () => {
    const viaPipe = await runGrep({ pattern: 'alpha\\|Beta', path: 'docs/a.ts' }, env())
    const viaJs = await runGrep({ pattern: 'alpha\\|Beta', path: 'docs/a.ts' }, env(), { rgPath: null })
    expect(viaPipe).toEqual(viaJs)
    expect(viaPipe.__exit).toBe(0)
    expect(viaPipe.text).toContain('alpha')
    expect(viaPipe.text).toContain('Beta')
  })

  it('--max 到数后给截断提示（不再靠 --sort path 逐文件早停，改为并行扫完本进程内按路径排序截断）', async () => {
    const fake = join(root, 'fake-rg-stream.sh')
    const script = "#!/bin/sh\nprintf 'docs/lines.txt\\0002:alpha two\\n'\nprintf 'docs/lines.txt\\0003:three alpha four\\n'\nprintf 'docs/lines.txt\\0004:five alpha six\\n'\n"
    writeFileSync(fake, script, { mode: 0o755 })
    const r = await runGrep({ pattern: 'alpha', path: 'docs/lines.txt', max: 2 }, env(), { rgPath: fake })
    expect(r.__exit).toBe(0)
    expect(r.text).toContain('docs/lines.txt:2: alpha two')
    expect(r.text).toContain('stopped at --max 2')
  })

  it('单文件命中超过 --max 时保留 rg 结果，不再触发 JS 整文件重扫', async () => {
    // docs/nomatch.txt 实际不含 alpha：若回落 grepOneFileJs 重扫，结果会变成 (no matches)
    const fake = join(root, 'fake-rg-overflow.sh')
    const script = "#!/bin/sh\nprintf 'docs/nomatch.txt\\0001:alpha fake one\\n'\nprintf 'docs/nomatch.txt\\0002:alpha fake two\\n'\nprintf 'docs/nomatch.txt\\0003:alpha fake three\\n'\n"
    writeFileSync(fake, script, { mode: 0o755 })
    const r = await runGrep({ pattern: 'alpha', path: 'docs/nomatch.txt', max: 2 }, env(), { rgPath: fake })
    expect(r.__exit).toBe(0)
    expect(r.text).toContain('docs/nomatch.txt:1: alpha fake one')
    expect(r.text).toContain('docs/nomatch.txt:2: alpha fake two')
    expect(r.text).toContain('stopped at --max 2')
    expect(r.text).not.toContain('no matches')
  })

  it('匹配模式把 -m 限为 min(maxCount, max+1) 传给 rg；count 模式不加假 -m', async () => {
    const fake = join(root, 'fake-rg-argv.sh')
    const argvFile = join(root, 'argv.txt')
    writeFileSync(fake, `#!/bin/sh\nprintf '%s\\n' "$@" > '${argvFile}'\nexit 1\n`, { mode: 0o755 })
    await runGrep({ pattern: 'alpha', path: 'docs', max: 2 }, env(), { rgPath: fake })
    const argv = readFileSync(argvFile, 'utf8').split('\n')
    expect(argv).toContain('-m')
    expect(argv[argv.indexOf('-m') + 1]).toBe('3')
    await runGrep({ pattern: 'alpha', path: 'docs', max: 2, maxCount: 5 }, env(), { rgPath: fake })
    const capped = readFileSync(argvFile, 'utf8').split('\n')
    expect(capped[capped.indexOf('-m') + 1]).toBe('3')
    await runGrep({ pattern: 'alpha', path: 'docs', max: 2, maxCount: 1 }, env(), { rgPath: fake })
    const userLimit = readFileSync(argvFile, 'utf8').split('\n')
    expect(userLimit[userLimit.indexOf('-m') + 1]).toBe('1')
    await runGrep({ pattern: 'alpha', path: 'docs', count: true, max: 2 }, env(), { rgPath: fake })
    const countArgv = readFileSync(argvFile, 'utf8').split('\n')
    expect(countArgv).not.toContain('-m')
  })

  it('rg 调用固定带 --threads 4（CPU 并发预算 4）', async () => {
    const fake = join(root, 'fake-rg-threads.sh')
    const argvFile = join(root, 'argv-threads.txt')
    writeFileSync(fake, `#!/bin/sh\nprintf '%s\\n' "$@" > '${argvFile}'\nexit 1\n`, { mode: 0o755 })
    await runGrep({ pattern: 'alpha', path: 'docs' }, env(), { rgPath: fake })
    const argv = readFileSync(argvFile, 'utf8').split('\n')
    expect(argv).toContain('--threads')
    expect(argv[argv.indexOf('--threads') + 1]).toBe('4')
  })

  it('并发两个 runGrep 各自给出正确结果（1 槽 FIFO 串行不互相损坏）', async () => {
    const [a, b] = await Promise.all([
      runGrep({ pattern: 'alpha', path: 'docs' }, env(), { rgPath: rgPath! }),
      runGrep({ pattern: 'alpha', path: 'docs', count: true }, env(), { rgPath: rgPath! }),
    ])
    expect(a.__exit).toBe(0)
    expect(b.__exit).toBe(0)
    expect(a.text).toContain('docs/a.ts:1: const alpha = 1')
    expect(b.text).toContain('docs/')
  })

  it('8 个 runGrep 并发调用经 1 槽 FIFO 串行（rg 进程不重叠）', async () => {
    const logFile = join(root, 'concurrency.log')
    const scripts = Array.from({ length: 8 }, (_, i) => {
      const script = join(root, `fake-rg-slot-${i}.sh`)
      writeFileSync(
        script,
        `#!/bin/sh\necho "start-${i}" >> '${logFile}'\nsleep 0.03\necho "end-${i}" >> '${logFile}'\nexit 1\n`,
        { mode: 0o755 },
      )
      return script
    })
    const results = await Promise.all(scripts.map((script) =>
      runGrep({ pattern: 'alpha', path: 'docs' }, env(), { rgPath: script })))
    for (const r of results) expect(r.__exit).toBe(1)
    const lines = readFileSync(logFile, 'utf8').trim().split('\n')
    expect(lines).toHaveLength(16)
    for (let k = 0; k < 8; k += 1) {
      const start = lines[2 * k]!
      const end = lines[2 * k + 1]!
      const id = start.replace('start-', '')
      expect(end).toBe(`end-${id}`)
    }
    expect(new Set(lines.filter((l) => l.startsWith('start-'))).size).toBe(8)
  })

  it('取消信号会杀掉 rg 子进程并抛 aborted', async () => {
    const pidFile = join(root, 'rg.pid')
    const fake = join(root, 'fake-rg-sleep.sh')
    writeFileSync(fake, `#!/bin/sh\necho $$ > '${pidFile}'\nexec sleep 5\n`, { mode: 0o755 })
    const controller = new AbortController()
    const running = runGrep(
      { pattern: 'alpha', path: 'docs' },
      { root, exec: { signal: controller.signal }, ctx: {} } as never,
      { rgPath: fake },
    )
    // wait for the child to record its pid
    for (let i = 0; i < 100; i += 1) {
      if (await import('node:fs/promises').then((m) => m.stat(pidFile).catch(() => null))) break
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    controller.abort()
    await expect(running).rejects.toThrow(/aborted/)
    const pidText = await import('node:fs/promises').then((m) => m.readFile(pidFile, 'utf8')).catch(() => '0')
    const pid = Number(pidText)
    if (Number.isFinite(pid) && pid > 0) {
      let alive = true
      for (let i = 0; i < 50; i += 1) {
        try {
          process.kill(pid, 0)
          await new Promise((resolve) => setTimeout(resolve, 10))
        } catch {
          alive = false
          break
        }
      }
      expect(alive).toBe(false)
    }
  })
})
