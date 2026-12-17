/**
 * client/workspace/trajectory-actions.ts — 轨迹级动作的客户端写入口（2026-12-16；2026-12-17 改流推）
 *
 * 唯一写通道 = POST `/serenity/trajectory-action`（带 `x-serenity-ui` 头）。
 * 写成功后服务端经 `serenityTrajectory/catalog` 流推一帧更新 ⇒ 客户端**不再自己造刷新事件**。
 */
export type TrajectoryActionName = 'pin' | 'unpin' | 'rename' | 'archive'

/** 发一次轨迹动作；非 2xx 抛出带服务端原因的 Error（菜单的 failureLabel 据此给失败提示）。 */
export async function postTrajectoryAction(input: {
  root: string
  dirName: string
  action: TrajectoryActionName
  name?: string
}): Promise<void> {
  await postAction(input)
}

/**
 * 「创建并绑定轨迹」：普通会话行右键触发，服务端建目录并写 `current.dsh_session_bind`。
 * @param input - 所属 CCC 根、会话 id、可选描述（缺省由服务端用会话标题）。
 */
export async function postCreateAndBindTrajectory(input: {
  root: string
  sessionId: string
  desc?: string
}): Promise<void> {
  await postAction({ action: 'createAndBind', ...input })
}

async function postAction(input: Record<string, unknown>): Promise<void> {
  const res = await fetch('/serenity/trajectory-action', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json', 'x-serenity-ui': '1' },
    body: JSON.stringify(input),
  })
  if (res.ok) return
  let message = `HTTP ${res.status}`
  try {
    const body = await res.json() as { error?: unknown }
    if (typeof body.error === 'string' && body.error !== '') message = body.error
  } catch {
    /* 非 JSON 响应体 ⇒ 保留状态码 */
  }
  throw new Error(message)
}

/**
 * 复制文本到剪贴板。
 *
 * 为什么不用宿主的 `writeClipboard`（`@deepseek-ai/dsh-client-ui-primitives/client`）：
 * 那个包在**模块加载时**就读 `window` ⇒ 在 node 测试环境直接 `ReferenceError`，整份 client 模块
 * 无法被不需要 DOM 的用例引用。这里只在调用时碰浏览器 API；异步剪贴板不可用 ⇒ 回落 execCommand。
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText !== undefined) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    /* 非安全上下文或权限被拒 ⇒ 回落 execCommand */
  }
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    return ok
  } catch {
    return false
  }
}
