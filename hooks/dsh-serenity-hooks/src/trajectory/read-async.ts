/**
 * trajectory/read-async.ts — 轨迹声明类文件的异步读取（fs/promises）。
 *
 * 同步读取仍是权威实现，仍在 `bind-file.ts` / `policy/files.ts`；
 * 本模块只把同一组 IO 换成异步，供 HTTP 只读路由避免在请求期间阻塞事件循环。
 * 文件名族直接复用那两个模块的常量，避免两套名字各自漂移。
 */

import { access, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  BIND_FILENAME_FAMILY,
  type BindDeclaration,
} from './bind-file.js'
import { TRAJECTORY_FILENAME_FAMILY } from './policy/files.js'

function asDeclaration(value: unknown): BindDeclaration | null {
  const d = value as Partial<BindDeclaration> | null | undefined
  if (!d || typeof d !== 'object') return null
  if (typeof d.sessionId !== 'string' || d.sessionId === '') return null
  return {
    sessionId: d.sessionId,
    at: typeof d.at === 'number' ? d.at : 0,
    action: typeof d.action === 'string' && d.action !== '' ? d.action : 'activate',
    ...(typeof d.note === 'string' && d.note !== '' ? { note: d.note } : {}),
    ...(d.createdAsUser === true ? { createdAsUser: true } : {}),
  }
}

/** {@link readBindDeclaration} 的异步版（同一文件名族、同一形状归一、永不抛）。 */
export async function readBindDeclarationAsync(trajectoryDir: string): Promise<BindDeclaration | null> {
  for (const name of BIND_FILENAME_FAMILY) {
    const p = join(trajectoryDir, name)
    try {
      await access(p)
      return asDeclaration(JSON.parse(await readFile(p, 'utf-8')))
    } catch {
      /* 缺文件 / 坏 JSON ⇒ 试下一个名字族成员，与同步版同向 */
    }
  }
  return null
}

/** {@link findTrajectoryFile} 的异步版：族内第一个存在的声明文件。 */
export async function findTrajectoryFileAsync(trajectoryDir: string): Promise<string | null> {
  for (const name of TRAJECTORY_FILENAME_FAMILY) {
    const p = join(trajectoryDir, name)
    try {
      await access(p)
      return p
    } catch {
      /* 单条查不到 ⇒ 试下一个（不抛） */
    }
  }
  return null
}

/** {@link readTrajectoryFile} 的异步版（返回值形状与错误文案与同步版一致）。 */
export async function readTrajectoryFileAsync(
  trajectoryDir: string,
): Promise<{ file: string; data: Record<string, unknown> | null; error: string | null } | null> {
  const file = await findTrajectoryFileAsync(trajectoryDir)
  if (file === null) return null
  let raw: unknown
  try {
    raw = JSON.parse(await readFile(file, 'utf-8'))
  } catch (err) {
    return { file, data: null, error: `JSON 解析失败（${String((err as Error)?.message ?? err)}）` }
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { file, data: null, error: '顶层不是对象' }
  }
  return { file, data: raw as Record<string, unknown>, error: null }
}
