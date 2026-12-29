/**
 * serenity-bash.test.ts — serenity_bash v1（有限 bash 替身）的解析/翻译/执行/守卫/渲染。
 * 判据来源：docs/03-tools-and-commands.md ＋ 2026-12-16 owner 令「出入尽量和原本 bash tool 一致」。
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { existsSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { makeTempCcc, makeTempDir, type TempDir } from './helpers/temp-dir.js'
import {
  runSerenityBash,
  runSerenityBashAsync,
  renderSerenityBashOutcome,
  capStream,
  SERENITY_BASH_MAX_STREAM_CHARS,
  SERENITY_BASH_OUTPUT_DIR,
  type SerenityBashOutcome,
  type SerenityBashRunOptions,
} from '../src/tools/serenity-bash/service.js'
import { parseSerenityBash } from '../src/tools/serenity-bash/parse.js'
import { translateCall, pathOperandsOf } from '../src/tools/serenity-bash/translate.js'
import {
  SERENITY_BASH_COMMANDS,
  SERENITY_BASH_COMMAND_NAMES,
  SERENITY_BASH_WRITE_COMMAND_NAMES,
  isSerenityBashWriteCommand,
  serenityBashHelpText,
  serenityBashHelpFor,
  serenityBashToolDescription,
  coreToolsPromptBlock,
} from '../src/tools/serenity-bash/registry.js'
import { translateCall as tr } from '../src/tools/serenity-bash/translate.js'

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

function run(script: string, overrides: Partial<SerenityBashRunOptions> = {}): SerenityBashOutcome {
  return runSerenityBash([script], { root, safeModeOn: false, blacklist: [], trajectoryConstraint: null, ...overrides })
}

function expectRejected(script: string, re: RegExp): void {
  const o = run(script)
  expect(o.exitCode, `「${script}」应被拒`).not.toBe(0)
  expect(o.stderr).toMatch(re)
}

// ── 1. 受限语法：只接受一条简单命令 + 字面量参数 ─────────────────────────────

describe('serenity-bash 受限语法（fail-closed：整条拒、不执行半条）', () => {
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
    const parsed = parseSerenityBash('ls "docs"')
    expect(parsed).toEqual({ ok: true, call: { name: 'ls', args: ['docs'] } })
    const single = parseSerenityBash("ls 'a b'")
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

describe('serenity-bash 翻译表（命令 → IR）', () => {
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
      dashboard: ['time'],
      praxis: ['eap'],
      ontology: ['check', 'x.ttl'],
      container_git: ['status'],
      msm: ['--help'],
      localstore: ['list'],
      skill: ['status'],
      trajectory: ['list'],
      admin: ['config', 'view'],
      diagram: ['<diagram/>'],
      browser: ['list'],
      read: ['docs/a.md'],
      grep: ['foo', 'docs'],
      read_image: ['docs/a.png'],
      web_fetch: ['https://example.com'],
      glob: ['*.md'],
      web_search: ['foo'],
      'im-bridge': ['weixin', 'send'],
      'email-bridge': ['status'],
      sidecar: ['status'],
      relay: ['status'],
      sleep: ['5'],
    }
    expect(Object.keys(VALID).sort()).toEqual([...SERENITY_BASH_COMMAND_NAMES].sort())
    for (const [name, args] of Object.entries(VALID)) {
      expect(translateCall({ name, args }).ok, `${name} 应有翻译器`).toBe(true)
    }
  })

  it.each([
    [{ name: 'pwd', args: [] }, { op: 'root' }],
    [{ name: 'realpath', args: ['docs'] }, { op: 'resolve', target: 'docs' }],
    [{ name: 'test', args: ['-e', 'docs'] }, { op: 'exists', target: 'docs' }],
    [{ name: 'ls', args: [] }, { op: 'list', targets: [] }],
    [{ name: 'ls', args: ['docs'] }, { op: 'list', targets: ['docs'] }],
    [{ name: 'ls', args: ['-l', 'docs'] }, { op: 'list', targets: ['docs'], long: true }],
    [{ name: 'ls', args: ['docs', 'notes.txt'] }, { op: 'list', targets: ['docs', 'notes.txt'] }],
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
    [{ name: 'help', args: ['ls'] }, { op: 'help', target: 'ls' }],
    [{ name: 'dashboard', args: ['time'] }, { op: 'command', command: 'dashboard', args: ['time'] }],
    [{ name: 'container_git', args: ['status'] }, { op: 'command', command: 'container_git', args: ['status'] }],
    [{ name: 'trajectory', args: ['show', 'S142'] }, { op: 'command', command: 'trajectory', args: ['show', 'S142'] }],
  ])('翻译 %j', (call, ir) => {
    const r = tr(call)
    expect(r).toEqual({ ok: true, ir })
  })

  it.each([
    [{ name: 'pwd', args: ['x'] }, /takes no arguments/],
    [{ name: 'tree', args: ['-L', '0'] }, /-L must be an integer/i],
    [{ name: 'tree', args: ['-L', '11'] }, /-L must be an integer/i],
    [{ name: 'tree', args: ['-L', 'abc'] }, /-L must be an integer/i],
    [{ name: 'tree', args: ['--files-only', '--dirs-only'] }, /mutually exclusive/i],
    [{ name: 'test', args: ['-x', 'docs'] }, /usage/i],
    [{ name: 'mkdir', args: [] }, /usage/i],
    [{ name: 'rm', args: [] }, /usage/i],
    [{ name: 'mv', args: ['a'] }, /usage/i],
    [{ name: 'cp', args: ['a'] }, /usage/i],
    [{ name: 'find', args: [] }, /-name/i],
    [{ name: 'find', args: ['-name', 'x', '--maxdepth', '999'] }, /--maxdepth/i],
    [{ name: 'ls', args: ['--color=auto'] }, /unsupported option/i],
    [{ name: 'help', args: ['nope'] }, /unknown command/i],
    [{ name: 'help', args: ['ls', 'x'] }, /usage/i],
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

describe('serenity-bash 执行', () => {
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
    expect(renderSerenityBashOutcome(o)).toBe('(no output)')
    void empty
  })

  it('ls -l ⇒ 每行「类型位 + 大小 + mtime(到分钟) + 名字」（数据取自 runCcFs list 的 FileInfo）', () => {
    const o = run('ls -l docs')
    expect(o.exitCode).toBe(0)
    const lines = o.stdout.trimEnd().split('\n')
    expect(lines).toHaveLength(2)
    const fileLine = lines.find((l) => l.endsWith(' a.md'))!
    expect(fileLine).toMatch(/^- .* \d{4}-\d{2}-\d{2} \d{2}:\d{2} a\.md$/)
    expect(fileLine).toContain('5 B')
    const dirLine = lines.find((l) => l.endsWith(' sub'))!
    expect(dirLine).toMatch(/^d /)
    // 与默认 ls 同集合、同排序（-l 只加列，不改选条目）
    expect(lines.map((l) => l.split(' ').pop())).toEqual(['a.md', 'sub'])
  })

  it('ls <path>... ⇒ 文件报它自己；多个操作数且含目录时给块头（2026-12-16）', () => {
    const one = run('ls docs/a.md')
    expect(one.exitCode).toBe(0)
    expect(one.stdout).toBe('docs/a.md\n')

    const many = run('ls -l notes.txt docs')
    expect(many.exitCode).toBe(0)
    const lines = many.stdout.trimEnd().split('\n')
    expect(lines[0]).toMatch(/^- .* notes\.txt$/)
    expect(lines[1]).toBe('docs:')
    expect(lines.some((l) => l.endsWith(' a.md'))).toBe(true)
  })

  it('命令串带 `serenity_bash ` 前缀 ⇒ 拒绝并提示写命令本身（exit 127 / UNSUPPORTED_COMMAND）', () => {
    const pwd = run('serenity_bash pwd')
    expect(pwd.exitCode).toBe(127)
    expect(pwd.stdout).toBe('')
    expect(pwd.stderr).toContain('UNSUPPORTED_COMMAND')
    expect(pwd.stderr).toContain('serenity_bash')
    expect(pwd.stderr).toContain('do not prefix')
    const ls = run('serenity_bash ls docs')
    expect(ls.exitCode).toBe(127)
    expect(ls.stderr).toContain('UNSUPPORTED_COMMAND')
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

  it('mkdir 闸门：不得在 AGENT_SESSIONS/ 下新建轨迹目录；已有轨迹内子目录与系统区放行', () => {
    const direct = run('mkdir AGENT_SESSIONS/new-traj')
    expect(direct.exitCode).toBe(126)
    expect(direct.stderr).toContain('COMMAND_DENIED')
    expect(direct.stderr).toContain('trajectory create')
    expect(existsSync(join(root, 'AGENT_SESSIONS', 'new-traj'))).toBe(false)

    const nested = run('mkdir -p AGENT_SESSIONS/new-traj/LOG')
    expect(nested.exitCode).toBe(126)
    expect(existsSync(join(root, 'AGENT_SESSIONS', 'new-traj'))).toBe(false)

    t.write('AGENT_SESSIONS/2026-01-01--S001--x/SESSION.md', '# x')
    expect(run('mkdir AGENT_SESSIONS/2026-01-01--S001--x/LOG').exitCode).toBe(0)
    expect(existsSync(join(root, 'AGENT_SESSIONS', '2026-01-01--S001--x', 'LOG'))).toBe(true)

    expect(run('mkdir -p AGENT_SESSIONS/_archived/x').exitCode).toBe(0)
    expect(run('mkdir -p AGENT_SESSIONS').exitCode).toBe(0)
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
    for (const c of SERENITY_BASH_COMMANDS) expect(o.stdout).toContain(c.usage)
  })

  it('cwd 固定为 CCC 根（v1.152.0 owner 令）：pwd/相对路径一律相对根', () => {
    expect(run('pwd').stdout).toBe(`${root}\n`)
    expect(run('ls docs').stdout).toBe('a.md\nsub\n')
  })
})

// ── 3b. 多命令（commands 数组）：串行、全输出保留、全量 preflight ─────────────

describe('serenity-bash 多命令（commands: string[]）', () => {
  const runMany = (commands: string[], overrides: Partial<SerenityBashRunOptions> = {}): SerenityBashOutcome =>
    runSerenityBash(commands, { root, safeModeOn: false, blacklist: [], trajectoryConstraint: null, ...overrides })

  it('多条命令串行执行：每条独立 stdout/exitCode，全部保留，带 `$ <命令>` 段头', () => {
    const o = runMany(['pwd', 'ls docs'])
    expect(o.exitCode).toBe(0)
    expect(o.results).toHaveLength(2)
    expect(o.results![0]).toEqual({ command: 'pwd', stdout: `${root}\n`, stderr: '', exitCode: 0 })
    expect(o.results![1]).toEqual({ command: 'ls docs', stdout: 'a.md\nsub\n', stderr: '', exitCode: 0 })
    expect(renderSerenityBashOutcome(o)).toBe(`$ pwd\n${root}\n$ ls docs\na.md\nsub\n`)
  })

  it('前一条失败不影响后一条；总退出码 = 最后一条的退出码', () => {
    const o = runMany(['ls nope', 'test -e docs/a.md', 'ls docs'])
    expect(o.results).toHaveLength(3)
    expect(o.results![0]!.exitCode).toBe(1)
    expect(o.results![1]!.exitCode).toBe(0)
    expect(o.results![2]!.exitCode).toBe(0)
    expect(o.exitCode).toBe(0)
    const text = renderSerenityBashOutcome(o)
    expect(text).toContain('$ ls nope')
    expect(text).toContain('[exit code: 1]')
    expect(text).toContain('$ ls docs')
  })

  it('逐条预检：一条不过只让那一条失败，其余条照常执行（不连坐）', () => {
    const denied = runMany(['touch should-not-exist.txt', 'ls /etc'])
    expect(denied.results).toHaveLength(2)
    expect(denied.results![0]!.exitCode).toBe(0)
    expect(existsSync(join(root, 'should-not-exist.txt'))).toBe(true)
    expect(denied.results![1]!.exitCode).toBe(126)
    expect(denied.results![1]!.stderr).toContain('PATH_DENIED')
    expect(denied.results![1]!.stderr).toContain('commands[1]')
    expect(denied.exitCode).toBe(126)

    const tc = { tools: ['serenity_bash'], commands: ['ls'] } as unknown as SerenityBashRunOptions['trajectoryConstraint']
    const whitelisted = runMany(['ls docs', 'touch x.txt'], { trajectoryConstraint: tc })
    expect(whitelisted.results).toHaveLength(2)
    expect(whitelisted.results![0]!.exitCode).toBe(0)
    expect(whitelisted.results![0]!.stdout).toContain('a.md')
    expect(whitelisted.results![1]!.exitCode).toBe(126)
    expect(whitelisted.results![1]!.stderr).toContain('COMMAND_DENIED')
    expect(whitelisted.results![1]!.stderr).toContain('commands[1]')
    expect(existsSync(join(root, 'x.txt'))).toBe(false)
  })

  it('前面一条预检失败不挡后面一条执行；总退出码仍是最后一条的退出码', () => {
    const o = runMany(['ls /etc', 'pwd'])
    expect(o.results).toHaveLength(2)
    expect(o.results![0]!.exitCode).toBe(126)
    expect(o.results![1]!.exitCode).toBe(0)
    expect(o.results![1]!.stdout.trim()).toBe(root)
    expect(o.exitCode).toBe(0)
  })

  it('单条（数组一项）形状与渲染与旧格式逐字一致（无 results 字段、无段头）', () => {
    const o = runMany(['ls docs'])
    expect(o.results).toBeUndefined()
    expect(o.stdout).toBe('a.md\nsub\n')
    expect(renderSerenityBashOutcome(o)).toBe('a.md\nsub\n')
  })

  it('空数组 / 空串命令 ⇒ INVALID_ARGS（exit 2）', () => {
    expect(runMany([]).exitCode).toBe(2)
    expect(runMany([]).stderr).toContain('INVALID_ARGS')
    expect(runMany(['   ']).stderr).toContain('INVALID_ARGS')
  })

  it('全部条目的总字节数超过 8192 ⇒ LIMIT_EXCEEDED（exit 2）', () => {
    const o = runMany([`pwd ${' '.repeat(5000)}`, `pwd ${' '.repeat(4000)}`])
    expect(o.exitCode).toBe(2)
    expect(o.stderr).toContain('LIMIT_EXCEEDED')
  })
})

// ── 4. 路径守卫（与 container_fs / guards 同一套规则） ───────────────────────

describe('serenity-bash 路径守卫', () => {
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

  it('安全模式下 serenity_bash 自身不被 shell 屏蔽表误伤', () => {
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
      tools: ['serenity_bash'],
      writes: ['docs'],
    } as unknown as SerenityBashRunOptions['trajectoryConstraint']
    const inside = run('touch docs/ok.txt', { trajectoryConstraint: tc })
    expect(inside.exitCode).toBe(0)
    const outsideW = run('touch notes.txt', { trajectoryConstraint: tc })
    expect(outsideW.exitCode).toBe(126)
    expect(outsideW.stderr).toMatch(/write outside this trajectory's declared write scope/i)
  })
})

// ── 5. 渲染（与 dsh-tool-bash 的 renderResult 同形） ─────────────────────────

describe('serenity-bash 输出渲染（bash tool 同形）', () => {
  it.each([
    [{ stdout: '', stderr: '', exitCode: 0 }, '(no output)'],
    [{ stdout: 'hi\n', stderr: '', exitCode: 0 }, 'hi\n'],
    [{ stdout: 'out', stderr: 'err', exitCode: 1 }, 'out\n[stderr]\nerr\n[exit code: 1]'],
    [{ stdout: '', stderr: 'oops', exitCode: 127 }, '[stderr]\noops\n[exit code: 127]'],
    [{ stdout: 'out\n', stderr: '', exitCode: 2 }, 'out\n[exit code: 2]'],
  ])('渲染 %j', (outcome, expected) => {
    expect(renderSerenityBashOutcome(outcome as SerenityBashOutcome)).toBe(expected)
  })

  it('超 32 000 字符：截尾保留尾部，全文落盘到 CCC _tmp 且提示给出相对路径', async () => {
    const full = `HEAD-MARK\n${'x'.repeat(SERENITY_BASH_MAX_STREAM_CHARS + 500)}\nTAIL-MARK\n`
    const o = await runSerenityBashAsync(
      ['container_git status'],
      { root, safeModeOn: false, blacklist: [], trajectoryConstraint: null },
      async () => full,
    )
    expect(o.exitCode).toBe(0)
    const m = new RegExp(`\\[output truncated; full output: (${SERENITY_BASH_OUTPUT_DIR}/[^\\]]+-stdout\\.txt)\\]`).exec(o.stdout)
    expect(m, o.stdout.slice(-300)).not.toBeNull()
    const rel = m![1]!
    expect(o.stdout).toContain('TAIL-MARK')
    expect(o.stdout).not.toContain('HEAD-MARK')
    expect(existsSync(join(root, rel))).toBe(true)
    expect(readFileSync(join(root, rel), 'utf-8')).toBe(full)
  })

  it('🟢 内部方法（`praxis`）不截断：超 32 000 字符也原样返回全文（owner 2026-12-16 令）', async () => {
    const full = `HEAD-MARK\n${'x'.repeat(SERENITY_BASH_MAX_STREAM_CHARS + 500)}\nTAIL-MARK\n`
    const o = await runSerenityBashAsync(
      ['praxis eap'],
      { root, safeModeOn: false, blacklist: [], trajectoryConstraint: null },
      async () => full,
    )
    expect(o.exitCode).toBe(0)
    expect(o.stdout).toBe(full)
    expect(o.stdout).not.toContain('output truncated')
    expect(o.stdout).toContain('HEAD-MARK')
  })

  it('落盘失败（_tmp 是文件）⇒ 提示回落 (unavailable)，尾部仍保留', () => {
    writeFileSync(join(root, '_tmp'), 'not a dir')
    const full = `${'a'.repeat(SERENITY_BASH_MAX_STREAM_CHARS)}${'TAIL-END'}`
    const out = capStream(full, root)
    expect(out).toContain('TAIL-END')
    expect(out).toContain('[output truncated; full output: (unavailable)]')
  })

  it('截断不劈代理对', () => {
    const full = `aaaaa\u{1F600}${'b'.repeat(SERENITY_BASH_MAX_STREAM_CHARS - 1)}`
    const out = capStream(full, root)
    const first = out.charCodeAt(0)
    expect(first >= 0xdc00 && first <= 0xdfff).toBe(false)
    expect(out.startsWith('b')).toBe(true)
  })
})

// ── 6. 自描述（单一真相源） ──────────────────────────────────────────────────

describe('serenity-bash 自描述', () => {
  it('description 与 help 都从注册表生成，覆盖每条命令', () => {
    const desc = serenityBashToolDescription()
    const help = serenityBashHelpText()
    for (const name of SERENITY_BASH_COMMAND_NAMES) {
      expect(desc, `description 缺 ${name}`).toContain(name)
      expect(help, `help 缺 ${name}`).toContain(name)
    }
    for (const c of SERENITY_BASH_COMMANDS) expect(help).toContain(c.usage)
  })

  it('核心工具块：标题＋调用约定＋每条命令 usage/summary 一行（从注册表派生）', () => {
    const block = coreToolsPromptBlock()
    expect(block.startsWith('=== Serenity Core Tools ===\n')).toBe(true)
    expect(block).toContain('`commands` as an array of simple command strings')
    expect(block).toContain('No pipes, redirections')
    expect(block).toContain('standalone tools are not registered')
    for (const c of SERENITY_BASH_COMMANDS) {
      expect(block, `核心工具块缺 ${c.name}`).toContain(`- ${c.usage} — ${c.summary}`)
    }
    // owner 截屏痛点：trajectory 的 send-now 语法必须完整到场（变异：usage 退回旧省略式 ⇒ 红）
    expect(block).toContain('send-now --target <S###|dir> --message "<text>"')
  })
})

// ── 7. v1.154.0（Phase 0）：命令级白名单 / 两层 help / 元数据表 ────────────────

describe('serenity-bash 命令级白名单（v1.154.0，owner Q2）', () => {
  const profileWith = (commands: string[] | undefined): SerenityBashRunOptions['trajectoryConstraint'] =>
    ({
      tools: ['serenity_bash'],
      ...(commands === undefined ? {} : { commands }),
    }) as unknown as SerenityBashRunOptions['trajectoryConstraint']

  it('commands 缺省 ⇒ 不收窄（pwd/ls 都放行）', () => {
    const tc = profileWith(undefined)
    expect(run('pwd', { trajectoryConstraint: tc }).exitCode).toBe(0)
    expect(run('ls docs', { trajectoryConstraint: tc }).exitCode).toBe(0)
  })

  it('commands 显式 [] ⇒ 除 help 外全拒（COMMAND_DENIED，退出码 126）', () => {
    const tc = profileWith([])
    const denied = run('ls docs', { trajectoryConstraint: tc })
    expect(denied.exitCode).toBe(126)
    expect(denied.stderr).toContain('COMMAND_DENIED')
    expect(run('touch x.txt', { trajectoryConstraint: tc }).exitCode).toBe(126)
    expect(run('help', { trajectoryConstraint: tc }).exitCode).toBe(0)
    expect(run('help ls', { trajectoryConstraint: tc }).exitCode).toBe(0)
  })

  it('commands 非空 ⇒ 只允许列出的命令', () => {
    const tc = profileWith(['ls', 'info'])
    expect(run('ls docs', { trajectoryConstraint: tc }).exitCode).toBe(0)
    expect(run('info docs/a.md', { trajectoryConstraint: tc }).exitCode).toBe(0)
    const denied = run('pwd', { trajectoryConstraint: tc })
    expect(denied.exitCode).toBe(126)
    expect(denied.stderr).toContain('COMMAND_DENIED')
  })
})

describe('serenity-bash subagent 面（owner 2026-12-16 22:12：subagent 不得碰轨迹）', () => {
  it('subagent 会话的 trajectory 命令整条拒（COMMAND_DENIED，退出码 126）', () => {
    for (const cmd of ['trajectory list', 'trajectory show S142', 'trajectory rebuild', 'trajectory send-now S142 hi']) {
      const o = run(cmd, { subagent: true })
      expect(o.exitCode, `「${cmd}」应被拒`).toBe(126)
      expect(o.stderr).toContain('COMMAND_DENIED')
    }
  })

  it('subagent 的其它命令照常可用（同工具面）', () => {
    expect(run('ls docs', { subagent: true }).exitCode).toBe(0)
    expect(run('help', { subagent: true }).exitCode).toBe(0)
  })

  it('主会话（subagent 缺省 false）不受此禁令影响（反向钉）', () => {
    const o = run('trajectory list', { subagent: false })
    expect(o.exitCode).not.toBe(126)
  })
})

describe('serenity-bash 两层 help（v1.154.0）', () => {
  it('help <command> 给出该命令的用法与读写属性', () => {
    const o = run('help ls')
    expect(o.exitCode).toBe(0)
    expect(o.stdout).toContain('ls [-l] [-a|-A] [-1] [-h] [path]')
    expect(o.stdout).toContain('read-only')
    expect(run('help rm').stdout).toContain('write command')
    expect(serenityBashHelpFor('ls')).toContain('read-only')
    expect(serenityBashHelpFor('nope')).toBeNull()
  })

  it('help 未知命令 ⇒ INVALID_ARGS（退出码 2）', () => {
    const o = run('help nope')
    expect(o.exitCode).toBe(2)
    expect(o.stderr).toMatch(/unknown command/i)
  })

  it('description 只列命令名（用法交给 help <command>）且长度有上界', () => {
    const desc = serenityBashToolDescription()
    // 2026-12-16 实测：v1.152/1.153 = 907 chars（15 条用法平铺）→ v1.154.0 两层 help = 666
    // → v1.155.0（P1＋P2 吸收，24 条命令只列名字，加「ACC 工具单一入口」一句）实测 745；
    // 2026-12-21 收编 5 条命令后实测 827；owner 令「prompt 不省」⇒ 上界 800→1200（不删命令名）。
    expect(desc.length).toBeLessThanOrEqual(1200)
    expect(desc).toContain('help <command>')
    for (const c of SERENITY_BASH_COMMANDS) expect(desc).toContain(c.name)
  })
})

describe('serenity-bash 元数据表（v1.154.0）', () => {
  const SAMPLES: Record<string, string[]> = {
    pwd: [],
    realpath: ['docs'],
    test: ['-e', 'docs'],
    ls: ['docs'],
    tree: ['docs'],
    relpath: ['docs'],
    mkdir: ['x', 'y'],
    rm: ['x', 'y'],
    mv: ['a', 'b'],
    cp: ['a', 'b'],
    touch: ['t'],
    reveal: ['docs'],
    info: ['docs'],
    find: ['docs', '-name', '*.md'],
    help: ['ls'],
    dashboard: ['time'],
    praxis: ['eap'],
    ontology: ['check', 'x.ttl'],
    container_git: ['status'],
    msm: ['--help'],
    localstore: ['list'],
    skill: ['status'],
    trajectory: ['list'],
    admin: ['config', 'view'],
    diagram: ['<diagram/>'],
    browser: ['list'],
    read: ['docs/a.md'],
    grep: ['foo', 'docs'],
    read_image: ['docs/a.png'],
    web_fetch: ['https://example.com'],
    glob: ['*.md'],
    web_search: ['foo'],
    'im-bridge': ['weixin', 'send'],
    'email-bridge': ['status'],
    sidecar: ['status'],
    relay: ['status'],
    sleep: ['5'],
  }

  function operandCountFromSpec(spec: (typeof SERENITY_BASH_COMMANDS)[number], args: string[]): number {
    let n = 0
    for (const p of spec.pathArgs) {
      if (p.kind === 'flag') {
        if (args.includes(p.flag)) n += 1
        continue
      }
      if (p.index === 'all') {
        n += args.filter((a) => !a.startsWith('-')).length
        continue
      }
      if (args.length > p.index) n += 1
    }
    return n
  }

  it('每条命令：translator 产出的路径操作数与元数据 pathArgs 声明一致', () => {
    for (const spec of SERENITY_BASH_COMMANDS) {
      const args = SAMPLES[spec.name]
      expect(args, `SAMPLES 缺 ${spec.name}`).toBeDefined()
      const r = tr({ name: spec.name, args: args! })
      expect(r.ok, `${spec.name} 应可翻译`).toBe(true)
      if (!r.ok) continue
      expect(pathOperandsOf(r.ir).length, `pathArgs 与 translator 不一致: ${spec.name}`)
        .toBe(operandCountFromSpec(spec, args!))
    }
  })

  it('写类集合由 write 元数据派生（守卫不另持一份名单）', () => {
    expect([...SERENITY_BASH_WRITE_COMMAND_NAMES].sort()).toEqual(
      SERENITY_BASH_COMMANDS.filter((c) => c.write).map((c) => c.name).sort(),
    )
    expect(isSerenityBashWriteCommand('touch')).toBe(true)
    expect(isSerenityBashWriteCommand('mkdir')).toBe(true)
    expect(isSerenityBashWriteCommand('ls')).toBe(false)
    expect(isSerenityBashWriteCommand('help')).toBe(false)
  })
})
