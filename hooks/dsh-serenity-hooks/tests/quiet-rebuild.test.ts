/**
 * quiet-rebuild.test.ts — 轨迹空闲 quiet rebuild（owner 2026-12-19；A156）
 *
 * 靶：① 触发判据的 AND 条件与「一次空闲期只注入一次」latch（`wake/scheduler.ts`）；
 * ② `trajectory rebuild --quiet` 的锚点 / steer 文案（`重建后仍 steer，但改为读进度待命`）；
 * ③ `--quiet` 参数规划（`serenity-bash/plan.ts`）。
 *
 * 🔴 关键反向断言：quiet 的锚点与 steer **不得**出现「continue the work」——
 *    否则就退回了普通 rebuild 的自动续工语义（owner 01:5x 收紧点）。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

vi.mock('@deepseek-ai/dsh-tools', () => ({ defineTool: (o: unknown) => o }))
vi.mock('@deepseek-ai/dsh-llm', () => ({ createUserMessage: (o: unknown) => o }))
vi.mock('@deepseek-ai/schemastery', () => {
  const chain: unknown = new Proxy(function () {}, {
    get: (_t, prop) => {
      if (prop === Symbol.toPrimitive) return () => ''
      if (prop === 'valueOf') return () => 0
      if (prop === 'toString') return () => ''
      return chain
    },
    apply: () => chain,
  })
  return { default: { object: (s: unknown) => s, array: () => chain, string: () => chain, boolean: () => chain, number: () => chain } }
})
vi.mock('@deepseek-ai/dsh-settings', () => ({
  installSettingsSection: () => {},
  settingsNamespace: (v: string) => v,
}))
vi.mock('@deepseek-ai/dsh-session', () => ({
  deriveEventMessage: (event: unknown) => (event as { data?: { message?: unknown } })?.data?.message ?? null,
}))

import { makeTempCcc, type TempDir } from './helpers/temp-dir.js'
import {
  buildQuietRebuildPrompt,
  registerWakeScheduler,
  wakeSchedulerState,
  __resetWakeSchedulerStateForTest,
  __resetQuietRebuildLatchForTest,
} from '../src/wake/scheduler.js'
import {
  buildRebuildAnchor,
  queueRebuild,
  registerRebuildTurnHook,
  pendingRebuildSnapshot,
} from '../src/trajectory/rebuild.js'
import { resetActiveSessionStore } from '../src/trajectory/core.js'
import { appendBound } from '../src/trajectory/bound.js'
import { __setSimpleSourceForTest, defaultSimpleSettings, cccLifecycleSettingsFromConfig } from '../src/surface/settings.js'
import { planSerenityCommand } from '../src/tools/serenity-bash/plan.js'

const QUIET_CCC = 'quiet-ccc'
const DIR_NAME = '2026-08-28--S920--quiet-target'
const BOUND_ID = 'sess-quiet-1'
const THRESHOLD_K = 200

let t: TempDir
let root: string

beforeEach(() => {
  t = makeTempCcc('dsp-quiet-rebuild-', QUIET_CCC)
  root = t.path
  resetActiveSessionStore()
  __resetQuietRebuildLatchForTest()
  __resetWakeSchedulerStateForTest()
  __setSimpleSourceForTest(() => defaultSimpleSettings())
})

afterEach(() => {
  __setSimpleSourceForTest(null)
  __resetQuietRebuildLatchForTest()
  __resetWakeSchedulerStateForTest()
  vi.restoreAllMocks()
  t.cleanup()
})

// ── 1. 提示正文 ────────────────────────────────────────────────────────────────

describe('buildQuietRebuildPrompt', () => {
  it('给出空闲分钟 / 上下文估算 / 阈值，并点名 `trajectory rebuild --quiet`', () => {
    const text = buildQuietRebuildPrompt(28, 250_400, 200)
    expect(text).toContain('idle quiet rebuild')
    expect(text).toContain('idle for 28 minutes')
    expect(text).toContain('250k tokens')
    expect(text).toContain('threshold 200k')
    expect(text).toContain('trajectory rebuild --quiet')
    expect(text).toContain('Do not start other work')
  })
})

// ── 2. 锚点与 steer 文案 ───────────────────────────────────────────────────────

describe('quiet rebuild 锚点（buildRebuildAnchor）', () => {
  const mdPath = () => join(root, 'AGENT_SESSIONS', DIR_NAME, 'SESSION.md')

  it('🔴 quiet=true ⇒ 读进度待命文案，且不出现「Continue the work」', () => {
    const a = buildRebuildAnchor(root, 'S920', mdPath(), undefined, undefined, true)
    expect(a).toContain('quiet rebuild')
    expect(a).toContain('stand by')
    expect(a).toContain('do not resume work')
    expect(a).not.toContain('Continue the work')
  })

  it('正控：quiet=false ⇒ 仍是「Continue the work」自动续工叙事', () => {
    const a = buildRebuildAnchor(root, 'S920', mdPath())
    expect(a).toContain('Continue the work of S920')
    expect(a).not.toContain('quiet rebuild')
  })
})

// ── 3. queueRebuild quiet 标记 / turn hook steer ─────────────────────────────────

let fakeSessionSeq = 0
function fakeSession() {
  const calls: Array<{ type: string; data: unknown }> = []
  fakeSessionSeq += 1
  return {
    header: { id: `sess-quiet-${fakeSessionSeq}`, cwd: root },
    surface: { nodes: [10, 11], replaceGeneration: 0 },
    append: (type: string, data: unknown) => {
      calls.push({ type, data })
      return { type, data }
    },
    _calls: calls,
  }
}

function fakeAgent(id: string, session: unknown) {
  const steers: unknown[] = []
  return { id, session, steer: (m: unknown) => { steers.push(m) }, _steers: steers }
}

function textOfSteer(m: unknown): string {
  return ((m as { content?: Array<{ text?: string }> })?.content ?? []).map((c) => c.text ?? '').join('\n')
}

function readDiag(): { lastEvent: string; queueCount: number; quietQueuedCount: number; quietRebuiltCount: number } {
  return JSON.parse(readFileSync(join(root, 'AGENT_SESSIONS', '.rebuild-diag.json'), 'utf-8'))
}

async function queueFor(session: { header: { id: string } }, opts: { quiet?: boolean } = {}): Promise<void> {
  const md = join(root, 'AGENT_SESSIONS', DIR_NAME, 'SESSION.md')
  mkdirSync(join(root, 'AGENT_SESSIONS', DIR_NAME), { recursive: true })
  writeFileSync(md, '# SESSION\n')
  appendBound(session, 'activate', { dirName: DIR_NAME, mdPath: md })
  await queueRebuild({ sessions: { get: () => session } } as never, {
    root,
    agentCwd: root,
    dshSessionId: session.header.id,
    quiet: opts.quiet,
  })
}

function hookWith() {
  const listeners: Array<(p: unknown) => void> = []
  registerRebuildTurnHook({
    on: (name: string, fn: (p: unknown) => void) => {
      if (name === 'agent/turn-stopping') listeners.push(fn)
    },
    get: () => undefined,
  } as never)
  return (p: unknown) => listeners[0]!(p)
}

describe('queueRebuild / turn hook：quiet 标记与 steer 文案', () => {
  it('🔴 quiet=true ⇒ pending 带 quiet 标记、诊断记 queued-quiet；fire 后 steer 是「待命」且诊断记 rebuilt-quiet', async () => {
    const session = fakeSession()
    const before = (() => {
      // 首次排队写盘之前没有 diag 文件；先记 0 基线
      return { quietQueuedCount: 0, quietRebuiltCount: 0 }
    })()
    await queueFor(session, { quiet: true })
    expect(pendingRebuildSnapshot().get(session.header.id)?.quiet).toBe(true)
    const queued = readDiag()
    expect(queued.lastEvent).toBe('queued-quiet')
    expect(queued.quietQueuedCount).toBeGreaterThan(before.quietQueuedCount)

    const agent = fakeAgent(session.header.id, session)
    hookWith()({ agent, turn: 1 })
    expect(session._calls.map((c) => c.type)).toContain('user/message')
    expect(agent._steers).toHaveLength(1)
    const steer = textOfSteer(agent._steers[0])
    expect(steer).toContain('stay idle')
    expect(steer).toContain('do not resume work')
    expect(steer).not.toContain('continue the work')
    const diag = readDiag()
    expect(diag.lastEvent).toBe('rebuilt-quiet')
    expect(diag.quietRebuiltCount).toBeGreaterThan(before.quietRebuiltCount)
  })

  it('正控：quiet=false ⇒ pending 无 quiet 标记、诊断记 queued/rebuilt、steer 仍自动续工', async () => {
    const session = fakeSession()
    await queueFor(session)
    expect(pendingRebuildSnapshot().get(session.header.id)?.quiet).toBeUndefined()
    expect(readDiag().lastEvent).toBe('queued')

    const agent = fakeAgent(session.header.id, session)
    hookWith()({ agent, turn: 1 })
    expect(agent._steers).toHaveLength(1)
    const steer = textOfSteer(agent._steers[0])
    expect(steer).toContain('continue the work automatically')
    expect(steer).not.toContain('do not resume work')
    expect(readDiag().lastEvent).toBe('rebuilt')
  })
})

// ── 4. 参数规划 `--quiet` ──────────────────────────────────────────────────────

describe('planSerenityCommand：trajectory rebuild --quiet', () => {
  function plan(args: string[]) {
    return planSerenityCommand('trajectory', args)
  }

  it('rebuild --quiet ⇒ args.quiet = true（可与 --note 同用）', () => {
    const r = plan(['rebuild', '--quiet'])
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.plan.args).toEqual({ action: 'rebuild', quiet: true })
      expect(r.plan.subcommand).toBe('rebuild')
    }
    const r2 = plan(['rebuild', '--quiet', '--note', '交接'])
    expect(r2.ok).toBe(true)
    if (r2.ok) expect(r2.plan.args).toEqual({ action: 'rebuild', quiet: true, note: '交接' })
  })

  it('🔴 非 rebuild 子命令带 --quiet ⇒ 拒绝（不能静默接受）', () => {
    const r = plan(['list', '--quiet'])
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.message).toContain('--quiet is only supported by rebuild')
  })
})

// ── 5. 调度器 quiet 阶段（AND 判据 + latch）──────────────────────────────────────

function idleSession(sessionId: string, idleMinutes: number) {
  const lastAt = Date.now() - idleMinutes * 60_000
  return {
    id: sessionId,
    header: { id: sessionId, cwd: root },
    events: [{ type: 'assistant/message', data: {}, time: lastAt }],
  }
}

function writeSessionDir(): void {
  mkdirSync(join(root, 'AGENT_SESSIONS', DIR_NAME), { recursive: true })
  writeFileSync(join(root, 'AGENT_SESSIONS', DIR_NAME, 'SESSION.md'), '# SESSION\n')
  writeFileSync(
    join(root, 'AGENT_SESSIONS', DIR_NAME, 'current.dsh_session_bind'),
    JSON.stringify({ sessionId: BOUND_ID, at: Date.now(), action: 'activate' }),
  )
}

function enableQuiet(thresholdK = THRESHOLD_K): void {
  __setSimpleSourceForTest(() => ({
    ...defaultSimpleSettings(),
    cccLifecycle: cccLifecycleSettingsFromConfig({ [QUIET_CCC]: { quietRebuild: { enabled: true, thresholdK } } }),
  }))
}

function makeCtx(session: unknown, agent: unknown, projectedTokens: number): unknown {
  return {
    sessions: { list: () => [session], get: (id: string) => (id === BOUND_ID ? session : undefined) },
    agents: { get: () => agent },
    get: (name: string) =>
      name === 'sessionProjections'
        ? { snapshot: () => ({ values: { contextPressure: { projectedTokens, contextWindow: 1_000_000 } } }) }
        : undefined,
    on: () => {},
    effect: (cb: () => () => void) => { cb() },
  }
}

function makeQuietAgent(status = 'idle') {
  const msgs: unknown[] = []
  return {
    agent: { status, followup: (m: unknown) => { msgs.push(m) }, steer: (m: unknown) => { msgs.push(m) } },
    msgs,
  }
}

describe('调度器 quiet rebuild 阶段', () => {
  let timer: { fn: () => void } | null

  beforeEach(() => {
    timer = null
    __resetWakeSchedulerStateForTest()
    vi.spyOn(global, 'setInterval').mockImplementation(((fn: () => void) => {
      timer = { fn }
      return { unref: () => undefined } as unknown as ReturnType<typeof setInterval>
    }) as typeof setInterval)
    vi.spyOn(global, 'clearInterval').mockImplementation(() => { timer = null })
  })

  async function runTick(ctx: unknown): Promise<string[]> {
    registerWakeScheduler(ctx as never)
    await new Promise((r) => setTimeout(r, 40))
    return wakeSchedulerState().lastTickLog
  }

  it('🔴 全部 AND 成立 ⇒ 注入一次，文案点名 `--quiet` 且不提继续工作', async () => {
    writeSessionDir()
    enableQuiet()
    const session = idleSession(BOUND_ID, 28)
    const { agent, msgs } = makeQuietAgent('idle')
    const log = await runTick(makeCtx(session, agent, 250_000))
    expect(msgs).toHaveLength(1)
    expect(textOfSteer(msgs[0])).toContain('quiet rebuild')
    expect(textOfSteer(msgs[0])).toContain('trajectory rebuild --quiet')
    expect(textOfSteer(msgs[0])).not.toContain('continue the work')
    expect(log.join('\n')).toContain('quiet rebuild')
    expect(log.join('\n')).toContain('注入 1')
  })

  it('🔴 同一空闲期第二次 tick ⇒ latch 拦下（不再注入，日志报 latched）', async () => {
    writeSessionDir()
    enableQuiet()
    const session = idleSession(BOUND_ID, 28)
    const { agent, msgs } = makeQuietAgent('idle')
    await runTick(makeCtx(session, agent, 250_000))
    expect(msgs).toHaveLength(1)
    expect(timer).not.toBeNull()
    timer!.fn()
    await new Promise((r) => setTimeout(r, 40))
    const log2 = wakeSchedulerState().lastTickLog.join('\n')
    expect(msgs).toHaveLength(1)
    expect(log2).toContain('latched 1')
  })

  it('quiet 开关关（默认）⇒ 不注入', async () => {
    writeSessionDir()
    const session = idleSession(BOUND_ID, 28)
    const { agent, msgs } = makeQuietAgent('idle')
    const log = await runTick(makeCtx(session, agent, 250_000))
    expect(msgs).toHaveLength(0)
    expect(log.join('\n')).not.toContain('quiet rebuild')
  })

  it('上下文低于阈值 ⇒ 不注入（日志报 context-below）', async () => {
    writeSessionDir()
    enableQuiet(400)
    const session = idleSession(BOUND_ID, 28)
    const { agent, msgs } = makeQuietAgent('idle')
    const log = await runTick(makeCtx(session, agent, 250_000))
    expect(msgs).toHaveLength(0)
    expect(log.join('\n')).toContain('context-below 1')
  })

  it('空闲不足 27 分钟 ⇒ 不注入（日志报 idle-below）', async () => {
    writeSessionDir()
    enableQuiet()
    const session = idleSession(BOUND_ID, 5)
    const { agent, msgs } = makeQuietAgent('idle')
    const log = await runTick(makeCtx(session, agent, 250_000))
    expect(msgs).toHaveLength(0)
    expect(log.join('\n')).toContain('idle-below 1')
  })

  it('agent 仍在 running ⇒ 不注入（日志报 running）', async () => {
    writeSessionDir()
    enableQuiet()
    const session = idleSession(BOUND_ID, 28)
    const { agent, msgs } = makeQuietAgent('running')
    const log = await runTick(makeCtx(session, agent, 250_000))
    expect(msgs).toHaveLength(0)
    expect(log.join('\n')).toContain('running 1')
  })
})
