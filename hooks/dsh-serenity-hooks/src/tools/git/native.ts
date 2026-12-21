/**
 * tools/git/native.ts — serenity_bash 的原生 `git` 命令（只读通用 git；2026-12-21 owner 令）。
 *
 * 与 `container_git`（容器仓库专用：status/commit/push/pull/log/diff）分工：
 *   · `git` = 在 CCC 根内的任意仓库上跑**原生 git 的只读子命令**（`-C <path>`、`log --oneline -5`、
 *     `branch -a --list`、`show`、`ls-files` 等），参数原样透传；
 *   · 写类（commit/push/pull）仍走 `container_git`（它带本地提交/推送的判据与回执）。
 * 子进程走异步 `execFile`（不阻塞宿主事件循环）；`-C` 解析后必须仍在 CCC 根内。
 */

import { execFile } from 'node:child_process'
import { resolve } from 'node:path'
import { pathInside } from '../../kernel/ccc.js'
import type { SerenityCapability } from '../serenity-bash/capability.js'

/** 允许透传的只读 git 子命令（写类一律拒绝并指向 container_git） */
export const NATIVE_GIT_SUBCOMMANDS = [
  'status', 'log', 'diff', 'show', 'branch', 'tag', 'rev-parse', 'rev-list',
  'ls-files', 'ls-tree', 'ls-remote', 'cat-file', 'describe', 'remote', 'grep',
  'blame', 'shortlog', 'reflog', 'merge-base', 'for-each-ref', 'show-ref',
  'symbolic-ref', 'name-rev', 'check-ignore', 'count-objects', 'version', 'help',
  'fetch',
] as const

const NETWORK_SUBCOMMANDS = new Set(['fetch', 'ls-remote'])
const LOCAL_TIMEOUT_MS = 30_000
const NET_TIMEOUT_MS = 180_000

function timeoutMs(envName: string, dflt: number): number {
  const v = Number(process.env[envName] ?? '')
  return Number.isFinite(v) && v > 0 ? v : dflt
}

interface GitProcessResult {
  status: number | null
  stdout: string
  stderr: string
  timedOut: boolean
}

function runGitProcess(argv: string[], cwd: string, timeoutMs: number): Promise<GitProcessResult> {
  return new Promise((resolvePromise) => {
    execFile(
      'git',
      argv,
      { cwd, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err === null) {
          resolvePromise({ status: 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), timedOut: false })
          return
        }
        const e = err as NodeJS.ErrnoException & { killed?: boolean; signal?: NodeJS.Signals | null }
        const timedOut = e.killed === true || e.code === 'ETIMEDOUT' || (e.signal != null && e.code == null)
        const status = typeof e.code === 'number' ? e.code : null
        resolvePromise({ status, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), timedOut })
      },
    )
  })
}

export const GIT_NATIVE_CAPABILITY: SerenityCapability = {
  doc: {
    details:
      'Read-only git over any repository inside the CCC root (native git arguments are passed through). '
      + 'Global options accepted: -C <path> (repeatable, must stay inside the CCC root), -c <key=value>, --no-pager, --no-color. '
      + `Supported subcommands: ${NATIVE_GIT_SUBCOMMANDS.join(', ')}. `
      + 'Examples: git -C AI_LAB/some-repo log --oneline -5; git branch -a --list \'*pattern*\'; git show HEAD --stat. '
      + 'Write operations on the CCC repository (status/commit/push/pull/log/diff in CCC format) use `container_git`. '
      + 'Exit code is passed through from git (0 success, 1 no match/nonzero, 124 timeout).',
    parameters: {
      argv: { type: 'array', items: { type: 'string' }, description: 'git arguments after the command name, e.g. ["-C","sub/repo","log","--oneline","-5"]' },
    },
  },
  async run(args, env) {
    const argv = Array.isArray(args.argv)
      ? args.argv.filter((a): a is string => typeof a === 'string')
      : []
    if (argv.length === 0) throw new Error('git: missing arguments (run `help git`)')
    const rootAbs = resolve(env.root)
    let cwd = rootAbs
    const rest: string[] = []
    let i = 0
    while (i < argv.length) {
      const a = argv[i]!
      if (a === '-C') {
        const p = argv[i + 1]
        if (p === undefined || p === '') throw new Error('git: -C requires a path')
        cwd = p.startsWith('/') ? resolve(p) : resolve(cwd, p)
        if (!pathInside(rootAbs, cwd)) throw new Error(`git: -C path escapes the CCC root: ${p}`)
        i += 2
        continue
      }
      if (a === '-c') {
        const kv = argv[i + 1]
        if (kv === undefined) throw new Error('git: -c requires key=value')
        rest.push('-c', kv)
        i += 2
        continue
      }
      if (a === '--no-pager' || a === '--no-color' || a === '--paginate') {
        rest.push(a)
        i += 1
        continue
      }
      break
    }
    const sub = argv[i]
    if (sub === undefined) throw new Error('git: missing subcommand (run `help git`)')
    if (!(NATIVE_GIT_SUBCOMMANDS as readonly string[]).includes(sub)) {
      throw new Error(
        `git: subcommand "${sub}" is not supported (read-only git commands only; use container_git for CCC repo commit/push/pull)`,
      )
    }
    for (const a of argv.slice(i)) rest.push(a)
    const timeout = NETWORK_SUBCOMMANDS.has(sub)
      ? timeoutMs('DSH_GIT_NET_TIMEOUT_MS', NET_TIMEOUT_MS)
      : timeoutMs('DSH_GIT_TIMEOUT_MS', LOCAL_TIMEOUT_MS)
    const r = await runGitProcess(rest, cwd, timeout)
    const parts: string[] = []
    if (r.stdout.trim() !== '') parts.push(r.stdout.trimEnd())
    if (r.stderr.trim() !== '') parts.push(r.stderr.trimEnd())
    if (r.timedOut) parts.push(`[TIMEOUT] git ${sub} did not finish within ${Math.round(timeout / 1000)}s`)
    const text = parts.length > 0 ? parts.join('\n') : '(no output)'
    const exitCode = r.timedOut ? 124 : (r.status ?? 1)
    return { __exit: exitCode, text }
  },
}
