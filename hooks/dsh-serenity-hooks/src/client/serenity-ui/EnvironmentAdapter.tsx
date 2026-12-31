/**
 * EnvironmentAdapter — 宿主 Session 面板 environment.row 槽位的 Serenity 环境卡片。
 *
 * 会话/工作区/投影都取宿主 slot 标准 props；状态与工作树数据仍走 dsp 同源路由：
 * GET /serenity/status?sessionId=...、GET /serenity/session-worktrees。
 */

import * as React from 'react'
import type {} from '@deepseek-ai/dsh-client-ui-session-panel/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceSnapshot } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { EnvironmentRows } from './EnvironmentRows.js'
import type { Issue, Repository, Trajectory } from './types.js'
import { worktreesOf } from './worktree-projection.js'

interface StatusTrajectory {
  dirName: string
  sessionId: string
  /** 服务端计算的显示名（`name.md` 优先，否则目录名 desc／编码）。 */
  name?: string
  uid: string | null
  ageDays: number
  hasSessionMd: boolean
  carrierSessionId?: string | null
  carrierAlive?: boolean | null
}

interface StatusWire {
  root: string | null
  accVersion: string
  safeModeOn: boolean
  trajectories?: StatusTrajectory[]
}

interface EnvironmentSnapshot extends StatusWire {
  issues?: Issue[]
  repositories?: Repository[]
  canQuery?: boolean
}

type ProjectionReader = (key: string) => unknown

function displayNameOf(dirName: string): string {
  const parts = dirName.split('--')
  if (/^\d{4}-\d{2}-\d{2}$/.test(parts[0] ?? '')) {
    return parts.slice(2).join(' · ').trim() || parts[1] || dirName
  }
  return dirName
}

function trajectoryOf(entry: StatusTrajectory): Trajectory {
  const code = entry.uid ?? (entry.sessionId || entry.dirName)
  return {
    code,
    name: entry.name ?? displayNameOf(entry.dirName),
    dirName: entry.dirName,
    ageDays: entry.ageDays,
    hasSessionMd: entry.hasSessionMd,
    sessionId: entry.sessionId,
    uid: entry.uid,
    carrierSessionId: entry.carrierSessionId ?? null,
    carrierAlive: entry.carrierAlive ?? null,
  }
}

export function EnvironmentAdapter(props: PropsRuntime<'conversation.session.panel.environment.row'>): React.JSX.Element | null {
  const { sessionId } = props
  const readProjection = props.useProjection as unknown as ProjectionReader
  const workingDirectory = readProjection('workingDirectory')
  const timeline = readProjection('timeline')
  const worktrees = worktreesOf(readProjection('worktree'))
  const sessionCwd = props.useSessions((snapshot: SessionListState) => snapshot.byId[sessionId]?.cwd)
  const sessionTitle = props.useSessions((snapshot: SessionListState) => snapshot.byId[sessionId]?.displayTitle ?? '')
  const workspace = props.useWorkspaces((snapshot: WorkspaceSnapshot) =>
    snapshot.items.find(item => item.sessionIds.includes(sessionId)))
  const cwd = typeof workingDirectory === 'string' && workingDirectory !== ''
    ? workingDirectory
    : sessionCwd
  const [status, setStatus] = React.useState<StatusWire | null>(null)
  const [snapshot, setSnapshot] = React.useState<EnvironmentSnapshot | null>(null)
  const [refreshingIssue, setRefreshingIssue] = React.useState(false)

  React.useEffect(() => {
    const controller = new AbortController()
    fetch(`/serenity/status?sessionId=${encodeURIComponent(sessionId)}`, {
      headers: { accept: 'application/json' }, signal: controller.signal, cache: 'no-store',
    }).then(async (response) => {
      if (!response.ok) return
      const data = await response.json() as StatusWire
      if (!controller.signal.aborted) setStatus(data)
    }).catch(() => { /* optional panel section */ })
    return () => controller.abort()
  }, [sessionId])

  const trajectoryEntry = status?.trajectories?.find(item => item.carrierSessionId === sessionId)
  const dirName = trajectoryEntry?.dirName ?? null
  const workspaceId = workspace?.workspaceId ?? null
  const scopeKey = JSON.stringify([workspaceId, sessionId, cwd, status?.root ?? null, dirName])

  React.useEffect(() => {
    const controller = new AbortController()
    setSnapshot(null)
    if (workspaceId === null || cwd === undefined || status?.root === null || status?.root === undefined || dirName === null) {
      return () => controller.abort()
    }
    const params = new URLSearchParams({ workspaceId, sessionId, binding: dirName })
    fetch(`/serenity/session-worktrees?${params}`, {
      headers: { 'x-serenity-ui': '1', accept: 'application/json' },
      signal: controller.signal, cache: 'no-store', credentials: 'same-origin', redirect: 'error',
    }).then(async (response) => {
      if (response.status !== 200) return
      const data = await response.json() as EnvironmentSnapshot
      if (!controller.signal.aborted) setSnapshot(data)
    }).catch(() => { /* optional environment data */ })
    return () => controller.abort()
    // scopeKey captures every input that changes the request.
  }, [scopeKey])

  const trajectory = trajectoryEntry ? trajectoryOf(trajectoryEntry) : null
  const project = workspace?.path.split(/[\\/]/).filter(Boolean).pop() ?? 'Serenity'
  const active = status?.root !== null && status?.root !== undefined
  const canQuery = snapshot?.canQuery === true && (snapshot.issues?.length ?? 0) === 1

  async function refreshIssue(number: string): Promise<void> {
    if (!canQuery || refreshingIssue || workspaceId === null || dirName === null) return
    setRefreshingIssue(true)
    try {
      const params = new URLSearchParams({ workspaceId, sessionId, binding: dirName, issue: number })
      const response = await fetch(`/serenity/session-worktrees?${params}`, {
        method: 'POST',
        headers: { 'x-serenity-ui': '1', accept: 'application/json' },
        cache: 'no-store', credentials: 'same-origin', redirect: 'error',
      })
      if (response.status !== 200) return
      const data = await response.json() as EnvironmentSnapshot
      if (Array.isArray(data.issues) && Array.isArray(data.repositories)) setSnapshot(data)
    } catch {
      /* preserve the verified local snapshot */
    } finally {
      setRefreshingIssue(false)
    }
  }

  return (
    <EnvironmentRows
      project={project}
      root={status?.root ?? null}
      version={status?.accVersion}
      safeModeOn={status?.safeModeOn ?? false}
      active={active}
      trajectory={trajectory}
      sessionTitle={sessionTitle}
      issues={snapshot?.issues}
      repositories={snapshot?.repositories}
      worktrees={worktrees}
      timeline={timeline}
      onRefreshIssue={canQuery ? (number) => void refreshIssue(number) : undefined}
      refreshingIssue={refreshingIssue}
    />
  )
}
