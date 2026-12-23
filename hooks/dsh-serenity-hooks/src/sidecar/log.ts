/**
 * sidecar/log.ts — Sidecar 流水（ACC 侧，每轨迹一份固定名文件）
 *
 * 形态照 `cro/log.ts`：纯文本 `.log`，tab 分隔，保留 2 日，写入时裁剪，原子写；
 * 🔴 每个导出函数都不抛错（写盘 / 裁剪失败只返回结构化失败）—— 机械旁路容忍铁律。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { sessionsRoot } from '../trajectory/core.js'
import { isoLocal } from '../kernel/time.js'

export const SIDECAR_LOG_FILENAME = 'sidecar-log.log'
export const SIDECAR_LOG_RETENTION_MS = 2 * 24 * 60 * 60 * 1000
export const SIDECAR_TEXT_HEAD_MAX = 80
export const SIDECAR_LOG_HEADER = '# ACC Sidecar 流水（纯文本 · tab 分隔 · 时间 / 结果 / 方式 / 理由 / 文本摘要）'

export type SidecarLogResult = 'ok' | 'fail' | 'not-ready' | 'note' | 'error'

export interface SidecarLogEntry {
  at: string
  result: SidecarLogResult
  how: string
  reason: string | null
  textDigest: { length: number; head: string }
}

export interface SidecarLogInput {
  result: SidecarLogResult
  how: string
  reason?: string | null
  text?: string
}

/** 固定路径：`<CCC>/AGENT_SESSIONS/<dirName>/sidecar-log.log` */
export function sidecarLogPath(root: string, dirName: string): string {
  return join(sessionsRoot(root), dirName, SIDECAR_LOG_FILENAME)
}

/** 抹掉会破坏行结构的字符（tab / CR / LF） */
function oneline(text: string): string {
  return text.replace(/[\t\r\n]+/g, ' ')
}

/** 文本摘要（长度 + 前 N 字；长度字段本身就是超长信号） */
export function summarizeSidecarText(text: string | undefined): { length: number; head: string } {
  const t = typeof text === 'string' ? text : ''
  return { length: [...t].length, head: [...t].slice(0, SIDECAR_TEXT_HEAD_MAX).join('') }
}

export function formatSidecarLogLine(entry: SidecarLogEntry): string {
  return [
    oneline(entry.at),
    entry.result,
    oneline(entry.how),
    `reason=${entry.reason === null ? '' : oneline(entry.reason)}`,
    `text=${entry.textDigest.length}:${oneline(entry.textDigest.head)}`,
  ].join('\t')
}

export function parseSidecarLogLine(line: string): SidecarLogEntry | null {
  if (line === '' || line.startsWith('#')) return null
  const parts = line.split('\t')
  if (parts.length < 5) return null
  const at = parts[0]!
  if (Number.isNaN(Date.parse(at))) return null
  const result = parts[1]
  if (result !== 'ok' && result !== 'fail' && result !== 'not-ready' && result !== 'note' && result !== 'error') return null
  const reasonRaw = parts[3]!.startsWith('reason=') ? parts[3]!.slice('reason='.length) : ''
  const textM = /^text=(\d+):([\s\S]*)$/.exec(parts[4]!)
  return {
    at,
    result,
    how: parts[2]!,
    reason: reasonRaw === '' ? null : reasonRaw,
    textDigest: { length: textM ? Number(textM[1]) : 0, head: textM ? textM[2]! : '' },
  }
}

/** 按窗裁剪（纯函数） */
export function pruneSidecarLogEntries(
  entries: SidecarLogEntry[],
  nowMs: number,
  windowMs: number = SIDECAR_LOG_RETENTION_MS,
): SidecarLogEntry[] {
  const floor = nowMs - windowMs
  return entries.filter((e) => {
    const t = Date.parse(e.at)
    return !Number.isNaN(t) && t >= floor
  })
}

/** 追加一条记录并按窗裁剪（**永不抛**） */
export function appendSidecarLog(
  root: string,
  dirName: string,
  input: SidecarLogInput,
  nowMs: number = Date.now(),
): { ok: boolean; error: string | null } {
  const path = sidecarLogPath(root, dirName)
  try {
    const prev: SidecarLogEntry[] = []
    if (existsSync(path)) {
      for (const line of readFileSync(path, 'utf-8').split('\n')) {
        const e = parseSidecarLogLine(line)
        if (e) prev.push(e)
      }
    }
    const entry: SidecarLogEntry = {
      at: isoLocal(nowMs),
      result: input.result,
      how: input.how,
      reason: input.reason === undefined || input.reason === null ? null : input.reason,
      textDigest: summarizeSidecarText(input.text),
    }
    const kept = pruneSidecarLogEntries([...prev, entry], nowMs)
    mkdirSync(dirname(path), { recursive: true })
    const tmp = `${path}.tmp`
    writeFileSync(tmp, `${[SIDECAR_LOG_HEADER, ...kept.map(formatSidecarLogLine)].join('\n')}\n`, 'utf-8')
    renameSync(tmp, path)
    return { ok: true, error: null }
  } catch (err) {
    return { ok: false, error: `Sidecar 流水写入失败：${String((err as Error)?.message ?? err)}` }
  }
}
