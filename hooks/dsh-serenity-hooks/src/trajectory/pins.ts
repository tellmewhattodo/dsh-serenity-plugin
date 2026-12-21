/**
 * trajectory/pins.ts — 轨迹级置顶（侧边栏轨迹主体视图的置顶集合，2026-12-16）
 *
 * ## 为什么是"轨迹级"而不是复用宿主的 session pin
 * 宿主的置顶挂在**会话 id** 上，而会话只是轨迹的可弃载体 —— 载体换代（rebuild 新建会话）后
 * 置顶就丢了。轨迹的稳定身份是目录名（`dirName`），置顶因此落在 `<CCC>/AGENT_SESSIONS/.trajectory-pins.json`。
 *
 * 文件形状：`{ "pins": ["<dirName>", ...] }`（最近置顶的在前）。
 * `readAllSessions` 只扫目录且跳过 `.` 前缀 ⇒ 这个隐藏文件不会被当成轨迹列出。
 * 写盘一律 tmp+rename 原子替换；读失败/坏形状 ⇒ 空集（置顶只是排序偏好，不值得让端点 500）。
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { sessionsRoot } from './core.js'

export const TRAJECTORY_PINS_FILENAME = '.trajectory-pins.json'

function pinsPath(root: string): string {
  return join(sessionsRoot(root), TRAJECTORY_PINS_FILENAME)
}

/** 读置顶目录名清单（保序，去重）。读不到或形状不对 ⇒ `[]`。 */
export function readTrajectoryPins(root: string): string[] {
  try {
    return parseTrajectoryPins(readFileSync(pinsPath(root), 'utf-8'))
  } catch {
    return []
  }
}

function parseTrajectoryPins(rawText: string): string[] {
  const raw = JSON.parse(rawText) as { pins?: unknown }
  if (!Array.isArray(raw?.pins)) return []
  const out: string[] = []
  for (const item of raw.pins) {
    if (typeof item === 'string' && item !== '' && !out.includes(item)) out.push(item)
  }
  return out
}

export async function readTrajectoryPinsAsync(root: string): Promise<string[]> {
  try {
    return parseTrajectoryPins(await readFile(pinsPath(root), 'utf-8'))
  } catch {
    return []
  }
}

function writeTrajectoryPins(root: string, pins: readonly string[]): void {
  const dir = sessionsRoot(root)
  mkdirSync(dir, { recursive: true })
  const file = pinsPath(root)
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(tmp, `${JSON.stringify({ pins }, null, 2)}\n`, 'utf-8')
  renameSync(tmp, file)
}

/**
 * 置顶 / 取消置顶一条轨迹，返回更新后的清单。
 * 置顶是幂等的：已在清单里只把它移到最前（不重复）。
 */
export function setTrajectoryPinned(root: string, dirName: string, pinned: boolean): string[] {
  const before = readTrajectoryPins(root)
  const next = pinned
    ? [dirName, ...before.filter(d => d !== dirName)]
    : before.filter(d => d !== dirName)
  writeTrajectoryPins(root, next)
  return next
}
