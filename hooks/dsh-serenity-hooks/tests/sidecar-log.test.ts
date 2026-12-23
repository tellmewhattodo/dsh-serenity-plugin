import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { withTempCcc } from './helpers/temp-dir.js'
import {
  SIDECAR_LOG_FILENAME,
  SIDECAR_LOG_HEADER,
  SIDECAR_LOG_RETENTION_MS,
  appendSidecarLog,
  parseSidecarLogLine,
  pruneSidecarLogEntries,
  sidecarLogPath,
  summarizeSidecarText,
} from '../src/sidecar/log.js'

const DAY_MS = 24 * 60 * 60 * 1000

describe('Sidecar 流水', () => {
  test('追加：建文件（表头 + 一行）且可回读', async () => {
    await withTempCcc(async (t) => {
      const root = t.path
      const dirName = '2026-01-01--S1--x'
      const r = appendSidecarLog(root, dirName, { result: 'ok', how: 'steer', reason: 'r', text: 'hello' }, 1_000)
      expect(r).toEqual({ ok: true, error: null })
      const path = sidecarLogPath(root, dirName)
      expect(existsSync(path)).toBe(true)
      const lines = readFileSync(path, 'utf-8').trim().split('\n')
      expect(lines[0]).toBe(SIDECAR_LOG_HEADER)
      expect(lines).toHaveLength(2)
      const e = parseSidecarLogLine(lines[1]!)
      expect(e).toMatchObject({ result: 'ok', how: 'steer', reason: 'r', textDigest: { length: 5, head: 'hello' } })
    })
  })

  test('保留 2 日窗：写入时裁剪旧条目', async () => {
    await withTempCcc(async (t) => {
      const root = t.path
      const dirName = '2026-01-01--S1--x'
      const now = 10 * DAY_MS
      appendSidecarLog(root, dirName, { result: 'note', how: 'old', text: 'old' }, now - SIDECAR_LOG_RETENTION_MS - 1000)
      appendSidecarLog(root, dirName, { result: 'note', how: 'new', text: 'new' }, now)
      const content = readFileSync(sidecarLogPath(root, dirName), 'utf-8')
      expect(content).not.toContain('old')
      expect(content).toContain('new')
    })
  })

  test('坏行跳过（手改/截断不让整档失效）', () => {
    expect(parseSidecarLogLine('')).toBeNull()
    expect(parseSidecarLogLine('# 注释')).toBeNull()
    expect(parseSidecarLogLine('bad\tline')).toBeNull()
    expect(parseSidecarLogLine('not-a-date\tok\thow\treason=\ttext=0:')).toBeNull()
    expect(parseSidecarLogLine('2026-01-01T00:00:00+08:00\tweird\thow\treason=\ttext=0:')).toBeNull()
  })

  test('prune：Date.parse 失败的条目丢弃', () => {
    const kept = pruneSidecarLogEntries(
      [
        { at: '2026-01-01T00:00:00+08:00', result: 'note', how: '', reason: null, textDigest: { length: 0, head: '' } },
        { at: 'garbage', result: 'note', how: '', reason: null, textDigest: { length: 0, head: '' } },
      ],
      Date.parse('2026-01-02T00:00:00+08:00'),
    )
    expect(kept).toHaveLength(1)
  })

  test('summarizeSidecarText：长度 + 前 80 字', () => {
    const s = summarizeSidecarText('a'.repeat(120))
    expect(s.length).toBe(120)
    expect(s.head).toBe('a'.repeat(80))
    expect(summarizeSidecarText(undefined)).toEqual({ length: 0, head: '' })
  })
})
