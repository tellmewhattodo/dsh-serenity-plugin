import { afterEach, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { devNull, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { readEnvironment, refreshIssue } from '../src/surface/session-worktrees/index.js'
import { environmentRoute } from '../src/surface/session-worktrees/route.js'
import { inspect } from '../src/surface/session-worktrees/git.js'
import { localFile, metadata, validName, validRef } from '../src/surface/session-worktrees/local.js'
import { canLookup, issueOf, lookup, prefixRules, snapshotAt } from '../src/surface/session-worktrees/issues.js'
import type { Options, Scope } from '../src/surface/session-worktrees/types.js'
import { makeTempDir } from './helpers/temp-dir.js'

const dirName = '2026-05-01--DEMO--search'
const number = 'DEMO-42'
const projectId = '9007199254740993'
const marker = 'current.dsh_session_bind'
const localOptions: Options = { issuePrefixes: ['DEMO'] }
const note = [
  '# DEMO-42 - Improve search', '', '## 基础信息',
  '| 编号 | DEMO-42 |', '| 状态 | In progress |', '## Notes', '| 状态 | Ignore |', 'not for display',
].join('\n')

function write(file: string, value: unknown): void {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value), { mode: 0o600 })
}

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
  vi.restoreAllMocks()
})

function openWorkspace() {
  const temp = makeTempDir('reader-test-')
  cleanups.push(() => temp.cleanup())
  const home = realpathSync.native(temp.path)
  const root = join(home, 'sample')
  const scope: Scope = { workspaceId: 'library', sessionId: 'sample-session', root, cwd: root, dirName }
  const base = join(root, 'AGENT_SESSIONS')
  const trail = join(base, dirName)
  const binding = join(trail, marker)
  const registry = join(trail, '.worktrees.json')
  const snapshot = join(trail, 'issue-' + number + '-full.md')
  const owner = { sessionId: scope.sessionId }
  write(binding, owner)
  function repository(repo: string, branch: string) {
    const row = {
      repo, branch, status: 'active',
      worktree_path: 'AGENT_SESSIONS/' + dirName + '/worktrees/' + repo,
      main_repo_relpath: 'REPOSITORIES/' + repo,
    }
    const main = join(root, row.main_repo_relpath)
    const worktree = join(root, row.worktree_path)
    function git(cwd: string, ...args: string[]) {
      execFileSync('git', [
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
    mkdirSync(main, { recursive: true })
    git(main, 'init', '--template=', '-b', 'main')
    git(main, 'commit', '--allow-empty', '-m', 'seed')
    git(main, 'worktree', 'add', '-b', branch, worktree)
    git(worktree, 'branch', '--set-upstream-to=main')
    return { row, worktree, git: (...args: string[]) => git(worktree, ...args) }
  }
  return { home, scope, base, trail, binding, owner, registry, snapshot, repository }
}

const remoteRow = { projectId, issueNum: number, summary: 'Search updates', statusVO: { name: 'Ready' } }
const reply = (...content: unknown[]) => Response.json({ content })
const signal = () => new AbortController().signal

describe('session-worktrees readers', () => {
  it('validates binding, registry, worktrees, issues and online lookup', async () => {
    const requests: Array<{ url: string; init: RequestInit }> = []
    let credentials = 0
    let respond = (): Response => { throw new Error('Unexpected request') }
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      requests.push({ url: String(input), init: init ?? {} })
      return respond()
    })
    const { home, scope, base, trail, binding, owner, registry, snapshot, repository } = openWorkspace()
    const online = {
      root: scope.root, origin: 'https://issues.example.invalid',
      organizationId: '13', projectId, prefix: 'DEMO',
      getToken: async () => { credentials++; return 'example-only' },
    }
    const options: Options = { ...localOptions, online }
    const read = (opts: Options = options, who: Scope = scope) => readEnvironment(who, opts, signal())
    const refresh = (ticket = number, opts: Options = options, sig: AbortSignal = signal()) =>
      refreshIssue(scope, opts, ticket, sig)
    const register = (...worktrees: unknown[]) => write(registry, { version: 1, worktrees })
    const a = repository('web', 'feature-' + number)
    const b = repository('index', 'bugfix-' + number)
    a.git('commit', '--allow-empty', '-m', 'update')
    write(join(a.worktree, 'pending.txt'), 'untracked')

    // 无登记 ⇒ 发现轨迹目录里的 linked worktree；一写登记就以登记为准（全 closed ⇒ 无内容）
    expect((await read())?.repositories.map(r => r.repo).sort()).toEqual(['index', 'web'])
    register({ ...a.row, status: 'closed' })
    expect(await read()).toBeNull()
    write(registry, { version: 2, worktrees: [a.row] })
    expect(await read()).toBeNull()
    register(a.row, { ...a.row, branch: 'different' })
    expect(await read()).toBeNull()
    register({ ...a.row, worktree_path: '../web' })
    expect(await read()).toBeNull()
    register(a.row, a.row)
    expect((await read())?.repositories.map(r => r.repo)).toEqual(['web'])
    expect(await read(options, { ...scope, sessionId: 'different' })).toBeNull()
    expect(await read(options, { ...scope, dirName: 'different' })).toBeNull()
    expect(await read(options, { ...scope, cwd: home })).toBeNull()
    expect(await read({ ...options, registryName: '../.worktrees.json' })).toBeNull()
    for (const other of [join(base, 'duplicate', marker), join(base, '_archived', 'past', marker)]) {
      write(other, owner)
      try { expect(await read()).toBeNull() } finally { unlinkSync(other) }
    }
    unlinkSync(binding)
    expect(await read()).toBeNull()
    write(binding, owner)
    write(join(trail, 'alternate.json'), { version: 1, worktrees: [b.row] })
    unlinkSync(registry)
    symlinkSync(join(trail, 'alternate.json'), registry)
    try { expect(await read()).toBeNull() } finally { unlinkSync(registry) }
    const local = await read({ ...localOptions, registryName: 'alternate.json' })
    expect(local?.repositories.map(r => r.repo)).toEqual(['index'])
    expect(local?.issues).toEqual([])
    expect(local?.canQuery).toBe(false)

    register(a.row, b.row)
    write(snapshot, note)
    const data = await read()
    expect(data).not.toBeNull()
    for (const key of Object.keys(scope) as Array<keyof Scope>) expect(data?.[key]).toBe(scope[key])
    const project = data?.repositories.map(r =>
      [r.repo, r.branch, r.registered, r.status, r.changed, r.conflicts, r.upstream, r.ahead, r.behind])
    expect(project?.sort()).toEqual([
      ['index', b.row.branch, b.row.branch, 'ok', 0, 0, 'main', 0, 0],
      ['web', a.row.branch, a.row.branch, 'ok', 1, 0, 'main', 1, 0],
    ])
    expect(data?.issues.length).toBe(1)
    const issue = data?.issues[0]
    expect(issue).toMatchObject({ number, title: 'Improve search', status: 'In progress', source: 'snapshot' })
    expect(Number.isFinite(issue?.at)).toBe(true)
    expect(data?.canQuery).toBe(true)
    const offline = await read(localOptions)
    expect(offline?.canQuery).toBe(false)
    expect(offline?.issues[0]?.source).toBe('snapshot')
    expect(credentials).toBe(0)
    expect(requests.length).toBe(0)

    register(a.row)
    unlinkSync(snapshot)
    const empty = await read(localOptions)
    expect(empty?.issues).toEqual([])
    expect(empty?.repositories.length).toBe(1)
    expect((await read())?.issues).toEqual([{ number, source: 'branch' }])
    for (const invalid of [
      note.replace('# DEMO-42', '# DEMO-420'),
      note.replace('| DEMO-42 |', '| DEMO-420 |'),
      note.replace('| 状态 | In progress |', ''),
      note.replace('## Notes', '| 状态 | Ready |\n## Notes'),
    ]) {
      write(snapshot, invalid)
      expect((await read(localOptions))?.issues).toEqual([])
    }
    unlinkSync(snapshot)
    write(join(home, 'elsewhere.md'), note)
    symlinkSync(join(home, 'elsewhere.md'), snapshot)
    try { expect((await read(localOptions))?.issues).toEqual([]) } finally { unlinkSync(snapshot) }
    write(snapshot, note)
    register({ ...a.row, branch: 'feature-DEMO-43' })
    const mismatch = await read()
    expect(mismatch?.repositories[0]?.status).toBe('mismatch')
    expect(mismatch?.repositories[0]?.branch).toBe(a.row.branch)
    expect(mismatch?.issues).toEqual([])
    expect(mismatch?.canQuery).toBe(false)
    expect(await refresh()).toBeNull()
    a.git('branch', '-m', 'feature-DEMO-42-extra')
    try {
      register({ ...a.row, branch: 'feature-DEMO-42-extra' })
      const nearMatch = await read()
      expect(nearMatch?.repositories[0]?.status).toBe('ok')
      expect(nearMatch?.issues).toEqual([])
      expect(nearMatch?.canQuery).toBe(false)
    } finally { a.git('branch', '-m', a.row.branch) }

    register(a.row, b.row)
    b.git('config', 'filter.sample.required', 'true')
    try {
      const onlyOne = await read()
      expect(onlyOne?.repositories.map(r => r.repo)).toEqual(['web'])
      expect(onlyOne?.canQuery).toBe(false)
      expect(await refresh()).toBeNull()
    } finally { b.git('config', '--unset', 'filter.sample.required') }
    b.git('branch', '-m', 'feature-DEMO-88')
    register(a.row, { ...b.row, branch: 'feature-DEMO-88' })
    expect((await read())?.canQuery).toBe(false)
    expect(await refresh()).toBeNull()
    expect(credentials).toBe(0)
    expect(requests.length).toBe(0)

    register(a.row)
    expect(await refresh('DEMO-420')).toBeNull()
    expect(await refresh(number, localOptions)).toBeNull()
    expect(await refresh(number, options, AbortSignal.abort())).toBeNull()
    for (const rejected of [
      { origin: 'http://issues.example.invalid' },
      { origin: 'https://issues.example.invalid/extra' },
      { root: home }, { prefix: 'OTHER' }, { projectId: 'x' },
    ]) {
      const opts: Options = { ...options, online: { ...online, ...rejected } }
      expect(await refresh(number, opts)).toBeNull()
    }
    expect(credentials).toBe(0)
    const denied: Options = { ...options, online: { ...online, getToken: () => null } }
    expect(await refresh(number, denied)).toBeNull()
    const revoked: Options = {
      ...options,
      online: {
        ...online,
        getToken: () => {
          write(binding, { sessionId: 'another' })
          return 'expired-grant'
        },
      },
    }
    try { expect(await refresh(number, revoked)).toBeNull() } finally { write(binding, owner) }

    respond = () => new Response(JSON.stringify({ content: [remoteRow] }).replace('"' + projectId + '"', projectId),
      { headers: { 'content-type': 'application/json' } })
    const fresh = await refresh()
    expect(requests.length).toBe(1)
    expect(credentials).toBe(1)
    const first = requests[0]!
    const destination = new URL(first.url)
    expect(destination.origin).toBe(online.origin)
    expect(destination.pathname).toBe('/agile/v2/projects/' + projectId + '/issues/work_list')
    expect(destination.searchParams.get('organizationId')).toBe(online.organizationId)
    expect(first.init.method).toBe('POST')
    expect(first.init.redirect).toBe('error')
    expect(first.init.credentials).toBe('omit')
    expect(new Headers(first.init.headers).get('authorization')).toBe('Bearer example-only')
    const payload = JSON.parse(String(first.init.body))
    expect(payload.conditions.map((c: { value: { valueStr: string } }) => c.value.valueStr)).toEqual([number])
    expect(String(first.init.body)).not.toContain(scope.root)
    expect(String(first.init.body)).not.toContain(scope.sessionId)
    expect(fresh?.issues.length).toBe(1)
    expect(fresh?.issues[0]).toMatchObject({ source: 'online', number, title: 'Search updates', status: 'Ready' })
    expect(JSON.stringify(fresh)).not.toContain('example-only')
    expect(readFileSync(snapshot, 'utf8')).toBe(note)
    expect((await read())?.issues[0]?.source).toBe('snapshot')

    const invalid = [
      () => Response.redirect('https://other.example.invalid/', 302),
      () => Object.defineProperty(reply(remoteRow), 'redirected', { value: true }),
      () => reply(remoteRow, remoteRow),
      () => reply({ ...remoteRow, projectId: '9007199254740992' }),
      () => reply({ ...remoteRow, projectId: undefined }),
      () => reply({ ...remoteRow, issueNum: 'DEMO-420' }),
      () => Response.json({ content: [remoteRow], padding: ' '.repeat(512 * 1024) }),
      () => new Response('denied', { status: 403 }),
      () => { throw new Error('offline') },
    ]
    for (const fake of invalid) {
      const before = requests.length
      respond = fake
      expect(await refresh()).toBeNull()
      expect(requests.length).toBe(before + 1)
    }
    for (const change of [
      (controller: AbortController) => controller.abort(),
      () => write(binding, { sessionId: 'another' }),
      () => register(b.row),
    ]) {
      const controller = new AbortController()
      respond = () => { change(controller); return reply(remoteRow) }
      try { expect(await refresh(number, options, controller.signal)).toBeNull() } finally {
        write(binding, owner)
        register(a.row)
      }
    }
  })

  it('exposes pure filename/issue rules and direct reader modules', async () => {
    expect(prefixRules(['DEMO', 'bad prefix', 'A-B', 'DEMO'])).toEqual(['DEMO', 'A-B'])
    expect(issueOf('feature-DEMO-42', ['DEMO'])).toBe('DEMO-42')
    expect(issueOf('DEMO-42-extra', ['DEMO'])).toBeUndefined()
    expect(validName('repo-1') && validRef('main')).toBe(true)
    const { scope, binding } = openWorkspace()
    expect((await localFile(binding, 8192)).text).toContain(scope.sessionId)
    await expect(metadata(scope, '.worktrees.json', signal())).rejects.toThrow()
  })
})

function fakeResponse() {
  const response = new EventEmitter() as EventEmitter & {
    destroyed: boolean
    writableEnded: boolean
    status?: number
    body?: string
    writeHead(status: number): void
    end(body?: string): void
  }
  response.destroyed = false
  response.writableEnded = false
  response.writeHead = (status: number) => { response.status = status }
  response.end = (body?: string) => { response.body = body; response.writableEnded = true }
  return response
}

function fakeRequest(method: string, url: string, headers: Record<string, string> = {}) {
  return Object.assign(new EventEmitter(), { method, url, headers })
}

describe('session-worktrees route', () => {
  function hostWith(scope: Scope, overrides: Partial<Parameters<typeof environmentRoute>[0]> = {}) {
    const session = { header: { id: scope.sessionId, cwd: scope.cwd } }
    const workspace = { id: scope.workspaceId, path: scope.root, sessionIds: [scope.sessionId] }
    return {
      service: <T>(name: string): T | undefined => {
        if (name === 'workspaceRegistry') {
          return { list: () => [workspace], archivedSessionIds: [] } as unknown as T
        }
        return undefined
      },
      sessions: () => ({ get: (id: string) => id === scope.sessionId ? session : undefined }),
      rootFor: (cwd: string) => cwd.startsWith(scope.root) ? scope.root : null,
      workspacePath: () => scope.root,
      webUiAllowed: (_req: unknown, res: { writeHead: (s: number) => void }) => {
        res.writeHead(403)
        return false
      },
      ...overrides,
    }
  }

  it('rejects non-WebUI, invalid queries and unknown scopes', async () => {
    const temp = makeTempDir('route-test-')
    cleanups.push(() => temp.cleanup())
    const home = realpathSync.native(temp.path)
    const root = join(home, 'sample')
    mkdirSync(root, { recursive: true })
    write(join(root, '.serenity'), '')
    const scope: Scope = { workspaceId: 'library', sessionId: 'sample-session', root, cwd: root, dirName }
    const deniedHost = hostWith(scope)
    const route = environmentRoute(deniedHost, () => ({}))
    const denied = fakeResponse()
    await route.handler(fakeRequest('GET', '/serenity/session-worktrees?workspaceId=library&sessionId=sample-session&binding=' + dirName) as never, denied as never)
    expect(denied.status).toBe(403)
    expect(denied.body).toBeUndefined()

    let allowed = true
    const goodHost = hostWith(scope, {
      webUiAllowed: (_req: unknown, res: { writeHead: (s: number) => void }) => {
        if (!allowed) res.writeHead(403)
        return allowed
      },
    })
    const good = environmentRoute(goodHost, () => ({}))
    const bad = fakeResponse()
    await good.handler(fakeRequest('PUT', '/serenity/session-worktrees') as never, bad as never)
    expect(bad.status).toBe(405)
    const tooMany = fakeResponse()
    await good.handler(fakeRequest('GET', '/serenity/session-worktrees?workspaceId=a&sessionId=b&binding=c&x=1') as never, tooMany as never)
    expect(tooMany.status).toBe(400)
    const badName = fakeResponse()
    await good.handler(fakeRequest('GET', '/serenity/session-worktrees?workspaceId=a&sessionId=b&binding=..%2Fescape') as never, badName as never)
    expect(badName.status).toBe(400)
    const unknown = fakeResponse()
    await good.handler(fakeRequest('GET', '/serenity/session-worktrees?workspaceId=missing&sessionId=sample-session&binding=' + dirName) as never, unknown as never)
    expect(unknown.status).toBe(403)
    const noOptions = environmentRoute(hostWith(scope, { webUiAllowed: () => true }), () => undefined)
    const empty = fakeResponse()
    await noOptions.handler(fakeRequest('GET', '/serenity/session-worktrees?workspaceId=library&sessionId=sample-session&binding=' + dirName) as never, empty as never)
    expect(empty.status).toBe(204)
    const peer = fakeResponse()
    await good.handler(
      fakeRequest('GET', '/serenity/session-worktrees?workspaceId=library&sessionId=sample-session&binding=' + dirName) as never,
      peer as never,
      { principal: { kind: 'guest' }, signal: signal() } as never,
    )
    expect(peer.status).toBe(403)
  })

  it('returns 204 when there is no worktree data and 200 when a valid snapshot exists', async () => {
    const { scope, registry, snapshot, repository } = openWorkspace()
    write(join(scope.root, '.serenity'), '')
    const goodHost = hostWith(scope, { webUiAllowed: () => true })
    const route = environmentRoute(goodHost, () => localOptions)
    const empty = fakeResponse()
    await route.handler(
      fakeRequest('GET', '/serenity/session-worktrees?workspaceId=library&sessionId=sample-session&binding=' + dirName, { 'x-serenity-ui': '1' }) as never,
      empty as never,
    )
    expect(empty.status).toBe(204)
    const repo = repository('web', 'feature-' + number)
    write(registry, { version: 1, worktrees: [repo.row] })
    write(snapshot, note)
    const ok = fakeResponse()
    await route.handler(
      fakeRequest('GET', '/serenity/session-worktrees?workspaceId=library&sessionId=sample-session&binding=' + dirName, { 'x-serenity-ui': '1' }) as never,
      ok as never,
    )
    expect(ok.status).toBe(200)
    expect(JSON.parse(ok.body ?? '{}').repositories[0].repo).toBe('web')
    const refresh = fakeResponse()
    await route.handler(
      fakeRequest('POST', '/serenity/session-worktrees?workspaceId=library&sessionId=sample-session&binding=' + dirName + '&issue=' + number, { 'x-serenity-ui': '1' }) as never,
      refresh as never,
    )
    expect(refresh.status).toBe(204)
  })
})
