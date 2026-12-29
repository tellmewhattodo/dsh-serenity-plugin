/**
 * relay/fs.ts — relay 存储面的共享文件原语（原子写 + JSON 读）。
 *
 * 2026-12-29 收拢：`store.ts` 与 `peers.ts` 原先各有一份逐字相同的 atomicWrite / readJson，
 * 语义保持不变——先写 `<root>/AGENT_SESSIONS/_relay/tmp/<ts>-<rand>.tmp` 再 rename。
 */

import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpDir } from './paths.js'

export function atomicWrite(path: string, data: string | Buffer, root: string): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmpRoot = tmpDir(root)
  mkdirSync(tmpRoot, { recursive: true })
  const tmp = join(tmpRoot, `${Date.now()}-${randomBytes(4).toString('hex')}.tmp`)
  writeFileSync(tmp, data)
  renameSync(tmp, path)
}

export function readJson(path: string): Record<string, unknown> | null {
  try {
    if (!existsSync(path)) return null
    const v = JSON.parse(readFileSync(path, 'utf-8')) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}
