/**
 * wake/sidecar-phase.ts — Sidecar 注入投递与每 tick 的常驻子进程对账阶段。
 */

import type { UserMessage } from '@deepseek-ai/dsh-session'
import type { Agent } from '@deepseek-ai/dsh-agent'
import {
  reconcileSidecars,
  type SidecarInjectInput,
  type SidecarInjectResult,
} from '../sidecar/manager.js'
import { toMessage, makeInjection } from '../kernel/injection.js'
import { acquireWakeAgent } from './agent.js'
import { buildSidecarInjectText } from './wake-texts.js'

/**
 * 投递一条 Sidecar 注入（owner 2026-12-23 裁：缺省 wake-now —— 在跑 steer 插入当前轮，
 * 空闲 followup 立即起轮；`next-turn` 则排队）。
 *
 * 复用 {@link acquireWakeAgent}（live 优先 → 冷载入）这一条取人通路；与 CRO 的 `next-turn`
 * 固定口径不同，本路径按 `agent.status` 分流（与 `send-now` 同一判据）：
 *   · 空闲 ⇒ followup（宿主同步置 running ⇒ 立即起轮）
 *   · 在跑 ⇒ steer（当场插入当前轮）
 *   · steer 抛错 ⇒ 退回 followup（宁可排队，不可静默丢消息）
 * `notice:true`（Sidecar 连续早退的机械通知）原样发送正文，不套 `[Sidecar]` 消息模板。
 */
export async function deliverSidecarInjection(
  ctx: unknown,
  input: SidecarInjectInput,
): Promise<SidecarInjectResult> {
  let acquired: Awaited<ReturnType<typeof acquireWakeAgent>>
  try {
    acquired = await acquireWakeAgent(ctx, input.root, input.dirName)
  } catch (err) {
    return { ok: false, detail: `Sidecar 投递取人失败：${String((err as Error)?.message ?? err)}` }
  }
  if ('error' in acquired) return { ok: false, detail: acquired.error, notReady: acquired.notReady === true }
  const text =
    input.notice === true
      ? input.text
      : buildSidecarInjectText(input.dirName, input.text, input.reason)
  const summary =
    input.notice === true ? `Sidecar 待修（${input.dirName}）` : `Sidecar 消息（${input.dirName}）`
  const make = (): UserMessage =>
    toMessage(
      makeInjection({
        origin: 'acc',
        form: 'notice',
        summary,
        text,
        delivery: input.delivery,
      }),
    )
  const agent = acquired.agent as Agent & {
    status?: string
    steer?: (msg: UserMessage) => void
    followup?: (msg: UserMessage) => void
  }
  if (input.delivery === 'next-turn') {
    try {
      if (typeof agent.followup !== 'function') {
        return { ok: false, detail: `投递失败（${acquired.how}）：目标没有 followup 方法` }
      }
      agent.followup(make())
      return { ok: true, how: 'followup', detail: `已投递（${acquired.how}；next-turn ⇒ followup）` }
    } catch (err) {
      return { ok: false, detail: `投递失败（${acquired.how}）: ${String((err as Error)?.message ?? err)}` }
    }
  }
  if (agent.status === 'idle') {
    try {
      if (typeof agent.followup !== 'function') {
        return { ok: false, detail: `投递失败（${acquired.how}）：目标空闲但无 followup 方法` }
      }
      agent.followup(make())
      return { ok: true, how: 'followup', detail: `已即时投递（${acquired.how}；目标空闲 ⇒ followup 立即起轮）` }
    } catch (err) {
      return { ok: false, detail: `投递失败（${acquired.how}）: ${String((err as Error)?.message ?? err)}` }
    }
  }
  try {
    if (typeof agent.steer !== 'function') throw new Error('目标没有 steer 方法')
    agent.steer(make())
    return { ok: true, how: 'steer', detail: `已即时注入（${acquired.how}；目标在跑 ⇒ steer 当场插入）` }
  } catch (err) {
    try {
      if (typeof agent.followup !== 'function') throw err
      agent.followup(make())
      return {
        ok: true,
        how: 'followup',
        detail: `已投递（${acquired.how}；steer 不可用 ⇒ 退回 followup）: ${String((err as Error)?.message ?? err)}`,
      }
    } catch (err2) {
      return {
        ok: false,
        detail:
          `投递失败（${acquired.how}）：steer 与 followup 均失败: ` +
          `${String((err as Error)?.message ?? err)} / ${String((err2 as Error)?.message ?? err2)}`,
      }
    }
  }
}

/**
 * Sidecar 阶段（每 tick 一次）：对账常驻子进程（启动 / 停止 / 文件变化重启）。
 * 机械旁路容忍：整体 try/catch，失败只记一行 tick 日志。
 */
export async function runSidecarPhase(ctx: unknown, root: string, log: string[]): Promise<void> {
  try {
    await reconcileSidecars(root, (input) => deliverSidecarInjection(ctx, input), log)
  } catch (err) {
    log.push(`· ${root}: Sidecar 阶段整体失败（已忽略，不影响既有链路）：${String((err as Error)?.message ?? err)}`)
  }
}
