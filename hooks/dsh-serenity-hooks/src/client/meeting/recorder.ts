/** 会议记录 client：麦克风采集 → 60s 分片 WAV → IndexedDB 暂存 → 幂等上传 + 心跳。 */

import { chunkKey, idbChunkKeys, idbCountChunks, idbDeleteChunk, idbGetChunk, idbPutChunk } from './idb.js'
import type { MeetingSettingsWire, StartMeetingResponse } from './types.js'
import { Downsampler, encodeWav, MEETING_SAMPLE_RATE, PCM_CAPTURE_WORKLET_SOURCE } from './wav.js'

export type RecorderPhase = 'idle' | 'starting' | 'recording' | 'stopping'

export interface RecorderSnapshot {
  phase: RecorderPhase
  meetingId: string | null
  root: string | null
  dirName: string | null
  startedAt: number | null
  config: MeetingSettingsWire | null
  queuedChunks: number
  uploadedChunks: number
  error: string | null
}

const HEARTBEAT_MS = 10_000
const UPLOAD_BACKOFF_MS = [2_000, 5_000, 15_000, 30_000]
const QUIET_TAIL_SAMPLES = 4_000
const QUIET_THRESHOLD = 0.015

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  return String(err)
}

class MeetingRecorder {
  private snapshot: RecorderSnapshot = {
    phase: 'idle',
    meetingId: null,
    root: null,
    dirName: null,
    startedAt: null,
    config: null,
    queuedChunks: 0,
    uploadedChunks: 0,
    error: null,
  }
  private readonly listeners = new Set<() => void>()
  private audioContext: AudioContext | null = null
  private stream: MediaStream | null = null
  private workletNode: AudioWorkletNode | null = null
  private sourceNode: MediaStreamAudioSourceNode | null = null
  private downsampler: Downsampler | null = null
  private chunkParts: Float32Array[] = []
  private chunkLen = 0
  private quietSamples = 0
  private flushedSamples = 0
  private seq = 0
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private uploadRetryTimer: ReturnType<typeof setTimeout> | null = null
  private uploadAttempt = 0
  private uploadRun: Promise<void> | null = null
  private beforeUnloadHandler: ((event: BeforeUnloadEvent) => void) | null = null

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  getSnapshot(): RecorderSnapshot {
    return this.snapshot
  }

  clearError(): void {
    if (this.snapshot.error !== null) this.set({ error: null })
  }

  private set(patch: Partial<RecorderSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch }
    for (const listener of this.listeners) listener()
  }

  private async postJson<T>(url: string, body: unknown): Promise<T> {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-serenity-ui': '1', accept: 'application/json' },
      body: JSON.stringify(body),
    })
    const text = await res.text()
    let parsed: unknown = null
    try { parsed = text ? JSON.parse(text) : null } catch { parsed = null }
    if (!res.ok) {
      const message = (parsed as { error?: string } | null)?.error ?? `HTTP ${res.status}`
      throw new Error(message)
    }
    return parsed as T
  }

  async start(root: string, dirName: string, code?: string): Promise<void> {
    if (this.snapshot.phase !== 'idle') throw new Error('已有会议记录进行中')
    this.set({ phase: 'starting', root, dirName, error: null })
    try {
      if (typeof navigator === 'undefined' || typeof navigator.mediaDevices?.getUserMedia !== 'function') {
        throw new Error('无法访问麦克风：当前页面不支持（需要 localhost/HTTPS 安全上下文）')
      }
      if (typeof window !== 'undefined' && window.isSecureContext === false) {
        throw new Error('无法访问麦克风：当前页面不是安全上下文（请用 localhost 或 HTTPS 打开）')
      }
      const started = await this.postJson<StartMeetingResponse>('/serenity/meeting/start', { root, dirName, code })
      if (started.existing) {
        throw new Error('该轨迹已有进行中的会议记录，请先停止')
      }
      const meetingId = started.meetingId
      const config = started.config
      let stream: MediaStream
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
        })
      } catch (err) {
        await this.postJson(`/serenity/meeting/${encodeURIComponent(meetingId)}/stop`, {}).catch(() => undefined)
        throw new Error(`麦克风不可用：${errorMessage(err)}`)
      }
      const win = window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }
      const Ctor = win.AudioContext ?? win.webkitAudioContext
      if (Ctor === undefined) {
        stream.getTracks().forEach((t) => t.stop())
        await this.postJson(`/serenity/meeting/${encodeURIComponent(meetingId)}/stop`, {}).catch(() => undefined)
        throw new Error('浏览器不支持 AudioContext')
      }
      const audioContext = new Ctor({ sampleRate: MEETING_SAMPLE_RATE })
      const moduleUrl = URL.createObjectURL(new Blob([PCM_CAPTURE_WORKLET_SOURCE], { type: 'application/javascript' }))
      try {
        await audioContext.audioWorklet.addModule(moduleUrl)
      } finally {
        URL.revokeObjectURL(moduleUrl)
      }
      const sourceNode = audioContext.createMediaStreamSource(stream)
      const workletNode = new AudioWorkletNode(audioContext, 'serenity-pcm-capture')
      workletNode.port.onmessage = (event: MessageEvent) => {
        const raw = event.data as Float32Array
        if (raw instanceof Float32Array) this.onSamples(raw)
      }
      sourceNode.connect(workletNode)
      workletNode.connect(audioContext.destination)

      this.audioContext = audioContext
      this.stream = stream
      this.workletNode = workletNode
      this.sourceNode = sourceNode
      this.downsampler = new Downsampler(audioContext.sampleRate)
      this.chunkParts = []
      this.chunkLen = 0
      this.quietSamples = 0
      this.flushedSamples = 0
      this.seq = 1
      this.uploadAttempt = 0
      this.set({
        phase: 'recording',
        meetingId,
        root,
        dirName,
        startedAt: Date.now(),
        config,
        queuedChunks: 0,
        uploadedChunks: 0,
        error: null,
      })
      this.startHeartbeat(meetingId)
      this.installBeforeUnload()
      void this.refreshQueueCount()
      void this.pumpUploads()
    } catch (err) {
      this.teardownCapture()
      this.set({ phase: 'idle', root: null, dirName: null, error: errorMessage(err) })
      throw err
    }
  }

  private onSamples(raw: Float32Array): void {
    if (this.snapshot.phase !== 'recording') return
    const config = this.snapshot.config
    if (config === null || this.downsampler === null) return
    const samples = this.downsampler.push(raw)
    if (samples.length === 0) return
    this.chunkParts.push(samples)
    this.chunkLen += samples.length
    let abs = 0
    for (let i = 0; i < samples.length; i += 1) abs += Math.abs(samples[i] ?? 0)
    const avg = abs / samples.length
    this.quietSamples = avg < QUIET_THRESHOLD ? this.quietSamples + samples.length : 0
    const target = config.chunkSeconds * MEETING_SAMPLE_RATE
    const hardMax = (config.chunkSeconds + 5) * MEETING_SAMPLE_RATE
    if (this.chunkLen >= hardMax || (this.chunkLen >= target && this.quietSamples >= QUIET_TAIL_SAMPLES)) {
      void this.flushChunk()
    }
  }

  private mergeChunk(): Float32Array {
    const merged = new Float32Array(this.chunkLen)
    let offset = 0
    for (const part of this.chunkParts) {
      merged.set(part, offset)
      offset += part.length
    }
    return merged
  }

  private async flushChunk(): Promise<void> {
    const meetingId = this.snapshot.meetingId
    if (meetingId === null || this.chunkLen === 0) return
    if (this.chunkLen < MEETING_SAMPLE_RATE * 0.2) {
      this.chunkParts = []
      this.chunkLen = 0
      this.quietSamples = 0
      return
    }
    const samples = this.mergeChunk()
    const durationMs = Math.round((samples.length / MEETING_SAMPLE_RATE) * 1000)
    const startMs = Math.round((this.flushedSamples / MEETING_SAMPLE_RATE) * 1000)
    this.flushedSamples += samples.length
    this.chunkParts = []
    this.chunkLen = 0
    this.quietSamples = 0
    const seq = this.seq
    this.seq += 1
    try {
      await idbPutChunk({
        key: chunkKey(meetingId, seq),
        meetingId,
        seq,
        startMs,
        durationMs,
        data: encodeWav(samples, MEETING_SAMPLE_RATE),
      })
      await this.refreshQueueCount()
      void this.pumpUploads()
    } catch (err) {
      this.set({ error: `暂存分片失败：${errorMessage(err)}` })
    }
  }

  private async refreshQueueCount(): Promise<void> {
    const meetingId = this.snapshot.meetingId
    if (meetingId === null) return
    try {
      const count = await idbCountChunks(meetingId)
      if (count !== this.snapshot.queuedChunks) this.set({ queuedChunks: count })
    } catch {
      /* IDB 读取失败不打断采集 */
    }
  }

  private pumpUploads(): Promise<void> {
    if (this.uploadRun !== null) return this.uploadRun
    const run = this.doPumpUploads().finally(() => { this.uploadRun = null })
    this.uploadRun = run
    return run
  }

  private async doPumpUploads(): Promise<void> {
    const meetingId = this.snapshot.meetingId
    if (meetingId === null) return
    for (;;) {
      const keys = await idbChunkKeys(meetingId)
      if (keys.length === 0) return
      const key = keys[0]!
      const record = await idbGetChunk(key)
      if (record === undefined) {
        await idbDeleteChunk(key)
        continue
      }
      const url = `/serenity/meeting/${encodeURIComponent(meetingId)}/chunk`
        + `?seq=${record.seq}&ms=${record.startMs}&dur=${record.durationMs}`
      let res: Response
      try {
        res = await fetch(url, {
          method: 'POST',
          headers: { 'x-serenity-ui': '1', 'content-type': 'audio/wav' },
          body: record.data,
        })
      } catch {
        this.scheduleUploadRetry()
        return
      }
      if (!res.ok) {
        if (res.status === 404 || res.status === 409) {
          await idbDeleteChunk(key)
          await this.refreshQueueCount()
          continue
        }
        this.scheduleUploadRetry()
        return
      }
      await idbDeleteChunk(key)
      this.uploadAttempt = 0
      await this.refreshQueueCount()
      this.set({ uploadedChunks: this.snapshot.uploadedChunks + 1 })
    }
  }

  private scheduleUploadRetry(): void {
    if (this.uploadRetryTimer !== null) return
    const delay = UPLOAD_BACKOFF_MS[Math.min(this.uploadAttempt, UPLOAD_BACKOFF_MS.length - 1)]!
    this.uploadAttempt += 1
    this.uploadRetryTimer = setTimeout(() => {
      this.uploadRetryTimer = null
      void this.pumpUploads()
    }, delay)
  }

  private startHeartbeat(meetingId: string): void {
    const beat = (): void => {
      void fetch(`/serenity/meeting/${encodeURIComponent(meetingId)}/heartbeat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-serenity-ui': '1' },
        body: '{}',
      }).then((res) => {
        if (res.status === 409 && this.snapshot.phase === 'recording') void this.stop()
      }).catch(() => undefined)
    }
    beat()
    this.heartbeatTimer = setInterval(beat, HEARTBEAT_MS)
  }

  private installBeforeUnload(): void {
    if (typeof window === 'undefined' || this.beforeUnloadHandler !== null) return
    this.beforeUnloadHandler = (event: BeforeUnloadEvent) => {
      if (this.snapshot.phase === 'recording') {
        event.preventDefault()
        event.returnValue = ''
      }
    }
    window.addEventListener('beforeunload', this.beforeUnloadHandler)
  }

  private teardownCapture(): void {
    if (this.beforeUnloadHandler !== null && typeof window !== 'undefined') {
      window.removeEventListener('beforeunload', this.beforeUnloadHandler)
      this.beforeUnloadHandler = null
    }
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
    try { this.sourceNode?.disconnect() } catch { /* ignore */ }
    try { this.workletNode?.disconnect() } catch { /* ignore */ }
    this.stream?.getTracks().forEach((track) => track.stop())
    if (this.audioContext !== null) {
      void this.audioContext.close().catch(() => undefined)
    }
    this.audioContext = null
    this.stream = null
    this.workletNode = null
    this.sourceNode = null
    this.downsampler = null
  }

  async stop(): Promise<void> {
    if (this.snapshot.phase !== 'recording') return
    const meetingId = this.snapshot.meetingId
    this.set({ phase: 'stopping' })
    try {
      await this.flushChunk()
    } finally {
      this.teardownCapture()
    }
    if (meetingId !== null) {
      await this.waitUploadsDrained()
      try {
        await this.postJson(`/serenity/meeting/${encodeURIComponent(meetingId)}/stop`, {})
      } catch {
        /* 停止回执失败不回滚本地状态 */
      }
    }
    if (this.uploadRetryTimer !== null) {
      clearTimeout(this.uploadRetryTimer)
      this.uploadRetryTimer = null
    }
    this.set({
      phase: 'idle',
      meetingId: null,
      root: null,
      dirName: null,
      startedAt: null,
      config: null,
    })
  }

  private async waitUploadsDrained(): Promise<void> {
    for (let i = 0; i < 30; i += 1) {
      await this.pumpUploads().catch(() => undefined)
      await this.refreshQueueCount()
      if (this.snapshot.queuedChunks === 0) return
      await new Promise((resolveWait) => setTimeout(resolveWait, 500))
    }
  }

  /** 停止服务端一场（非本页采集的）活动会议。 */
  async stopServerMeeting(meetingId: string): Promise<void> {
    try {
      await this.postJson(`/serenity/meeting/${encodeURIComponent(meetingId)}/stop`, {})
    } catch (err) {
      this.set({ error: errorMessage(err) })
      throw err
    }
  }
}

export const meetingRecorder = new MeetingRecorder()
