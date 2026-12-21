/**
 * tools/git/hook.ts — pluggable pre-commit hook point (warn-only).
 *
 * The CCC declares a script path in `.opencode/serenity.json` (`containerGit.preCommitHook`);
 * container_git runs it after staging and before committing. Output is attached to the receipt
 * but a non-zero exit or timeout NEVER blocks the commit — container-side checks (comment-lint
 * and friends) stay advisory at the ACC boundary.
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolveInside, readGitPreCommitHook, DEFAULT_SERENITY_CONFIG_PATHS } from '../../kernel/ccc.js'

const HOOK_TIMEOUT_MS = 15_000
const HOOK_OUTPUT_MAX = 4_000

export interface PreCommitHookResult {
  configured: boolean
  ok: boolean
  output: string
}

function spawnOnce(cmd: string, args: string[], payload: string, timeoutMs: number): Promise<{ ok: boolean; code?: string; out: string }> {
  return new Promise((resolvePromise) => {
    let settled = false
    let out = ''
    let child: ReturnType<typeof spawn> | null = null
    try {
      child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (err) {
      resolvePromise({ ok: false, code: 'SPAWN_ERR', out: String(err) })
      return
    }
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child?.kill('SIGKILL')
      resolvePromise({ ok: false, out: `hook 执行超时（>${Math.round(timeoutMs / 1000)}s，已 kill）` })
    }, timeoutMs)
    child.stdin?.on('error', () => {})
    child.stdin?.write(payload)
    child.stdin?.end()
    child.stdout?.on('data', (d: Buffer) => { out = (out + d.toString()).slice(0, HOOK_OUTPUT_MAX) })
    child.stderr?.on('data', (d: Buffer) => { out = (out + d.toString()).slice(0, HOOK_OUTPUT_MAX) })
    child.on('error', (err: NodeJS.ErrnoException) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolvePromise({ ok: false, code: err.code, out: String(err.message ?? err) })
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolvePromise({ ok: code === 0, out })
    })
  })
}

/** Run the configured pre-commit hook; never throws. */
export async function runPreCommitHook(
  root: string,
  event: Record<string, unknown>,
  opts: { hookRel?: string | null; timeoutMs?: number } = {},
): Promise<PreCommitHookResult> {
  const hookRel = opts.hookRel !== undefined ? opts.hookRel : readGitPreCommitHook(root, DEFAULT_SERENITY_CONFIG_PATHS)
  if (hookRel === null || hookRel === '') return { configured: false, ok: true, output: '' }
  let scriptAbs: string
  try {
    scriptAbs = resolveInside(root, hookRel)
    if (!existsSync(scriptAbs)) {
      return { configured: true, ok: false, output: `pre-commit hook 脚本不存在: ${hookRel}` }
    }
  } catch (err) {
    return { configured: true, ok: false, output: `pre-commit hook 不可用: ${hookRel} — ${String((err as Error)?.message ?? err)}` }
  }
  const payload = JSON.stringify(event)
  const timeoutMs = opts.timeoutMs ?? HOOK_TIMEOUT_MS
  const runners: Array<[string, string[]]> = [
    ['bun', [scriptAbs]],
    [process.execPath, [scriptAbs]],
  ]
  for (const [cmd, args] of runners) {
    const res = await spawnOnce(cmd, args, payload, timeoutMs)
    if (!res.ok && res.code === 'ENOENT') continue
    return { configured: true, ok: res.ok, output: res.out }
  }
  return { configured: true, ok: false, output: 'pre-commit hook 执行失败（bun 与 node 均不可用）' }
}
