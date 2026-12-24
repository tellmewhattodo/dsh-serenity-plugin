import type { HostWorktree, Repository } from './types'

/** Collapse the section only past four rows; before, it hid rows with no button to bring them back. */
export function foldWorktrees(
  worktrees: readonly HostWorktree[], repositories: readonly Repository[], all: boolean,
) {
  const total = worktrees.length + repositories.length
  const collapsible = total > 4
  const collapsed = collapsible && !all
  return {
    total,
    collapsible,
    worktrees: collapsed ? worktrees.slice(0, 2) : worktrees,
    repositories: collapsed ? repositories.slice(0, 2) : repositories,
  }
}
