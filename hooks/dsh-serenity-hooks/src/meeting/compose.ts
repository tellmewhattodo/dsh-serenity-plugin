/** 会议记录：注入消息文本构造（纯函数）。 */

import type { MeetingChunkRecord, MeetingRecord } from './types.js'

export const MEETING_INJECT_MAX_CHARS = 8000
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

export interface InjectionMessageInput {
  record: MeetingRecord
  /** 本段投递的片（done 且含文本；可为空——结束时仍要发收尾消息） */
  chunks: MeetingChunkRecord[]
  /** 第几段（1 起；仅周期段用） */
  index: number
  final: boolean
  now: number
}

/** 会议目录在消息里写的相对路径（与 CCC 根同形）。 */
export function meetingRelativePath(record: MeetingRecord): string {
  return `AGENT_SESSIONS/${record.dirName}/MEETINGS/${record.id}`
}

export function buildInjectionMessage(input: InjectionMessageInput): string {
  const { record, chunks, index, final, now } = input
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
  const header = final
    ? `[会议记录 结束 · 会议 ${record.id}${clock}（${range}）]`
    : `[会议记录 第 ${index} 段 · 会议 ${record.id}${clock}（${range}）]`

  let body = sorted.map((c) => (c.text ?? '').trim()).filter((t) => t !== '').join('\n')
  const rel = meetingRelativePath(record)
  let truncated = false
  if (body.length > MEETING_INJECT_MAX_CHARS) {
    body = body.slice(0, MEETING_INJECT_MAX_CHARS)
    truncated = true
  }
  if (body === '') body = '（这段时间没有可转写的语音内容）'
  if (truncated) body += `\n…（内容过长已截断，全文见 ${rel}/transcript.md）`

  const footer = final
    ? `会议已结束（${new Date(now).toLocaleString()}）。请把这次会议整理成纪要写入 ${rel}/notes.md（要点/决议/待办），并把结论记进 SESSION.md；\n`
      + 'transcript.md 是 ACC 追加的原文，不要改它。'
    : `请把这段会议内容记入 ${rel}/notes.md（或写进你 SESSION 的会议小节）；\n`
      + 'transcript.md 是 ACC 追加的原文，不要改它。'

  return [header, body, '——', footer].join('\n')
}
