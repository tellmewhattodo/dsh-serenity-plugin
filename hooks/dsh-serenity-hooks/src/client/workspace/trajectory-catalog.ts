/**
 * client/workspace/trajectory-catalog.ts — CCC 工作区的活跃轨迹清单（侧边栏轨迹主体视图）
 *
 * 服务端 `/serenity/trajectory-catalog?workspace=<path>` 按工作区路径解析 CCC 根，
 * 返回该 CCC 的全部活跃轨迹（含暂无载体的条目）。本模块只取数与纯投影：
 * `trajectoryRowsByWorkspace` 把「这个工作区每条轨迹载体的行身份」（root/dirName/code/name/pinned）
 * 交给树推导 —— 轨迹行据此挂 trajectory 目标族右键菜单、按轨迹级置顶排前；
 * 非 CCC 或取数失败不出现在 Map 里 ⇒ 树推导保持宿主原样。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { TRAJECTORY_CHANGED_EVENT } from './trajectory-actions.js'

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

const ENDPOINT = '/serenity/trajectory-catalog'

/** 拉一个工作区的轨迹清单；读失败返回 `null`（调用方保留上一轮，⛔ 不当作"非 CCC"）。 */
export async function fetchTrajectoryCatalog(workspacePath: string): Promise<TrajectoryCatalog | null> {
  try {
    const res = await fetch(`${ENDPOINT}?workspace=${encodeURIComponent(workspacePath)}`, {
      headers: { accept: 'application/json' },
    })
    if (!res.ok) return null
    const raw = await res.json() as { root?: unknown; trajectories?: unknown }
    const root = typeof raw.root === 'string' && raw.root !== '' ? raw.root : null
    const list = Array.isArray(raw.trajectories) ? raw.trajectories as TrajectoryCatalogEntry[] : []
    const trajectories = list.filter((t) => typeof t?.dirName === 'string' && t.dirName !== '')
    return { root, trajectories }
  } catch {
    return null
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
      })
    }
    out.set(workspace.workspaceId, rows)
  }
  return out
}

/** 工作区 → 活跃轨迹载体 id 集合（由行身份投影；非 CCC 工作区不在 Map 里）。 */
export function carrierIdsFromRows(rows: TrajectoryRowMap): Map<string, Set<SessionId>> {
  const out = new Map<string, Set<SessionId>>()
  for (const [workspaceId, bySession] of rows) out.set(workspaceId, new Set(bySession.keys()))
  return out
}

/** 全部 CCC 工作区的轨迹行按会话 id 合并（flat 视图用；会话 id 全局唯一，不会撞）。 */
export function trajectoryRowsBySession(rows: TrajectoryRowMap): Map<SessionId, TrajectoryRowView> {
  const out = new Map<SessionId, TrajectoryRowView>()
  for (const bySession of rows.values()) {
    for (const [sessionId, row] of bySession) out.set(sessionId, row)
  }
  return out
}

/**
 * 按工作区拉取轨迹清单，30 秒轮询（待唤醒/名称/存续会变），并监听
 * `serenity-trajectory-changed` 立即重取（置顶/改名/归档之后不必等下一拍）。
 * 任一次读失败保留上一轮该工作区的数据（「读不到 ⛔ 不等于不存在」）。
 */
export function useTrajectoryCatalogs(workspaces: readonly WorkspaceView[]): ReadonlyMap<string, TrajectoryCatalog> {
  const [catalogs, setCatalogs] = useState<ReadonlyMap<string, TrajectoryCatalog>>(() => new Map())
  const signature = workspaces.map(w => `${w.workspaceId}\u0000${w.path}`).join('\u0001')
  const latest = useRef(workspaces)
  latest.current = workspaces

  useEffect(() => {
    let cancelled = false
    const load = async (): Promise<void> => {
      const ws = latest.current
      const next = new Map<string, TrajectoryCatalog>()
      await Promise.all(ws.map(async (w) => {
        const catalog = await fetchTrajectoryCatalog(w.path)
        if (catalog !== null) next.set(w.workspaceId, catalog)
      }))
      if (cancelled) return
      setCatalogs((prev) => {
        const merged = new Map<string, TrajectoryCatalog>()
        for (const w of ws) {
          const fresh = next.get(w.workspaceId)
          if (fresh !== undefined) merged.set(w.workspaceId, fresh)
          else {
            const old = prev.get(w.workspaceId)
            if (old !== undefined) merged.set(w.workspaceId, old)
          }
        }
        return merged
      })
    }
    void load()
    const timer = window.setInterval(() => { void load() }, 30_000)
    const onChanged = (): void => { void load() }
    window.addEventListener(TRAJECTORY_CHANGED_EVENT, onChanged)
    return () => {
      cancelled = true
      window.clearInterval(timer)
      window.removeEventListener(TRAJECTORY_CHANGED_EVENT, onChanged)
    }
  }, [signature])

  return catalogs
}

/** SessionTree / FlatList 消费的组合 hook：工作区的轨迹行身份表。 */
export function useTrajectoryRows(workspaces: readonly WorkspaceView[]): TrajectoryRowMap {
  const catalogs = useTrajectoryCatalogs(workspaces)
  return useMemo(() => trajectoryRowsByWorkspace(workspaces, catalogs), [workspaces, catalogs])
}
