/**
 * relay/stream-handoff.ts — 流式面与 sidecar manager 之间的叶子桥（防循环 import）。
 *
 * manager 装配时 `setStreamBridge({...})` 注册：处理器可用性查询（slot 在线且 streamSubscribed）
 * 与向 slot 写 stream 帧。stream.ts 只调本模块；无桥 ⇒ 无处理器（升级前 503）。
 */

import type { SidecarFrame } from '../sidecar/protocol.js'

export interface StreamBridge {
  /** 该轨迹的 sidecar slot 是否在线且已订阅 stream（未订阅/不存在/gaveUp ⇒ false） */
  isProcessorAvailable(root: string, dirName: string): boolean
  /** 向 slot 写一帧（open/data/control/end/pause/resume）；无 slot 或写失败 ⇒ false */
  writeFrame(root: string, dirName: string, frame: SidecarFrame): boolean
}

let bridge: StreamBridge | null = null

export function setStreamBridge(next: StreamBridge): void {
  bridge = next
}

export function clearStreamBridge(): void {
  bridge = null
}

export function isStreamProcessorAvailable(root: string, dirName: string): boolean {
  if (bridge === null) return false
  try {
    return bridge.isProcessorAvailable(root, dirName)
  } catch {
    return false
  }
}

export function writeStreamFrame(root: string, dirName: string, frame: SidecarFrame): boolean {
  if (bridge === null) return false
  try {
    return bridge.writeFrame(root, dirName, frame)
  } catch {
    return false
  }
}
