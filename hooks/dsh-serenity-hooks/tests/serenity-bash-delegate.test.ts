/**
 * serenity-bash-delegate.test.ts — v1.155.0 P1 吸收：delegate 命令的规划器、写守卫、命令白名单与执行接线。
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { makeTempCcc, type TempDir } from './helpers/temp-dir.js'
import { planDelegate, type DelegatePlan } from '../src/tools/serenity-bash/delegate.js'
import {
  runSerenityBash,
  runSerenityBashWithDelegates,
  type SerenityBashOutcome,
  type SerenityBashRunOptions,
} from '../src/tools/serenity-bash/service.js'
import { createSerenityBashTool } from '../src/tools/serenity-bash/index.js'

let tc: TempDir
let root: string

beforeEach(() => {
  tc = makeTempCcc('hooks-serenity-bash-delegate-', 'home-serenity\n')
  root = tc.path
  tc.write('docs/a.md', 'hello')
})

afterEach(() => {
  tc.cleanup()
})

function runAsync(
  script: string,
  overrides: Partial<SerenityBashRunOptions> = {},
  delegate: (plan: DelegatePlan) => Promise<string> = async () => 'ok',
): Promise<SerenityBashOutcome> {
  return runSerenityBashWithDelegates(
    script,
    { root, safeModeOn: false, blacklist: [], trajectoryConstraint: null, ...overrides },
    delegate,
  )
}

function plan(script: string): { ok: true; plan: DelegatePlan } | { ok: false; message: string } {
  const m = /^(\S+)\s*(.*)$/.exec(script)
  const command = m![1]!
  const rest = m![2]!.trim() === '' ? [] : m![2]!.trim().split(/\s+/)
  return planDelegate(command, rest)
}

// ── 1. 规划器：shell 字面量 → 目标工具参数 ────────────────────────────────────

describe('planDelegate：9 个命令的映射', () => {
  it('dashboard / praxis（缺省动作与未知枚举）', () => {
    expect(plan('dashboard')).toEqual({ ok: true, plan: { tool: 'dashboard', args: { action: 'health' }, guardPaths: [], subcommand: 'health' } })
    expect(plan('dashboard diag')).toEqual({ ok: true, plan: { tool: 'dashboard', args: { action: 'diag' }, guardPaths: [], subcommand: 'diag' } })
    expect(plan('dashboard nope')).toEqual({ ok: false, message: expect.stringContaining('unknown action') })
    expect(plan('praxis')).toEqual({ ok: true, plan: { tool: 'praxis', args: {}, guardPaths: [], subcommand: '(index)' } })
    expect(plan('praxis cce')).toEqual({ ok: true, plan: { tool: 'praxis', args: { section: 'cce' }, guardPaths: [], subcommand: 'cce' } })
    expect(plan('praxis nope')).toEqual({ ok: false, message: expect.stringContaining('unknown section') })
  })

  it('ontology：只读 vs init（init 走写守卫，guardPaths=[file]）', () => {
    expect(plan('ontology check a.ttl --level strict --format json')).toEqual({
      ok: true,
      plan: {
        tool: 'ontology',
        args: { command: 'check', path: 'a.ttl', level: 'strict', format: 'json' },
        guardPaths: [],
        subcommand: 'check',
      },
    })
    expect(plan('ontology init b.ttl')).toEqual({
      ok: true,
      plan: {
        tool: 'ontology',
        args: { command: 'init', path: 'b.ttl' },
        writeAction: 'ontology init',
        guardPaths: ['b.ttl'],
        subcommand: 'init',
      },
    })
    expect(plan('ontology check')).toEqual({ ok: false, message: expect.stringContaining('missing <file>') })
    expect(plan('ontology nope a.ttl')).toEqual({ ok: false, message: expect.stringContaining('unknown subcommand') })
  })

  it('git：读动作无写守卫；commit/push/pull 带 writeAction；commit paths 进 guardPaths', () => {
    expect(plan('git status')).toEqual({ ok: true, plan: { tool: 'container_git', args: { action: 'status' }, guardPaths: [], subcommand: 'status' } })
    expect(plan('git status --short')).toEqual({ ok: true, plan: { tool: 'container_git', args: { action: 'status', short: true }, guardPaths: [], subcommand: 'status' } })
    expect(plan('git log 5')).toEqual({ ok: true, plan: { tool: 'container_git', args: { action: 'log', count: 5 }, guardPaths: [], subcommand: 'log' } })
    expect(plan('git diff docs/a.md --staged --ref HEAD~1')).toEqual({
      ok: true,
      plan: {
        tool: 'container_git',
        args: { action: 'diff', path: 'docs/a.md', staged: true, ref: 'HEAD~1' },
        guardPaths: [],
        subcommand: 'diff',
      },
    })
    expect(plan('git commit -m msg docs/a.md --no-push')).toEqual({
      ok: true,
      plan: {
        tool: 'container_git',
        args: { action: 'commit', message: 'msg', noPush: true, paths: ['docs/a.md'] },
        writeAction: 'git commit',
        guardPaths: ['docs/a.md'],
        subcommand: 'commit',
      },
    })
    expect(plan('git push')).toEqual({
      ok: true,
      plan: { tool: 'container_git', args: { action: 'push' }, writeAction: 'git push', guardPaths: [], subcommand: 'push' },
    })
    expect(plan('git commit docs/a.md')).toEqual({ ok: false, message: expect.stringContaining('-m <message> is required') })
    expect(plan('git nope')).toEqual({ ok: false, message: expect.stringContaining('unknown subcommand') })
  })

  it('msm：无参=目录 / --help=inspect / 其余 name + args[]', () => {
    expect(plan('msm')).toEqual({ ok: true, plan: { tool: 'msm', args: {}, guardPaths: [], subcommand: '(index)' } })
    expect(plan('msm --help')).toEqual({ ok: true, plan: { tool: 'msm', args: { inspect: true }, guardPaths: [], subcommand: '(help)' } })
    expect(plan('msm fiscal-db list x')).toEqual({
      ok: true,
      plan: { tool: 'msm', args: { name: 'fiscal-db', args: ['list', 'x'] }, guardPaths: [], subcommand: 'fiscal-db' },
    })
  })

  it('localstore / skill / trajectory', () => {
    expect(plan('localstore get KEY')).toEqual({
      ok: true,
      plan: { tool: 'localstore', args: { action: 'get', name: 'KEY' }, guardPaths: [], subcommand: 'get' },
    })
    expect(plan('localstore set KEY VAL --scope config')).toEqual({
      ok: true,
      plan: {
        tool: 'localstore',
        args: { action: 'set', name: 'KEY', value: 'VAL', scope: 'config' },
        writeAction: 'localstore set',
        guardPaths: [],
        subcommand: 'set',
      },
    })
    expect(plan('localstore get KEY --scope nope')).toEqual({ ok: false, message: expect.stringContaining('--scope must be credential|config') })
    expect(plan('skill check my-skill')).toEqual({
      ok: true,
      plan: { tool: 'serenity-skill-creator', args: { action: 'check', name: 'my-skill' }, guardPaths: [], subcommand: 'check' },
    })
    expect(plan('skill create my-skill')).toEqual({
      ok: true,
      plan: {
        tool: 'serenity-skill-creator',
        args: { action: 'create', name: 'my-skill' },
        writeAction: 'skill create',
        guardPaths: ['.opencode/skills/my-skill'],
        subcommand: 'create',
      },
    })
    expect(plan('skill check')).toEqual({ ok: false, message: expect.stringContaining('<name> is required') })
    expect(plan('trajectory show S142')).toEqual({
      ok: true,
      plan: { tool: 'cognitive_trajectory', args: { action: 'show', name: 'S142' }, guardPaths: [], subcommand: 'show' },
    })
    expect(plan('trajectory send-now S142 hello world')).toEqual({
      ok: true,
      plan: {
        tool: 'cognitive_trajectory',
        args: { action: 'send-now', target: 'S142', message: 'hello world' },
        writeAction: 'trajectory send-now',
        guardPaths: [],
        subcommand: 'send-now',
      },
    })
    expect(plan('trajectory use --dry-run S142')).toEqual({
      ok: true,
      plan: {
        tool: 'cognitive_trajectory',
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
      plan: { tool: 'container_admin', args: { domain: 'config', action: 'view' }, guardPaths: [], subcommand: 'config view' },
    })
    expect(plan('admin config docs config')).toEqual({
      ok: true,
      plan: {
        tool: 'container_admin',
        args: { domain: 'config', action: 'docs', chapter: 'config' },
        guardPaths: [],
        subcommand: 'config docs',
      },
    })
    expect(plan('admin config validate')).toEqual({
      ok: true,
      plan: { tool: 'container_admin', args: { domain: 'config', action: 'validate' }, guardPaths: [], subcommand: 'config validate' },
    })
    expect(plan('admin config nope')).toEqual({ ok: false, message: expect.stringContaining('unknown action') })
    expect(plan('admin config view --name x')).toEqual({ ok: false, message: expect.stringContaining('not supported here') })
    expect(plan('admin nope config')).toEqual({ ok: false, message: expect.stringContaining('unknown domain') })
  })

  it('admin：msm 域（只读 vs register/deregister 写动作 ＋ register 的 path 进 guardPaths）', () => {
    expect(plan('admin msm check')).toEqual({
      ok: true,
      plan: { tool: 'container_admin', args: { domain: 'msm', action: 'check' }, guardPaths: [], subcommand: 'msm check' },
    })
    expect(plan('admin msm register demo --path .opencode/skills/a/scripts/x.ts --category mech --description one')).toEqual({
      ok: true,
      plan: {
        tool: 'container_admin',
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
        tool: 'container_admin',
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

// ── 2. 执行入口：委派 / 错误 / 守卫 / 白名单 ──────────────────────────────────

describe('runSerenityBashWithDelegates', () => {
  it('sync 入口遇 delegate ⇒ exit 1 并明说需要异步入口（防误走同步面）', () => {
    const o = runSerenityBash('dashboard time', { root, safeModeOn: false, blacklist: [], trajectoryConstraint: null })
    expect(o.exitCode).toBe(1)
    expect(o.stderr).toContain('needs the async tool entry')
  })

  it('delegate 规划失败 ⇒ INVALID_ARGS、exit 2，执行器未被调用', async () => {
    let called = false
    const o = await runAsync('dashboard nope', {}, async () => { called = true; return 'x' })
    expect(o.exitCode).toBe(2)
    expect(o.stderr).toContain('INVALID_ARGS')
    expect(called).toBe(false)
  })

  it('成功 ⇒ 执行器收到的 plan 就是规划结果，文本末尾补换行', async () => {
    let seen: DelegatePlan | undefined
    const o = await runAsync('dashboard time', {}, async (p) => { seen = p; return '{"now_iso":"x"}' })
    expect(o.exitCode).toBe(0)
    expect(o.stderr).toBe('')
    expect(o.stdout).toBe('{"now_iso":"x"}\n')
    expect(seen).toEqual({ tool: 'dashboard', args: { action: 'time' }, guardPaths: [], subcommand: 'time' })
  })

  it('执行器抛错 ⇒ COMMAND_FAILED、exit 1（基础设施外的失败走退出码不是异常）', async () => {
    const o = await runAsync('dashboard time', {}, async () => { throw new Error('boom') })
    expect(o.exitCode).toBe(1)
    expect(o.stderr).toContain('COMMAND_FAILED: boom')
  })

  it('命令级白名单对 delegate 同样生效（commands 不含 dashboard ⇒ COMMAND_DENIED 126）', async () => {
    const tcProfile = { tools: ['serenity_bash'], commands: ['ls'] } as unknown as SerenityBashRunOptions['trajectoryConstraint']
    const o = await runAsync('dashboard time', { trajectoryConstraint: tcProfile })
    expect(o.exitCode).toBe(126)
    expect(o.stderr).toContain('COMMAND_DENIED')
  })

  it('写动作逐路径守卫：git commit 的 paths 过轨迹写白名单（越界拒、在内放行）；只读 delegate 无路径不触发', async () => {
    const tcProfile = { tools: ['serenity_bash'], writes: ['docs'] } as unknown as SerenityBashRunOptions['trajectoryConstraint']
    let called = 0
    const denied = await runAsync('git commit -m msg notes.txt', { trajectoryConstraint: tcProfile }, async () => { called += 1; return 'ok' })
    expect(denied.exitCode).toBe(126)
    expect(denied.stderr).toMatch(/write outside this trajectory's declared write scope/i)
    const ok = await runAsync('git commit -m msg docs/a.md', { trajectoryConstraint: tcProfile }, async () => { called += 1; return 'ok' })
    expect(ok.exitCode).toBe(0)
    expect(called).toBe(1)
    // 只读 delegate（dashboard time）没有 guardPaths ⇒ writes 为 [] 也不拒
    const empty = { tools: ['serenity_bash'], writes: [] } as unknown as SerenityBashRunOptions['trajectoryConstraint']
    expect((await runAsync('dashboard time', { trajectoryConstraint: empty })).exitCode).toBe(0)
  })

  it('写动作逐路径守卫：黑名单同样拦 delegate 的写路径', async () => {
    const o = await runAsync('git commit -m msg locked/a.md', { blacklist: [{ pattern: 'locked/' }] })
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

// ── 3. 工具工厂：真的把命令委派给真实 ACC 工具（不经注册表） ─────────────────

describe('createSerenityBashTool：delegate 真执行', () => {
  function execIn(cwd: string): unknown {
    return { agent: { session: { header: { cwd } } } }
  }

  it('`dashboard time` ⇒ 真实 dashboard 工具执行，stdout 是它的 JSON 文本', async () => {
    const tool = createSerenityBashTool({} as never) as unknown as {
      execute: (args: unknown, exec: unknown) => Promise<SerenityBashOutcome>
    }
    const res = await tool.execute({ command: 'dashboard time' }, execIn(root))
    expect(res.exitCode).toBe(0)
    expect(res.stdout).toContain('"now_iso"')
  })

  it('`git status` ⇒ 真实 container_git 工具在真仓库上执行', async () => {
    execFileSync('git', ['init', '-q'], { cwd: root })
    const tool = createSerenityBashTool({} as never) as unknown as {
      execute: (args: unknown, exec: unknown) => Promise<SerenityBashOutcome>
    }
    const res = await tool.execute({ command: 'git status' }, execIn(root))
    expect(res.exitCode).toBe(0)
    expect(res.stdout).toMatch(/"clean":/)
    expect(res.stdout).toContain('docs/')
    const short = await tool.execute({ command: 'git status --short' }, execIn(root))
    expect(short.exitCode).toBe(0)
    expect(short.stdout).toContain('?? docs/')
    expect(short.stdout).not.toContain('"clean"')
  })

  it('delegate 规划错误经工具面回到 outcome（不是抛异常）', async () => {
    const tool = createSerenityBashTool({} as never) as unknown as {
      execute: (args: unknown, exec: unknown) => Promise<SerenityBashOutcome>
    }
    const res = await tool.execute({ command: 'localstore get KEY --scope nope' }, execIn(root))
    expect(res.exitCode).toBe(2)
    expect(res.stderr).toContain('INVALID_ARGS')
  })

  it('`admin config docs` ⇒ 真实 container_admin 工具执行，stdout 是手册目录 JSON', async () => {
    const tool = createSerenityBashTool({} as never) as unknown as {
      execute: (args: unknown, exec: unknown) => Promise<SerenityBashOutcome>
    }
    const res = await tool.execute({ command: 'admin config docs' }, execIn(root))
    expect(res.exitCode).toBe(0)
    expect(res.stdout).toContain('"chapters"')
  })
})
