import { lstat, realpath } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isAbsolute, join } from 'node:path'
import { readEnvironment, refreshIssue } from './index.js'
import type { Options, Scope, Snapshot } from './types.js'
import { workspaceDirectoryOf, type HostWorkspaceEnvironments } from '../../host/workspace-path.js'

interface Session {
  header?: { id?: string; cwd?: string; parentSession?: unknown; origin?: string; delegationDepth?: number }
  formatStatus?: string
}
interface Workspace {
  id?: string
  workspaceId?: string
  path?: string
  sessionIds: readonly string[]
}
interface Registry {
  list(): Workspace[]
  archivedSessionIds: readonly string[]
  environments?: HostWorkspaceEnvironments
}
interface Peer { principal: { kind: string }; signal: AbortSignal }

export interface Host {
  service<T>(name: string): T | undefined
  sessions(): { get?: (id: string) => Session | undefined } | undefined
  rootFor(cwd: string): string | null
  workspacePath?(workspaceId: string): string | undefined
  webUiAllowed(req: IncomingMessage, res: ServerResponse): boolean
  permit?: (session: Session) => boolean
}

async function resolveScope(host: Host, workspaceId: string, sessionId: string, dirName: string): Promise<Scope | null> {
  const sessions = host.sessions()
  if (!sessions?.get) return null
  const current = sessions.get(sessionId) ??
    await host.service<{ stat(id: string): Promise<Session | null> }>('sessionPersistence')?.stat(sessionId)
  const record = sessions.get(sessionId) ?? current
  const header = record?.header
  if (!record || record.formatStatus === 'migration-required' || !header || header.id !== sessionId ||
      !header.cwd || !isAbsolute(header.cwd) || header.parentSession || header.delegationDepth ||
      (header.origin && header.origin !== 'rewind') || (host.permit && !host.permit(record))) return null

  const registry = host.service<Registry>('workspaceRegistry')
  if (!registry || !Array.isArray(registry.archivedSessionIds) || registry.archivedSessionIds.includes(sessionId)) return null
  const rows = registry.list()
  const ws = rows.find(row => (row.id ?? row.workspaceId) === workspaceId) ??
    rows.find(row => row.sessionIds.includes(sessionId))
  const wsId = ws?.id ?? ws?.workspaceId
  if (!ws || wsId !== workspaceId || !ws.sessionIds.includes(sessionId)) return null
  const root = host.rootFor(header.cwd)
  if (!root || !isAbsolute(root) || await realpath(root) !== root ||
      await realpath(header.cwd) !== header.cwd || !(await lstat(join(root, '.serenity'))).isFile()) return null
  const wsPath = host.workspacePath?.(workspaceId) ?? workspaceDirectoryOf(registry, ws) ?? ''
  if (wsPath !== root && host.rootFor(wsPath) !== root) return null
  return { workspaceId, sessionId, cwd: header.cwd, root, dirName }
}

export function environmentRoute(host: Host, optionsFor: (scope: Readonly<Scope>) => Options | undefined) {
  const path = '/serenity/session-worktrees'
  return {
    kind: 'exact' as const,
    path,
    auth: 'required' as const,
    async handler(req: IncomingMessage, res: ServerResponse, peer?: Peer) {
      function end(status: number, data?: Snapshot) {
        if (res.destroyed || res.writableEnded) return
        res.writeHead(status, { 'Cache-Control': 'private, no-store', 'Content-Type': 'application/json; charset=utf-8' })
        res.end(data && JSON.stringify(data))
      }
      const refresh = req.method === 'POST'
      if (req.method !== 'GET' && !refresh) return end(405)
      if (!host.webUiAllowed(req, res)) return
      if ((peer && peer.principal.kind !== 'owner') || peer?.signal.aborted ||
          (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) return end(403)
      const controller = new AbortController()
      res.once('close', () => controller.abort())
      const signal = AbortSignal.any([
        ...(peer?.signal ? [peer.signal] : []),
        controller.signal,
        AbortSignal.timeout(refresh ? 15000 : 8000),
      ])
      try {
        const url = new URL(req.url ?? '', 'https://example.invalid')
        const q = url.searchParams
        const workspaceId = q.get('workspaceId')
        const sessionId = q.get('sessionId')
        const dirName = q.get('binding')
        const number = q.get('issue')
        if (url.pathname !== path || q.size !== (refresh ? 4 : 3) ||
            !workspaceId || workspaceId.length > 128 || !sessionId || sessionId.length > 128 ||
            !dirName || dirName.length > 255 || /[/\\\x00-\x1f\x7f]/.test(dirName) || /^[._]/.test(dirName) ||
            (refresh && (!number || number.length > 100))) return end(400)

        const scope = await resolveScope(host, workspaceId, sessionId, dirName)
        if (!scope || signal.aborted) return end(403)
        const options = optionsFor(scope)
        if (!options) return end(204)
        const stillAllowed = async () => {
          const now = await resolveScope(host, workspaceId, sessionId, dirName)
          if (!now || now.root !== scope.root || now.cwd !== scope.cwd || signal.aborted ||
              (peer && peer.principal.kind !== 'owner')) return false
          const fresh = optionsFor(now)
          return !!fresh && fresh.registryName === options.registryName &&
            JSON.stringify(fresh.issuePrefixes) === JSON.stringify(options.issuePrefixes) &&
            fresh.online === options.online
        }
        const online = options.online
        const settings: Options = online ? {
          ...options,
          online: {
            ...online,
            async getToken(abort) {
              if (abort.aborted || !await stillAllowed()) return null
              const token = await online.getToken(abort)
              return !abort.aborted && await stillAllowed() ? token : null
            },
          },
        } : options
        const data = refresh && number
          ? await refreshIssue(scope, settings, number, signal)
          : await readEnvironment(scope, settings, signal)
        if (!await stillAllowed()) return end(403)
        return data ? end(200, data) : end(204)
      } catch {
        // Never forward a filesystem path, command output or upstream error body.
        return end(204)
      }
    },
  }
}
