/** 本插件提供 uiWorkspace；宿主 HMR 换入新客户端包时拆掉本插件 fiber，依赖它的 ui-conversation/ui-chat/ui-sidebar 级联重启后
 * conversation.composer.bar 会因 conversation 服务不可用而崩掉（输入框消失，直到整页刷新）。⇒ 拆 fiber 且不是在关页 ⇒ 直接刷新整页。 */

/** 刷新判定只需要的最小浏览器面（便于单测注入替身）。 */
export interface ReplaceReloadWindow {
  readonly location: { reload(): void }
  addEventListener(type: 'beforeunload' | 'pagehide', listener: () => void): void
}

/** web boot 加载屏在插件装配完成、UI mount 前一直挂在 #root 里；它缺席说明页面已经启动过（本次 apply 是 HMR 换入）。 */
export function isInitialBoot(doc: { querySelector(selector: string): unknown }): boolean {
  return doc.querySelector('[data-dsh-boot]') !== null
}

/**
 * 创建「插件 fiber 被替换 ⇒ 请求整页刷新」的触发器。
 * 页面自身正在卸载（关闭/刷新）时不触发，避免改写正常导航。
 * @param win - 浏览器窗口面。
 * @returns 在 fiber 拆除清理时调用。
 */
export function createReplaceReloader(win: ReplaceReloadWindow): () => void {
  let unloading = false
  win.addEventListener('beforeunload', () => { unloading = true })
  win.addEventListener('pagehide', () => { unloading = true })
  return () => {
    if (unloading) return
    ;(win as ReplaceReloadWindow & { __serenityReloadRequested?: boolean }).__serenityReloadRequested = true
    win.location.reload()
  }
}
