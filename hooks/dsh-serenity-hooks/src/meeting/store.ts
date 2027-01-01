/** 语音记录：目录布局与落盘（meeting.json / transcript.md / _tmp 音频）。 */

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { MeetingChunkRecord, MeetingRecord } from './types.js'

export const MEETINGS_DIR_NAME = 'MEETINGS'
export const AUDIO_TMP_SEGMENT = ['_tmp', 'meetings'] as const

/** 目录名必须是单段且非 '.'/'..'（路径逃逸的第一道闸）。 */
export function isValidTrajectoryDirName(dirName: string): boolean {
  if (typeof dirName !== 'string' || dirName.trim() === '') return false
  if (dirName === '.' || dirName === '..') return false
  if (dirName.includes('/') || dirName.includes('\\') || dirName.includes('\0')) return false
  return true
}

export function trajectoryDir(root: string, dirName: string): string {
  return join(root, 'AGENT_SESSIONS', dirName)
}

export function meetingDirPath(root: string, dirName: string, id: string): string {
  return join(trajectoryDir(root, dirName), MEETINGS_DIR_NAME, id)
}

export function meetingJsonPath(root: string, dirName: string, id: string): string {
  return join(meetingDirPath(root, dirName, id), 'meeting.json')
}

export function transcriptPath(root: string, dirName: string, id: string): string {
  return join(meetingDirPath(root, dirName, id), 'transcript.md')
}

export function audioDirPath(root: string, id: string): string {
  return join(root, ...AUDIO_TMP_SEGMENT, id)
}

export function chunkWavPath(root: string, id: string, seq: number): string {
  const name = `chunk-${String(seq).padStart(4, '0')}.wav`
  return join(audioDirPath(root, id), name)
}

/** 轨迹目录必须真实存在（在 root/AGENT_SESSIONS 下）。 */
export function trajectoryDirExists(root: string, dirName: string): boolean {
  if (!isValidTrajectoryDirName(dirName)) return false
  try {
    return statSync(trajectoryDir(root, dirName)).isDirectory()
  } catch {
    return false
  }
}

function writeFileAtomic(path: string, content: string | Uint8Array): void {
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(tmp, content)
  renameSync(tmp, path)
}

export function ensureMeetingDir(root: string, dirName: string, id: string): void {
  mkdirSync(meetingDirPath(root, dirName, id), { recursive: true })
}

/** 删除整场记录的目录（短记录结束后不留文件；失败不阻断已完成的注入）。 */
export function removeMeetingDir(record: MeetingRecord): void {
  try {
    rmSync(meetingDirPath(record.root, record.dirName, record.id), { recursive: true, force: true })
  } catch {
    /* 清理失败只是留了文件，不影响状态 */
  }
}

export function ensureAudioDir(root: string, id: string): void {
  mkdirSync(audioDirPath(root, id), { recursive: true })
}

export function writeMeetingJson(record: MeetingRecord): void {
  ensureMeetingDir(record.root, record.dirName, record.id)
  writeFileAtomic(meetingJsonPath(record.root, record.dirName, record.id), JSON.stringify(record, null, 2))
}

export function writeTranscript(record: MeetingRecord): void {
  ensureMeetingDir(record.root, record.dirName, record.id)
  writeFileAtomic(transcriptPath(record.root, record.dirName, record.id), renderTranscript(record))
}

export function writeAudioChunk(root: string, id: string, seq: number, wav: Uint8Array): string {
  ensureAudioDir(root, id)
  const path = chunkWavPath(root, id, seq)
  writeFileAtomic(path, wav)
  return path
}

export function removeAudioChunk(path: string): void {
  try {
    if (existsSync(path)) unlinkSync(path)
  } catch {
    /* 音频清理失败不阻断状态推进 */
  }
}

export function readAudioChunk(root: string, id: string, seq: number): Uint8Array | null {
  const path = chunkWavPath(root, id, seq)
  try {
    return new Uint8Array(readFileSync(path))
  } catch {
    return null
  }
}

export function readMeetingJson(path: string): MeetingRecord | null {
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf-8')) as MeetingRecord
    if (typeof parsed?.id !== 'string' || typeof parsed?.dirName !== 'string') return null
    if (!Array.isArray(parsed.chunks)) parsed.chunks = []
    if (!Array.isArray(parsed.injections)) parsed.injections = []
    return parsed
  } catch {
    return null
  }
}

/** 扫描某 CCC 根下全部语音记录（含已结束的；只读，不回写）。 */
export function listMeetingRecords(root: string): MeetingRecord[] {
  const sessionsRoot = join(root, 'AGENT_SESSIONS')
  let dirs: string[] = []
  try {
    dirs = readdirSync(sessionsRoot)
  } catch {
    return []
  }
  const out: MeetingRecord[] = []
  for (const dirName of dirs) {
    if (!isValidTrajectoryDirName(dirName)) continue
    const meetingsDir = join(sessionsRoot, dirName, MEETINGS_DIR_NAME)
    let ids: string[] = []
    try {
      ids = readdirSync(meetingsDir)
    } catch {
      continue
    }
    for (const id of ids) {
      const rec = readMeetingJson(join(meetingsDir, id, 'meeting.json'))
      if (rec !== null) out.push(rec)
    }
  }
  return out
}

function fmtClock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const mm = String(m).padStart(2, '0')
  const ss = String(s).padStart(2, '0')
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`
}

function chunkWindow(chunk: MeetingChunkRecord): string {
  const start = chunk.startMs / 1000
  const end = (chunk.startMs + chunk.durationMs) / 1000
  return `${fmtClock(start)}–${fmtClock(end)}`
}

/** 由 chunks 生成 transcript.md 全文（按 seq 升序；机器追加文本自拥此文件）。 */
export function renderTranscript(record: MeetingRecord): string {
  const lines: string[] = [
    `# 语音记录 — ${record.id}`,
    '',
    `- 轨迹：${record.dirName}`,
    `- 开始：${new Date(record.startedAt).toISOString()}`,
    `- 状态：${record.status}`,
  ]
  const chunks = [...record.chunks].sort((a, b) => a.seq - b.seq)
  for (const chunk of chunks) {
    if (chunk.status !== 'done') continue
    const text = (chunk.text ?? '').trim()
    if (text === '') continue
    lines.push('', `## [${chunkWindow(chunk)}] 片 ${chunk.seq}`, '', text)
  }
  lines.push('')
  return lines.join('\n')
}
