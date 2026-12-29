/**
 * host/workspace-path.ts — 宿主工作区主目录的统一读取（DSH 0.4.0-rc.1 兼容）
 *
 * 形状漂移（0.4.0-rc.1 · dsh-workspace）：`Workspace` 记录**不再有 `path`** ——
 * v2 存储记录被重写成 `defaultEnvironmentId`，主目录改由
 * `workspaceRegistry.environments.mainDirectory(workspace.defaultEnvironmentId)` 读。
 * 0.3.x 及更早仍是 `row.path`。两代都认：`path` 在就先读它，缺了走 `environments`。
 *
 * 不认这个形状的后果（实测，2026-12-29）：`findWorkspaceByPath` 恒 undefined
 * ⇒ `send-now` 自动建的载体掉进 `{ cwd }` 分支、不挂工作区 ⇒ 侧栏落在「未分组」。
 */

/** 宿主工作区行的最小形状（跨版本：`path` 在 0.4.0 起没有） */
export interface HostWorkspaceRow {
  id?: string
  path?: string
  defaultEnvironmentId?: string
  title?: string
  sessionIds?: readonly string[]
  attachSession?: (sessionId: string) => Promise<void>
}

/** `workspaceRegistry.environments`（0.4.0 起） */
export interface HostWorkspaceEnvironments {
  mainDirectory?: (id: string) => string
}

/** `ctx.workspaceRegistry` 的最小形状 */
export interface HostWorkspaceRegistryLike {
  list?: () => HostWorkspaceRow[]
  get?: (id: string) => HostWorkspaceRow | undefined
  environments?: HostWorkspaceEnvironments
}

/**
 * 一行工作区记录 → 其主目录路径。
 * @param registry - 宿主工作区注册表（带 `environments` 时用于 0.4.0+ 形态）
 * @param row - `list()` / `get()` 返回的一行
 * @returns 主目录路径；两代都给不出时 undefined（不抛、不猜）
 */
export function workspaceDirectoryOf(
  registry: HostWorkspaceRegistryLike | undefined,
  row: HostWorkspaceRow | undefined,
): string | undefined {
  if (row === undefined) return undefined
  if (typeof row.path === 'string' && row.path !== '') return row.path
  const envId = row.defaultEnvironmentId
  const envs = registry?.environments
  if (typeof envId !== 'string' || envId === '' || typeof envs?.mainDirectory !== 'function') return undefined
  try {
    const dir = envs.mainDirectory(envId)
    return typeof dir === 'string' && dir !== '' ? dir : undefined
  } catch {
    return undefined
  }
}
