/** 语音记录：注入消息文本构造（纯函数）。 */

import type { MeetingChunkRecord, MeetingRecord } from './types.js'

export const MEETING_SENDER = 'meeting-recorder'

/** 短记录阈值：不足 1 分钟直接注入全文（不落文件）；满 1 分钟写 transcript.md。 */
export const INLINE_TRANSCRIPT_LIMIT_MS = 60_000

function fmtClock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const mm = String(m).padStart(2, '0')
  const ss = String(s).padStart(2, '0')
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}

/** 记录时长（毫秒）：已收分片时长之和；无分片 = 0。 */
export function recordingDurationMs(record: MeetingRecord): number {
  return record.chunks.reduce(
    (sum, c) => sum + (Number.isFinite(c.durationMs) && c.durationMs > 0 ? c.durationMs : 0),
    0,
  )
}

/** 不足 1 分钟 = 短记录（结束消息直接附全文、不保留文件）。 */
export function isShortRecording(record: MeetingRecord): boolean {
  return recordingDurationMs(record) < INLINE_TRANSCRIPT_LIMIT_MS
}

/** 记录目录在消息里写的相对路径（与 CCC 根同形）。 */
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

function doneText(chunks: MeetingChunkRecord[]): string {
  return chunks.map((c) => (c.text ?? '').trim()).filter((t) => t !== '').join('\n\n')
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
    `[语音记录 开始 · 记录 ${record.id}]`,
    `麦克风已开始工作（识别引擎：${engine}，开始时间：${new Date(now).toLocaleString()}）。`,
    `不足 1 分钟：结束时把转写全文直接注入本对话，不保留文件；满 1 分钟：转写写入 ${rel}/transcript.md，每 ${record.config.injectMinutes} 分钟提示一次「有内容更新」，结束后把要点写进同目录 notes.md（要点/决议/待办）。`,
    'transcript.md 是 ACC 追加的原文，不要改它。',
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
    `[语音记录 内容更新 · 记录 ${record.id} · 第 ${index} 段（${range}${clock}，约 ${chars} 字）]`,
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
  const clock = fmtClock(recordingDurationMs(record) / 1000)
  const summary = done.length > 0
    ? `共 ${done.length} 片、约 ${totalChars(done)} 字`
    : '无转写内容'
  if (isShortRecording(record)) {
    const text = doneText(done)
    const head = `[语音记录 结束 · 记录 ${record.id}（${summary}，时长 ${clock}，不足 1 分钟）]`
    if (text === '') return [head, '这段记录没有转写内容，不保留文件。'].join('\n')
    return [
      head,
      '转写全文直接附在下面（不保留文件）：',
      '',
      text,
      '',
      '如需留档，可把要点记进轨迹的 SESSION.md。',
    ].join('\n')
  }
  return [
    `[语音记录 结束 · 记录 ${record.id}（${summary}，时长 ${clock}）]`,
    `记录已结束（${new Date(now).toLocaleString()}）。转写全文见 ${rel}/transcript.md。`,
    `请把这次记录整理成要点写入 ${rel}/notes.md（要点/决议/待办），并把结论记进 SESSION.md；`,
    'transcript.md 是 ACC 追加的原文，不要改它。',
  ].join('\n')
}
