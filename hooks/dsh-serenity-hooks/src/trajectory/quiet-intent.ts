/**
 * quiet-intent.ts — 空闲 quiet rebuild 的"武装"状态（ACC 侧机械判据，owner 2026-12-23 令）
 *
 * 背景：旧形态把 quiet 作为 `trajectory rebuild --quiet` 的模型参数。实测
 * （2026-12-23，prod-bug-227319）模型在「上下文压力交接」的主动 rebuild 上自己
 * 附加了 --quiet ⇒ 主动 rebuild 被注入 idle 锚点与「待命」steer，新载体不续工。
 * 判据：主动 vs 空闲是 ACC 机械事实（调度器是否刚注入空闲提示），不是模型该猜的开关
 * ⇒ 删除 `--quiet` 参数；调度器注入空闲提示成功后 arm(sessionId)，`trajectory rebuild`
 * 消费该 arm 决定 quiet，其余情况一律按主动 rebuild 续工。
 *
 * 界：armed 只对「下一次该会话的 rebuild 调用」有效，一次性消费；turn 结束未调用
 * 则由 turn-stopping 清掉，另有 10 分钟 TTL 兜底（模型卡住时不会无限期污染未来调用）。
 */

const quietIntents = new Map<string, number>()

/** 空闲提示注入成功后的武装有效期（毫秒） */
export const QUIET_INTENT_TTL_MS = 10 * 60_000

/** 调度器成功注入空闲 quiet 提示后调用：该会话的下一次 rebuild 才是 quiet */
export function armQuietRebuildIntent(sessionId: string, now = Date.now()): void {
  if (sessionId === '') return
  quietIntents.set(sessionId, now)
}

/** 取出并消费武装（一次性）。过期的武装视为不存在 */
export function takeQuietRebuildIntent(sessionId: string, now = Date.now()): boolean {
  const armedAt = quietIntents.get(sessionId)
  if (armedAt === undefined) return false
  quietIntents.delete(sessionId)
  return now - armedAt <= QUIET_INTENT_TTL_MS
}

/** 清掉武装（turn 结束未 rebuild / 测试复位等） */
export function clearQuietRebuildIntent(sessionId: string): void {
  quietIntents.delete(sessionId)
}

/** 测试/诊断：当前是否已武装 */
export function isQuietRebuildIntentArmed(sessionId: string, now = Date.now()): boolean {
  const armedAt = quietIntents.get(sessionId)
  if (armedAt === undefined) return false
  return now - armedAt <= QUIET_INTENT_TTL_MS
}

/** 测试：清空全部武装 */
export function __resetQuietRebuildIntentsForTest(): void {
  quietIntents.clear()
}
