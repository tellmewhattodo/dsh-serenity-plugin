/**
 * relay/handoff.ts — 入站交接的唯一回调注册点（叶子模块，防 store→sidecar 循环依赖）。
 *
 * store 在新入站 item 落盘后调用 `notifyRelayInbound`；sidecar/manager 装配时注册回调，
 * 仅向「在线且订阅 relay」的 slot 写 `relay` 帧；无回调 ⇒ 静默 no-op（数据留 inbox）。
 */

import type { RelayInboundItem } from './types.js'

export type RelayInboundHandler = (root: string, dirName: string, item: RelayInboundItem) => void

let handler: RelayInboundHandler | null = null

export function setRelayInboundHandler(fn: RelayInboundHandler): void {
  handler = fn
}

export function clearRelayInboundHandler(): void {
  handler = null
}

export function notifyRelayInbound(root: string, dirName: string, item: RelayInboundItem): void {
  if (handler === null) return
  try {
    handler(root, dirName, item)
  } catch {
    /* 旁路容忍：交接失败不影响已落盘的事实 */
  }
}
