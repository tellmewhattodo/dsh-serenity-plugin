import type { ReactNode } from 'react'

/** Trajectory facts used by the Serenity panel and environment rows. */
export interface Trajectory {
  code: string
  name: string
  dirName?: string
  nextWakeAt?: string | null
  ageDays?: number
  hasSessionMd?: boolean
  sessionId?: string
  uid?: string | null
  sessionTitle?: string
  carrierSessionId?: string | null
  carrierAlive?: boolean | null
  updatedAt?: number
}

export interface Skill { name: string; modeled?: boolean }

export interface Subscription {
  watcher: string
  members: readonly string[]
  note?: string | null
  watcherLabel?: string
  memberLabels?: readonly string[]
}

export type SerenityPanelTab = 'trajectories' | 'skills' | 'subscriptions'

export interface SerenityPanelProps {
  project: string
  /** 当前 CCC 根（会议记录等按 root 操作；null = 未激活）。 */
  root?: string | null
  version: string
  safeModeOn: boolean
  active?: boolean
  open: boolean
  inline?: boolean
  blacklistCount?: number
  onOpenChange: (open: boolean) => void
  onSafeModeChange?: (enabled: boolean) => void
  voyage?: ReactNode
  trajectories: readonly Trajectory[]
  skills?: readonly Skill[]
  subscriptions?: readonly Subscription[]
  subscriptionsDetail?: ReactNode
  selectedCode?: string
  onSelectTrajectory?: (trajectory: Trajectory) => void
  onTabChange?: (tab: SerenityPanelTab) => void
  now?: number
  renderOverlay?: (content: ReactNode) => ReactNode
}

export interface Issue {
  number: string
  source?: 'branch' | 'snapshot' | 'online'
  title?: string
  status?: string
  at?: number
}

export interface Repository {
  repo: string
  branch: string | null
  registered?: string | null
  upstream?: string | null
  changed?: number | null
  conflicts?: number | null
  ahead?: number | null
  behind?: number | null
  status?: 'ok' | 'mismatch' | 'missing' | 'unavailable' | 'detached'
}

/** One checkout recorded in the Session log by the host worktree projection. */
export interface HostWorktree {
  path: string
  branch: string | null
  repositoryRoot?: string
  owned?: boolean
}

export interface EnvironmentRowsProps {
  issues?: readonly Issue[]
  onRefreshIssue?: (number: string) => void
  refreshingIssue?: boolean
  repositories?: readonly Repository[]
  worktrees?: readonly HostWorktree[]
  /** Native timeline projection. Only valid task trees are shown. */
  timeline?: unknown
  trajectory?: Trajectory | null
  sessionTitle?: string
  project: string
  safeModeOn: boolean
  active?: boolean
  version?: string
}
