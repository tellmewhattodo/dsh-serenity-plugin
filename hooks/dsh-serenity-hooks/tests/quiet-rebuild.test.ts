/**
 * quiet-rebuild.test.ts — 轨迹空闲 quiet rebuild（owner 2026-12-19；A156）
 *
 * 靶：① 触发判据的 AND 条件与「一次空闲期只注入一次」latch（`wake/scheduler.ts`）；
 * ② 空闲提示注入后 arm quiet 意图、`trajectory rebuild` 消费它（`trajectory/quiet-intent.ts`）；
 * ③ quiet 锚点 / steer 文案（`重建后仍 steer，但改为读进度待命`）；
 * ④ `--quiet` 模型参数已删除（quiet 是 ACC 机械判据，主动 rebuild 永不读成 quiet）。
 *
 * 🔴 关键反向断言：quiet 的锚点与 steer **不得**出现「continue the work」——
 *    否则就退回了普通 rebuild 的自动续工语义（owner 01:5x 收紧点）。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as nodeZlib from 'node:zlib'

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
import {
  armQuietRebuildIntent,
  takeQuietRebuildIntent,
  isQuietRebuildIntentArmed,
  __resetQuietRebuildIntentsForTest,
  QUIET_INTENT_TTL_MS,
} from '../src/trajectory/quiet-intent.js'
import { __setSimpleSourceForTest, defaultSimpleSettings, cccLifecycleSettingsFromConfig } from '../src/surface/settings.js'
import { planSerenityCommand } from '../src/tools/serenity-bash/plan.js'
import { projectDirNameForCwd, readSessionLogTailInfo } from '../src/trajectory/interrupted.js'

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
  __resetQuietRebuildIntentsForTest()
  __resetWakeSchedulerStateForTest()
  __setSimpleSourceForTest(() => defaultSimpleSettings())
})

afterEach(() => {
  __setSimpleSourceForTest(null)
  __resetQuietRebuildLatchForTest()
  __resetQuietRebuildIntentsForTest()
  __resetWakeSchedulerStateForTest()
  vi.restoreAllMocks()
  t.cleanup()
})

// ── 1. 提示正文 ────────────────────────────────────────────────────────────────

describe('buildQuietRebuildPrompt', () => {
  it('给出空闲分钟 / 上下文估算 / 阈值，并点名 `trajectory rebuild`（不再带 --quiet）', () => {
    const text = buildQuietRebuildPrompt(28, 250_400, 200)
    expect(text).toContain('idle quiet rebuild')
    expect(text).toContain('idle for 28 minutes')
    expect(text).toContain('250k tokens')
    expect(text).toContain('threshold 200k')
    expect(text).toContain('trajectory rebuild`')
    expect(text).not.toContain('--quiet')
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

// ── 4. 参数规划：`--quiet` 已删除 ────────────────────────────────────────────────

describe('planSerenityCommand：trajectory rebuild（--quiet 已删）', () => {
  function plan(args: string[]) {
    return planSerenityCommand('trajectory', args)
  }

  it('rebuild --note 仍可用，且不再产出 quiet 字段', () => {
    const r = plan(['rebuild', '--note', '交接'])
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.plan.args).toEqual({ action: 'rebuild', note: '交接' })
      expect(r.plan.subcommand).toBe('rebuild')
    }
  })

  it('🔴 rebuild --quiet ⇒ 拒绝（选项不存在；quiet 由 ACC 空闲调度器机械判定）', () => {
    const r = plan(['rebuild', '--quiet'])
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.message).toContain('--quiet')
  })
})

// ── 4b. quiet 意图（ACC 机械判据；owner 2026-12-23 令）────────────────────────────

describe('quiet 意图：只有空闲调度器 arm 的那次 rebuild 才是 quiet', () => {
  it('未 arm ⇒ take=false（主动 rebuild 永远续工）', () => {
    expect(takeQuietRebuildIntent('sess-active-1')).toBe(false)
  })

  it('arm 后一次性消费：第一次 true，第二次 false', () => {
    armQuietRebuildIntent('sess-idle-1')
    expect(isQuietRebuildIntentArmed('sess-idle-1')).toBe(true)
    expect(takeQuietRebuildIntent('sess-idle-1')).toBe(true)
    expect(takeQuietRebuildIntent('sess-idle-1')).toBe(false)
    expect(isQuietRebuildIntentArmed('sess-idle-1')).toBe(false)
  })

  it('过期 arm 无效（TTL 兜底：模型卡住时不会无限期污染未来调用）', () => {
    armQuietRebuildIntent('sess-expired-1', 1_000)
    expect(takeQuietRebuildIntent('sess-expired-1', 1_000 + QUIET_INTENT_TTL_MS + 1)).toBe(false)
  })

  it('turn-stopping 时无 pending rebuild ⇒ 清掉该会话的 arm（空闲提示那轮没调 rebuild 即作废）', () => {
    armQuietRebuildIntent('sess-stale-1')
    const agent = fakeAgent('sess-stale-1', fakeSession())
    hookWith()({ agent, turn: 1 })
    expect(isQuietRebuildIntentArmed('sess-stale-1')).toBe(false)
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

function writeArchivedBind(): void {
  const dir = join(root, 'AGENT_SESSIONS', '_archived', DIR_NAME)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SESSION.md'), '# SESSION\n')
  writeFileSync(
    join(dir, 'current.dsh_session_bind'),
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

/** 等这一拍真正跑完（按 ticks 计数；固定 sleep 在并行覆盖率跑下可能不等够 ⇒ 假红） */
async function waitWakeTick(beforeTicks: number, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (wakeSchedulerState().ticks <= beforeTicks) {
    if (Date.now() > deadline) throw new Error(`wake tick 未在 ${timeoutMs}ms 内跑完`)
    await new Promise((r) => setTimeout(r, 5))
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
    const before = wakeSchedulerState().ticks
    registerWakeScheduler(ctx as never)
    await waitWakeTick(before)
    return wakeSchedulerState().lastTickLog
  }

  it('🔴 全部 AND 成立 ⇒ 注入一次，文案点名 `trajectory rebuild`（不带 flag）且 arm quiet 意图', async () => {
    writeSessionDir()
    enableQuiet()
    const session = idleSession(BOUND_ID, 28)
    const { agent, msgs } = makeQuietAgent('idle')
    const log = await runTick(makeCtx(session, agent, 250_000))
    expect(msgs).toHaveLength(1)
    expect(textOfSteer(msgs[0])).toContain('quiet rebuild')
    expect(textOfSteer(msgs[0])).toContain('trajectory rebuild`')
    expect(textOfSteer(msgs[0])).not.toContain('--quiet')
    expect(isQuietRebuildIntentArmed(BOUND_ID)).toBe(true)
    expect(textOfSteer(msgs[0])).not.toContain('continue the work')
    expect(log.join('\n')).toContain('quiet rebuild')
    expect(log.join('\n')).toContain('注入 1')
  })

  it('🔴 空闲 12 分钟（≥10 新窗口、<27 旧窗口）⇒ 注入一次（变异回 27m 会红）', async () => {
    writeSessionDir()
    enableQuiet()
    const session = idleSession(BOUND_ID, 12)
    const { agent, msgs } = makeQuietAgent('idle')
    const log = await runTick(makeCtx(session, agent, 250_000))
    expect(msgs).toHaveLength(1)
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
    const before = wakeSchedulerState().ticks
    timer!.fn()
    await waitWakeTick(before)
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

  it('空闲不足 10 分钟 ⇒ 不注入（日志报 idle-below）', async () => {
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

  it('🔴 归档区绑定（存活会话）⇒ 不注入，日志记 archived（macro-watch 2026-12-19）', async () => {
    writeArchivedBind()
    // 活跃目录有 SESSION.md 但不带绑定：让 archived 守卫独立于 no-session-md 守卫生效
    mkdirSync(join(root, 'AGENT_SESSIONS', DIR_NAME), { recursive: true })
    writeFileSync(join(root, 'AGENT_SESSIONS', DIR_NAME, 'SESSION.md'), '# SESSION\n')
    enableQuiet()
    const session = idleSession(BOUND_ID, 28)
    const { agent, msgs } = makeQuietAgent('idle')
    const log = await runTick(makeCtx(session, agent, 250_000))
    expect(msgs).toHaveLength(0)
    expect(log.join('\n')).toContain('archived 1')
    expect(log.join('\n')).toContain('注入 0')
  })

  it('活跃目录缺 SESSION.md ⇒ 不注入，日志记 no-session-md（rebuild 必然定位失败）', async () => {
    mkdirSync(join(root, 'AGENT_SESSIONS', DIR_NAME), { recursive: true })
    writeFileSync(
      join(root, 'AGENT_SESSIONS', DIR_NAME, 'current.dsh_session_bind'),
      JSON.stringify({ sessionId: BOUND_ID, at: Date.now(), action: 'activate' }),
    )
    enableQuiet()
    const session = idleSession(BOUND_ID, 28)
    const { agent, msgs } = makeQuietAgent('idle')
    const log = await runTick(makeCtx(session, agent, 250_000))
    expect(msgs).toHaveLength(0)
    expect(log.join('\n')).toContain('no-session-md 1')
    expect(log.join('\n')).toContain('注入 0')
  })
})

// ── 6. 冷会话（未加载）也纳入 quiet rebuild（owner 2026-12-19「没加载的也要包括」）──────

const zstdCompressSync: ((buf: Buffer) => Buffer) | undefined = (
  nodeZlib as unknown as { zstdCompressSync?: (buf: Buffer) => Buffer }
).zstdCompressSync

interface LogEvent {
  type: string
  time?: number
  data?: Record<string, unknown>
}

function writeColdLog(dshHome: string, sessionId: string, events: LogEvent[]): string {
  if (zstdCompressSync === undefined) throw new Error('本机 Node 无 zstdCompressSync')
  const dir = join(dshHome, 'sessions', projectDirNameForCwd(root), sessionId)
  mkdirSync(dir, { recursive: true })
  const frames = events.map((e) => zstdCompressSync!(Buffer.from(`${JSON.stringify(e)}\n`, 'utf8')))
  const logPath = join(dir, 'session.v4.jsonl.zstd')
  writeFileSync(logPath, Buffer.concat(frames))
  return logPath
}

function writeBindFor(dirName: string, sessionId: string): void {
  mkdirSync(join(root, 'AGENT_SESSIONS', dirName), { recursive: true })
  writeFileSync(join(root, 'AGENT_SESSIONS', dirName, 'SESSION.md'), '# SESSION\n')
  writeFileSync(
    join(root, 'AGENT_SESSIONS', dirName, 'current.dsh_session_bind'),
    JSON.stringify({ sessionId, at: Date.now(), action: 'activate' }),
  )
}

let coldNow = 0
let dshHome = ''
const coldLastAt: Record<string, number> = {}

function coldLogEvents(at: number, promptTokens: number): LogEvent[] {
  return [
    { type: 'session', time: at - 1000 },
    {
      type: 'assistant/message',
      time: at,
      data: {
        usage: {
          inputTokens: 100,
          cacheReadTokens: Math.max(0, promptTokens - 100),
          cacheWriteTokens: 0,
          outputTokens: 50,
        },
      },
    },
    { type: 'turn/end', time: at + 1 },
  ]
}

/** 在临时 DSH_HOME 下落一份冷会话日志，并记下它真实的末事件时间（供 resolveAgent 的活会话对齐） */
function writeCold(idleMinutes: number, promptTokens: number, sessionId = BOUND_ID): number {
  const at = coldNow - idleMinutes * 60_000
  writeColdLog(dshHome, sessionId, coldLogEvents(at, promptTokens))
  const lastAt = at + 1
  coldLastAt[sessionId] = lastAt
  return lastAt
}

describe('调度器 quiet rebuild 阶段：冷会话（未加载）', () => {
  let timer: { fn: () => void } | null
  let savedDshHome: string | undefined
  let resolveSpy: ReturnType<typeof vi.fn>
  let resolvedAgents: Record<string, { followup: ReturnType<typeof vi.fn>; steer: ReturnType<typeof vi.fn> }>

  beforeEach(() => {
    timer = null
    savedDshHome = process.env.DSH_HOME
    dshHome = t.join('dsh-home')
    process.env.DSH_HOME = dshHome
    coldNow = Date.now()
    for (const k of Object.keys(coldLastAt)) delete coldLastAt[k]
    __resetWakeSchedulerStateForTest()
    resolveSpy = vi.fn(async (sessionId: string) => {
      // 活会话的最后事件时间与磁盘日志对齐（真实运行时 live session 就是日志的回放）
      const liveLast = coldLastAt[sessionId] ?? coldNow - 30 * 60_000
      const live = {
        id: sessionId,
        header: { id: sessionId, cwd: root },
        events: [{ type: 'assistant/message', data: {}, time: liveLast }],
      }
      const calls = resolvedAgents[sessionId]
      return {
        agent: {
          status: 'idle',
          session: live,
          followup: calls?.followup,
          steer: calls?.steer,
        },
      }
    })
    resolvedAgents = {}
    vi.spyOn(global, 'setInterval').mockImplementation(((fn: () => void) => {
      timer = { fn }
      return { unref: () => undefined } as unknown as ReturnType<typeof setInterval>
    }) as typeof setInterval)
    vi.spyOn(global, 'clearInterval').mockImplementation(() => { timer = null })
  })

  afterEach(() => {
    if (savedDshHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = savedDshHome
  })

  function coldCtx(): unknown {
    const discovery = { header: { cwd: root } }
    return {
      sessions: { list: () => [discovery], get: () => undefined },
      agents: { get: () => undefined },
      get: (name: string) => {
        if (name === 'sessionController') return { resolveAgent: resolveSpy }
        if (name === 'sessionProjections') {
          return { snapshot: () => ({ values: { contextPressure: { projectedTokens: 300_000, contextWindow: 1_000_000 } } }) }
        }
        return undefined
      },
      on: () => {},
      effect: (cb: () => () => void) => { cb() },
    }
  }

  function agentFor(sessionId: string) {
    const followup = vi.fn()
    const steer = vi.fn()
    resolvedAgents[sessionId] = { followup, steer }
    return { followup, steer }
  }

  async function runTick(ctx: unknown): Promise<string[]> {
    const before = wakeSchedulerState().ticks
    registerWakeScheduler(ctx as never)
    await waitWakeTick(before)
    return wakeSchedulerState().lastTickLog
  }

  it('🔴 readSessionLogTailInfo：多帧 zstd 回扫拿到末事件时间与最近 usage 的 prompt 压力', async () => {
    const logPath = writeColdLog(dshHome, 'session-tail-probe', coldLogEvents(coldNow - 30 * 60_000, 250_000))
    const info = await readSessionLogTailInfo(logPath)
    expect(info.lastEventAt).toBeGreaterThan(0)
    expect(info.promptTokens).toBe(250_000)
  })

  it('🔴 冷会话满足空闲+压力 ⇒ resolveAgent 载入并注入一次（日志标「冷会话已载入」）；第二拍被 latch 拦下', async () => {
    writeBindFor(DIR_NAME, BOUND_ID)
    writeCold(30, 250_000)
    enableQuiet()
    const { followup } = agentFor(BOUND_ID)
    const log = await runTick(coldCtx())
    expect(resolveSpy).toHaveBeenCalledWith(BOUND_ID)
    expect(followup).toHaveBeenCalledTimes(1)
    expect(textOfSteer(followup.mock.calls[0]![0])).toContain('trajectory rebuild`')
    expect(textOfSteer(followup.mock.calls[0]![0])).not.toContain('--quiet')
    expect(isQuietRebuildIntentArmed(BOUND_ID)).toBe(true)
    expect(log.join('\n')).toContain('冷会话已载入')
    expect(log.join('\n')).toContain('注入 1')

    expect(timer).not.toBeNull()
    const before = wakeSchedulerState().ticks
    timer!.fn()
    await waitWakeTick(before)
    const log2 = wakeSchedulerState().lastTickLog.join('\n')
    expect(followup).toHaveBeenCalledTimes(1)
    expect(log2).toContain('latched 1')
  })

  it('冷会话压力低于阈值 ⇒ 不载入也不注入（磁盘估算先拦）', async () => {
    writeBindFor(DIR_NAME, BOUND_ID)
    writeCold(30, 100_000)
    enableQuiet()
    const { followup } = agentFor(BOUND_ID)
    const log = await runTick(coldCtx())
    expect(resolveSpy).not.toHaveBeenCalled()
    expect(followup).not.toHaveBeenCalled()
    expect(log.join('\n')).toContain('context-below 1')
  })

  it('冷会话空闲不足 10 分钟 ⇒ 不载入也不注入（日志报 idle-below）', async () => {
    writeBindFor(DIR_NAME, BOUND_ID)
    writeCold(5, 250_000)
    enableQuiet()
    const { followup } = agentFor(BOUND_ID)
    const log = await runTick(coldCtx())
    expect(resolveSpy).not.toHaveBeenCalled()
    expect(followup).not.toHaveBeenCalled()
    expect(log.join('\n')).toContain('idle-below 1')
  })

  it('🔴 节流：两条冷候选都满足 ⇒ 每拍只注一条（最近活跃先处理），另一条记 capped', async () => {
    writeBindFor('2026-08-28--S921--quiet-a', 'sess-cold-recent')
    writeBindFor('2026-08-28--S922--quiet-b', 'sess-cold-old')
    writeCold(30, 300_000, 'sess-cold-recent')
    writeCold(600, 300_000, 'sess-cold-old')
    enableQuiet()
    const recent = agentFor('sess-cold-recent')
    const old = agentFor('sess-cold-old')
    const log = await runTick(coldCtx())
    expect(recent.followup).toHaveBeenCalledTimes(1)
    expect(old.followup).not.toHaveBeenCalled()
    expect(resolveSpy).toHaveBeenCalledWith('sess-cold-recent')
    expect(resolveSpy).not.toHaveBeenCalledWith('sess-cold-old')
    expect(log.join('\n')).toContain('capped 1')
  })
})
