/**
 * client/workspace/trajectory-catalog.ts — 侧边栏轨迹清单的数据与纯投影
 *
 * 数据源是服务端 typert remote stream `serenityTrajectory/catalog`（帧与订阅在
 * `../trajectory-catalog-stream.ts`）；本模块只放类型与纯投影：
 * `trajectoryRowsByWorkspace` 把「这个工作区每条轨迹载体的行身份」（root/dirName/code/name/pinned/nextWakeAt）
 * 交给树推导 —— 轨迹行据此挂 trajectory 目标族右键菜单、按轨迹级置顶排前、画第二行；
 * 非 CCC 或取数失败不出现在 Map 里 ⇒ 树推导保持宿主原样。
 */
import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

export interface TrajectoryCatalogEntry {
  dirName: string
  code: string
  name: string
  carrierSessionId: string | null
  carrierAlive: boolean | null
  ageDays: number
  hasSessionMd: boolean
  nextWakeAt?: string | null
  pendingWakes?: number
  cro?: boolean
  hasPrompt?: boolean
  resident?: boolean
  model?: string
  /** 轨迹级置顶（与宿主 session pin 是两套）；缺省 = 未置顶 */
  pinned?: boolean
}

export interface TrajectoryCatalog {
  root: string | null
  trajectories: TrajectoryCatalogEntry[]
}

/**
 * 一条轨迹行的身份：树推导把它挂到 `SessionNode.trajectory`，`SessionNodeItem` 据此把右键菜单
 * 目标从宿主的 `session` 族切到 `trajectory` 族（并把会话的 hover 槽与双击改名让位给轨迹动作）。
 */
export interface TrajectoryRowView {
  readonly root: string
  readonly dirName: string
  readonly code: string
  readonly name: string
  readonly pinned: boolean
  /** 下一次在办唤醒（ISO）；缺席 = 服务端没给这一维 */
  readonly nextWakeAt?: string | null
}

/** 工作区 → （载体宿主会话 id → 轨迹行身份）。只有 CCC 且取到清单的工作区有键。 */
export type TrajectoryRowMap = ReadonlyMap<string, ReadonlyMap<SessionId, TrajectoryRowView>>

/** 右键菜单 `trajectory` 目标族的值（声明合并见文件尾）。 */
export type TrajectoryTargetValue = TrajectoryRowView & { readonly carrierSessionId: string }

declare module '@deepseek-ai/dsh-client-ui-context-menu/client' {
  interface ContextMenuTargetMap {
    /** 侧边栏轨迹行：轨迹生命周期动作（置顶/重命名/复制标识/归档/详情）的显式目标 */
    trajectory: TrajectoryTargetValue
  }
}

/**
 * 工作区 → 轨迹行身份（只含有载体的条目：无载体的轨迹在侧边栏没有行可挂）。
 * 只包含「服务端确认是 CCC（root 非空）」且成功取到清单的工作区；其余工作区不在 Map 里。
 */
export function trajectoryRowsByWorkspace(
  workspaces: readonly WorkspaceView[],
  catalogs: ReadonlyMap<string, TrajectoryCatalog>,
): Map<string, ReadonlyMap<SessionId, TrajectoryRowView>> {
  const out = new Map<string, ReadonlyMap<SessionId, TrajectoryRowView>>()
  for (const workspace of workspaces) {
    const catalog = catalogs.get(workspace.workspaceId)
    if (catalog === undefined || catalog.root === null) continue
    const rows = new Map<SessionId, TrajectoryRowView>()
    for (const entry of catalog.trajectories) {
      if (entry.carrierSessionId === null || entry.carrierSessionId === '') continue
      rows.set(entry.carrierSessionId as SessionId, {
        root: catalog.root,
        dirName: entry.dirName,
        code: entry.code !== '' ? entry.code : entry.dirName,
        name: entry.name !== '' ? entry.name : entry.dirName,
        pinned: entry.pinned === true,
        ...(entry.nextWakeAt === undefined ? {} : { nextWakeAt: entry.nextWakeAt }),
      })
    }
    out.set(workspace.workspaceId, rows)
  }
  return out
}

/** 全部 CCC 工作区的轨迹行按会话 id 合并（flat 视图用；会话 id 全局唯一，不会撞）。 */
export function trajectoryRowsBySession(rows: TrajectoryRowMap): Map<SessionId, TrajectoryRowView> {
  const out = new Map<SessionId, TrajectoryRowView>()
  for (const bySession of rows.values()) {
    for (const [id, row] of bySession) out.set(id, row)
  }
  return out
}

/**
 * 认知容器（CCC）判定：服务端确认的 CCC 根非空，即该工作区是认知容器。
 * 读取轨迹清单的同一份事实，避免侧栏另算一遍。
 */
export function isCognitiveContainer(
  catalogs: ReadonlyMap<string, TrajectoryCatalog>,
  workspaceId: string,
): boolean {
  const catalog = catalogs.get(workspaceId)
  return catalog !== undefined && catalog.root !== null
}

/** 当前工作区集合里所有认知容器（CCC）的 id 集。 */
export function cognitiveContainerWorkspaceIds(
  catalogs: ReadonlyMap<string, TrajectoryCatalog>,
): ReadonlySet<string> {
  const ids = new Set<string>()
  for (const [workspaceId, catalog] of catalogs) {
    if (catalog.root !== null) ids.add(workspaceId)
  }
  return ids
}
