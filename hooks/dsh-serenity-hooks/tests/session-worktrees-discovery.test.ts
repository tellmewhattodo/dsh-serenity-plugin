import { afterEach, describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { devNull } from 'node:os'
import { join } from 'node:path'
import { readEnvironment } from '../src/surface/session-worktrees/index.js'
import type { Options, Scope } from '../src/surface/session-worktrees/types.js'
import { makeTempDir } from './helpers/temp-dir.js'

const dirName = '2026-05-01--DEMO--search'
const marker = 'current.dsh_session_bind'
const options: Options = {}
const signal = () => new AbortController().signal

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
})

function gitIn(home: string) {
  return (cwd: string, ...args: string[]) => execFileSync('git', [
    '-c', 'core.hooksPath=' + devNull, '-c', 'user.name=Example',
    '-c', 'user.email=test@example.invalid', '-c', 'protocol.allow=never', ...args,
  ], {
    cwd, stdio: 'pipe', timeout: 5000,
    env: {
      PATH: process.env.PATH, HOME: home, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1',
      GIT_ATTR_NOSYSTEM: '1', GIT_ALLOW_PROTOCOL: '', GIT_TERMINAL_PROMPT: '0',
    },
  })
}

function openWorkspace() {
  const temp = makeTempDir('discovery-test-')
  cleanups.push(() => temp.cleanup())
  const home = realpathSync.native(temp.path)
  const root = join(home, 'sample')
  const trail = join(root, 'AGENT_SESSIONS', dirName)
  mkdirSync(trail, { recursive: true })
  writeFileSync(join(trail, marker), JSON.stringify({ sessionId: 'sample-session' }), { mode: 0o600 })
  const scope: Scope = { workspaceId: 'library', sessionId: 'sample-session', root, cwd: root, dirName }

  function repository(repo: string, branch: string, pool = 'worktrees', base = root) {
    const main = join(base, 'REPOSITORIES', repo)
    const worktree = join(trail, ...pool.split('/'), repo)
    mkdirSync(main, { recursive: true })
    gitIn(home)(main, 'init', '--template=', '-b', 'main')
    gitIn(home)(main, 'commit', '--allow-empty', '-m', 'seed')
    gitIn(home)(main, 'worktree', 'add', '-b', branch, worktree)
    return { main, worktree, git: (...args: string[]) => gitIn(home)(worktree, ...args) }
  }

  return { home, root, trail, scope, repository }
}

describe('session-worktrees discovery without a registry', () => {
  it('finds linked checkouts in the trajectory directory pools and reports branch facts', async () => {
    const { scope, repository } = openWorkspace()
    const web = repository('web', 'feature-DEMO-42')
    repository('index', 'bugfix-DEMO-42', '.agents/worktrees')
    web.git('commit', '--allow-empty', '-m', 'update')
    writeFileSync(join(web.worktree, 'pending.txt'), 'untracked')

    const data = await readEnvironment(scope, options, signal())
    expect(data).not.toBeNull()
    expect(data?.repositories.map(r => [r.repo, r.branch, r.status, r.changed]).sort()).toEqual([
      ['index', 'bugfix-DEMO-42', 'ok', 0],
      ['web', 'feature-DEMO-42', 'ok', 1],
    ])
    expect(data?.issues).toEqual([])
    expect(data?.canQuery).toBe(false)
  })

  it('ignores plain directories, a detached checkout and a main repo outside the root', async () => {
    const { home, trail, scope, repository } = openWorkspace()
    mkdirSync(join(trail, 'worktrees', 'plain'), { recursive: true })
    repository('down', 'topic').git('checkout', '--detach')

    const outer = makeTempDir('outer-')
    cleanups.push(() => outer.cleanup())
    const outside = join(realpathSync.native(outer.path), 'project')
    mkdirSync(outside, { recursive: true })
    gitIn(home)(outside, 'init', '--template=', '-b', 'main')
    gitIn(home)(outside, 'commit', '--allow-empty', '-m', 'seed')
    gitIn(home)(outside, 'worktree', 'add', '-b', 'far', join(trail, 'worktrees', 'far'))

    expect(await readEnvironment(scope, options, signal())).toBeNull()
  })

  it('shows a symlinked worktree directory only through its real path', async () => {
    const { home, trail, scope } = openWorkspace()
    const main = join(scope.root, 'REPOSITORIES', 'mirror')
    mkdirSync(main, { recursive: true })
    gitIn(home)(main, 'init', '--template=', '-b', 'main')
    gitIn(home)(main, 'commit', '--allow-empty', '-m', 'seed')
    const real = join(trail, 'worktrees', 'real')
    gitIn(home)(main, 'worktree', 'add', '-b', 'topic', real)
    symlinkSync(real, join(trail, 'worktrees', 'alias'))

    const data = await readEnvironment(scope, options, signal())
    expect(data?.repositories.map(r => r.repo)).toEqual(['real'])
  })
})
