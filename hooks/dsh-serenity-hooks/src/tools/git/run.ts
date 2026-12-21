/**
 * tools/git/run.ts — async git subprocess runner shared by the container_git modules.
 *
 * Structured results (ok/timedOut/status) — never judge success by "stderr is empty"
 * (see the push bug note in service.ts).
 */

import { execFile } from 'node:child_process'

export interface GitResult {
  ok: boolean
  stdout: string
  /** only populated on failure (success keeps the old execFileSync semantics) */
  stderr: string
  timedOut: boolean
  status: number | null
}

const DEFAULT_LOCAL_TIMEOUT_MS = 30_000
const DEFAULT_NET_TIMEOUT_MS = 180_000
/** Large merges / logs must come back whole (flagged outputs inherit it) */
export const GIT_MAX_BUFFER_BYTES = 32 * 1024 * 1024

/**
 * Timeouts can be overridden via `DSH_GIT_TIMEOUT_MS` / `DSH_GIT_NET_TIMEOUT_MS`.
 * Read on every call so tests can shrink them after module load.
 */
function timeoutMs(envName: string, dflt: number): number {
  const v = Number(process.env[envName] ?? '')
  return Number.isFinite(v) && v > 0 ? v : dflt
}
export const localTimeout = (): number => timeoutMs('DSH_GIT_TIMEOUT_MS', DEFAULT_LOCAL_TIMEOUT_MS)
export const netTimeout = (): number => timeoutMs('DSH_GIT_NET_TIMEOUT_MS', DEFAULT_NET_TIMEOUT_MS)

export function git(
  root: string,
  args: string[],
  timeoutMsValue: number = localTimeout(),
  maxBuffer: number = GIT_MAX_BUFFER_BYTES,
): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      {
        cwd: root,
        encoding: 'utf8',
        maxBuffer,
        timeout: timeoutMsValue,
      },
      (err: any, stdout: string, stderr: string) => {
        if (!err) {
          resolve({ ok: true, stdout: String(stdout).trimEnd(), stderr: '', timedOut: false, status: 0 })
          return
        }
        const timedOut =
          err?.killed === true || err?.code === 'ETIMEDOUT' || (err?.signal != null && err?.status == null)
        resolve({
          ok: false,
          stdout: ((err?.stdout ?? stdout) ?? '').toString().trimEnd(),
          stderr: ((err?.stderr ?? stderr) ?? '').toString().trimEnd(),
          timedOut,
          status:
            typeof err?.status === 'number'
              ? err.status
              : typeof err?.code === 'number'
                ? err.code
                : null,
        })
      },
    )
  })
}
