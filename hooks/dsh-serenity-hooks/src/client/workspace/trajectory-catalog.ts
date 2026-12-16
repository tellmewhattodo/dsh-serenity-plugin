/**
 * client/workspace/trajectory-catalog.ts — CCC 工作区的活跃轨迹清单（侧边栏轨迹主体视图）
 *
 * 服务端 `/serenity/trajectory-catalog?workspace=<path>` 按工作区路径解析 CCC 根，
 * 返回该 CCC 的全部活跃轨迹（含暂无载体的条目）。本模块只取数与纯投影：
 * `carrierIdsByWorkspace` 把「这个工作区的轨迹载体集合」交给树推导过滤非轨迹会话；
 * 非 CCC 或取数失败不出现在 Map 里 ⇒ 树推导保持宿主原样。
 */
import { useEffect, useMemo, useRef, useState } from 'react'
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
}

export interface TrajectoryCatalog {
  root: string | null
  trajectories: TrajectoryCatalogEntry[]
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
 * 工作区 → 活跃轨迹的载体会话 id 集合。
 * 只包含「服务端确认是 CCC（root 非空）」且成功取到清单的工作区；其余工作区不在 Map 里。
 */
export function carrierIdsByWorkspace(
  workspaces: readonly WorkspaceView[],
  catalogs: ReadonlyMap<string, TrajectoryCatalog>,
): Map<string, Set<SessionId>> {
  const out = new Map<string, Set<SessionId>>()
  for (const workspace of workspaces) {
    const catalog = catalogs.get(workspace.workspaceId)
    if (catalog === undefined || catalog.root === null) continue
    const ids = new Set<SessionId>()
    for (const entry of catalog.trajectories) {
      if (entry.carrierSessionId !== null && entry.carrierSessionId !== '') {
        ids.add(entry.carrierSessionId as SessionId)
      }
    }
    out.set(workspace.workspaceId, ids)
  }
  return out
}

/**
 * 按工作区拉取轨迹清单，30 秒轮询（待唤醒/名称/存续会变）；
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
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [signature])

  return catalogs
}

/** SessionTree 消费的组合 hook：工作区 → 载体会话集合。 */
export function useTrajectoryCarrierSets(
  workspaces: readonly WorkspaceView[],
): ReadonlyMap<string, ReadonlySet<SessionId>> {
  const catalogs = useTrajectoryCatalogs(workspaces)
  return useMemo(() => carrierIdsByWorkspace(workspaces, catalogs), [workspaces, catalogs])
}
