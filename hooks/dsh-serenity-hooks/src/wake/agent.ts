/**
 * wake/agent.ts — 取目标 agent 的唯一通路（live 优先 → 冷会话 resolveAgent → 无绑定判定）。
 */

import type { Agent } from '@deepseek-ai/dsh-agent'
import { listBoundSessionIds } from '../trajectory/bound.js'
import { hostAliveProbe } from '../trajectory/alive.js'
import { hostAgents, hostService } from '../host/access.js'
import type { HostSessionController } from './types.js'

/**
 * 取目标 agent：live 优先 → 冷会话走 sessionController.resolveAgent → 标题回退。
 * @param ctx 插件上下文
 * @param root CCC 根
 * @param dirName 目标认知轨迹目录名
 * @returns 命中返回 agent 与取得方式（how 进 lastResult，便于诊断）；未命中返回原因
 *   （原因带 `notReady` = **环境未就绪**而非投递失败，调用方**不得**据此记一次失败）
 *
 * 🔴 **前置条件：本轨迹名下必须有一条「未取代」的绑定记录**（2026-09-20 回源码答复 S151 实测）：
 * 选人是**遍历 `listBoundSessionIds(root, dirName)` 给出的 id**（按绑定时间倒序），**live 只是这条
 * 记录的一个加分项**——「绑定里的那条恰好 live ⇒ 直接注入」，否则走冷载入。
 * ⇒ **「有 live 会话」≠「有绑定」**：会话活着但该轨迹**零条未取代绑定**时，本函数**直接返回
 * `无绑定会话记录…`**（`send-now` / `send-later` 到点投递同此判据）。
 * 实证（2026-09-20）：S142 三条旧绑定于 **08:03** 被 `supersededAt` 取代（D69「同轨迹只留一条」），
 * 而当前载体的绑定**直到 17:05 那次 rebuild 才写入**（`queueRebuild` 内的 `appendBound(action:'rebuild')`）
 * ⇒ **10:42 的 `send-now` 落在这个窗口里** ⇒ 报"无绑定会话记录"（当时确有 live 会话）。
 * ⚠️ 已知**注释漂移**：本行上方"→ 标题回退"在函数体内**没有对应分支**（标题回退属 v1.29.2 R2，
 * 现行实现已只认绑定）；**仅登记，未改**（改它属 ACC 代码改动，须具名令）。
 */
export async function acquireWakeAgent(
  ctx: unknown,
  root: string,
  dirName: string,
): Promise<{ agent: Agent; how: string } | { error: string; notReady?: boolean; noBinding?: boolean }> {
  const agents = hostAgents(ctx)
  // 🔴 2026-10-20（owner 裁决）：**必须传探针**。缺省语义是"文件在就算绑定"，
  //    而归档只加 id、日志不动 ⇒ 已归档会话会被当成可用载体，CRO 每个 tick 都去
  //    `resolveAgent` 一条使用者早已收起来的会话，且**没有退出条件**。
  const ids = listBoundSessionIds(root, dirName, hostAliveProbe(ctx, root))
  for (const id of ids) {
    const live = agents?.get?.(id) as Agent | undefined
    if (live) return { agent: live, how: `live(bound ${id})` }
  }
  if (ids.length > 0) {
    const sc = hostService<HostSessionController>(ctx, 'sessionController')
    const resolved = sc?.resolveAgent
    if (typeof resolved !== 'function') {
      // 🔴 这是**环境未就绪**，不是投递失败（见 `WakeDeliveryResult.notReady` 的说明）：
      //    典型成因 = `dsh web` 刚重启，启动那一拍早于懒服务就绪 / 早于会话恢复。
      //    ⚠️ 文案必须**说真话**：旧文猜"headless profile？"是错的猜测（真因常常是重启窗口），
      //    实测把维护者都引偏过一次 ⇒ 两种成因都要说，并点明"下个 tick 会重试"。
      return {
        error:
          `宿主尚未就绪：目标会话未加载，且 sessionController 服务此刻不可用` +
          `（重启后的启动窗口，或本进程确实无该服务）——绑定 id: ${ids[0]}`,
        notReady: true,
      }
    }
    const id = ids[0] as string
    try {
      const out = await resolved.call(sc, id)
      if (out?.agent) return { agent: out.agent, how: `cold-resume(${id})` }
      return { error: `sessionController.resolveAgent 未返回 agent（${id}）: ${String(out?.error ?? '未知原因')}` }
    } catch (err) {
      return { error: `冷会话载入失败（${id}）: ${String((err as Error)?.message ?? err)}` }
    }
  }
  return {
    /**
     * 🔴 **文案改指真相源（2026-10-23，guard 实测报障）**：原写「`AGENT_SESSIONS/.bindings.json` 中无 X」，
     * 而 D172 之后绑定真相源 = **`<轨迹目录>/current.dsh_session_bind`**，`.bindings.json`
     * **已退役且不在盘上**（实测不存在）⇒ 照旧文案排查的人会去翻一个**不存在的文件**。
     */
    error:
      `无绑定会话记录（AGENT_SESSIONS/${dirName}/current.dsh_session_bind 不存在或无有效会话）` +
      `——目标轨迹需先被 trajectory use 激活过，或由 send-now 自动创建载体`,
    // 🆕 结构化判别符（2026-10-16，owner 令）：**不靠匹配错误文案**来分流。
    //    文案会漂（本仓已多次因"靠一句话给状态命名"翻车，见 D131），而"这条轨迹
    //    在绑定表里一条记录都没有"是一个**明确的判据结果** ⇒ 必须由产生它的地方显式标出。
    noBinding: true,
  }
}
