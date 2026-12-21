/**
 * email/poller.ts — 每账号一个收件轮询循环（ACC 机器级；配置变化热生效）。
 *
 * 正常间隔 pollIntervalSec（缺省 60s，最小 15s）；连接/认证失败指数退避（上限 10 分钟）。
 */

import type { Context } from 'cordis'
import { readSimpleSettings } from '../surface/settings.js'
import { pollEmailAccount, type EmailInboundDeps } from './inbound.js'
import { accountBound } from './accounts.js'

interface EmailLoopState {
  stopped: boolean
  running: boolean
  timer: NodeJS.Timeout | null
  lastPollAt: number | null
  lastError: string | null
  failures: number
}

const loops = new Map<string, EmailLoopState>()
let resyncTimer: NodeJS.Timeout | null = null

const MIN_POLL_SEC = 15
const MAX_BACKOFF_MS = 10 * 60 * 1000

function stopLoop(state: EmailLoopState): void {
  state.stopped = true
  if (state.timer) {
    clearTimeout(state.timer)
    state.timer = null
  }
}

function startLoop(ctx: Context, accountId: string, deps: EmailInboundDeps = {}): void {
  const state: EmailLoopState = { stopped: false, running: false, timer: null, lastPollAt: null, lastError: null, failures: 0 }
  loops.set(accountId, state)

  const schedule = (delayMs: number): void => {
    if (state.stopped) return
    state.timer = setTimeout(() => { void tick() }, delayMs)
  }

  const tick = async (): Promise<void> => {
    if (state.stopped || state.running) return
    const settings = readSimpleSettings().email
    const account = settings.accounts.find((a) => a.accountId === accountId)
    if (!settings.enabled || !account || account.enabled === false || !accountBound(account)) {
      stopLoop(state)
      loops.delete(accountId)
      return
    }
    state.running = true
    try {
      const res = await pollEmailAccount(ctx, account, settings, deps)
      state.lastPollAt = Date.now()
      state.lastError = res.error ?? null
      if (res.ok) {
        state.failures = 0
        schedule(Math.max(MIN_POLL_SEC, settings.pollIntervalSec) * 1000)
      } else {
        state.failures += 1
        const base = Math.max(MIN_POLL_SEC, settings.pollIntervalSec) * 1000
        const delay = Math.min(MAX_BACKOFF_MS, base * 2 ** Math.min(state.failures - 1, 6))
        schedule(delay)
      }
    } catch (err) {
      state.lastError = err instanceof Error ? err.message : String(err)
      state.failures += 1
      const base = Math.max(MIN_POLL_SEC, settings.pollIntervalSec) * 1000
      schedule(Math.min(MAX_BACKOFF_MS, base * 2 ** Math.min(state.failures - 1, 6)))
    } finally {
      state.running = false
    }
  }

  schedule(0)
}

export function syncEmailPollers(ctx: Context, deps: EmailInboundDeps = {}): void {
  const settings = readSimpleSettings().email
  const desired = new Set<string>()
  if (settings.enabled) {
    for (const account of settings.accounts) {
      if (account.enabled === false) continue
      if (!accountBound(account)) continue
      desired.add(account.accountId)
      if (!loops.has(account.accountId)) startLoop(ctx, account.accountId, deps)
    }
  }
  for (const [id, state] of [...loops]) {
    if (!desired.has(id)) {
      stopLoop(state)
      loops.delete(id)
    }
  }
}

export function registerEmailBridge(ctx: Context): void {
  try {
    syncEmailPollers(ctx)
  } catch {
    /* 装配失败不阻断插件装载 */
  }
  if (!resyncTimer) {
    resyncTimer = setInterval(() => {
      try {
        syncEmailPollers(ctx)
      } catch {
        /* 忽略 */
      }
    }, 15_000)
    resyncTimer.unref?.()
  }
}

export function stopAllEmailPollers(): void {
  for (const state of loops.values()) stopLoop(state)
  loops.clear()
  if (resyncTimer) {
    clearInterval(resyncTimer)
    resyncTimer = null
  }
}

export function emailPollerStatus(): Array<{ accountId: string; lastPollAt: number | null; lastError: string | null; failures: number }> {
  return [...loops.entries()].map(([accountId, s]) => ({
    accountId,
    lastPollAt: s.lastPollAt,
    lastError: s.lastError,
    failures: s.failures,
  }))
}

export function __resetEmailPollersForTest(): void {
  stopAllEmailPollers()
}
