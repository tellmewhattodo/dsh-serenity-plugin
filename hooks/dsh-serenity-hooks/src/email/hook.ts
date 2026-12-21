/**
 * email/hook.ts — CCC email.hook 事件（incoming / outgoing，JSON 经 stdin）。
 *
 * 旁路容忍：fire-and-forget、15s 超时 kill、失败仅日志，不阻断收件/发件主流程。
 */

import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolveInside } from '../kernel/ccc.js'

const EMAIL_HOOK_TIMEOUT_MS = 15_000
const HOOK_LOG_MAX = 500

export interface EmailHookAttachment {
  name: string
  size: number
  relPath?: string
}

export interface EmailHookMessage {
  messageId?: string
  inReplyTo?: string
  references?: string[]
  subject: string
  from?: string
  to: string[]
  cc: string[]
  bcc?: string[]
  date?: string
  text: string
  attachments: EmailHookAttachment[]
}

export interface EmailHookEvent {
  event: 'incoming' | 'outgoing'
  ts: number
  cccRoot: string
  channel: 'email'
  accountId: string
  address: string
  userId: string
  sessionId: string
  trajectory: string
  message: EmailHookMessage
}

export function buildEmailIncomingHookEvent(input: {
  cccRoot: string
  accountId: string
  address: string
  from: string
  sessionId: string
  trajectory: string
  message: EmailHookMessage
}): EmailHookEvent {
  return {
    event: 'incoming',
    ts: Date.now(),
    cccRoot: input.cccRoot,
    channel: 'email',
    accountId: input.accountId,
    address: input.address,
    userId: input.from,
    sessionId: input.sessionId,
    trajectory: input.trajectory,
    message: input.message,
  }
}

export function buildEmailOutgoingHookEvent(input: {
  cccRoot: string
  accountId: string
  address: string
  to: string[]
  sessionId: string
  trajectory: string
  message: EmailHookMessage
}): EmailHookEvent {
  return {
    event: 'outgoing',
    ts: Date.now(),
    cccRoot: input.cccRoot,
    channel: 'email',
    accountId: input.accountId,
    address: input.address,
    userId: input.to[0] ?? '',
    sessionId: input.sessionId,
    trajectory: input.trajectory,
    message: input.message,
  }
}

export interface EmailHookRunResult {
  ok: boolean
  detail?: string
}

export async function runEmailHook(
  root: string,
  hookRel: string,
  event: EmailHookEvent,
  timeoutMs: number = EMAIL_HOOK_TIMEOUT_MS,
): Promise<EmailHookRunResult> {
  let scriptAbs: string
  try {
    scriptAbs = resolveInside(root, hookRel)
  } catch {
    return { ok: false, detail: `email hook 路径逃逸（须在 CCC 根内）: ${hookRel}` }
  }
  if (!existsSync(scriptAbs)) {
    console.log(`[serenity-hooks] email hook 脚本缺失: ${hookRel}`)
    return { ok: false, detail: `hook 脚本不存在: ${hookRel}` }
  }
  const json = JSON.stringify(event)
  const runners: Array<[string, string[]]> = [
    ['bun', [scriptAbs]],
    [process.execPath, [scriptAbs]],
  ]
  for (const [cmd, args] of runners) {
    try {
      const res = await runOnce(cmd, args, json, timeoutMs)
      if (!res.ok && res.code === 'ENOENT') continue
      return res
    } catch {
      continue
    }
  }
  return { ok: false, detail: 'hook 执行失败（bun 与 node 均不可用）' }
}

function runOnce(cmd: string, args: string[], json: string, timeoutMs: number): Promise<EmailHookRunResult & { code?: string }> {
  return new Promise((resolvePromise) => {
    let settled = false
    let stdout = ''
    let stderr = ''
    let child: ReturnType<typeof spawn> | null = null
    try {
      child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] })
    } catch (err) {
      return resolvePromise({ ok: false, code: 'SPAWN_ERR', detail: String(err) })
    }
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child?.kill('SIGKILL')
      resolvePromise({ ok: false, detail: `hook 执行超时（>${Math.round(timeoutMs / 1000)}s，已 kill）` })
    }, timeoutMs)
    child.stdin?.on('error', () => {})
    child.stdin?.write(json)
    child.stdin?.end()
    child.stdout?.on('data', (d: Buffer) => {
      stdout = (stdout + d.toString()).slice(0, HOOK_LOG_MAX)
    })
    child.stderr?.on('data', (d: Buffer) => {
      stderr = (stderr + d.toString()).slice(0, HOOK_LOG_MAX)
    })
    child.on('error', (err: NodeJS.ErrnoException) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolvePromise({ ok: false, code: err.code, detail: String(err.message ?? err) })
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (code === 0) resolvePromise({ ok: true, detail: stdout.trim() || undefined })
      else resolvePromise({ ok: false, detail: `hook exit ${code}${stderr ? `: ${stderr.trim()}` : ''}` })
    })
  })
}
