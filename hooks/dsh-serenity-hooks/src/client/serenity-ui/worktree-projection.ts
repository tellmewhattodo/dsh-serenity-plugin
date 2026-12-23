import type { HostWorktree } from './types.js'

interface ProjectedWorktree {
  worktree?: { path?: unknown; branch?: unknown; repositoryRoot?: unknown }
  owned?: unknown
}

/** The host worktree projection is absent while its unit is not mounted; anything malformed is ignored. */
export function worktreesOf(value: unknown): HostWorktree[] {
  if (!Array.isArray(value)) return []
  const rows: HostWorktree[] = []
  for (const item of value as ProjectedWorktree[]) {
    const tree = item?.worktree
    if (!tree || typeof tree.path !== 'string' || tree.path === '') continue
    rows.push({
      path: tree.path,
      branch: typeof tree.branch === 'string' ? tree.branch : null,
      repositoryRoot: typeof tree.repositoryRoot === 'string' ? tree.repositoryRoot : undefined,
      owned: item.owned === true,
    })
  }
  return rows
}
