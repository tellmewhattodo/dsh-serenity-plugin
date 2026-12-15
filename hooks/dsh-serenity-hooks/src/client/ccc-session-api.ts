/**
 * ccc-session-api.ts — 查一个宿主会话是否落在某个 CCC 里（客户端粘贴落盘闸门用）。
 *
 * 判据复用服务端 `/serenity/status?sessionId=` 的 `root`（与状态面板/侧边栏同源），
 * 不在这里另算 cwd。失败一律返回 `false`（交还 DSH 原生处理，⛔ 不误伤非 CCC 会话）。
 */

export async function fetchSessionInCcc(sessionId: string): Promise<boolean> {
  try {
    const res = await fetch(`/serenity/status?sessionId=${encodeURIComponent(sessionId)}`, {
      headers: { accept: 'application/json' },
    })
    if (!res.ok) return false
    const body = (await res.json()) as { root?: unknown }
    return typeof body.root === 'string' && body.root !== ''
  } catch {
    return false
  }
}
