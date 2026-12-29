/**
 * wake/target.ts — 唤醒目标定位（`S###` 或目录名 → 目录名 + SESSION.md 绝对路径）。
 * （2026-12-29 重构：从 wake/target.ts 下沉至 trajectory/wake-target.ts——trajectory 层需要它，
 *   拆掉 trajectory→wake 反向边；内容未改。）
 */

import { basename, join } from 'node:path'
import { existsSync } from 'node:fs'
import { findSession, sessionsRoot } from './core.js'

/** 目标定位：目录名 + SESSION.md 绝对路径 */
export interface WakeTarget {
  dirName: string
  mdPath: string
}

/**
 * 解析条目的 target（`S###` 或完整目录名）→ 目录名 + SESSION.md 路径。
 * @param root CCC 根
 * @param target 条目里的目标标识
 * @returns 命中返回目录信息，未命中 null
 */
export function resolveWakeTarget(root: string, target: string): WakeTarget | null {
  const found = findSession(sessionsRoot(root), target)
  if (!found) return null
  const mdPath = join(found.path, 'SESSION.md')
  if (!existsSync(mdPath)) return null
  return { dirName: basename(found.path), mdPath }
}
