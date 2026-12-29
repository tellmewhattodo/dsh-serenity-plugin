/**
 * wake/quiet-rebuild.ts — quiet rebuild 阶段（空闲经济重建：判据、latch、冷会话载入与每拍节流）。
 */

import { join } from 'node:path'
import { access } from 'node:fs/promises'
import { findSessionLogAsync, sessionsRootDir } from '../trajectory/cleanup.js'
import { listBindDeclarations } from '../trajectory/bind-file.js'
import { sessionsRoot, parseTrajectoryCode } from '../trajectory/core.js'
import { projectDirNameForCwd, readSessionLogTailInfo } from '../trajectory/interrupted.js'
import { isSubagentSession } from '../trajectory/user-quotes.js'
import { armQuietRebuildIntent } from '../trajectory/quiet-intent.js'
import { hostAgents, hostService, hostSessions } from '../host/access.js'
import { readCccName } from '../kernel/ccc.js'
import { resolveQuietRebuild, QUIET_REBUILD_IDLE_MINUTES } from '../surface/settings.js'
import { readContextPressure } from '../seams/cognitive-trajectory-lifecycle.js'
import { listRunningSessionIds } from '../cro/turns.js'
import { loadWakeRegistry } from '../trajectory/wake-registry.js'
import { toMessage, makeInjection } from '../kernel/injection.js'
import { buildQuietRebuildPrompt } from './wake-texts.js'
import { lastEventTimeOf } from './interrupted-net.js'
import type { HostSessionController } from './types.js'

// ── quiet rebuild（空闲经济重建；owner 2026-12-19，实验性）──────────────────────

/** 一次空闲期只注入一次：键 = sessionId，值 = 注入时最后事件时间（lastEventAt） */
const quietRebuildLatch = new Map<string, number>()

/** 测试：清空 quiet rebuild 的 latch（进程级状态，用例之间必须复位） */
export function __resetQuietRebuildLatchForTest(): void {
  quietRebuildLatch.clear()
}

/** 每拍最多注入几条 quiet rebuild（owner 2026-12-19「没加载的也要包括」后的节流：
 *  全 CCC 可能一次有 20+ 条绑定满足阈值；一次性全部冷载入并起轮 = 并发挤兑。
 *  1 条/60s tick，按「最近活跃优先」排序（缓存最热的先清）。 */
export const QUIET_REBUILD_MAX_PER_TICK = 1

/** quiet rebuild 用的最小 agent 形状（只取用到的成员） */
interface QuietAgent {
  status?: string
  followup?: (m: unknown) => void
  steer?: (m: unknown) => void
  session?: unknown
}

interface QuietCandidate {
  dirName: string
  sessionId: string
  /** 是否**冷会话**（进程内没有 agent ⇒ 命中后需先 resolveAgent 载入） */
  cold: boolean
  idleFor: number
  lastAt: number
  projectedTokens: number
  agent?: QuietAgent
}

/**
 * quiet rebuild 阶段（空闲经济重建；owner 2026-12-19，实验性）。
 *
 * 判据（全部 AND）：该 CCC 的 `cccLifecycle[<CCC名>].quietRebuild.enabled === true`；
 * 已绑定载体；无 pending 唤醒；不在跑（`listRunningSessionIds` ＋ `agent.status`）；
 * 非 subagent；最后事件距今 ≥ 10 分钟；context 压力 ≥ `thresholdK*1000`；
 * 同一空闲期未注入过（latch = sessionId → 注入时的 lastEventAt）。
 * 排除：`_archived/` 下的绑定（归档轨迹不再被注入）与活跃目录缺 SESSION.md 的绑定（rebuild 必然定位失败），
 * 分别记 `archived` / `no-session-md` 跳过理由。
 *
 * 🔴 **未加载（冷）会话也纳入**（owner 2026-12-19：「没加载的也要包括 不然经济性哪里来」）：
 * 进程内拿不到 Session 对象时从**会话日志尾部**读「最后事件时间 + 最近一次 usage 的 prompt 压力」；
 * 命中后经 `sessionController.resolveAgent` 冷载入、用 live session 复核精确 pressure 再注入。
 * 每 tick 最多注入 {@link QUIET_REBUILD_MAX_PER_TICK} 条（按最近活跃优先，缓存最热的先清）。
 *
 * 命中 ⇒ 以 ACC origin 的 followup 消息注入提示（模型据此补记账 + `trajectory rebuild`；
 * 注入成功即 armQuietRebuildIntent，由 ACC 机械决定这次 rebuild 是 quiet —— 模型不再传 flag）。
 * 一次空闲期只注入一次；不重试（出现新事件后 latch 自然失效）。观测：每拍一行摘要 + 跳过原因分布。
 */
export async function runQuietRebuildPhase(
  ctx: unknown,
  root: string,
  log: string[],
  safetyInjected: Set<string>,
): Promise<void> {
  try {
    const quiet = resolveQuietRebuild(readCccName(root))
    if (!quiet.enabled || quiet.thresholdK <= 0) return
    const sessions = hostSessions(ctx)
    const agents = hostAgents(ctx)
    if (!sessions?.get || !agents?.get) return
    const idleMs = QUIET_REBUILD_IDLE_MINUTES * 60_000
    const thresholdTokens = quiet.thresholdK * 1000
    const { registry } = loadWakeRegistry(root)
    const pendingTargets = new Set<string>(
      registry.entries.filter((e) => e.state === 'pending').map((e) => e.target),
    )
    const liveIds = new Set<string>(listRunningSessionIds(Date.now()))
    const now = Date.now()
    const projectDir = projectDirNameForCwd(root)
    const sessionsRootPath = sessionsRootDir()
    const coldLogPath = async (sessionId: string): Promise<string | null> => {
      const names = sessionId.startsWith('session-') ? [sessionId] : [sessionId, `session-${sessionId}`]
      for (const name of names) {
        try {
          const p = await findSessionLogAsync(join(sessionsRootPath, projectDir, name))
          if (p !== null) return p
        } catch {
          /* 读盘失败 ⇒ 下一个候选名 */
        }
      }
      return null
    }
    const agentSessionsRoot = sessionsRoot(root)
    let scanned = 0
    let injected = 0
    const skips: Record<string, number> = {}
    const skip = (reason: string): void => {
      skips[reason] = (skips[reason] ?? 0) + 1
    }
    const candidates: QuietCandidate[] = []

    for (const { dirName, decl, archived } of listBindDeclarations(agentSessionsRoot)) {
      scanned += 1
      if (archived) {
        skip('archived')
        continue
      }
      let hasSessionMd = true
      try {
        await access(join(agentSessionsRoot, dirName, 'SESSION.md'))
      } catch {
        hasSessionMd = false
      }
      if (!hasSessionMd) {
        skip('no-session-md')
        continue
      }
      const sessionId = decl.sessionId
      const code = parseTrajectoryCode(dirName)
      if (pendingTargets.has(dirName) || (code !== null && pendingTargets.has(code))) {
        skip('pending-wake')
        continue
      }
      if (safetyInjected.has(sessionId)) {
        skip('interrupted-injected')
        continue
      }
      if (liveIds.has(sessionId)) {
        skip('running')
        continue
      }
      const session = sessions.get(sessionId)
      const liveAgent = agents.get(sessionId) as QuietAgent | undefined
      let lastAt: number | null
      let tokens: number | null
      if (session !== undefined) {
        if (isSubagentSession(session)) {
          skip('subagent')
          continue
        }
        if (liveAgent?.status === 'running') {
          skip('running')
          continue
        }
        lastAt = lastEventTimeOf(session)
        tokens = readContextPressure(ctx, session)?.projectedTokens ?? null
      } else {
        // 冷会话：进程内没有 Session 对象 ⇒ 从磁盘日志尾部读空闲与最近 usage（估算）
        const logPath = await coldLogPath(sessionId)
        if (logPath === null) {
          skip('not-loaded')
          continue
        }
        const info = await readSessionLogTailInfo(logPath)
        lastAt = info.lastEventAt
        tokens = info.promptTokens
      }
      if (lastAt === null) {
        skip('no-events')
        continue
      }
      const idleFor = now - lastAt
      if (idleFor < idleMs) {
        skip('idle-below')
        continue
      }
      if (quietRebuildLatch.get(sessionId) === lastAt) {
        skip('latched')
        continue
      }
      if (tokens === null || tokens < thresholdTokens) {
        skip('context-below')
        continue
      }
      candidates.push({
        dirName,
        sessionId,
        cold: liveAgent === undefined,
        idleFor,
        lastAt,
        projectedTokens: tokens,
        ...(liveAgent === undefined ? {} : { agent: liveAgent }),
      })
    }

    // 最近活跃的先处理（缓存最热、最值得抢在过期前清掉）
    candidates.sort((a, b) => a.idleFor - b.idleFor)
    let capped = 0
    for (const cand of candidates) {
      if (injected >= QUIET_REBUILD_MAX_PER_TICK) {
        capped += 1
        continue
      }
      let agent = cand.agent
      let projected = cand.projectedTokens
      let lastAtForLatch = cand.lastAt
      if (agent === undefined) {
        // 冷会话：先 resolveAgent 载入，再用 live session 复核（精确 pressure + 修复事件可能重置空闲）
        const sc = hostService<HostSessionController>(ctx, 'sessionController')
        if (typeof sc?.resolveAgent !== 'function') {
          skip('not-ready')
          continue
        }
        let out: { agent?: unknown; error?: unknown } | undefined
        try {
          out = await sc.resolveAgent.call(sc, cand.sessionId)
        } catch (err) {
          skip('resume-failed')
          log.push(`· ${root}: quiet rebuild ${cand.sessionId} → 冷载入抛错（已忽略）：${String((err as Error)?.message ?? err)}`)
          continue
        }
        const resolved = out?.agent as QuietAgent | undefined
        if (resolved === undefined) {
          skip('resume-failed')
          log.push(`· ${root}: quiet rebuild ${cand.sessionId} → 冷载入未返回 agent：${String(out?.error ?? '未知原因')}`)
          continue
        }
        const liveSession = resolved.session
        if (isSubagentSession(liveSession)) {
          skip('subagent')
          continue
        }
        if (resolved.status === 'running') {
          skip('running')
          continue
        }
        const liveLast = lastEventTimeOf(liveSession)
        if (liveLast !== null) {
          if (now - liveLast < idleMs) {
            skip('idle-below')
            continue
          }
          lastAtForLatch = liveLast
        }
        const livePressure = readContextPressure(ctx, liveSession)
        if (livePressure !== null) {
          if (livePressure.projectedTokens < thresholdTokens) {
            skip('context-below')
            continue
          }
          projected = livePressure.projectedTokens
        }
        agent = resolved
      }
      const text = buildQuietRebuildPrompt(Math.round(cand.idleFor / 60_000), projected, quiet.thresholdK)
      const msg = toMessage(
        makeInjection({
          origin: 'acc',
          form: 'instructions',
          summary: 'idle quiet rebuild',
          text,
          delivery: 'wake-now',
        }),
      )
      try {
        if (typeof agent.followup === 'function') {
          agent.followup(msg)
        } else if (typeof agent.steer === 'function') {
          agent.steer(msg)
        } else {
          skip('inject-failed')
          log.push(`· ${root}: quiet rebuild ${cand.sessionId} → 未注入（agent 既无 followup 也无 steer）`)
          continue
        }
      } catch (err) {
        skip('inject-failed')
        log.push(`· ${root}: quiet rebuild ${cand.sessionId} → 注入抛错（已忽略）：${String((err as Error)?.message ?? err)}`)
        continue
      }
      quietRebuildLatch.set(cand.sessionId, lastAtForLatch)
      armQuietRebuildIntent(cand.sessionId)
      injected += 1
      log.push(
        `· ${root}: quiet rebuild ${cand.sessionId}（${cand.dirName}）→ 已注入（空闲 ${Math.round(cand.idleFor / 60_000)}m · 上下文 ${Math.round(projected / 1000)}k${cand.cold ? ' · 冷会话已载入' : ''}）`,
      )
    }
    if (capped > 0) skips.capped = (skips.capped ?? 0) + capped
    const skipText = Object.entries(skips).map(([k, v]) => `${k} ${v}`).join(' · ')
    log.push(
      `· ${root}: quiet rebuild → 扫 ${scanned} 条绑定 · 注入 ${injected}` +
        (skipText === '' ? '' : ` · 跳过 [${skipText}]`),
    )
  } catch (err) {
    log.push(`· ${root}: quiet rebuild 阶段整体失败（已忽略，不影响既有链路）：${String((err as Error)?.message ?? err)}`)
  }
}
