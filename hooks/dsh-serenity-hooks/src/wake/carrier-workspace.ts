/**
 * wake/carrier-workspace.ts — 载体工作区挂接与存量补挂（就地建载体、挂工作区、按路径找工作区、一次性修复）。
 * （2026-12-29 重构：createAndBindTarget 与其专用助手下沉到 trajectory/carrier-create.ts；
 *   本文件保留存量补挂，并 re-export createAndBindTarget 以维持 wake/scheduler 的公共面。）
 */

import { listActiveTrajectories } from '../trajectory/core.js'
import { hostAliveProbe } from '../trajectory/alive.js'
import { workspaceRegistryOf, listWorkspaces, findWorkspaceByPath } from '../trajectory/carrier-create.js'

export { createAndBindTarget } from '../trajectory/carrier-create.js'

/**
 * 补挂存量：**未进任何工作区**的轨迹载体会话，按它所在 CCC 的工作区补挂回来（续 769）。
 *
 * 为什么需要这一手：DSH 0.4.0-rc.1 起 `Workspace` 记录不再带 `path`，续 768 修前
 * `findWorkspaceByPath` 恒 undefined ⇒ send-now / 活化 / 硬重建建的载体走 `{ cwd }` 分支、
 * 从不进任何工作区的 `sessionIds` ⇒ 侧栏落在「未分组」。修代码只管新会话；**已经落组的
 * 存量**要有人补挂 —— 否则它们永远留在未分组（宿主没有"按目录自动归属"的路径：归属真相
 * 只有工作区记录的 `sessionIds`）。
 *
 * 判据边界（只动我们自己的载体，不碰别人的会话）：
 *  - 只看**有绑定**（`current.dsh_session_bind`）且**活得起来**（`hostAliveProbe`）的载体会话；
 *  - 目标工作区 = 按 CCC 根经 `workspaceDirectoryOf` 匹配到的那一个（同一判据，不另写）；
 *  - 已被任一工作区记账 ⇒ 跳过（幂等：宿主 `attachSession` 本身也幂等，这里省一次写）。
 *
 * ⚠️ 失败不抛：回执写进 tick 日志（同族 `attachToWorkspace` 的口径）。
 *
 * @param ctx 插件上下文
 * @param root CCC 根
 * @returns 追加到 tick 日志的行（空数组 = 无事可做）
 */
/**
 * 本进程已经做过一次补挂的 CCC 根（**一次性存量修复**：每个根只扫一遍，不每 tick 重复付 IO）。
 *
 * 为什么不每次都扫：本仓踩过「每 tick 对全部轨迹同步读盘 ⇒ 事件循环被卡」的先例（cleanup.ts 头注）。
 * 根因已在 `workspaceDirectoryOf` 修掉，这一手只负责**回收已经落未分组的存量**；扫过一轮就够。
 */
const carrierWorkspaceRepairDone = new Set<string>()

/** 测试用：清掉"已扫过"的根（进程级状态，用例之间必须复位） */
export function __resetCarrierWorkspaceRepairForTest(): void {
  carrierWorkspaceRepairDone.clear()
}

export async function repairCarrierWorkspaceAttach(ctx: unknown, root: string): Promise<string[]> {
  const log: string[] = []
  if (carrierWorkspaceRepairDone.has(root)) return log
  const registry = workspaceRegistryOf(ctx)
  const workspaces = listWorkspaces(ctx)
  if (registry === undefined || workspaces === undefined) return log
  const ws = findWorkspaceByPath(registry, workspaces, root)
  if (ws === undefined || typeof ws.attachSession !== 'function') return log
  const accounted = new Set<string>()
  for (const w of workspaces) {
    for (const id of w.sessionIds ?? []) accounted.add(id)
  }
  let carriers: Array<{ dirName: string; carrierSessionId: string | null; carrierAlive: boolean | null }>
  try {
    carriers = listActiveTrajectories(root, hostAliveProbe(ctx, root))
  } catch {
    return log
  }
  let failed = 0
  for (const s of carriers) {
    const sid = s.carrierSessionId
    if (sid === null || s.carrierAlive !== true || accounted.has(sid)) continue
    try {
      await ws.attachSession(sid)
      accounted.add(sid)
      log.push(`· ${root}: 载体会话 ${sid}（${s.dirName}）补挂工作区 ${typeof ws.id === 'string' && ws.id !== '' ? ws.id : ''}`)
    } catch (err) {
      failed += 1
      log.push(`· ${root}: 载体会话 ${sid}（${s.dirName}）补挂失败: ${String((err as Error)?.message ?? err)}`)
    }
  }
  if (failed === 0) carrierWorkspaceRepairDone.add(root)
  return log
}
