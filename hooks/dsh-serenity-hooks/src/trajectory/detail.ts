/**
 * trajectory/detail.ts — 轨迹详情面板的服务端取数（只读）
 *
 * 单次读取一条轨迹的**磁盘事实**，供「查看轨迹详情」展示：
 * PROMPT.md 正文与元数据、SESSION.md 元数据、绑定声明、轨迹约束、待唤醒清单。
 * 浏览器读不到盘 ⇒ 服务端取数、面板只渲染（与 `/serenity/trajectory-catalog` 同规）。
 */

import { closeSync, openSync, readFileSync, readSync, statSync } from 'node:fs'
import { open, readFile, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { activeTrajectoryDirPath, activeTrajectoryDirPathAsync } from './core.js'
import { readBindDeclaration, type BindDeclaration } from './bind-file.js'
import { readBindDeclarationAsync } from './read-async.js'
import {
  readTrajectoryConstraintAt,
  readTrajectoryConstraintAtAsync,
  type TrajectoryConstraint,
} from './policy/profile.js'
import { trajectoryPromptPath } from './prompt.js'
import { listWakes } from '../wake/registry.js'
import { resolveWakeTarget } from '../wake/scheduler.js'

/** 面板一次最多返回的 PROMPT.md 字节数（超出截断并标记，防一条超大文件拖垮响应） */
export const MAX_TRAJECTORY_PROMPT_BYTES = 256 * 1024

export interface TrajectoryFileMeta {
  exists: boolean
  bytes: number | null
  mtimeMs: number | null
}

export interface TrajectoryPromptFileDetail extends TrajectoryFileMeta {
  text: string | null
  truncated: boolean
  error?: string
}

export interface TrajectoryConstraintDetail {
  file: string
  model?: string
  tools?: string[]
  msms?: string[]
  commands?: string[]
  writes?: string[]
  cognitiveTrajectory: { session: boolean; keeper: boolean; rebuild: boolean }
  resident?: { serves?: string }
  promptInjection?: { injection?: string; replaces?: string[] }
  systemPromptFile?: string
  systemPromptChars: number
}

export interface TrajectoryDetail {
  dirName: string
  promptMd: TrajectoryPromptFileDetail
  sessionMd: TrajectoryFileMeta
  bind: BindDeclaration | null
  constraint: TrajectoryConstraintDetail | null
  wakes: { readable: boolean; pending: Array<{ at: string; message: string }> }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function fileMeta(absPath: string): TrajectoryFileMeta {
  try {
    const st = statSync(absPath)
    if (!st.isFile()) return { exists: false, bytes: null, mtimeMs: null }
    return { exists: true, bytes: st.size, mtimeMs: st.mtimeMs }
  } catch {
    return { exists: false, bytes: null, mtimeMs: null }
  }
}

function readPromptMd(absPath: string): TrajectoryPromptFileDetail {
  let st: ReturnType<typeof statSync>
  try {
    st = statSync(absPath)
  } catch (err) {
    if ((err as { code?: string }).code === 'ENOENT') {
      return { exists: false, bytes: null, mtimeMs: null, text: null, truncated: false }
    }
    return { exists: true, bytes: null, mtimeMs: null, text: null, truncated: false, error: errorText(err) }
  }
  if (!st.isFile()) {
    return { exists: false, bytes: null, mtimeMs: null, text: null, truncated: false }
  }
  const truncated = st.size > MAX_TRAJECTORY_PROMPT_BYTES
  try {
    let text: string
    if (!truncated) {
      text = readFileSync(absPath, 'utf-8')
    } else {
      const fd = openSync(absPath, 'r')
      try {
        const buf = Buffer.alloc(MAX_TRAJECTORY_PROMPT_BYTES)
        const n = readSync(fd, buf, 0, buf.length, 0)
        text = buf.subarray(0, n).toString('utf-8')
      } finally {
        closeSync(fd)
      }
    }
    return { exists: true, bytes: st.size, mtimeMs: st.mtimeMs, text, truncated }
  } catch (err) {
    return { exists: true, bytes: st.size, mtimeMs: st.mtimeMs, text: null, truncated, error: errorText(err) }
  }
}

function constraintDetailOf(prof: TrajectoryConstraint | null): TrajectoryConstraintDetail | null {
  if (prof === null) return null
  return {
    file: basename(prof.path),
    ...(prof.model === undefined ? {} : { model: prof.model }),
    ...(prof.tools === undefined ? {} : { tools: [...prof.tools] }),
    ...(prof.msms === undefined ? {} : { msms: [...prof.msms] }),
    ...(prof.commands === undefined ? {} : { commands: [...prof.commands] }),
    ...(prof.writes === undefined ? {} : { writes: [...prof.writes] }),
    cognitiveTrajectory: { ...prof.cognitiveTrajectory },
    ...(prof.resident === undefined ? {} : { resident: { ...prof.resident } }),
    ...(prof.prompt === undefined ? {} : { promptInjection: { ...prof.prompt } }),
    ...(prof.systemPromptFile === undefined ? {} : { systemPromptFile: prof.systemPromptFile }),
    systemPromptChars: typeof prof.systemPrompt === 'string' ? prof.systemPrompt.length : 0,
  }
}

function constraintDetail(root: string, dir: string): TrajectoryConstraintDetail | null {
  return constraintDetailOf(readTrajectoryConstraintAt(dir, root))
}

async function fileMetaAsync(absPath: string): Promise<TrajectoryFileMeta> {
  try {
    const st = await stat(absPath)
    if (!st.isFile()) return { exists: false, bytes: null, mtimeMs: null }
    return { exists: true, bytes: st.size, mtimeMs: st.mtimeMs }
  } catch {
    return { exists: false, bytes: null, mtimeMs: null }
  }
}

async function readPromptMdAsync(absPath: string): Promise<TrajectoryPromptFileDetail> {
  let st: Awaited<ReturnType<typeof stat>>
  try {
    st = await stat(absPath)
  } catch (err) {
    if ((err as { code?: string }).code === 'ENOENT') {
      return { exists: false, bytes: null, mtimeMs: null, text: null, truncated: false }
    }
    return { exists: true, bytes: null, mtimeMs: null, text: null, truncated: false, error: errorText(err) }
  }
  if (!st.isFile()) {
    return { exists: false, bytes: null, mtimeMs: null, text: null, truncated: false }
  }
  const truncated = st.size > MAX_TRAJECTORY_PROMPT_BYTES
  try {
    let text: string
    if (!truncated) {
      text = await readFile(absPath, 'utf-8')
    } else {
      const fh = await open(absPath, 'r')
      try {
        const buf = Buffer.alloc(MAX_TRAJECTORY_PROMPT_BYTES)
        const { bytesRead } = await fh.read(buf, 0, buf.length, 0)
        text = buf.subarray(0, bytesRead).toString('utf-8')
      } finally {
        await fh.close()
      }
    }
    return { exists: true, bytes: st.size, mtimeMs: st.mtimeMs, text, truncated }
  } catch (err) {
    return { exists: true, bytes: st.size, mtimeMs: st.mtimeMs, text: null, truncated, error: errorText(err) }
  }
}

function wakeDetail(root: string, dirName: string): TrajectoryDetail['wakes'] {
  try {
    const { entries, error } = listWakes(root, { pendingOnly: true })
    if (error !== null) return { readable: false, pending: [] }
    const pending = entries
      .filter((e) => resolveWakeTarget(root, e.target)?.dirName === dirName)
      .map((e) => ({ at: e.at, message: e.message }))
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    return { readable: true, pending }
  } catch {
    return { readable: false, pending: [] }
  }
}

/**
 * 读一条活跃轨迹的详情。
 * @param root CCC 根
 * @param dirName 活跃轨迹目录名（经 `activeTrajectoryDirPath` 校验，防路径穿越）
 * @returns 详情；目录名不合法或目录不存在 ⇒ null
 */
export function buildTrajectoryDetail(root: string, dirName: string): TrajectoryDetail | null {
  const dir = activeTrajectoryDirPath(root, dirName)
  if (dir === null) return null
  return composeTrajectoryDetail(
    dirName,
    readPromptMd(trajectoryPromptPath(root, dirName)),
    fileMeta(join(dir, 'SESSION.md')),
    readBindDeclaration(dir),
    constraintDetail(root, dir),
    wakeDetail(root, dirName),
  )
}

export async function buildTrajectoryDetailAsync(root: string, dirName: string): Promise<TrajectoryDetail | null> {
  const dir = await activeTrajectoryDirPathAsync(root, dirName)
  if (dir === null) return null
  return composeTrajectoryDetail(
    dirName,
    await readPromptMdAsync(trajectoryPromptPath(root, dirName)),
    await fileMetaAsync(join(dir, 'SESSION.md')),
    await readBindDeclarationAsync(dir),
    constraintDetailOf(await readTrajectoryConstraintAtAsync(dir, root)),
    wakeDetail(root, dirName),
  )
}

function composeTrajectoryDetail(
  dirName: string,
  promptMd: TrajectoryPromptFileDetail,
  sessionMd: TrajectoryFileMeta,
  bind: BindDeclaration | null,
  constraint: TrajectoryConstraintDetail | null,
  wakes: TrajectoryDetail['wakes'],
): TrajectoryDetail {
  return {
    dirName,
    promptMd,
    sessionMd,
    bind,
    constraint,
    wakes,
  }
}
