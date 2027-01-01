/** 语音记录：状态机、分片队列、ASR 调度与定时注入。 */

import { createHash, randomBytes } from 'node:crypto'
import { statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { registerDisposer } from '../host/effect.js'
import { listCccs } from '../kernel/ccc-roots.js'
import { readSimpleSettings } from '../surface/settings.js'
import { sendToCognitiveTrajectory } from '../wake/scheduler.js'
import { candidateEngines, probeMeetingEngines, transcribeWithEngine } from './asr.js'
import {
  buildFinalMessage, buildStartMessage, buildUpdateMessage, isShortRecording, MEETING_SENDER,
} from './compose.js'
import {
  chunkWavPath, ensureMeetingDir, isValidTrajectoryDirName, listMeetingRecords,
  readAudioChunk, removeAudioChunk, removeMeetingDir, trajectoryDirExists,
  writeAudioChunk, writeMeetingJson, writeTranscript,
} from './store.js'
import {
  MeetingError, type MeetingChunkRecord, type MeetingRecord, type MeetingSettings,
  type MeetingSummary, type ProbeResult,
} from './types.js'

/** 单片硬上限（110 s @16k mono PCM16 ≈ 3.5 MB；4 MB 留头余量）。 */
export const MAX_CHUNK_BYTES = 4 * 1024 * 1024
export const MAX_CHUNK_SECONDS = 110
export const MAX_CONCURRENT_TRANSCRIBE = 3
export const MAX_TRANSCRIBE_ATTEMPTS = 3
export const MAX_LATER_RETRIES = 12

type SendFn = (
  ctx: unknown, root: string, target: string, message: string, sender: string,
) => Promise<{ ok: boolean; detail?: string }>

export interface MeetingManagerDeps {
  ctx: unknown
  send?: SendFn
  now?: () => number
  tickMs?: number
  heartbeatTimeoutMs?: number
  retryDelayMs?: number
  retryLaterMs?: number
  autoTick?: boolean
  probe?: (ctx: unknown, settings: MeetingSettings) => ProbeResult
  transcribe?: (engineId: string, wav: Uint8Array, language: string) => Promise<{ text: string; engine?: string }>
  readSettings?: () => MeetingSettings
}

interface Runtime {
  record: MeetingRecord
  engine: string | null
  finalized: boolean
  running: number
  injectionTail: Promise<void>
}

export type ChunkValidation = { ok: true; durationMs: number } | { ok: false; error: string }

/** 校验统一音频规格：16 kHz / mono / 16-bit PCM WAV，且不超过 110 s。 */
export function validateChunkWav(wav: Uint8Array): ChunkValidation {
  if (wav.byteLength === 0) return { ok: false, error: 'empty chunk' }
  if (wav.byteLength > MAX_CHUNK_BYTES) return { ok: false, error: `chunk too large: ${wav.byteLength} bytes` }
  if (wav.byteLength < 44) return { ok: false, error: 'chunk too short: invalid wav' }
  const ascii = (offset: number, len: number): string =>
    String.fromCharCode(...Array.from(wav.subarray(offset, offset + len)))
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)
  if (ascii(0, 4) !== 'RIFF' || ascii(8, 4) !== 'WAVE') return { ok: false, error: 'chunk is not a RIFF/WAVE file' }
  if (ascii(12, 4) !== 'fmt ') return { ok: false, error: 'chunk missing fmt header' }
  const audioFormat = view.getUint16(20, true)
  const channels = view.getUint16(22, true)
  const sampleRate = view.getUint32(24, true)
  const bitsPerSample = view.getUint16(34, true)
  if (audioFormat !== 1 || channels !== 1 || sampleRate !== 16000 || bitsPerSample !== 16) {
    return { ok: false, error: 'chunk must be 16 kHz mono 16-bit PCM WAV' }
  }
  if (ascii(36, 4) !== 'data') return { ok: false, error: 'chunk missing data header' }
  const dataSize = view.getUint32(40, true)
  if (dataSize > wav.byteLength - 44) return { ok: false, error: 'chunk data size exceeds body' }
  const seconds = dataSize / (sampleRate * channels * (bitsPerSample / 8))
  if (seconds > MAX_CHUNK_SECONDS + 0.05) {
    return { ok: false, error: `chunk too long: ${seconds.toFixed(1)} s (max ${MAX_CHUNK_SECONDS} s)` }
  }
  return { ok: true, durationMs: Math.round(seconds * 1000) }
}

/** 静音片判定（抽样均幅 < 80；静音片跳过 ASR 直接记空文本）。 */
export function isSilentWav(wav: Uint8Array): boolean {
  if (wav.byteLength <= 44) return true
  const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength)
  const dataSize = Math.min(view.getUint32(40, true), wav.byteLength - 44)
  if (dataSize < 2) return true
  let sum = 0
  let count = 0
  const step = 16 * 2
  for (let off = 44; off + 1 < 44 + dataSize; off += step) {
    sum += Math.abs(view.getInt16(off, true))
    count += 1
  }
  return count === 0 || sum / count < 80
}

function localStamp(now: number): string {
  const d = new Date(now)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}${p(d.getMinutes())}`
}

function nextExpectedSeq(record: MeetingRecord): number {
  if (record.chunks.length === 0) return 1
  return record.chunks.reduce((max, c) => Math.max(max, c.seq), -1) + 1
}

function isActiveStatus(status: string): boolean {
  return status === 'recording' || status === 'stopping'
}

export class MeetingManager {
  private readonly ctx: unknown
  private readonly sendImpl: SendFn
  private readonly nowImpl: () => number
  private readonly tickMs: number
  private readonly heartbeatTimeoutMs: number
  private readonly retryDelayMs: number
  private readonly retryLaterMs: number
  private readonly probeImpl: (ctx: unknown, settings: MeetingSettings) => ProbeResult
  private readonly transcribeImpl: (engineId: string, wav: Uint8Array, language: string) => Promise<{ text: string; engine?: string }>
  private readonly settingsImpl: () => MeetingSettings

  private readonly runtimes = new Map<string, Runtime>()
  private readonly restoredRoots = new Set<string>()
  private knownRestored = false
  private knownRestoring: Promise<void> | null = null
  private readonly queue: Array<{ id: string; seq: number }> = []
  private readonly queued = new Set<string>()
  private activeTasks = 0
  private ticking = false
  private disposed = false
  private readonly timer: NodeJS.Timeout | null = null

  constructor(deps: MeetingManagerDeps) {
    this.ctx = deps.ctx
    this.sendImpl = deps.send ?? ((ctx, root, target, message, sender) =>
      sendToCognitiveTrajectory(ctx, root, target, message, sender))
    this.nowImpl = deps.now ?? (() => Date.now())
    this.tickMs = deps.tickMs ?? 5_000
    this.heartbeatTimeoutMs = deps.heartbeatTimeoutMs ?? 60_000
    this.retryDelayMs = deps.retryDelayMs ?? 2_000
    this.retryLaterMs = deps.retryLaterMs ?? 60_000
    this.probeImpl = deps.probe ?? probeMeetingEngines
    this.transcribeImpl = deps.transcribe ?? ((engineId, wav, language) =>
      transcribeWithEngine(this.ctx, engineId, wav, language))
    this.settingsImpl = deps.readSettings ?? (() => readSimpleSettings().meeting)
    if (deps.autoTick !== false) {
      this.timer = setInterval(() => { void this.tick() }, this.tickMs)
      this.timer.unref?.()
    }
  }

  dispose(): void {
    this.disposed = true
    if (this.timer !== null) clearInterval(this.timer)
  }

  private delay(ms: number): Promise<void> {
    if (ms <= 0) return Promise.resolve()
    return new Promise((resolveDelay) => {
      const t = setTimeout(resolveDelay, ms)
      t.unref?.()
    })
  }

  private makeRuntime(record: MeetingRecord): Runtime {
    return { record, engine: null, finalized: false, running: 0, injectionTail: Promise.resolve() }
  }

  /** 扫描某 CCC 根下的进行中会议；同一根只扫一次。 */
  async restore(root: string): Promise<void> {
    if (this.restoredRoots.has(root)) return
    this.restoredRoots.add(root)
    let records: MeetingRecord[] = []
    try {
      records = listMeetingRecords(root)
    } catch {
      return
    }
    for (const rec of records) {
      if (!isActiveStatus(rec.status) || this.runtimes.has(rec.id)) continue
      const runtime = this.makeRuntime(rec)
      runtime.engine = rec.engineChosen ?? null
      this.runtimes.set(rec.id, runtime)
      let reset = false
      for (const c of rec.chunks) {
        if (c.status === 'transcribing') {
          c.status = 'pending'
          reset = true
        }
      }
      if (reset) writeMeetingJson(rec)
      for (const c of rec.chunks) if (c.status === 'pending') this.enqueue(runtime, c.seq)
    }
  }

  private async restoreAllKnown(): Promise<void> {
    if (this.knownRestored) return
    if (this.knownRestoring !== null) {
      await this.knownRestoring
      return
    }
    this.knownRestoring = (async () => {
      try {
        const entries = await listCccs(this.ctx)
        for (const entry of entries) await this.restore(entry.root)
        this.knownRestored = true
      } catch {
        /* 枚举失败时保持未完成，下次请求重试 */
      } finally {
        this.knownRestoring = null
      }
    })()
    await this.knownRestoring
  }

  private async findRuntime(id: string): Promise<Runtime | undefined> {
    const hit = this.runtimes.get(id)
    if (hit !== undefined) return hit
    await this.restoreAllKnown()
    return this.runtimes.get(id)
  }

  async start(root: string, dirName: string, code?: string): Promise<{
    meetingId: string; config: MeetingSettings; engine: string | null; existing: boolean
  }> {
    if (!isValidTrajectoryDirName(dirName)) throw new MeetingError('invalid trajectory directory name')
    if (!trajectoryDirExists(root, dirName)) throw new MeetingError(`trajectory directory not found: ${dirName}`, 404)
    await this.restore(root)
    for (const runtime of this.runtimes.values()) {
      const rec = runtime.record
      if (rec.root === root && rec.dirName === dirName && isActiveStatus(rec.status)) {
        return { meetingId: rec.id, config: rec.config, engine: rec.engineChosen ?? null, existing: true }
      }
    }
    const settings = this.settingsImpl()
    const probe = this.probeImpl(this.ctx, settings)
    if (probe.chosen === null) {
      const detail = probe.engines.map((e) => `${e.id}: ${e.reason}`).join('；')
      throw new MeetingError(`无可用 ASR 引擎（${detail}）`)
    }
    const now = this.nowImpl()
    const id = `${localStamp(now)}-${randomBytes(2).toString('hex')}`
    const record: MeetingRecord = {
      id,
      root,
      dirName,
      ...(code !== undefined && code !== '' ? { code } : {}),
      createdAt: now,
      startedAt: now,
      status: 'recording',
      config: { ...settings },
      engineChosen: probe.chosen,
      chunks: [],
      injections: [],
      lastHeartbeatAt: now,
      lastInjectionAt: now,
    }
    ensureMeetingDir(root, dirName, id)
    writeMeetingJson(record)
    const runtime = this.makeRuntime(record)
    runtime.engine = probe.chosen
    this.runtimes.set(id, runtime)
    return { meetingId: id, config: record.config, engine: probe.chosen, existing: false }
  }

  async chunk(id: string, seq: number, wav: Uint8Array, meta: { startMs?: number; durationMs?: number } = {}): Promise<{
    ok: true; nextExpected: number; duplicate?: boolean
  }> {
    if (!Number.isInteger(seq) || seq < 0) throw new MeetingError('seq must be a non-negative integer')
    const runtime = await this.findRuntime(id)
    if (runtime === undefined) throw new MeetingError(`meeting not found: ${id}`, 404)
    const rec = runtime.record
    if (!isActiveStatus(rec.status)) throw new MeetingError(`meeting is not active: ${id}`, 409)
    if (rec.chunks.some((c) => c.seq === seq)) {
      return { ok: true, nextExpected: nextExpectedSeq(rec), duplicate: true }
    }
    const checked = validateChunkWav(wav)
    if (!checked.ok) throw new MeetingError(checked.error)
    const now = this.nowImpl()
    const startMs = typeof meta.startMs === 'number' && Number.isFinite(meta.startMs) && meta.startMs >= 0
      ? Math.round(meta.startMs)
      : seq * rec.config.chunkSeconds * 1000
    const durationMs = typeof meta.durationMs === 'number' && Number.isFinite(meta.durationMs) && meta.durationMs > 0
      ? Math.round(meta.durationMs)
      : checked.durationMs
    const sha256 = createHash('sha256').update(wav).digest('hex')
    writeAudioChunk(rec.root, rec.id, seq, wav)
    rec.chunks.push({
      seq,
      receivedAt: now,
      bytes: wav.byteLength,
      sha256,
      startMs,
      durationMs,
      status: 'pending',
      injected: false,
    })
    writeMeetingJson(rec)
    this.enqueue(runtime, seq)
    return { ok: true, nextExpected: nextExpectedSeq(rec) }
  }

  async heartbeat(id: string): Promise<{ ok: true }> {
    const runtime = await this.findRuntime(id)
    if (runtime === undefined) throw new MeetingError(`meeting not found: ${id}`, 404)
    const rec = runtime.record
    const now = this.nowImpl()
    rec.lastHeartbeatAt = now
    if (rec.recordingStartedAt === undefined) rec.recordingStartedAt = now
    writeMeetingJson(rec)
    await this.injectStart(runtime)
    return { ok: true }
  }

  async stop(id: string): Promise<{ ok: true; pendingChunks: number }> {
    const runtime = await this.findRuntime(id)
    if (runtime === undefined) throw new MeetingError(`meeting not found: ${id}`, 404)
    const rec = runtime.record
    if (!isActiveStatus(rec.status)) return { ok: true, pendingChunks: 0 }
    rec.status = 'stopping'
    writeMeetingJson(rec)
    const pendingChunks = rec.chunks.filter((c) => c.status === 'pending' || c.status === 'transcribing').length
    if (pendingChunks === 0) await this.finalize(runtime, false)
    return { ok: true, pendingChunks }
  }

  async active(root: string): Promise<{ root: string; meetings: MeetingSummary[] }> {
    await this.restore(root)
    const meetings = [...this.runtimes.values()]
      .filter((rt) => rt.record.root === root && isActiveStatus(rt.record.status))
      .map((rt) => this.summaryOf(rt.record))
      .sort((a, b) => b.startedAt - a.startedAt)
    return { root, meetings }
  }

  probe(): ProbeResult {
    return this.probeImpl(this.ctx, this.settingsImpl())
  }

  private summaryOf(rec: MeetingRecord): MeetingSummary {
    const transcribedCount = rec.chunks.filter((c) => c.status === 'done' || c.status === 'silent').length
    const pendingChunks = rec.chunks.filter((c) => c.status === 'pending' || c.status === 'transcribing' || c.status === 'failed').length
    return {
      meetingId: rec.id,
      dirName: rec.dirName,
      ...(rec.code !== undefined ? { code: rec.code } : {}),
      status: rec.status,
      startedAt: rec.startedAt,
      config: rec.config,
      engine: rec.engineChosen ?? null,
      chunkCount: rec.chunks.length,
      transcribedCount,
      pendingChunks,
      injectedSegments: rec.injections.filter((i) => i.ok && i.final !== true && i.kind !== 'start').length,
      ...(rec.lastHeartbeatAt !== undefined ? { lastHeartbeatAt: rec.lastHeartbeatAt } : {}),
      ...(rec.lastInjectionAt !== undefined ? { lastInjectionAt: rec.lastInjectionAt } : {}),
    }
  }

  private enqueue(runtime: Runtime, seq: number): void {
    const key = `${runtime.record.id}:${seq}`
    if (this.queued.has(key)) return
    this.queued.add(key)
    this.queue.push({ id: runtime.record.id, seq })
    void this.drain()
  }

  private async drain(): Promise<void> {
    if (this.disposed) return
    while (this.activeTasks < MAX_CONCURRENT_TRANSCRIBE && this.queue.length > 0) {
      const job = this.queue.shift()!
      this.queued.delete(`${job.id}:${job.seq}`)
      const runtime = this.runtimes.get(job.id)
      if (runtime === undefined) continue
      const chunk = runtime.record.chunks.find((c) => c.seq === job.seq)
      if (chunk === undefined || chunk.status !== 'pending') continue
      this.activeTasks += 1
      runtime.running += 1
      void this.processJob(runtime, chunk).catch(() => undefined).finally(() => {
        this.activeTasks -= 1
        runtime.running -= 1
        void this.drain()
      })
    }
  }

  private cleanupAudio(runtime: Runtime, seq: number): void {
    if (runtime.record.config.keepAudio) return
    removeAudioChunk(chunkWavPath(runtime.record.root, runtime.record.id, seq))
  }

  private async processJob(runtime: Runtime, chunk: MeetingChunkRecord): Promise<void> {
    const rec = runtime.record
    const wav = readAudioChunk(rec.root, rec.id, chunk.seq)
    if (wav === null) {
      chunk.status = 'failed'
      chunk.error = 'audio chunk missing'
      chunk.lastAttemptAt = this.nowImpl()
      writeMeetingJson(rec)
      return
    }
    if (isSilentWav(wav)) {
      chunk.status = 'silent'
      chunk.text = ''
      chunk.injected = true
      chunk.completedAt = this.nowImpl()
      writeMeetingJson(rec)
      this.cleanupAudio(runtime, chunk.seq)
      return
    }
    chunk.status = 'transcribing'
    writeMeetingJson(rec)
    let probe: ProbeResult
    try {
      probe = this.probeImpl(this.ctx, rec.config)
    } catch {
      probe = { engines: [], chain: [], chosen: null }
    }
    const candidates = candidateEngines(probe, rec.config, runtime.engine)
    let lastError = candidates.length === 0 ? '无可用 ASR 引擎' : 'ASR 失败'
    for (const engine of candidates) {
      for (let attempt = 1; attempt <= MAX_TRANSCRIBE_ATTEMPTS; attempt += 1) {
        chunk.attempts = (chunk.attempts ?? 0) + 1
        chunk.lastAttemptAt = this.nowImpl()
        try {
          const out = await this.transcribeImpl(engine, wav, rec.config.language)
          chunk.status = 'done'
          chunk.text = out.text ?? ''
          chunk.engine = out.engine ?? engine
          chunk.completedAt = this.nowImpl()
          chunk.error = undefined
          runtime.engine = chunk.engine
          writeTranscript(rec)
          writeMeetingJson(rec)
          this.cleanupAudio(runtime, chunk.seq)
          return
        } catch (err) {
          lastError = err instanceof Error ? err.message : String(err)
          chunk.error = lastError
          await this.delay(this.retryDelayMs * attempt)
        }
      }
      if (rec.config.engine !== 'auto') break
    }
    chunk.status = 'failed'
    chunk.error = lastError
    writeMeetingJson(rec)
  }

  private async sendMessage(rec: MeetingRecord, message: string): Promise<{ ok: boolean; detail?: string }> {
    try {
      return await this.sendImpl(this.ctx, rec.root, rec.dirName, message, MEETING_SENDER)
    } catch (err) {
      return { ok: false, detail: err instanceof Error ? err.message : String(err) }
    }
  }

  /** 首次心跳 = 麦克风已开始工作且一切正常；此时才向轨迹注入「会议开始」告知，只发一次。 */
  private injectStart(runtime: Runtime): Promise<void> {
    const run = async (): Promise<void> => {
      const rec = runtime.record
      if (!isActiveStatus(rec.status)) return
      if (rec.injections.some((i) => i.ok && i.kind === 'start')) return
      const now = this.nowImpl()
      const result = await this.sendMessage(rec, buildStartMessage({ record: rec, now }))
      rec.injections.push({
        at: now,
        fromSeq: null,
        toSeq: null,
        ok: result.ok,
        ...(result.detail !== undefined ? { detail: result.detail } : {}),
        final: false,
        kind: 'start',
      })
      writeMeetingJson(rec)
    }
    runtime.injectionTail = runtime.injectionTail.then(run, run)
    return runtime.injectionTail
  }

  private injectSegment(runtime: Runtime, final: boolean): Promise<void> {
    const run = async (): Promise<void> => {
      const rec = runtime.record
      const eligible = rec.chunks.filter((c) => c.status === 'done' && c.injected !== true)
      if (!final && eligible.length === 0) {
        rec.lastInjectionAt = this.nowImpl()
        writeMeetingJson(rec)
        return
      }
      const now = this.nowImpl()
      const sorted = [...eligible].sort((a, b) => a.seq - b.seq)
      const index = rec.injections.filter((i) => i.ok && i.final !== true && i.kind !== 'start').length + 1
      const message = final
        ? buildFinalMessage({ record: rec, now })
        : buildUpdateMessage({ record: rec, chunks: sorted, index, now })
      const result = await this.sendMessage(rec, message)
      if (result.ok) {
        for (const chunk of sorted) chunk.injected = true
      }
      rec.injections.push({
        at: now,
        fromSeq: sorted.length > 0 ? sorted[0]!.seq : null,
        toSeq: sorted.length > 0 ? sorted[sorted.length - 1]!.seq : null,
        ok: result.ok,
        ...(result.detail !== undefined ? { detail: result.detail } : {}),
        final,
        kind: final ? 'final' : 'update',
      })
      rec.lastInjectionAt = now
      writeMeetingJson(rec)
    }
    runtime.injectionTail = runtime.injectionTail.then(run, run)
    return runtime.injectionTail
  }

  private async finalize(runtime: Runtime, interrupted: boolean): Promise<void> {
    if (runtime.finalized) return
    runtime.finalized = true
    const rec = runtime.record
    rec.status = interrupted ? 'interrupted' : 'finished'
    rec.endedAt = this.nowImpl()
    writeMeetingJson(rec)
    // 从未开始采集（无首次心跳、无分片）就结束的会议不打扰轨迹，例如麦克风不可用。
    const started = rec.recordingStartedAt !== undefined || rec.chunks.length > 0
    if (started) {
      await this.injectSegment(runtime, true)
    }
    if (isShortRecording(rec)) {
      // 短记录：全文已随结束消息注入 ⇒ 不留文件；结束消息没发成功才留 transcript.md 兜底
      const finalInjection = [...rec.injections].reverse().find((i) => i.final === true)
      if (!started || finalInjection?.ok === true) removeMeetingDir(rec)
      else writeTranscript(rec)
    } else {
      writeTranscript(rec)
      writeMeetingJson(rec)
    }
  }

  private hasPending(rec: MeetingRecord): boolean {
    return rec.chunks.some((c) => c.status === 'pending' || c.status === 'transcribing')
  }

  /** 定时器与测试共用的拍：心跳超时收尾、失败片延迟重试、停止收尾、周期注入。 */
  async tick(): Promise<void> {
    if (this.disposed || this.ticking) return
    this.ticking = true
    try {
      const now = this.nowImpl()
      for (const runtime of [...this.runtimes.values()]) {
        const rec = runtime.record
        if (!isActiveStatus(rec.status)) continue
        if (rec.status === 'recording' && now - (rec.lastHeartbeatAt ?? rec.startedAt) > this.heartbeatTimeoutMs) {
          rec.error = rec.error ?? '心跳超时（判为中断）'
          await this.finalize(runtime, true)
          continue
        }
        let retried = false
        for (const c of rec.chunks) {
          if (c.status === 'failed' && (c.attempts ?? 0) < MAX_LATER_RETRIES
            && now - (c.lastAttemptAt ?? 0) >= this.retryLaterMs) {
            c.status = 'pending'
            retried = true
            this.enqueue(runtime, c.seq)
          }
        }
        if (retried) writeMeetingJson(rec)
        if (rec.status === 'stopping' && !this.hasPending(rec)) {
          await this.finalize(runtime, false)
          continue
        }
        const due = now - (rec.lastInjectionAt ?? rec.startedAt) >= rec.config.injectMinutes * 60_000
        if (due) await this.injectSegment(runtime, false)
      }
    } finally {
      this.ticking = false
    }
  }
}

export function createMeetingManager(ctx: unknown, overrides: Partial<MeetingManagerDeps> = {}): MeetingManager {
  const manager = new MeetingManager({ ctx, ...overrides })
  registerDisposer(ctx, '语音记录管理器', () => manager.dispose())
  return manager
}

/** 校验 root 是目录且含 AGENT_SESSIONS（导出供路由与测试用）。 */
export function isCccRoot(root: string): boolean {
  try {
    return statSync(join(resolve(root), 'AGENT_SESSIONS')).isDirectory()
  } catch {
    return false
  }
}
