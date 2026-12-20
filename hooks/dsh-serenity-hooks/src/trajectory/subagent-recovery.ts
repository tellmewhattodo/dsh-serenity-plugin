/**
 * trajectory/subagent-recovery.ts — 重启后被打断的 subagent 会话：找它所在子智能体树的根
 *
 * 宿主 `sessionController.resolveAgent` 对 `origin:'subagent'` 的冷会话直接拒绝
 * （`is owned by subagent routing`，并提示 "use subagent delivery for this child session"）。
 * 子会话只能经它的子智能体树根恢复投递（`subagents.sendMessage(rootAgent, childId, …)`）——
 * 本模块负责沿日志头部的 `parentSession` 链找到那个根。
 */

export interface SessionHeaderLike {
  id?: string
  origin?: string
  parentSession?: string
}

export type SessionHeaderReader = (sessionId: string) => Promise<SessionHeaderLike | null>

/**
 * 从一条会话沿 `parentSession` 走到所在 subagent 树的根（第一个非 `origin:'subagent'` 的祖先）。
 *
 * @returns 起点是 subagent 且链可走通 ⇒ 树根的 session id；起点不是 subagent、链断或成环 ⇒ null
 */
export async function resolveSubagentRootId(sessionId: string, readHeader: SessionHeaderReader): Promise<string | null> {
  if (typeof sessionId !== 'string' || sessionId === '') return null
  const seen = new Set<string>()
  let cur = sessionId
  let sawSubagent = false
  while (true) {
    if (cur === '' || seen.has(cur)) return null
    seen.add(cur)
    const header = await readHeader(cur)
    if (header === null) return null
    if (header.origin !== 'subagent') {
      if (!sawSubagent) return null
      return typeof header.id === 'string' && header.id !== '' ? header.id : cur
    }
    sawSubagent = true
    const parent = typeof header.parentSession === 'string' ? header.parentSession : ''
    if (parent === '') return null
    cur = parent
  }
}

/** 宿主 sessionController 拒绝 subagent 会话时的标志性文案（host 提示改走 subagent delivery） */
export function isSubagentOwnershipError(error: unknown): boolean {
  const text = error instanceof Error
    ? error.message
    : error !== null && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string'
      ? (error as { message: string }).message
      : String(error ?? '')
  return text.includes('owned by subagent routing')
}
