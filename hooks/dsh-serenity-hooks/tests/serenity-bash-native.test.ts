/**
 * serenity-bash-native.test.ts — serenity_bash 原生命令的规划器、写守卫、命令白名单与执行接线（v1.158.0）。
 * （前身 = serenity-bash-delegate.test.ts；v1.158.0 起那条「委派给别的工具」的路已不存在——
 * 规划器产出的是原生命令名与参数，执行由 `native.ts` 直接调各能力的 `run`。）
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import { makeTempCcc, type TempDir } from './helpers/temp-dir.js'
import { planSerenityCommand, type SerenityCommandPlan } from '../src/tools/serenity-bash/plan.js'
import {
  runSerenityBash,
  runSerenityBashAsync,
  renderSerenityBashOutcome,
  SERENITY_BASH_MAX_STREAM_CHARS,
  type SerenityBashOutcome,
  type SerenityBashRunOptions,
} from '../src/tools/serenity-bash/service.js'
import { createSerenityBashTool } from '../src/tools/serenity-bash/index.js'

let tc: TempDir
let root: string

beforeEach(() => {
  tc = makeTempCcc('hooks-serenity-bash-native-', 'home-serenity\n')
  root = tc.path
  tc.write('docs/a.md', 'hello')
})

afterEach(() => {
  tc.cleanup()
})

function runAsync(
  script: string,
  overrides: Partial<SerenityBashRunOptions> = {},
  runCommand: (plan: SerenityCommandPlan) => Promise<string> = async () => 'ok',
): Promise<SerenityBashOutcome> {
  return runSerenityBashAsync(
    [script],
    { root, safeModeOn: false, blacklist: [], trajectoryConstraint: null, ...overrides },
    runCommand,
  )
}

function plan(script: string): { ok: true; plan: SerenityCommandPlan } | { ok: false; message: string } {
  const m = /^(\S+)\s*(.*)$/.exec(script)
  const command = m![1]!
  const rest = m![2]!.trim() === '' ? [] : m![2]!.trim().split(/\s+/)
  return planSerenityCommand(command, rest)
}

// ── 1. 规划器：shell 字面量 → 原生命令的参数对象 ──────────────────────────────

describe('planSerenityCommand：9 个命令的映射', () => {
  it('dashboard / praxis（缺省动作与未知枚举）', () => {
    expect(plan('dashboard')).toEqual({ ok: true, plan: { command: 'dashboard', args: { action: 'health' }, guardPaths: [], subcommand: 'health' } })
    expect(plan('dashboard diag')).toEqual({ ok: true, plan: { command: 'dashboard', args: { action: 'diag' }, guardPaths: [], subcommand: 'diag' } })
    expect(plan('dashboard nope')).toEqual({ ok: false, message: expect.stringContaining('unknown action') })
    expect(plan('praxis')).toEqual({ ok: true, plan: { command: 'praxis', args: {}, guardPaths: [], subcommand: '(index)' } })
    expect(plan('praxis cce')).toEqual({ ok: true, plan: { command: 'praxis', args: { section: 'cce' }, guardPaths: [], subcommand: 'cce' } })
    expect(plan('praxis nope')).toEqual({ ok: false, message: expect.stringContaining('unknown section') })
  })

  it('ontology：只读 vs init（init 走写守卫，guardPaths=[file]）', () => {
    expect(plan('ontology check a.ttl --level strict --format json')).toEqual({
      ok: true,
      plan: {
        command: 'ontology',
        args: { command: 'check', path: 'a.ttl', level: 'strict', format: 'json' },
        guardPaths: [],
        subcommand: 'check',
      },
    })
    expect(plan('ontology init b.ttl')).toEqual({
      ok: true,
      plan: {
        command: 'ontology',
        args: { command: 'init', path: 'b.ttl' },
        writeAction: 'ontology init',
        guardPaths: ['b.ttl'],
        subcommand: 'init',
      },
    })
    expect(plan('ontology check')).toEqual({ ok: false, message: expect.stringContaining('missing <file>') })
    expect(plan('ontology nope a.ttl')).toEqual({ ok: false, message: expect.stringContaining('unknown subcommand') })
  })

  it('container_git：读动作无写守卫；commit/push/pull 带 writeAction；commit paths 进 guardPaths', () => {
    expect(plan('container_git status')).toEqual({ ok: true, plan: { command: 'container_git', args: { action: 'status' }, guardPaths: [], subcommand: 'status' } })
    expect(plan('container_git status --short')).toEqual({ ok: true, plan: { command: 'container_git', args: { action: 'status', short: true }, guardPaths: [], subcommand: 'status' } })
    expect(plan('container_git log 5')).toEqual({ ok: true, plan: { command: 'container_git', args: { action: 'log', count: 5 }, guardPaths: [], subcommand: 'log' } })
    expect(plan('container_git diff docs/a.md --staged --ref HEAD~1')).toEqual({
      ok: true,
      plan: {
        command: 'container_git',
        args: { action: 'diff', path: 'docs/a.md', staged: true, ref: 'HEAD~1' },
        guardPaths: [],
        subcommand: 'diff',
      },
    })
    expect(plan('container_git commit -m msg docs/a.md --no-push')).toEqual({
      ok: true,
      plan: {
        command: 'container_git',
        args: { action: 'commit', message: 'msg', noPush: true, paths: ['docs/a.md'] },
        writeAction: 'container_git commit',
        guardPaths: ['docs/a.md'],
        subcommand: 'commit',
      },
    })
    expect(plan('container_git push')).toEqual({
      ok: true,
      plan: { command: 'container_git', args: { action: 'push' }, writeAction: 'container_git push', guardPaths: [], subcommand: 'push' },
    })
    expect(plan('container_git commit docs/a.md')).toEqual({ ok: false, message: expect.stringContaining('-m <message> is required') })
    expect(plan('container_git nope')).toEqual({ ok: false, message: expect.stringContaining('unknown subcommand') })
  })

  it('git（通用只读原生 git）：-C 进 guardPaths；只允许只读子命令；写操作指向 container_git', () => {
    expect(plan("git -C sub log --oneline -5 origin/main")).toEqual({
      ok: true,
      plan: {
        command: 'git',
        args: { argv: ['-C', 'sub', 'log', '--oneline', '-5', 'origin/main'] },
        guardPaths: ['sub'],
        subcommand: 'log',
      },
    })
    expect(plan('git branch -a --list *27109*')).toEqual({
      ok: true,
      plan: {
        command: 'git',
        args: { argv: ['branch', '-a', '--list', '*27109*'] },
        guardPaths: [],
        subcommand: 'branch',
      },
    })
    expect(plan('git commit -m x')).toEqual({ ok: false, message: expect.stringContaining('container_git') })
    expect(plan('git')).toEqual({ ok: false, message: expect.stringContaining('usage: git') })
  })

  it('msm：无参=目录 / --help=inspect / 其余 name + args[]', () => {
    expect(plan('msm')).toEqual({ ok: true, plan: { command: 'msm', args: {}, guardPaths: [], subcommand: '(index)' } })
    expect(plan('msm --help')).toEqual({ ok: true, plan: { command: 'msm', args: { inspect: true }, guardPaths: [], subcommand: '(help)' } })
    expect(plan('msm fiscal-db list x')).toEqual({
      ok: true,
      plan: { command: 'msm', args: { name: 'fiscal-db', args: ['list', 'x'] }, guardPaths: [], subcommand: 'fiscal-db' },
    })
  })

  it('localstore / skill / trajectory', () => {
    expect(plan('localstore get KEY')).toEqual({
      ok: true,
      plan: { command: 'localstore', args: { action: 'get', name: 'KEY' }, guardPaths: [], subcommand: 'get' },
    })
    expect(plan('localstore set KEY VAL --scope config')).toEqual({
      ok: true,
      plan: {
        command: 'localstore',
        args: { action: 'set', name: 'KEY', value: 'VAL', scope: 'config' },
        writeAction: 'localstore set',
        guardPaths: [],
        subcommand: 'set',
      },
    })
    expect(plan('localstore get KEY --scope nope')).toEqual({ ok: false, message: expect.stringContaining('--scope must be credential|config') })
    expect(plan('skill check my-skill')).toEqual({
      ok: true,
      plan: { command: 'skill', args: { action: 'check', name: 'my-skill' }, guardPaths: [], subcommand: 'check' },
    })
    expect(plan('skill create my-skill')).toEqual({
      ok: true,
      plan: {
        command: 'skill',
        args: { action: 'create', name: 'my-skill' },
        writeAction: 'skill create',
        guardPaths: ['.opencode/skills/my-skill'],
        subcommand: 'create',
      },
    })
    expect(plan('skill check')).toEqual({ ok: false, message: expect.stringContaining('<name> is required') })
    expect(plan('trajectory show S142')).toEqual({
      ok: true,
      plan: { command: 'trajectory', args: { action: 'show', name: 'S142' }, guardPaths: [], subcommand: 'show' },
    })
    expect(plan('trajectory send-now S142 hello world')).toEqual({
      ok: true,
      plan: {
        command: 'trajectory',
        args: { action: 'send-now', target: 'S142', message: 'hello world' },
        writeAction: 'trajectory send-now',
        guardPaths: [],
        subcommand: 'send-now',
      },
    })
    expect(plan('trajectory use --dry-run S142')).toEqual({
      ok: true,
      plan: {
        command: 'trajectory',
        args: { action: 'use', dryRun: true, name: 'S142' },
        writeAction: 'trajectory use',
        guardPaths: [],
        subcommand: 'use',
      },
    })
    expect(plan('trajectory nope')).toEqual({ ok: false, message: expect.stringContaining('unknown subcommand') })
  })

  it('admin：config 域（缺省 view / docs <chapter> / 未知动作拒）', () => {
    expect(plan('admin config')).toEqual({
      ok: true,
      plan: { command: 'admin', args: { domain: 'config', action: 'view' }, guardPaths: [], subcommand: 'config view' },
    })
    expect(plan('admin config docs config')).toEqual({
      ok: true,
      plan: {
        command: 'admin',
        args: { domain: 'config', action: 'docs', chapter: 'config' },
        guardPaths: [],
        subcommand: 'config docs',
      },
    })
    expect(plan('admin config validate')).toEqual({
      ok: true,
      plan: { command: 'admin', args: { domain: 'config', action: 'validate' }, guardPaths: [], subcommand: 'config validate' },
    })
    expect(plan('admin config nope')).toEqual({ ok: false, message: expect.stringContaining('unknown action') })
    expect(plan('admin config view --name x')).toEqual({ ok: false, message: expect.stringContaining('not supported here') })
    expect(plan('admin nope config')).toEqual({ ok: false, message: expect.stringContaining('unknown domain') })
  })

  it('diagram：引号源码 + --width 正整数 + --name；缺源码/坏宽度拒', () => {
    expect(planSerenityCommand('diagram', ['<diagram/>', '--width', '800'])).toEqual({
      ok: true,
      plan: { command: 'diagram', args: { source: '<diagram/>', width: 800 }, guardPaths: [], subcommand: '(draw)' },
    })
    expect(planSerenityCommand('diagram', ['<diagram/>', '--name', '三层'])).toEqual({
      ok: true,
      plan: { command: 'diagram', args: { source: '<diagram/>', name: '三层' }, guardPaths: [], subcommand: '(draw)' },
    })
    expect(planSerenityCommand('diagram', [])).toEqual({
      ok: false,
      message: expect.stringContaining('missing <source>'),
    })
    expect(planSerenityCommand('diagram', ['<diagram/>', '--width', '0'])).toEqual({
      ok: false,
      message: expect.stringContaining('--width must be a positive integer'),
    })
    expect(planSerenityCommand('diagram', ['<diagram/>', '--width', 'abc'])).toEqual({
      ok: false,
      message: expect.stringContaining('--width must be a positive integer'),
    })
  })

  it('admin：msm 域（只读 vs register/deregister 写动作 ＋ register 的 path 进 guardPaths）', () => {
    expect(plan('admin msm check')).toEqual({
      ok: true,
      plan: { command: 'admin', args: { domain: 'msm', action: 'check' }, guardPaths: [], subcommand: 'msm check' },
    })
    expect(plan('admin msm register demo --path .opencode/skills/a/scripts/x.ts --category mech --description one')).toEqual({
      ok: true,
      plan: {
        command: 'admin',
        args: {
          domain: 'msm',
          action: 'register',
          name: 'demo',
          path: '.opencode/skills/a/scripts/x.ts',
          category: 'mech',
          description: 'one',
        },
        writeAction: 'admin msm register',
        guardPaths: ['.opencode/skills/a/scripts/x.ts'],
        subcommand: 'msm register',
      },
    })
    expect(plan('admin msm deregister demo')).toEqual({
      ok: true,
      plan: {
        command: 'admin',
        args: { domain: 'msm', action: 'deregister', name: 'demo' },
        writeAction: 'admin msm deregister',
        guardPaths: [],
        subcommand: 'msm deregister',
      },
    })
    expect(plan('admin msm register demo --path x.ts --category mech')).toEqual({
      ok: false,
      message: expect.stringContaining('required'),
    })
    expect(plan('admin msm deregister')).toEqual({ ok: false, message: expect.stringContaining('<name> is required') })
    expect(plan('admin msm register demo --pth x.ts')).toEqual({
      ok: false,
      message: expect.stringContaining('unsupported option'),
    })
  })
})

// ── 2. 执行入口：原生命令 / 错误 / 守卫 / 白名单 ──────────────────────────────

describe('runSerenityBashAsync', () => {
  it('sync 入口遇原生命令 ⇒ exit 1 并明说需要异步入口（防误走同步面）', () => {
    const o = runSerenityBash(['dashboard time'], { root, safeModeOn: false, blacklist: [], trajectoryConstraint: null })
    expect(o.exitCode).toBe(1)
    expect(o.stderr).toContain('needs the async tool entry')
  })

  it('规划失败 ⇒ INVALID_ARGS、exit 2，执行器未被调用', async () => {
    let called = false
    const o = await runAsync('dashboard nope', {}, async () => { called = true; return 'x' })
    expect(o.exitCode).toBe(2)
    expect(o.stderr).toContain('INVALID_ARGS')
    expect(called).toBe(false)
  })

  it('多命令（数组）串行执行：fs 与原生命令混合，逐条输出保留、段头 `$ <命令>`', async () => {
    const seen: string[] = []
    const o = await runSerenityBashAsync(
      ['ls docs', 'dashboard time', 'praxis eap'],
      { root, safeModeOn: false, blacklist: [], trajectoryConstraint: null },
      async (p) => { seen.push(p.command); return `${p.command}-out` },
    )
    expect(seen).toEqual(['dashboard', 'praxis'])
    expect(o.results).toHaveLength(3)
    expect(o.results![0]!.stdout).toBe('a.md\n')
    expect(o.results![1]!.stdout).toBe('dashboard-out\n')
    expect(o.results![2]!.stdout).toBe('praxis-out\n')
    const text = renderSerenityBashOutcome(o)
    expect(text).toContain('$ ls docs\na.md\n')
    expect(text).toContain('$ dashboard time\ndashboard-out\n')
    expect(text).toContain('$ praxis eap\npraxis-out\n')
  })

  it('多命令里逐条截断：非 uncapped 超 32k 截断落盘、uncapped（praxis）不截断', async () => {
    const big = 'h'.repeat(SERENITY_BASH_MAX_STREAM_CHARS + 100)
    const o = await runSerenityBashAsync(
      ['dashboard time', 'praxis eap'],
      { root, safeModeOn: false, blacklist: [], trajectoryConstraint: null },
      async () => big,
    )
    const capped = o.results![0]!.stdout
    expect(capped).toContain('[output truncated')
    expect(capped.length).toBeLessThan(SERENITY_BASH_MAX_STREAM_CHARS + 200)
    const uncapped = o.results![1]!.stdout
    expect(uncapped).not.toContain('[output truncated')
    expect(uncapped.length).toBe(SERENITY_BASH_MAX_STREAM_CHARS + 101)
  })

  it('多命令图片收集：images[] 最多 8 张，超出计入 imagesOmitted', async () => {
    const img = (i: number) => ({ attachmentId: `att-${i}`, mediaType: 'image/png', bytes: 1, width: 1, height: 1, name: `${i}.png` })
    let n = 0
    const o = await runSerenityBashAsync(
      Array.from({ length: 9 }, () => "diagram '<diagram/>'"),
      { root, safeModeOn: false, blacklist: [], trajectoryConstraint: null },
      async () => ({ text: '图', image: img(n++) }),
    )
    expect(o.results).toHaveLength(9)
    expect(o.images).toHaveLength(8)
    expect(o.imagesOmitted).toBe(1)
    expect(renderSerenityBashOutcome(o)).toContain('[1 more image(s) omitted]')
  })

  it('成功 ⇒ 执行器收到的 plan 就是规划结果，文本末尾补换行', async () => {
    let seen: SerenityCommandPlan | undefined
    const o = await runAsync('dashboard time', {}, async (p) => { seen = p; return '{"now_iso":"x"}' })
    expect(o.exitCode).toBe(0)
    expect(o.stderr).toBe('')
    expect(o.stdout).toBe('{"now_iso":"x"}\n')
    expect(seen).toEqual({ command: 'dashboard', args: { action: 'time' }, guardPaths: [], subcommand: 'time' })
  })

  it('执行器抛错 ⇒ COMMAND_FAILED、exit 1（基础设施外的失败走退出码不是异常）', async () => {
    const o = await runAsync('dashboard time', {}, async () => { throw new Error('boom') })
    expect(o.exitCode).toBe(1)
    expect(o.stderr).toContain('COMMAND_FAILED: boom')
  })

  it('命令级白名单对原生命令同样生效（commands 不含 dashboard ⇒ COMMAND_DENIED 126）', async () => {
    const tcProfile = { tools: ['serenity_bash'], commands: ['ls'] } as unknown as SerenityBashRunOptions['trajectoryConstraint']
    const o = await runAsync('dashboard time', { trajectoryConstraint: tcProfile })
    expect(o.exitCode).toBe(126)
    expect(o.stderr).toContain('COMMAND_DENIED')
  })

  it('写动作逐路径守卫：container_git commit 的 paths 过轨迹写白名单（越界拒、在内放行）；只读命令无路径不触发', async () => {
    const tcProfile = { tools: ['serenity_bash'], writes: ['docs'] } as unknown as SerenityBashRunOptions['trajectoryConstraint']
    let called = 0
    const denied = await runAsync('container_git commit -m msg notes.txt', { trajectoryConstraint: tcProfile }, async () => { called += 1; return 'ok' })
    expect(denied.exitCode).toBe(126)
    expect(denied.stderr).toMatch(/write outside this trajectory's declared write scope/i)
    const ok = await runAsync('container_git commit -m msg docs/a.md', { trajectoryConstraint: tcProfile }, async () => { called += 1; return 'ok' })
    expect(ok.exitCode).toBe(0)
    expect(called).toBe(1)
    // 只读原生命令（dashboard time）没有 guardPaths ⇒ writes 为 [] 也不拒
    const empty = { tools: ['serenity_bash'], writes: [] } as unknown as SerenityBashRunOptions['trajectoryConstraint']
    expect((await runAsync('dashboard time', { trajectoryConstraint: empty })).exitCode).toBe(0)
  })

  it('写动作逐路径守卫：黑名单同样拦原生命令的写路径', async () => {
    const o = await runAsync('container_git commit -m msg locked/a.md', { blacklist: [{ pattern: 'locked/' }] })
    expect(o.exitCode).toBe(126)
    expect(o.stderr).toMatch(/blacklist blocked/i)
  })

  it('写动作逐路径守卫：admin msm register 的 --path 过黑名单（越界拒）', async () => {
    const o = await runAsync(
      'admin msm register demo --path locked/x.ts --category mech --description one',
      { blacklist: [{ pattern: 'locked/' }] },
    )
    expect(o.exitCode).toBe(126)
    expect(o.stderr).toMatch(/blacklist blocked/i)
  })
})

// ── 3. 工具面：原生命令真的执行（native.ts 直接调能力的 run，不经任何工具对象） ──

describe('createSerenityBashTool：原生命令真执行', () => {
  function execIn(cwd: string): unknown {
    return { agent: { session: { header: { cwd } } } }
  }

  it('`dashboard time` ⇒ 真实 dashboard 能力执行，stdout 是它的 JSON 文本', async () => {
    const tool = createSerenityBashTool({} as never) as unknown as {
      execute: (args: unknown, exec: unknown) => Promise<SerenityBashOutcome>
    }
    const res = await tool.execute({ commands: ['dashboard time'] }, execIn(root))
    expect(res.exitCode).toBe(0)
    expect(res.stdout).toContain('"now_iso"')
  })

  it('`container_git status` ⇒ 真实 git 能力在真仓库上执行', async () => {
    execFileSync('git', ['init', '-q'], { cwd: root })
    const tool = createSerenityBashTool({} as never) as unknown as {
      execute: (args: unknown, exec: unknown) => Promise<SerenityBashOutcome>
    }
    const res = await tool.execute({ commands: ['container_git status'] }, execIn(root))
    expect(res.exitCode).toBe(0)
    expect(res.stdout).toMatch(/"clean":/)
    expect(res.stdout).toContain('docs/')
    const short = await tool.execute({ commands: ['container_git status --short'] }, execIn(root))
    expect(short.exitCode).toBe(0)
    expect(short.stdout).toContain('?? docs/')
    expect(short.stdout).not.toContain('"clean"')
  })

  it('规划错误经工具面回到 outcome（不是抛异常）', async () => {
    const tool = createSerenityBashTool({} as never) as unknown as {
      execute: (args: unknown, exec: unknown) => Promise<SerenityBashOutcome>
    }
    const res = await tool.execute({ commands: ['localstore get KEY --scope nope'] }, execIn(root))
    expect(res.exitCode).toBe(2)
    expect(res.stderr).toContain('INVALID_ARGS')
  })

  it('`admin config docs` ⇒ 真实 admin 能力执行，stdout 是手册目录 JSON', async () => {
    const tool = createSerenityBashTool({} as never) as unknown as {
      execute: (args: unknown, exec: unknown) => Promise<SerenityBashOutcome>
    }
    const res = await tool.execute({ commands: ['admin config docs'] }, execIn(root))
    expect(res.exitCode).toBe(0)
    expect(res.stdout).toContain('"chapters"')
  })
})

// ── 4. browser（2026-12-17：browser_slot 并入 serenity_bash 的原生命令） ──────

describe('planSerenityCommand：browser', () => {
  it('缺省动作/槽位层：list、acquire（--slot、--wait 布尔）', () => {
    expect(plan('browser list')).toEqual({
      ok: true,
      plan: { command: 'browser', args: { action: 'list' }, guardPaths: [], subcommand: 'list' },
    })
    expect(plan('browser acquire --slot b2 --wait')).toEqual({
      ok: true,
      plan: { command: 'browser', args: { action: 'acquire', slot: 'b2', wait: true }, guardPaths: [], subcommand: 'acquire' },
    })
  })

  it('--hold-for 映射到 holdFor（数字），--reason 字符串', () => {
    expect(plan('browser hold --slot b1 --hold-for 60 --reason top-up')).toEqual({
      ok: true,
      plan: { command: 'browser', args: { action: 'hold', slot: 'b1', holdFor: 60, reason: 'top-up' }, guardPaths: [], subcommand: 'hold' },
    })
  })

  it('坐标与文案旗标都是字符串；可重复旗标累加成数组', () => {
    expect(plan('browser click --slot b1 --xy 10,20 --text Sign')).toEqual({
      ok: true,
      plan: { command: 'browser', args: { action: 'click', slot: 'b1', xy: '10,20', text: 'Sign' }, guardPaths: [], subcommand: 'click' },
    })
    expect(plan('browser ext --slot b1 --name foo --earg a=1 --earg b=2')).toEqual({
      ok: true,
      plan: { command: 'browser', args: { action: 'ext', slot: 'b1', name: 'foo', earg: ['a=1', 'b=2'] }, guardPaths: [], subcommand: 'ext' },
    })
    expect(plan('browser upload --slot b1 --ref e12 --file a.png --file b.png')).toEqual({
      ok: true,
      plan: { command: 'browser', args: { action: 'upload', slot: 'b1', ref: 'e12', file: ['a.png', 'b.png'] }, guardPaths: [], subcommand: 'upload' },
    })
    expect(plan('browser ax --slot b1 --visual')).toEqual({
      ok: true,
      plan: { command: 'browser', args: { action: 'ax', slot: 'b1', visual: true }, guardPaths: [], subcommand: 'ax' },
    })
  })

  it('拒绝：缺 action / 未知 action / 未知选项 / 多余位置参数 / 数字旗标非数', () => {
    expect(plan('browser')).toEqual({ ok: false, message: expect.stringContaining('missing <action>') })
    expect(plan('browser nope')).toEqual({ ok: false, message: expect.stringContaining('unknown action') })
    expect(plan('browser list --pth x')).toEqual({ ok: false, message: expect.stringContaining('unsupported option') })
    expect(plan('browser list extra')).toEqual({ ok: false, message: expect.stringContaining('unexpected extra argument') })
    expect(plan('browser press --slot b1 --times abc')).toEqual({ ok: false, message: expect.stringContaining('must be a number') })
  })
})

describe('browser：轨迹 commands 白名单细粒度（`browser <action>`）', () => {
  const profile = (commands: string[]) =>
    ({ tools: ['serenity_bash'], commands }) as unknown as SerenityBashRunOptions['trajectoryConstraint']

  it('条目 `browser shot` ⇒ 只放行 shot，其它动作 COMMAND_DENIED 126', async () => {
    const tcProfile = profile(['browser shot'])
    const ok = await runAsync('browser shot --slot b1', { trajectoryConstraint: tcProfile }, async () => 'shot ok')
    expect(ok.exitCode).toBe(0)
    const denied = await runAsync('browser list', { trajectoryConstraint: tcProfile })
    expect(denied.exitCode).toBe(126)
    expect(denied.stderr).toContain('COMMAND_DENIED')
  })

  it('条目 `browser` ⇒ 整条命令放行（全动作）', async () => {
    const tcProfile = profile(['browser'])
    expect((await runAsync('browser list', { trajectoryConstraint: tcProfile })).exitCode).toBe(0)
    expect((await runAsync('browser doctor', { trajectoryConstraint: tcProfile })).exitCode).toBe(0)
  })

  it('同一机制对其它原生命令同样生效（`container_git status` 条目 ⇒ container_git log 被拒）', async () => {
    const tcProfile = profile(['container_git status'])
    expect((await runAsync('container_git status --short', { trajectoryConstraint: tcProfile })).exitCode).toBe(0)
    const denied = await runAsync('container_git log', { trajectoryConstraint: tcProfile })
    expect(denied.exitCode).toBe(126)
    expect(denied.stderr).toContain('COMMAND_DENIED')
  })

  it('help 恒可用（不在白名单里也放行）', async () => {
    const o = await runAsync('help browser', { trajectoryConstraint: profile(['browser shot']) })
    expect(o.exitCode).toBe(0)
    expect(o.stdout).toContain('Browser slot manager')
  })
})

describe('2026-12-21 收编命令：规划器 + 只读路径守卫 + im-bridge 访问门', () => {
  it('规划器：read / grep / read_image / web_fetch / glob / web_search / im-bridge（含 file 进 guardPaths）', () => {
    expect(plan('read docs/a.md --offset 2 --limit 10')).toEqual({
      ok: true,
      plan: { command: 'read', args: { path: 'docs/a.md', offset: 2, limit: 10 }, guardPaths: ['docs/a.md'], subcommand: '(read)' },
    })
    expect(plan('grep foo docs --include *.md --ignore-case --max 5 --all')).toEqual({
      ok: true,
      plan: {
        command: 'grep',
        args: { pattern: 'foo', path: 'docs', include: '*.md', max: 5, ignoreCase: true, all: true },
        guardPaths: ['docs'],
        subcommand: '(grep)',
      },
    })
    expect(plan('read_image docs/a.png')).toEqual({
      ok: true,
      plan: { command: 'read_image', args: { path: 'docs/a.png' }, guardPaths: ['docs/a.png'], subcommand: '(read_image)' },
    })
    expect(plan('web_fetch https://example.com --max-time 5')).toEqual({
      ok: true,
      plan: { command: 'web_fetch', args: { url: 'https://example.com', maxTime: 5 }, guardPaths: [], subcommand: '(web_fetch)' },
    })
    expect(plan('glob **/*.ts docs')).toEqual({
      ok: true,
      plan: { command: 'glob', args: { pattern: '**/*.ts', path: 'docs' }, guardPaths: ['docs'], subcommand: '(glob)' },
    })
    expect(plan('glob')).toEqual({ ok: false, message: expect.stringContaining('usage: glob') })
    expect(plan('web_search deepseek')).toEqual({
      ok: true,
      plan: { command: 'web_search', args: { query: 'deepseek' }, guardPaths: [], subcommand: '(web_search)' },
    })
    expect(plan('web_search a b')).toEqual({ ok: false, message: expect.stringContaining('usage: web_search') })
    expect(plan('im-bridge weixin send --user u1 --text hi --account a1')).toEqual({
      ok: true,
      plan: { command: 'im-bridge', args: { channel: 'weixin', action: 'send', user: 'u1', text: 'hi', account: 'a1' }, guardPaths: [], subcommand: 'send' },
    })
    expect(plan('im-bridge weixin send-file --file docs/a.md --user u1')).toEqual({
      ok: true,
      plan: { command: 'im-bridge', args: { channel: 'weixin', action: 'send-file', file: 'docs/a.md', user: 'u1' }, guardPaths: ['docs/a.md'], subcommand: 'send-file' },
    })
    expect(plan('im-bridge weixin nope')).toEqual({ ok: false, message: expect.stringContaining('unknown action') })
    expect(plan('read')).toEqual({ ok: false, message: expect.stringContaining('usage: read') })
  })

  it('只读原生命令的路径守卫：越界 / 凭据硬名单 都拒（126），根内文件放行', async () => {
    const esc = await runAsync('read ../outside.md')
    expect(esc.exitCode).toBe(126)
    expect(esc.stderr).toContain('PATH_DENIED')
    const cred = await runAsync('read localstore.json')
    expect(cred.exitCode).toBe(126)
    expect(cred.stderr).toContain('access blocked')
    const globEsc = await runAsync("glob '*.md' ../outside")
    expect(globEsc.exitCode).toBe(126)
    expect(globEsc.stderr).toContain('PATH_DENIED')
    let seen = ''
    const ok = await runAsync('read docs/a.md', {}, async (p) => { seen = p.command; return 'content' })
    expect(ok.exitCode).toBe(0)
    expect(seen).toBe('read')
  })

  it('im-bridge：非 IM 接线轨迹 ⇒ COMMAND_DENIED 126；未知动作仍先报 INVALID_ARGS 2', async () => {
    const denied = await runAsync('im-bridge weixin send --user u1 --text hi', { sessionId: 'sess-not-wired' })
    expect(denied.exitCode).toBe(126)
    expect(denied.stderr).toContain('COMMAND_DENIED')
    const bad = await runAsync('im-bridge weixin nope')
    expect(bad.exitCode).toBe(2)
    expect(bad.stderr).toContain('INVALID_ARGS')
  })

  it('多命令逐条预检（async 入口）：原生命令预检失败只让它自己失败，后面的条照常执行', async () => {
    const o = await runSerenityBashAsync(
      ['im-bridge weixin status', 'ls docs', 'grep nope docs'],
      { root, safeModeOn: false, blacklist: [], trajectoryConstraint: null, sessionId: 'sess-not-wired' },
      async (p) => `ran ${p.command}`,
    )
    expect(o.results).toHaveLength(3)
    expect(o.results![0]!.exitCode).toBe(126)
    expect(o.results![0]!.stderr).toContain('COMMAND_DENIED')
    expect(o.results![1]!.exitCode).toBe(0)
    expect(o.results![1]!.stdout).toContain('a.md')
    expect(o.results![2]!.exitCode).toBe(0)
    expect(o.results![2]!.stdout).toContain('ran grep')
  })

  it('web_search：带空格的 query 引号后作为一个参数送达能力', async () => {
    let seenArgs: Record<string, unknown> | null = null
    const o = await runAsync("web_search 'deepseek harness'", {}, async (p) => {
      seenArgs = p.args
      return 'found'
    })
    expect(o.exitCode).toBe(0)
    expect(seenArgs).toEqual({ query: 'deepseek harness' })
  })
})
