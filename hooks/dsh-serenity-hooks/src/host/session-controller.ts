/**
 * host/session-controller.ts — 宿主 sessionController 的最小类型面（从 wake/types.ts 下沉：
 * trajectory/carrier-create.ts 需要它，而 trajectory 只可 import kernel/host 与宿主包）。
 */

import type { Agent } from '@deepseek-ai/dsh-agent'

/** 宿主 sessionController 的最小形态（`resolveAgent`：live 优先，否则 resume） */
export interface HostSessionController {
  resolveAgent?: (sessionId: string) => Promise<{ agent?: Agent; error?: unknown }>
  /**
   * 🆕 `send-now` 的「无活跃 dsh 会话 ⇒ 就地建一条」通路。
   *
   * 语义逐字取自宿主 `.d.ts`：*"Create or idempotently adopt one ordinary Session."*
   * —— **idempotently adopt** 是关键：同一 `sessionId` 重复调用**不会**建出第二条，
   * 且会把已有的那条 adopt 进来 ⇒ 本路径天然可重入，不必自造"先查再建"的竞态窗口。
   *
   * 🔴 **`workspaceId` 与 `cwd` 互斥**（宿主显式拒绝两者同传：
   * `session.create accepts workspaceId or cwd, not both`）。
   * 传 `workspaceId` ⇒ 宿主走 `if (workspace !== void 0) await workspace.attachSession(...)`
   * 那条分支（= **用户操作的同一条**）；传 `cwd` ⇒ 不挂工作区。
   */
  create?: (request: { workspaceId?: string; cwd?: string; sessionId?: string; agentPreset?: string }) => Promise<{ sessionId?: string; agentPreset?: string }>
}
