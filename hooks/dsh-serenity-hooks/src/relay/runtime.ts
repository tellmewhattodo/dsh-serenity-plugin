/**
 * relay/runtime.ts — 当前进程的 relay 运行时表（监听状态、根清单、活动流计数、限流窗口）。
 *
 * 给 `relay status`（无 ctx 的最小入口）与多根解析提供进程内状态；不持久化。
 */

export interface RelayListenerInfo {
  host: string
  port: number
  enabled: boolean
}

export interface RelayRuntime {
  /** 本进程已知的 CCC 根（由 listCccs 枚举；空 = 未初始化） */
  roots: string[]
  /** 最近的监听状态（null = 未启动/已停） */
  listener: RelayListenerInfo | null
  /** 最近一次监听错误（启动失败时记录） */
  lastError: string | null
}

let runtime: RelayRuntime = { roots: [], listener: null, lastError: null }

export function getRelayRuntime(): RelayRuntime {
  return runtime
}

export function setRelayRoots(roots: string[]): void {
  runtime = { ...runtime, roots: [...new Set(roots)] }
}

export function setRelayListener(info: RelayListenerInfo | null, error: string | null = null): void {
  runtime = { ...runtime, listener: info, lastError: error }
}

export function invalidateRootIndex(): void {
  runtime = { ...runtime, roots: [] }
}

export function relayListenerStatus(): RelayListenerInfo | null {
  return runtime.listener
}

// ── 每 peer 滑动窗口限流（HTTP 面；流式帧不计入） ──

const rateWindows = new Map<string, number[]>()

export function checkRateLimit(peerKey: string, maxPerMinute: number, now = Date.now()): { ok: boolean; retryAfterSec: number } {
  if (maxPerMinute <= 0) return { ok: true, retryAfterSec: 0 }
  const win = (rateWindows.get(peerKey) ?? []).filter((t) => now - t < 60_000)
  if (win.length >= maxPerMinute) {
    rateWindows.set(peerKey, win)
    const oldest = win[0] ?? now
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((60_000 - (now - oldest)) / 1000)) }
  }
  win.push(now)
  rateWindows.set(peerKey, win)
  return { ok: true, retryAfterSec: 0 }
}

export function __resetRelayRuntimeForTest(): void {
  runtime = { roots: [], listener: null, lastError: null }
  rateWindows.clear()
}
