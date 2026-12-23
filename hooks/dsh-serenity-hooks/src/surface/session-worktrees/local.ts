import { constants } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { setImmediate as yieldToHost } from 'node:timers/promises'
import type { Scope } from './types.js'

export function check(ok: unknown): asserts ok {
  if (!ok) throw new Error('Environment unavailable')
}

export async function directory(path: string): Promise<void> {
  check(isAbsolute(path) && await realpath(path) === path && (await lstat(path)).isDirectory())
}

/** Read one regular file, never a link, device or pipe. */
export async function localFile(path: string, limit: number, prefix = false) {
  const before = await lstat(path)
  check(before.isFile() && before.nlink === 1 && await realpath(path) === path)
  check(prefix || before.size <= limit)
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
  try {
    const stat = await handle.stat()
    check(stat.dev === before.dev && stat.ino === before.ino && stat.size === before.size)
    const bytes = Buffer.alloc(Math.min(limit, stat.size))
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
    check(bytesRead === bytes.length)
    const after = await handle.stat()
    check(after.ctimeMs === stat.ctimeMs && after.size === stat.size && after.nlink === 1)
    const end = stat.size > limit ? Math.max(0, bytes.lastIndexOf(10)) : bytes.length
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, end))
    return { text, at: stat.mtimeMs, id: [stat.dev, stat.ino, stat.ctimeMs] }
  } finally {
    await handle.close()
  }
}

export const validName = (s: unknown): s is string =>
  typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(s)
export const validRef = (s: unknown): s is string =>
  typeof s === 'string' && s.length > 0 && s.length <= 220 && !/[\x00-\x20\x7f]/.test(s)

async function withinRoot(scope: Scope): Promise<void> {
  const { root, cwd, workspaceId, sessionId, dirName } = scope
  for (const id of [sessionId, workspaceId]) check(typeof id === 'string' && id.trim() && id.length <= 128)
  check(typeof dirName === 'string' && dirName.trim() && !/^[._]|[\\/\x00-\x1f\x7f]/.test(dirName))
  await directory(root)
  const sub = relative(root, cwd)
  check(sub !== '..' && !sub.startsWith('..' + sep) && !isAbsolute(sub))
  await directory(cwd)
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException)?.code === 'ENOENT'
}

async function binding(scope: Scope, signal: AbortSignal) {
  const sessions = join(scope.root, 'AGENT_SESSIONS')
  let marker: Awaited<ReturnType<typeof localFile>> | undefined
  let scanned = 0
  for (const parent of [sessions, join(sessions, '_archived')]) {
    try {
      await lstat(parent)
    } catch (error) {
      if (parent !== sessions && missing(error)) continue
      throw error
    }
    await directory(parent)
    for (const folder of await readdir(parent, { withFileTypes: true })) {
      if (!folder.isDirectory() || /^[._]/.test(folder.name)) continue
      if (++scanned % 48 === 0) await yieldToHost(undefined, { signal })
      let file
      try {
        file = await localFile(join(parent, folder.name, 'current.dsh_session_bind'), 8192)
      } catch (error) {
        if (missing(error)) continue
        throw error
      }
      const record = JSON.parse(file.text)
      check(typeof record?.sessionId === 'string' && record.sessionId.trim())
      if (record.sessionId !== scope.sessionId) continue
      check(!marker && parent === sessions && folder.name === scope.dirName)
      marker = file
    }
  }
  check(marker)
  return marker
}

export interface Entry {
  repo: string
  branch: string
  worktree_path: string
  main_repo_relpath: string
}

export async function metadata(scope: Scope, registryName: string, signal: AbortSignal) {
  signal.throwIfAborted()
  await withinRoot(scope)
  check(typeof registryName === 'string' && /^\.?[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(registryName))
  const marker = await binding(scope, signal)
  const dir = join(scope.root, 'AGENT_SESSIONS', scope.dirName)
  await directory(dir)
  const file = await localFile(join(dir, registryName), 64 * 1024)
  const data = JSON.parse(file.text)
  check(data?.version === 1 && Array.isArray(data.worktrees))
  const active = new Map<string, Entry>()
  for (const row of data.worktrees) {
    check(typeof row?.status === 'string')
    if (row.status !== 'active') continue
    const { repo, branch, worktree_path, main_repo_relpath } = row
    check(validName(repo) && validRef(branch))
    check(worktree_path === 'AGENT_SESSIONS/' + scope.dirName + '/worktrees/' + repo)
    check(main_repo_relpath === 'REPOSITORIES/' + repo)
    const previous = active.get(repo)
    check(!previous || previous.branch === branch)
    active.set(repo, { repo, branch, worktree_path, main_repo_relpath })
  }
  check(active.size > 0 && active.size <= 16)
  return { dir, entries: [...active.values()], signature: JSON.stringify([marker, file]) }
}
