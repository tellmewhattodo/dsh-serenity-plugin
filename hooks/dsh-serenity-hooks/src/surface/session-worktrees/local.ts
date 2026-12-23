import { constants } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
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

const WORKTREE_POOLS = ['worktrees', '.agents/worktrees']

function inside(root: string, path: string): boolean {
  const rel = relative(root, path)
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
}

/** The registry is the authoritative list: when it exists, disk worktrees it does not name stay hidden. */
async function readRegistry(scope: Scope, dir: string, registryName: string, signal: AbortSignal) {
  let file
  try {
    file = await localFile(join(dir, registryName), 64 * 1024)
  } catch (error) {
    if (missing(error)) return null
    throw error
  }
  signal.throwIfAborted()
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
  return { entries: [...active.values()], signature: file }
}

/** One linked checkout found on disk: its .git pointer names a `.git/worktrees/<name>` of a main repo. */
async function discovered(scope: Scope, cwd: string, name: string): Promise<Entry | null> {
  const pointer = await localFile(join(cwd, '.git'), 4096)
  const line = pointer.text.trim()
  check(/^gitdir: [^\r\n]+$/.test(line))
  const gitDir = resolve(cwd, line.slice(8))
  if (basename(dirname(gitDir)) !== 'worktrees' || basename(dirname(dirname(gitDir))) !== '.git') return null
  const main = dirname(dirname(dirname(gitDir)))
  if (!inside(scope.root, main) || !inside(scope.root, cwd)) return null
  await directory(main)
  const head = await localFile(join(gitDir, 'HEAD'), 4096)
  const text = head.text.trim()
  if (!text.startsWith('ref: refs/heads/')) return null
  const branch = text.slice('ref: refs/heads/'.length)
  if (!validRef(branch)) return null
  return {
    repo: name, branch,
    worktree_path: relative(scope.root, cwd).split(sep).join('/'),
    main_repo_relpath: relative(scope.root, main).split(sep).join('/'),
  }
}

/** Without a registry, linked checkouts under the trajectory directory are shown as found on disk. */
async function discover(scope: Scope, dir: string, signal: AbortSignal): Promise<Entry[]> {
  const entries: Entry[] = []
  const names = new Set<string>()
  for (const poolRel of WORKTREE_POOLS) {
    signal.throwIfAborted()
    const pool = join(dir, ...poolRel.split('/'))
    let stat
    try {
      stat = await lstat(pool)
    } catch (error) {
      if (missing(error)) continue
      throw error
    }
    if (!stat.isDirectory() || await realpath(pool) !== pool) continue
    for (const child of await readdir(pool, { withFileTypes: true })) {
      if (!child.isDirectory() || !validName(child.name) || names.has(child.name)) continue
      try {
        const entry = await discovered(scope, join(pool, child.name), child.name)
        if (!entry) continue
        entries.push(entry)
        names.add(child.name)
      } catch {
        signal.throwIfAborted()
      }
    }
  }
  return entries
}

export async function metadata(scope: Scope, registryName: string, signal: AbortSignal) {
  signal.throwIfAborted()
  await withinRoot(scope)
  check(typeof registryName === 'string' && /^\.?[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(registryName))
  const marker = await binding(scope, signal)
  const dir = join(scope.root, 'AGENT_SESSIONS', scope.dirName)
  await directory(dir)
  const registry = await readRegistry(scope, dir, registryName, signal)
  const entries = registry ? registry.entries : await discover(scope, dir, signal)
  check(entries.length > 0 && entries.length <= 16)
  return { dir, entries, signature: JSON.stringify([marker, registry?.signature ?? null, entries]) }
}
