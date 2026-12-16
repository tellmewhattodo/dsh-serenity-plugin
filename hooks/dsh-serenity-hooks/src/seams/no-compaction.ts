/**
 * seams/no-compaction.ts — 绑定轨迹的会话不自动压缩
 *
 * 为什么存在：宿主 `compaction-basic` 的自动压缩是 preset 级全局行为，没有按会话开关。
 * 绑定了轨迹的会话由 ACC 的 rebuild 机制接管；宿主再自动压一次会把对话历史换成摘要，
 * 打断轨迹的交接与续写。
 *
 * 做法：`agent/created` 与运行期兜底点取得该 agent 的 preset 隔离引擎
 * （`agentPresets.serviceFor(agent,'compaction')`），包住它的两个自动入口：
 * `compactIfNeeded`（pressure ＋ context-overflow）与 `compactPressure`（model-switch）。
 * 引擎按 preset generation 共享，所以包装只装一次，判定必须逐 agent 做。
 *
 * 手动 `/compact` 走 `compactNow`，故意不拦：它是人明确要求的逃生口。
 *
 * ⚠️ subagent 子会话不是任何轨迹的载体（`isBoundToTrajectory` 判 false）⇒ 它**不**被拦，
 * 走宿主原生自动压缩（owner 2026-12-16 subagent 能力定义 §10；钉在 no-compaction.test）。
 *
 * 🔴 `compactPressure` 在宿主是私有方法（类型面看不见它）。此处按运行时形状探测；
 * 宿主若改名/移除，日志会告警，而 pressure／context-overflow 两条入口仍被拦。
 */

import type { Context } from 'cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { hostService } from '../host/access.js'
import { agentCwdFor, cccRootForCwd } from '../kernel/ccc-roots.js'
import { findTrajectoryOfSession } from '../trajectory/bound.js'

type CompactionEngineLike = {
  compactIfNeeded?: (agent: Agent, trigger: string, signal: AbortSignal) => Promise<unknown>
  compactPressure?: (
    agent: Agent,
    header: unknown,
    signal: AbortSignal,
    requireBelowThreshold: boolean,
  ) => Promise<unknown>
}

type AgentPresetsLike = {
  serviceFor?: (agent: { ctx: Context }, name: string) => unknown
}

const PATCHED = Symbol.for('serenity-hooks.bound-session-no-compaction')

/** 这个 agent 当前是否由某条轨迹绑定。判据单一真相源 = `current.dsh_session_bind`。 */
function isBoundToTrajectory(agent: Agent): boolean {
  const root = cccRootForCwd(agentCwdFor({ agent }))
  if (root === null) return false
  const sessionId = (agent.session as { id?: unknown }).id
  if (typeof sessionId !== 'string' || sessionId === '') return false
  try {
    return findTrajectoryOfSession(root, sessionId) !== null
  } catch {
    return false
  }
}

/** 给一个 preset 的压缩引擎装一次包装。调用方负责只在取得的引擎实例上调用。 */
function installCompactionGuard(
  engine: CompactionEngineLike,
  warnOnce: (key: string, message: string) => void,
): void {
  if (Reflect.get(engine as object, PATCHED) === true) return

  const originalIfNeeded = engine.compactIfNeeded
  if (typeof originalIfNeeded !== 'function') {
    warnOnce(
      'missing-compactIfNeeded',
      '压缩引擎缺少 compactIfNeeded，无法拦截绑定轨迹会话的自动压缩（宿主契约可能已变）',
    )
    return
  }

  const originalPressure = engine.compactPressure
  if (typeof originalPressure !== 'function') {
    warnOnce(
      'missing-compactPressure',
      '压缩引擎缺少 compactPressure，绑定轨迹会话的 model-switch 自动压缩无法拦截（宿主契约可能已变）',
    )
  }

  engine.compactIfNeeded = async function (
    this: unknown,
    agent: Agent,
    trigger: string,
    signal: AbortSignal,
  ): Promise<unknown> {
    if (isBoundToTrajectory(agent)) return null
    return originalIfNeeded.call(this, agent, trigger, signal)
  }

  if (typeof originalPressure === 'function') {
    engine.compactPressure = async function (
      this: unknown,
      agent: Agent,
      header: unknown,
      signal: AbortSignal,
      requireBelowThreshold: boolean,
    ): Promise<unknown> {
      if (isBoundToTrajectory(agent)) return null
      return originalPressure.call(this, agent, header, signal, requireBelowThreshold)
    }
  }

  Object.defineProperty(engine, PATCHED, { value: true })
  console.log('[serenity-hooks] 绑定轨迹会话的自动压缩已禁用（compaction engine 已接管；手动 /compact 保留）')
}

/**
 * 注册「绑定轨迹的会话不自动压缩」。
 *
 * 三个挂载点：`agent/created`（正常装配）、`agent/status=running`（热重载后的下一轮）、
 * `agent/pre-step`（引擎在首轮才可用的兜底）。全部只读事实、永不抛错。
 */
export function registerBoundSessionNoCompaction(ctx: Context): void {
  const warned = new Set<string>()
  const warnOnce = (key: string, message: string): void => {
    if (warned.has(key)) return
    warned.add(key)
    console.warn(`[serenity-hooks] ${message}`)
  }

  const guardForAgent = (agent: Agent): void => {
    try {
      const presets = hostService<AgentPresetsLike>(ctx, 'agentPresets')
      const service = presets?.serviceFor?.(agent, 'compaction')
      if (service !== null && typeof service === 'object') {
        installCompactionGuard(service as CompactionEngineLike, warnOnce)
      }
    } catch (error) {
      warnOnce(
        'install-failed',
        `绑定轨迹会话禁压缩的装配失败（不影响主流程）：${String((error as Error)?.message ?? error)}`,
      )
    }
  }

  ctx.on('agent/created', async (payload) => {
    guardForAgent(payload.agent)
  })
  ctx.on('agent/status', (payload) => {
    if (payload.status === 'running') guardForAgent(payload.agent)
  })
  ctx.on('agent/pre-step', async (payload, next) => {
    guardForAgent(payload.agent)
    return next()
  })
}
