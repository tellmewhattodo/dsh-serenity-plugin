import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { makeTempCcc } from '../helpers/temp-dir.ts'
import {
  isSilentWav, MeetingManager, validateChunkWav,
  type MeetingManagerDeps,
} from '../../src/meeting/manager.ts'
import {
  buildFinalMessage, buildStartMessage, buildUpdateMessage, isShortRecording, recordingDurationMs,
} from '../../src/meeting/compose.ts'
import type { MeetingRecord, MeetingSettings, ProbeResult } from '../../src/meeting/types.ts'
import { chunkWavPath, meetingJsonPath, transcriptPath } from '../../src/meeting/store.ts'

function makeCcc(): { root: string; dirName: string; cleanup: () => void } {
  const temp = makeTempCcc('meeting-')
  const dirName = '2026-12-31--S999--meeting-test'
  temp.mkdir(`AGENT_SESSIONS/${dirName}`)
  temp.write(`AGENT_SESSIONS/${dirName}/SESSION.md`, '# test\n')
  return { root: temp.path, dirName, cleanup: () => temp.cleanup() }
}

const SETTINGS: MeetingSettings = {
  engine: 'auto',
  language: 'zh',
  chunkSeconds: 60,
  injectMinutes: 5,
  keepAudio: false,
  localGpuEnginePath: '',
  localGpuModelPath: '',
}

/** 16 kHz mono 16-bit PCM WAV；amplitude=0 为静音片。 */
function makeWav(seconds: number, amplitude = 1000): Uint8Array {
  const samples = Math.round(seconds * 16000)
  const dataBytes = samples * 2
  const buf = Buffer.alloc(44 + dataBytes)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(36 + dataBytes, 4)
  buf.write('WAVE', 8, 'ascii')
  buf.write('fmt ', 12, 'ascii')
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(16000, 24)
  buf.writeUInt32LE(32000, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36, 'ascii')
  buf.writeUInt32LE(dataBytes, 40)
  for (let i = 0; i < samples; i += 1) {
    buf.writeInt16LE(i % 2 === 0 ? amplitude : -amplitude, 44 + i * 2)
  }
  return new Uint8Array(buf)
}

function probeWith(available: string[], chosen?: string): (ctx: unknown, settings: MeetingSettings) => ProbeResult {
  const ids = ['os-native', 'local-gpu', 'sensevoice-local', 'deepseek-asr']
  return (_ctx, settings) => {
    const engines = ids.map((id) => ({ id: id as never, available: available.includes(id), reason: available.includes(id) ? '已就绪' : '不可用' }))
    const pick = chosen ?? (settings.engine !== 'auto'
      ? (available.includes(settings.engine) ? settings.engine : null)
      : ids.find((id) => available.includes(id)) ?? null)
    return { engines, chain: ids as never, chosen: pick as never }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function waitFor(check: () => boolean, label: string, attempts = 200): Promise<void> {
  for (let i = 0; i < attempts; i += 1) {
    if (check()) return
    await sleep(5)
  }
  throw new Error(`waitFor timeout: ${label}`)
}

function readRecord(root: string, dirName: string, id: string): MeetingRecord {
  return JSON.parse(readFileSync(meetingJsonPath(root, dirName, id), 'utf-8')) as MeetingRecord
}

function makeManager(
  root: string,
  overrides: Partial<MeetingManagerDeps> & { sent?: string[] } = {},
): MeetingManager {
  const sent = overrides.sent ?? []
  return new MeetingManager({
    ctx: {},
    autoTick: false,
    retryDelayMs: 0,
    readSettings: () => SETTINGS,
    probe: probeWith(['sensevoice-local']),
    transcribe: async (_engine, _wav) => ({ text: '测试转写文本', engine: 'sensevoice-local' }),
    send: async (_ctx, _root, _target, message) => { sent.push(message); return { ok: true } },
    ...overrides,
  })
}

describe('meeting: 分片音频契约', () => {
  it('接受 16 kHz mono 16-bit WAV，拒绝坏头 / 超 110 s / 静音判定', () => {
    const wav = makeWav(1)
    expect(validateChunkWav(wav).ok).toBe(true)
    expect(isSilentWav(wav)).toBe(false)
    expect(isSilentWav(makeWav(1, 0))).toBe(true)
    const bad = makeWav(1)
    bad[0] = 0
    expect(validateChunkWav(bad).ok).toBe(false)
    const tooLong = Buffer.alloc(44 + 111 * 32000)
    tooLong.write('RIFF', 0, 'ascii')
    tooLong.write('WAVE', 8, 'ascii')
    tooLong.write('fmt ', 12, 'ascii')
    tooLong.writeUInt32LE(16, 16)
    tooLong.writeUInt16LE(1, 20)
    tooLong.writeUInt16LE(1, 22)
    tooLong.writeUInt32LE(16000, 24)
    tooLong.writeUInt32LE(32000, 28)
    tooLong.writeUInt16LE(2, 32)
    tooLong.writeUInt16LE(16, 34)
    tooLong.write('data', 36, 'ascii')
    tooLong.writeUInt32LE(111 * 32000, 40)
    const checked = validateChunkWav(new Uint8Array(tooLong))
    expect(checked.ok).toBe(false)
    if (!checked.ok) expect(checked.error).toContain('too long')
  })
})

describe('meeting: 状态机 / 幂等分片 / 注入 / 停止', () => {
  it('满 1 分钟：start → 幂等分片 → 转写 → transcript → 首次心跳开始通知 → 周期更新提示 → stop 最终提示（给路径）', async () => {
    const ccc = makeCcc()
    try {
      let now = 1_000_000
      const sent: string[] = []
      const mgr = makeManager(ccc.root, { now: () => now, sent })
      const started = await mgr.start(ccc.root, ccc.dirName, 'S999')
      expect(started.existing).toBe(false)
      expect(started.engine).toBe('sensevoice-local')
      const again = await mgr.start(ccc.root, ccc.dirName)
      expect(again.existing).toBe(true)
      expect(again.meetingId).toBe(started.meetingId)

      const wav = makeWav(60)
      const c1 = await mgr.chunk(started.meetingId, 1, wav)
      expect(c1.nextExpected).toBe(2)
      const dup = await mgr.chunk(started.meetingId, 1, wav)
      expect(dup.duplicate).toBe(true)
      await waitFor(() => readRecord(ccc.root, ccc.dirName, started.meetingId).chunks[0]?.status === 'done', 'transcribed')
      expect(sent.length).toBe(0)
      expect(existsSync(chunkWavPath(ccc.root, started.meetingId, 1))).toBe(false)
      expect(readFileSync(transcriptPath(ccc.root, ccc.dirName, started.meetingId), 'utf-8')).toContain('测试转写文本')

      now += 5 * 60_000
      await mgr.heartbeat(started.meetingId)
      await mgr.tick()
      expect(sent.length).toBe(2)
      expect(sent[0]).toContain('[语音记录 开始')
      expect(sent[0]).toContain('transcript.md')
      expect(sent[0]).not.toContain('测试转写文本')
      expect(sent[1]).toContain('[语音记录 内容更新')
      expect(sent[1]).toContain('第 1 片')
      expect(sent[1]).toContain('transcript.md')
      expect(sent[1]).not.toContain('测试转写文本')
      expect(sent[1]).toContain('notes.md')

      // 开始通知只发一次（后续心跳不重复）
      await mgr.heartbeat(started.meetingId)
      expect(sent.length).toBe(2)

      await mgr.stop(started.meetingId)
      expect(sent.length).toBe(3)
      expect(sent[2]).toContain('[语音记录 结束')
      expect(sent[2]).toContain('transcript.md')
      expect(sent[2]).not.toContain('测试转写文本')
      const rec = readRecord(ccc.root, ccc.dirName, started.meetingId)
      expect(rec.status).toBe('finished')
      expect(rec.chunks[0]?.text).toBe('测试转写文本')
      expect(readFileSync(transcriptPath(ccc.root, ccc.dirName, started.meetingId), 'utf-8')).toContain('测试转写文本')
      expect((await mgr.active(ccc.root)).meetings).toEqual([])
    } finally {
      ccc.cleanup()
    }
  })

  it('不足 1 分钟：结束消息直接附全文，不写 transcript.md、结束后目录删除', async () => {
    const ccc = makeCcc()
    try {
      let now = 4_000_000
      const sent: string[] = []
      const mgr = makeManager(ccc.root, { now: () => now, sent })
      const started = await mgr.start(ccc.root, ccc.dirName)
      await mgr.chunk(started.meetingId, 1, makeWav(20))
      await waitFor(() => readRecord(ccc.root, ccc.dirName, started.meetingId).chunks[0]?.status === 'done', 'transcribed')
      await mgr.heartbeat(started.meetingId)
      await mgr.stop(started.meetingId)
      expect(sent.length).toBe(2)
      expect(sent[0]).toContain('[语音记录 开始')
      expect(sent[1]).toContain('[语音记录 结束')
      expect(sent[1]).toContain('不足 1 分钟')
      expect(sent[1]).toContain('测试转写文本')
      expect(sent[1]).not.toContain('transcript.md')
      expect(existsSync(transcriptPath(ccc.root, ccc.dirName, started.meetingId))).toBe(false)
      expect(existsSync(meetingJsonPath(ccc.root, ccc.dirName, started.meetingId))).toBe(false)
      expect((await mgr.active(ccc.root)).meetings).toEqual([])
    } finally {
      ccc.cleanup()
    }
  })

  it('短记录结束注入失败：保留 transcript.md 兜底，不删目录', async () => {
    const ccc = makeCcc()
    try {
      let now = 5_000_000
      const sent: string[] = []
      const mgr = makeManager(ccc.root, {
        now: () => now,
        send: async (_ctx, _root, _target, message) => {
          if (message.includes('[语音记录 结束')) return { ok: false, detail: 'target busy' }
          sent.push(message)
          return { ok: true }
        },
      })
      const started = await mgr.start(ccc.root, ccc.dirName)
      await mgr.heartbeat(started.meetingId)
      await mgr.chunk(started.meetingId, 1, makeWav(20))
      await waitFor(() => readRecord(ccc.root, ccc.dirName, started.meetingId).chunks[0]?.status === 'done', 'transcribed')
      await mgr.stop(started.meetingId)
      expect(sent.some((m) => m.includes('[语音记录 结束'))).toBe(false)
      expect(readFileSync(transcriptPath(ccc.root, ccc.dirName, started.meetingId), 'utf-8')).toContain('测试转写文本')
      expect(existsSync(meetingJsonPath(ccc.root, ccc.dirName, started.meetingId))).toBe(true)
    } finally {
      ccc.cleanup()
    }
  })

  it('静音片跳过 ASR 并标记 injected；retainAudio=true 时音频保留', async () => {
    const ccc = makeCcc()
    try {
      const sent: string[] = []
      let transcribeCalls = 0
      const mgr = makeManager(ccc.root, {
        sent,
        readSettings: () => ({ ...SETTINGS, keepAudio: true }),
        transcribe: async () => { transcribeCalls += 1; return { text: '不应调用' } },
      })
      const started = await mgr.start(ccc.root, ccc.dirName)
      await mgr.chunk(started.meetingId, 1, makeWav(1, 0))
      await waitFor(() => readRecord(ccc.root, ccc.dirName, started.meetingId).chunks[0]?.status === 'silent', 'silent')
      expect(transcribeCalls).toBe(0)
      expect(existsSync(chunkWavPath(ccc.root, started.meetingId, 1))).toBe(true)
      await mgr.stop(started.meetingId)
      expect(sent.length).toBe(1)
      expect(sent[0]).toContain('[语音记录 结束')
      expect(sent[0]).toContain('无转写内容')
      expect(existsSync(transcriptPath(ccc.root, ccc.dirName, started.meetingId))).toBe(false)
    } finally {
      ccc.cleanup()
    }
  })

  it('麦克风未开始（无心跳、无分片）就结束：不向轨迹注入任何消息，也不留文件', async () => {
    const ccc = makeCcc()
    try {
      const sent: string[] = []
      const mgr = makeManager(ccc.root, { sent })
      const started = await mgr.start(ccc.root, ccc.dirName)
      await mgr.stop(started.meetingId)
      expect(sent.length).toBe(0)
      expect(existsSync(meetingJsonPath(ccc.root, ccc.dirName, started.meetingId))).toBe(false)
      expect(existsSync(transcriptPath(ccc.root, ccc.dirName, started.meetingId))).toBe(false)
    } finally {
      ccc.cleanup()
    }
  })
})

describe('meeting: 失败回退与注入累积', () => {
  it('auto：首引擎失败重试后换下一家；手动指定不换家', async () => {
    const ccc = makeCcc()
    try {
      const calls: string[] = []
      const sent: string[] = []
      const mgr = makeManager(ccc.root, {
        sent,
        probe: probeWith(['sensevoice-local', 'deepseek-asr']),
        transcribe: async (engine) => {
          calls.push(engine)
          if (engine === 'sensevoice-local') throw new Error('503')
          return { text: '云端文本', engine }
        },
      })
      const started = await mgr.start(ccc.root, ccc.dirName)
      await mgr.chunk(started.meetingId, 1, makeWav(1))
      await waitFor(() => readRecord(ccc.root, ccc.dirName, started.meetingId).chunks[0]?.status === 'done', 'fallback', 400)
      expect(calls.filter((c) => c === 'sensevoice-local').length).toBe(3)
      expect(calls[calls.length - 1]).toBe('deepseek-asr')
      expect(readRecord(ccc.root, ccc.dirName, started.meetingId).chunks[0]?.engine).toBe('deepseek-asr')

      const manualCalls: string[] = []
      const ccc2 = makeCcc()
      try {
        const manual = makeManager(ccc2.root, {
          readSettings: () => ({ ...SETTINGS, engine: 'sensevoice-local' }),
          probe: probeWith(['sensevoice-local', 'deepseek-asr'], 'sensevoice-local'),
          transcribe: async (engine) => { manualCalls.push(engine); throw new Error('503') },
        })
        const started2 = await manual.start(ccc2.root, ccc2.dirName)
        await manual.chunk(started2.meetingId, 1, makeWav(1))
        await waitFor(() => readRecord(ccc2.root, ccc2.dirName, started2.meetingId).chunks[0]?.status === 'failed', 'manual fail', 400)
        expect(new Set(manualCalls)).toEqual(new Set(['sensevoice-local']))
      } finally {
        ccc2.cleanup()
      }
    } finally {
      ccc.cleanup()
    }
  })

  it('注入失败不丢内容：下一窗口带上累积文本', async () => {
    const ccc = makeCcc()
    try {
      let now = 2_000_000
      const sent: string[] = []
      let fail = true
      const mgr = makeManager(ccc.root, {
        now: () => now,
        send: async (_ctx, _root, _target, message) => {
          if (fail) return { ok: false, detail: 'target busy' }
          sent.push(message)
          return { ok: true }
        },
      })
      const started = await mgr.start(ccc.root, ccc.dirName)
      await mgr.chunk(started.meetingId, 1, makeWav(1))
      await waitFor(() => readRecord(ccc.root, ccc.dirName, started.meetingId).chunks[0]?.status === 'done', 'transcribed')
      now += 5 * 60_000
      await mgr.heartbeat(started.meetingId)
      await mgr.tick()
      const afterFail = readRecord(ccc.root, ccc.dirName, started.meetingId)
      expect(afterFail.injections.length).toBe(2)
      expect(afterFail.injections.every((i) => i.ok === false)).toBe(true)
      expect(afterFail.chunks[0]?.injected).toBe(false)
      expect(sent.length).toBe(0)
      fail = false
      now += 5 * 60_000
      await mgr.heartbeat(started.meetingId)
      await mgr.tick()
      expect(sent.length).toBe(2)
      expect(sent[0]).toContain('[语音记录 开始')
      expect(sent[1]).toContain('[语音记录 内容更新')
      expect(sent[1]).toContain('第 1 片')
      expect(sent[1]).not.toContain('测试转写文本')
      expect(readFileSync(transcriptPath(ccc.root, ccc.dirName, started.meetingId), 'utf-8')).toContain('测试转写文本')
      await mgr.stop(started.meetingId)
    } finally {
      ccc.cleanup()
    }
  })

  it('心跳超时判 interrupted 并自动收尾注入', async () => {
    const ccc = makeCcc()
    try {
      let now = 3_000_000
      const sent: string[] = []
      const mgr = makeManager(ccc.root, { now: () => now, sent, heartbeatTimeoutMs: 60_000 })
      const started = await mgr.start(ccc.root, ccc.dirName)
      await mgr.chunk(started.meetingId, 1, makeWav(60))
      await waitFor(() => readRecord(ccc.root, ccc.dirName, started.meetingId).chunks[0]?.status === 'done', 'transcribed')
      now += 61_000
      await mgr.tick()
      const rec = readRecord(ccc.root, ccc.dirName, started.meetingId)
      expect(rec.status).toBe('interrupted')
      expect(sent[sent.length - 1]).toContain('[语音记录 结束')
    } finally {
      ccc.cleanup()
    }
  })
})

describe('meeting: 重载恢复与参数校验', () => {
  it('新 manager 恢复进行中会议并把未转写分片重新入队', async () => {
    const ccc = makeCcc()
    try {
      const stuck = makeManager(ccc.root, {
        transcribe: () => new Promise(() => { /* 永不返回，模拟崩溃时在途 */ }),
      })
      const started = await stuck.start(ccc.root, ccc.dirName)
      await stuck.chunk(started.meetingId, 1, makeWav(1))
      stuck.dispose()
      const resumed = makeManager(ccc.root)
      const active = await resumed.active(ccc.root)
      expect(active.meetings.length).toBe(1)
      await waitFor(() => readRecord(ccc.root, ccc.dirName, started.meetingId).chunks[0]?.status === 'done', 'resumed')
      expect(readRecord(ccc.root, ccc.dirName, started.meetingId).chunks[0]?.text).toBe('测试转写文本')
      await resumed.stop(started.meetingId)
    } finally {
      ccc.cleanup()
    }
  })

  it('非法目录名 / 不存在轨迹 / 超长分片被拒', async () => {
    const ccc = makeCcc()
    try {
      const mgr = makeManager(ccc.root)
      await expect(mgr.start(ccc.root, '../escape')).rejects.toThrow('invalid trajectory')
      await expect(mgr.start(ccc.root, '2026-12-31--S000--missing')).rejects.toThrow('not found')
      const started = await mgr.start(ccc.root, ccc.dirName)
      const bad = makeWav(1)
      bad[8] = 0
      await expect(mgr.chunk(started.meetingId, 1, bad)).rejects.toThrow('RIFF/WAVE')
      await expect(mgr.chunk(started.meetingId, -1, makeWav(1))).rejects.toThrow('seq')
      await mgr.stop(started.meetingId)
    } finally {
      ccc.cleanup()
    }
  })
})

describe('meeting: compose 注入文本', () => {
  it('开始 / 更新 / 结束三类提示都只指路径、不携带正文', () => {
    const rec: MeetingRecord = {
      id: 'm1', root: '/x', dirName: 'd1', createdAt: 1, startedAt: 1, status: 'recording',
      config: SETTINGS, chunks: [], injections: [],
    }
    const chunk = {
      seq: 3, receivedAt: 1, bytes: 10, sha256: 'x', startMs: 0, durationMs: 60_000,
      status: 'done' as const, text: '字'.repeat(9000),
    }
    const start = buildStartMessage({ record: rec, now: 1 })
    expect(start).toContain('[语音记录 开始')
    expect(start).toContain('AGENT_SESSIONS/d1/MEETINGS/m1/transcript.md')
    expect(start).toContain('notes.md')
    expect(start).not.toContain('字字字')
    const update = buildUpdateMessage({ record: rec, chunks: [chunk], index: 2, now: 1 })
    expect(update).toContain('[语音记录 内容更新')
    expect(update).toContain('第 2 段')
    expect(update).toContain('第 3 片')
    expect(update).toContain('AGENT_SESSIONS/d1/MEETINGS/m1/transcript.md')
    expect(update).not.toContain('字字字')
    expect(update.length).toBeLessThan(500)
    const final = buildFinalMessage({ record: { ...rec, chunks: [chunk] }, now: 1 })
    expect(final).toContain('[语音记录 结束')
    expect(final).toContain('共 1 片')
    expect(final).toContain('transcript.md')
    expect(final).toContain('整理成要点')
    expect(final).not.toContain('字字字')
  })

  it('阈值：不足 1 分钟附全文且不提文件；恰好 60 秒走文件路径', () => {
    const base: MeetingRecord = {
      id: 'm2', root: '/x', dirName: 'd1', createdAt: 1, startedAt: 1, status: 'finished',
      config: SETTINGS, chunks: [], injections: [],
    }
    const shortChunk = {
      seq: 1, receivedAt: 1, bytes: 10, sha256: 'x', startMs: 0, durationMs: 59_999,
      status: 'done' as const, text: '短录音正文',
    }
    const shortRec = { ...base, chunks: [shortChunk] }
    expect(recordingDurationMs(shortRec)).toBe(59_999)
    expect(isShortRecording(shortRec)).toBe(true)
    const inline = buildFinalMessage({ record: shortRec, now: 1 })
    expect(inline).toContain('[语音记录 结束')
    expect(inline).toContain('不足 1 分钟')
    expect(inline).toContain('短录音正文')
    expect(inline).not.toContain('transcript.md')

    const exactMinute = { ...base, chunks: [{ ...shortChunk, durationMs: 60_000 }] }
    expect(isShortRecording(exactMinute)).toBe(false)
    const file = buildFinalMessage({ record: exactMinute, now: 1 })
    expect(file).toContain('AGENT_SESSIONS/d1/MEETINGS/m2/transcript.md')
    expect(file).not.toContain('短录音正文')
  })
})
