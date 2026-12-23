import { check, metadata } from './local.js'
import { checkCheckout, inspect } from './git.js'
import { canLookup, issueOf, lookup, prefixRules, snapshotAt } from './issues.js'
import type { Options, Scope, Snapshot } from './types.js'

export type * from './types.js'

/** Return only the expected fields. Never spread a host session or options into a reply. */
function identity({ workspaceId, sessionId, cwd, root, dirName }: Scope): Scope {
  return { workspaceId, sessionId, cwd, root, dirName }
}

async function collect(scope: Scope, options: Options, signal: AbortSignal) {
  const registryName = options.registryName ?? '.worktrees.json'
  const prefixes = prefixRules(options.issuePrefixes)
  const before = await metadata(scope, registryName, signal)
  const results: NonNullable<Awaited<ReturnType<typeof inspect>>>[] = []
  for (let i = 0; i < before.entries.length; i += 2) {
    signal.throwIfAborted()
    const batch = await Promise.all(before.entries.slice(i, i + 2).map(entry => inspect(scope.root, entry, signal)))
    for (const result of batch) if (result) results.push(result)
  }
  check(results.length > 0)
  const repositories = results.map(result => result.repository)
  const numbers = new Set<string>()
  for (const repo of repositories) {
    if (repo.status !== 'ok') continue
    const number = issueOf(repo.branch, prefixes)
    if (number) numbers.add(number)
  }
  const [number] = numbers
  const canQuery = numbers.size === 1 && !!number && results.length === before.entries.length &&
    repositories.every(repo => repo.status === 'ok') && canLookup(options.online, scope.root, number)
  const data: Snapshot = { ...scope, repositories, issues: [], canQuery }
  for (const value of numbers) {
    const snapshot = await snapshotAt(before.dir, value)
    if (snapshot) data.issues.push(snapshot)
    else if (canQuery) data.issues.push({ number: value, source: 'branch' })
  }

  async function recheck() {
    const after = await metadata(scope, registryName, signal)
    check(before.signature === after.signature)
    for (const { repository, state } of results) {
      const entry = after.entries.find(item => item.repo === repository.repo)
      check(entry)
      await checkCheckout(scope.root, entry, state)
    }
    signal.throwIfAborted()
  }
  await recheck()
  const signature = JSON.stringify([before.signature, results.map(({ state }) => state)])
  return { data, signature, recheck }
}

/** A provider that ignores cancellation must not keep the UI waiting. */
async function bounded(signal: AbortSignal, limit: number, run: (signal: AbortSignal) => Promise<Snapshot>) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(limit)])
  if (deadline.aborted) return null
  let stop!: () => void
  const cancelled = new Promise<null>(resolve => { stop = () => resolve(null) })
  deadline.addEventListener('abort', stop, { once: true })
  try {
    return await Promise.race([run(deadline), cancelled])
  } catch {
    return null
  } finally {
    deadline.removeEventListener('abort', stop)
  }
}

/** No network request or token callback on this path. */
export function readEnvironment(scope: Scope, options: Options, signal: AbortSignal): Promise<Snapshot | null> {
  return bounded(signal, 8000, async deadline => (await collect(identity(scope), options, deadline)).data)
}

/** Explicit refresh only. The requested number must be independently established by Git. */
export function refreshIssue(scope: Scope, options: Options, number: string,
  signal: AbortSignal): Promise<Snapshot | null> {
  return bounded(signal, 15000, async deadline => {
    const target = identity(scope)
    check(options.online)
    const online = { ...options.online }
    const settings = { ...options, online, issuePrefixes: prefixRules(options.issuePrefixes) }
    const before = await collect(target, settings, deadline)
    check(before.data.canQuery && before.data.issues[0]?.number === number)
    const token = await online.getToken(deadline)
    check(token)
    await before.recheck()
    const fresh = await lookup(online, number, token, deadline)
    const after = await collect(target, settings, deadline)
    check(after.data.canQuery && after.signature === before.signature && after.data.issues[0]?.number === number)
    return { ...after.data, issues: [fresh] }
  })
}
