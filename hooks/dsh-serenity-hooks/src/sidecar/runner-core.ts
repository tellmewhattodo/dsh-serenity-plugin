/**
 * sidecar/runner-core.ts — Sidecar 子进程侧的信道与加载逻辑（进程无关，可单测）
 *
 * 职责只有两件：
 *  ① `createSidecarChannel` —— NDJSON 帧 ⇄ 简单的 onMessage / inject / note API（程序不碰 stdio）；
 *  ② `runSidecarProgram` —— 加载 `<轨迹目录>/sidecar.ts` 的默认导出并调它。
 * 任何异常都交回 runner-entry 落 stderr + 非零退出（ACC 记日志并按退避重启）。
 */

import {
  SIDECAR_VERSION,
  parseAccSidecarLine,
  serializeSidecarFrame,
  type SidecarDelivery,
  type SidecarInjectFrame,
  type SidecarNoteFrame,
  type SidecarRelayItem,
  type SidecarRelaySendFrame,
} from './protocol.js'

export interface SidecarIncomingMessage {
  id: string
  text: string
  ts: string
}

/** 模型回复的流式文本增量（channel.onDelta 收到的事件） */
export interface SidecarIncomingDelta {
  id: string
  delta: string
  done: boolean
  /** done=true 时带：stop | tool-calls | max-tokens | aborted | error */
  finish?: string
}

export interface SidecarInjectOptions {
  text: string
  reason?: string
  delivery?: SidecarDelivery
}

export interface SidecarAckResult {
  ok: boolean
  how?: string
  detail?: string
  /** relay_send 成功时（detail 是 JSON 串）的结构化视图 */
  relay?: { item_id?: string; seq?: number; bytes?: number; sha256?: string }
}

export interface SidecarRelaySendOptions {
  /** 目标 peer_id */
  to: string
  /** CCC 根内文件路径（任意二进制）；与 text 二选一 */
  file?: string
  /** 小文本（UTF-8；≤16KiB 原始字节） */
  text?: string
  meta?: unknown
  contentType?: string
  kind?: string
  itemId?: string
}

/** 一条流式连接（channel.onStream 收到） */
export interface SidecarIncomingStream {
  id: string
  peerId: string
  kind?: string
  contentType?: string
  meta?: unknown
  createdAt?: string
  onData(handler: (chunk: Buffer) => void): void
  onControl(handler: (control: unknown) => void): void
  onEnd(handler: (reason?: string) => void): void
  onPause(handler: () => void): void
  onResume(handler: () => void): void
  /** 向 peer 发一段原始字节（≤16KiB/帧；超限截断并报错由 ACC 拒绝） */
  send(chunk: Buffer | Uint8Array): void
  sendControl(control: unknown): void
  end(reason?: string): void
}

export interface SidecarChannel {
  /** 注册轨迹 → Sidecar 消息的处理函数（返回注销函数） */
  onMessage(handler: (msg: SidecarIncomingMessage) => void): () => void
  /** 订阅模型回复的文本增量流（首次注册时自动向 ACC 发 subscribe 帧；返回注销函数） */
  onDelta(handler: (event: SidecarIncomingDelta) => void): () => void
  /**
   * 订阅 relay 入站项（首次注册自动发 subscribe {events:['relay']}；返回注销函数）。
   * 不注册 = 不订阅 ⇒ ACC 不发任何 relay 帧，数据安静留在 inbox。
   */
  onRelay(handler: (item: SidecarRelayItem) => void): () => void
  /** 出站提交：写一帧 relay_send 并等 ACC 的 ack（超时/失败返回 ok:false，不抛） */
  relaySend(options: SidecarRelaySendOptions): Promise<SidecarAckResult>
  /** 订阅流式面（注册即发 subscribe {events:['stream']}；返回注销函数） */
  onStream(handler: (stream: SidecarIncomingStream) => void): () => void
  /** Sidecar → 轨迹：写一帧 inject，并等 ACC 的 ack */
  inject(options: SidecarInjectOptions): Promise<SidecarAckResult>
  /** 写一行日志（ACC 落到 sidecar-log.log） */
  note(text: string): void
}

export interface SidecarChannelConfig {
  write: (text: string) => void
  /** ack 等待上限（默认 30s）；超时不抛，返回 ok:false */
  ackTimeoutMs?: number
  onProtocolError?: (message: string) => void
}

export interface SidecarChannelRuntime {
  channel: SidecarChannel
  /** 喂入 ACC 写到 stdin 的一行（runner-entry 的 readline 调用它） */
  handleLine: (line: string) => void
}

const DEFAULT_ACK_TIMEOUT_MS = 30_000
const INLINE_TEXT_MAX_BYTES = 16 * 1024
const STREAM_FRAME_MAX_BYTES = 16 * 1024

interface StreamState {
  id: string
  info: { peerId: string; kind?: string; contentType?: string; meta?: unknown; createdAt?: string }
  dataHandlers: Array<(chunk: Buffer) => void>
  controlHandlers: Array<(control: unknown) => void>
  endHandlers: Array<(reason?: string) => void>
  pauseHandlers: Array<() => void>
  resumeHandlers: Array<() => void>
}

export function createSidecarChannel(config: SidecarChannelConfig): SidecarChannelRuntime {
  const handlers: Array<(msg: SidecarIncomingMessage) => void> = []
  const deltaHandlers: Array<(event: SidecarIncomingDelta) => void> = []
  const relayHandlers: Array<(item: SidecarRelayItem) => void> = []
  const streamHandlers: Array<(stream: SidecarIncomingStream) => void> = []
  const streams = new Map<string, StreamState>()
  let relaySubscribed = false
  let streamSubscribed = false
  const pending = new Map<string, { resolve: (result: SidecarAckResult) => void; timer: ReturnType<typeof setTimeout> }>()
  let seq = 0
  const write = (text: string): void => { config.write(text) }
  const onProtocolError = config.onProtocolError ?? ((): void => {})

  const channel: SidecarChannel = {
    onMessage(handler) {
      handlers.push(handler)
      return () => {
        const i = handlers.indexOf(handler)
        if (i >= 0) handlers.splice(i, 1)
      }
    },
    onDelta(handler) {
      deltaHandlers.push(handler)
      try {
        write(serializeSidecarFrame({ v: SIDECAR_VERSION, type: 'subscribe', events: ['delta'] }))
      } catch (err) {
        onProtocolError(`subscribe write failed: ${String((err as Error)?.message ?? err)}`)
      }
      return () => {
        const i = deltaHandlers.indexOf(handler)
        if (i >= 0) deltaHandlers.splice(i, 1)
      }
    },
    onRelay(handler) {
      relayHandlers.push(handler)
      if (!relaySubscribed) {
        relaySubscribed = true
        try {
          write(serializeSidecarFrame({ v: SIDECAR_VERSION, type: 'subscribe', events: ['relay'] }))
        } catch (err) {
          onProtocolError(`subscribe relay failed: ${String((err as Error)?.message ?? err)}`)
        }
      }
      return () => {
        const i = relayHandlers.indexOf(handler)
        if (i >= 0) relayHandlers.splice(i, 1)
      }
    },
    relaySend(options) {
      const to = typeof options?.to === 'string' ? options.to.trim() : ''
      if (to === '') return Promise.resolve({ ok: false, detail: 'relaySend: to 必须是非空 peer_id' })
      const hasFile = typeof options.file === 'string' && options.file.trim() !== ''
      const hasText = typeof options.text === 'string'
      if (hasFile === hasText) return Promise.resolve({ ok: false, detail: 'relaySend: file 与 text 必须二选一' })
      if (hasText && Buffer.byteLength(options.text!, 'utf-8') > INLINE_TEXT_MAX_BYTES) {
        return Promise.resolve({ ok: false, detail: `relaySend: inline text exceeds ${INLINE_TEXT_MAX_BYTES} bytes; use { file } instead` })
      }
      seq += 1
      const id = `rs-${process.pid}-${seq}`
      const frame: SidecarRelaySendFrame = {
        v: SIDECAR_VERSION,
        type: 'relay_send',
        id,
        to,
        ...(hasFile ? { file: options.file!.trim() } : { text: options.text! }),
        ...(options.meta !== undefined ? { meta: options.meta } : {}),
        ...(typeof options.contentType === 'string' && options.contentType !== '' ? { content_type: options.contentType } : {}),
        ...(typeof options.kind === 'string' && options.kind !== '' ? { kind: options.kind } : {}),
        ...(typeof options.itemId === 'string' && options.itemId !== '' ? { item_id: options.itemId } : {}),
      }
      return new Promise<SidecarAckResult>((resolve) => {
        const timeoutMs = config.ackTimeoutMs ?? DEFAULT_ACK_TIMEOUT_MS
        const timer = setTimeout(() => {
          if (!pending.has(id)) return
          pending.delete(id)
          resolve({ ok: false, detail: `ack timeout (${timeoutMs}ms)` })
        }, timeoutMs)
        timer.unref?.()
        pending.set(id, { resolve: (r) => resolve(withRelayDetail(r)), timer })
        try {
          write(serializeSidecarFrame(frame))
        } catch (err) {
          clearTimeout(timer)
          pending.delete(id)
          resolve({ ok: false, detail: `write failed: ${String((err as Error)?.message ?? err)}` })
        }
      })
    },
    onStream(handler) {
      streamHandlers.push(handler)
      if (!streamSubscribed) {
        streamSubscribed = true
        try {
          write(serializeSidecarFrame({ v: SIDECAR_VERSION, type: 'subscribe', events: ['stream'] }))
        } catch (err) {
          onProtocolError(`subscribe stream failed: ${String((err as Error)?.message ?? err)}`)
        }
      }
      return () => {
        const i = streamHandlers.indexOf(handler)
        if (i >= 0) streamHandlers.splice(i, 1)
      }
    },
    inject(options) {
      const text = typeof options?.text === 'string' ? options.text : ''
      if (text.trim() === '') {
        return Promise.reject(new Error('inject: text 必须是非空字符串'))
      }
      seq += 1
      const id = `inj-${process.pid}-${seq}`
      const frame: SidecarInjectFrame = {
        v: SIDECAR_VERSION,
        type: 'inject',
        id,
        text,
        ...(typeof options.reason === 'string' && options.reason.trim() !== '' ? { reason: options.reason.trim() } : {}),
        ...(options.delivery === 'wake-now' || options.delivery === 'next-turn' ? { delivery: options.delivery } : {}),
      }
      return new Promise<SidecarAckResult>((resolve) => {
        const timeoutMs = config.ackTimeoutMs ?? DEFAULT_ACK_TIMEOUT_MS
        const timer = setTimeout(() => {
          if (!pending.has(id)) return
          pending.delete(id)
          resolve({ ok: false, detail: `ack timeout (${timeoutMs}ms)` })
        }, timeoutMs)
        timer.unref?.()
        pending.set(id, { resolve, timer })
        try {
          write(serializeSidecarFrame(frame))
        } catch (err) {
          clearTimeout(timer)
          pending.delete(id)
          resolve({ ok: false, detail: `write failed: ${String((err as Error)?.message ?? err)}` })
        }
      })
    },
    note(text) {
      const t = typeof text === 'string' ? text : ''
      if (t.trim() === '') return
      const frame: SidecarNoteFrame = { v: SIDECAR_VERSION, type: 'note', text: t }
      try {
        write(serializeSidecarFrame(frame))
      } catch (err) {
        onProtocolError(`note write failed: ${String((err as Error)?.message ?? err)}`)
      }
    },
  }

  function withRelayDetail(result: SidecarAckResult): SidecarAckResult {
    if (!result.ok || result.how !== 'relay' || typeof result.detail !== 'string') return result
    try {
      const parsed = JSON.parse(result.detail) as Record<string, unknown>
      return {
        ...result,
        relay: {
          ...(typeof parsed.item_id === 'string' ? { item_id: parsed.item_id } : {}),
          ...(typeof parsed.seq === 'number' ? { seq: parsed.seq } : {}),
          ...(typeof parsed.bytes === 'number' ? { bytes: parsed.bytes } : {}),
          ...(typeof parsed.sha256 === 'string' ? { sha256: parsed.sha256 } : {}),
        },
      }
    } catch {
      return result
    }
  }

  function streamApiOf(state: StreamState): SidecarIncomingStream {
    return {
      id: state.id,
      peerId: state.info.peerId,
      ...(state.info.kind === undefined ? {} : { kind: state.info.kind }),
      ...(state.info.contentType === undefined ? {} : { contentType: state.info.contentType }),
      ...(state.info.meta === undefined ? {} : { meta: state.info.meta }),
      ...(state.info.createdAt === undefined ? {} : { createdAt: state.info.createdAt }),
      onData: (h) => { state.dataHandlers.push(h) },
      onControl: (h) => { state.controlHandlers.push(h) },
      onEnd: (h) => { state.endHandlers.push(h) },
      onPause: (h) => { state.pauseHandlers.push(h) },
      onResume: (h) => { state.resumeHandlers.push(h) },
      send: (chunk) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        const slice = buf.length > STREAM_FRAME_MAX_BYTES ? buf.subarray(0, STREAM_FRAME_MAX_BYTES) : buf
        try {
          write(serializeSidecarFrame({ v: SIDECAR_VERSION, type: 'stream_send', id: state.id, data: slice.toString('base64'), bytes: slice.length }))
        } catch (err) {
          onProtocolError(`stream_send write failed: ${String((err as Error)?.message ?? err)}`)
        }
      },
      sendControl: (control) => {
        try {
          write(serializeSidecarFrame({ v: SIDECAR_VERSION, type: 'stream_control', id: state.id, control }))
        } catch (err) {
          onProtocolError(`stream_control write failed: ${String((err as Error)?.message ?? err)}`)
        }
      },
      end: (reason) => {
        try {
          write(serializeSidecarFrame({ v: SIDECAR_VERSION, type: 'stream_end', id: state.id, ...(reason === undefined ? {} : { reason }) }))
        } catch (err) {
          onProtocolError(`stream_end write failed: ${String((err as Error)?.message ?? err)}`)
        }
      },
    }
  }

  function handleLine(line: string): void {
    const parsed = parseAccSidecarLine(line)
    if (parsed.kind === 'message') {
      const msg: SidecarIncomingMessage = { id: parsed.frame.id, text: parsed.frame.text, ts: parsed.frame.ts }
      for (const handler of [...handlers]) handler(msg)
      return
    }
    if (parsed.kind === 'delta') {
      const event: SidecarIncomingDelta = {
        id: parsed.frame.id,
        delta: parsed.frame.delta,
        done: parsed.frame.done,
        ...(parsed.frame.finish === undefined ? {} : { finish: parsed.frame.finish }),
      }
      for (const handler of [...deltaHandlers]) handler(event)
      return
    }
    if (parsed.kind === 'ack') {
      const p = pending.get(parsed.frame.id)
      if (p === undefined) return
      pending.delete(parsed.frame.id)
      clearTimeout(p.timer)
      p.resolve({
        ok: parsed.frame.ok,
        ...(parsed.frame.how === undefined ? {} : { how: parsed.frame.how }),
        ...(parsed.frame.detail === undefined ? {} : { detail: parsed.frame.detail }),
      })
      return
    }
    if (parsed.kind === 'relay') {
      const item = parsed.frame.item
      for (const handler of [...relayHandlers]) handler(item)
      return
    }
    if (parsed.kind === 'stream_open') {
      const state: StreamState = {
        id: parsed.frame.id,
        info: {
          peerId: parsed.frame.peer_id,
          ...(parsed.frame.kind === undefined ? {} : { kind: parsed.frame.kind }),
          ...(parsed.frame.content_type === undefined ? {} : { contentType: parsed.frame.content_type }),
          ...(parsed.frame.meta === undefined ? {} : { meta: parsed.frame.meta }),
          ...(parsed.frame.created_at === undefined ? {} : { createdAt: parsed.frame.created_at }),
        },
        dataHandlers: [],
        controlHandlers: [],
        endHandlers: [],
        pauseHandlers: [],
        resumeHandlers: [],
      }
      streams.set(state.id, state)
      const api = streamApiOf(state)
      for (const handler of [...streamHandlers]) handler(api)
      return
    }
    if (parsed.kind === 'stream_data') {
      const st = streams.get(parsed.frame.id)
      if (st === undefined) return
      const buf = Buffer.from(parsed.frame.data, 'base64')
      for (const h of [...st.dataHandlers]) h(buf)
      return
    }
    if (parsed.kind === 'stream_control') {
      const st = streams.get(parsed.frame.id)
      if (st === undefined) return
      for (const h of [...st.controlHandlers]) h(parsed.frame.control)
      return
    }
    if (parsed.kind === 'stream_pause') {
      const st = streams.get(parsed.frame.id)
      if (st === undefined) return
      for (const h of [...st.pauseHandlers]) h()
      return
    }
    if (parsed.kind === 'stream_resume') {
      const st = streams.get(parsed.frame.id)
      if (st === undefined) return
      for (const h of [...st.resumeHandlers]) h()
      return
    }
    if (parsed.kind === 'stream_end') {
      const st = streams.get(parsed.frame.id)
      if (st === undefined) return
      streams.delete(parsed.frame.id)
      for (const h of [...st.endHandlers]) h(parsed.frame.reason)
      return
    }
    if (parsed.kind === 'error') onProtocolError(`${parsed.code}: ${parsed.error}`)
    // hello / ignore ⇒ 无事可做
  }

  return { channel, handleLine }
}

export interface SidecarProgramDeps {
  /** 进程参数：`[argv0, entry, <sidecarPath>]` */
  argv: readonly string[]
  exists: (absPath: string) => boolean
  loadModule: (absPath: string) => Promise<{ default?: unknown }>
  channel: SidecarChannel
  fail: (message: string) => void
}

/** 加载 sidecar.ts 并调用它的默认导出；成功 true / 已走 fail false */
export async function runSidecarProgram(deps: SidecarProgramDeps): Promise<boolean> {
  const scriptPath = deps.argv[2]
  if (!scriptPath) {
    deps.fail('缺少 sidecar 文件路径参数')
    return false
  }
  if (!deps.exists(scriptPath)) {
    deps.fail(`sidecar 文件不存在：${scriptPath}`)
    return false
  }
  let mod: { default?: unknown }
  try {
    mod = await deps.loadModule(scriptPath)
  } catch (err) {
    deps.fail(`sidecar 模块加载失败：${String((err as Error)?.message ?? err)}`)
    return false
  }
  const fn = mod.default
  if (typeof fn !== 'function') {
    deps.fail('sidecar.ts 必须 export default 一个函数（({ channel }) => …）')
    return false
  }
  try {
    await (fn as (arg: { channel: SidecarChannel }) => unknown)({ channel: deps.channel })
  } catch (err) {
    deps.fail(`sidecar 程序抛错：${String((err as Error)?.message ?? err)}`)
    return false
  }
  return true
}
