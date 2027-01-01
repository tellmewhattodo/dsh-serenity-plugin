/** 会议记录：注入消息文本构造（纯函数）。 */

import type { MeetingChunkRecord, MeetingRecord } from './types.js'

export const MEETING_SENDER = 'meeting-recorder'

function fmtClock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const mm = String(m).padStart(2, '0')
  const ss = String(s).padStart(2, '0')
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}

/** 会议目录在消息里写的相对路径（与 CCC 根同形）。 */
export function meetingRelativePath(record: MeetingRecord): string {
  return `AGENT_SESSIONS/${record.dirName}/MEETINGS/${record.id}`
}

function doneChunks(record: MeetingRecord): MeetingChunkRecord[] {
  return record.chunks
    .filter((c) => c.status === 'done' && (c.text ?? '').trim() !== '')
    .sort((a, b) => a.seq - b.seq)
}

function totalChars(chunks: MeetingChunkRecord[]): number {
  return chunks.reduce((n, c) => n + (c.text ?? '').trim().length, 0)
}

export interface StartMessageInput {
  record: MeetingRecord
  now: number
}

export function buildStartMessage(input: StartMessageInput): string {
  const { record, now } = input
  const rel = meetingRelativePath(record)
  const engine = record.engineChosen ?? record.config.engine
  return [
    `[会议记录 开始 · 会议 ${record.id}]`,
    `麦克风已开始工作（识别引擎：${engine}，开始时间：${new Date(now).toLocaleString()}）。`,
    `转写的实际内容写入 ${rel}/transcript.md；每 ${record.config.injectMinutes} 分钟会提示一次「有内容更新」，请按需读取该文件整理要点。`,
    `会议结束后请把纪要写入 ${rel}/notes.md（要点/决议/待办）；transcript.md 是 ACC 追加的原文，不要改它。`,
  ].join('\n')
}

export interface UpdateMessageInput {
  record: MeetingRecord
  /** 本段提示对应的片（done 且未注入） */
  chunks: MeetingChunkRecord[]
  /** 第几段（1 起） */
  index: number
  now: number
}

export function buildUpdateMessage(input: UpdateMessageInput): string {
  const { record, chunks, index } = input
  const sorted = [...chunks].sort((a, b) => a.seq - b.seq)
  const fromSeq = sorted.length > 0 ? sorted[0]!.seq : null
  const toSeq = sorted.length > 0 ? sorted[sorted.length - 1]!.seq : null
  const range = fromSeq !== null && toSeq !== null
    ? (fromSeq === toSeq ? `第 ${fromSeq} 片` : `第 ${fromSeq}–${toSeq} 片`)
    : '无新增转写'
  const startSec = sorted.length > 0 ? sorted[0]!.startMs / 1000 : null
  const endSec = sorted.length > 0
    ? (sorted[sorted.length - 1]!.startMs + sorted[sorted.length - 1]!.durationMs) / 1000
    : null
  const clock = startSec !== null && endSec !== null ? ` · ${fmtClock(startSec)}–${fmtClock(endSec)}` : ''
  const rel = meetingRelativePath(record)
  const chars = totalChars(sorted)
  return [
    `[会议记录 内容更新 · 会议 ${record.id} · 第 ${index} 段（${range}${clock}，约 ${chars} 字）]`,
    `新增转写已写入 ${rel}/transcript.md，请读取该文件查看内容；需要时把要点记入 ${rel}/notes.md。`,
    'transcript.md 是 ACC 追加的原文，不要改它。',
  ].join('\n')
}

export interface FinalMessageInput {
  record: MeetingRecord
  now: number
}

export function buildFinalMessage(input: FinalMessageInput): string {
  const { record, now } = input
  const rel = meetingRelativePath(record)
  const done = doneChunks(record)
  const summary = done.length > 0
    ? `共 ${done.length} 片、约 ${totalChars(done)} 字`
    : '无转写内容'
  return [
    `[会议记录 结束 · 会议 ${record.id}（${summary}）]`,
    `会议已结束（${new Date(now).toLocaleString()}）。转写全文见 ${rel}/transcript.md。`,
    `请把这次会议整理成纪要写入 ${rel}/notes.md（要点/决议/待办），并把结论记进 SESSION.md；`,
    'transcript.md 是 ACC 追加的原文，不要改它。',
  ].join('\n')
}
