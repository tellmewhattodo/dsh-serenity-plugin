/** Resolve all but the expected dirName from trusted, current server state. */
export interface Scope {
  workspaceId: string
  sessionId: string
  cwd: string
  root: string
  dirName: string
}

export interface OnlineOptions {
  root: string
  origin: string
  organizationId: string
  projectId: string
  prefix: string
  getToken: (signal: AbortSignal) => string | null | Promise<string | null>
}

export interface Options {
  registryName?: string
  issuePrefixes?: readonly string[]
  online?: OnlineOptions
}

export interface Repository {
  repo: string
  registered: string
  branch: string
  status: 'ok' | 'mismatch'
  changed: number
  conflicts: number
  upstream: string | null
  ahead: number | null
  behind: number | null
}
export interface Issue {
  number: string
  source: 'branch' | 'snapshot' | 'online'
  title?: string
  status?: string
  at?: number
}

export interface Snapshot extends Scope {
  issues: Issue[]
  repositories: Repository[]
  canQuery: boolean
}
