/**
 * sidecar/protocol.ts — Sidecar 双向信道协议（stdin/stdout NDJSON，v1）
 *
 * 机械协议：只做帧的解析与校验，⛔ 不做任何判定（见 docs/sidecar-design.md §0）。
 * 边界：每行一个 JSON 对象、单行 ≤ 64 KiB；未知 type 忽略（向前兼容）；坏行 → 结构化错误。
 */

/** 协议版本（帧里恒带 v:1） */
export const SIDECAR_VERSION = 1

/** 单行字节上限（防坏程序把内存撑爆） */
export const SIDECAR_MAX_LINE_BYTES = 64 * 1024

/** 轨迹目录里的 opt-in 文件名（文件在 = 启用） */
export const SIDECAR_FILENAME = 'sidecar.ts'

/** inject 的投递意图：缺省 wake-now（在跑 steer / 空闲起轮），可选 next-turn（排队） */
export const SIDECAR_DELIVERIES = ['wake-now', 'next-turn'] as const
export type SidecarDelivery = (typeof SIDECAR_DELIVERIES)[number]

// ── ACC → Sidecar ──────────────────────────────────────────────

export interface SidecarHelloFrame {
  v: typeof SIDECAR_VERSION
  type: 'hello'
  dirName: string
  cccRoot: string
  accVersion: string
}

export interface SidecarMessageFrame {
  v: typeof SIDECAR_VERSION
  type: 'message'
  id: string
  text: string
  ts: string
}

/** ACC → Sidecar：模型回复的 assistant 文本增量（仅订阅 delta 的 Sidecar 会收到） */
export interface SidecarDeltaFrame {
  v: typeof SIDECAR_VERSION
  type: 'delta'
  id: string
  delta: string
  done: boolean
  /** done=true 必带：stop | tool-calls | max-tokens | aborted | error */
  finish?: string
}

export interface SidecarAckFrame {
  v: typeof SIDECAR_VERSION
  type: 'ack'
  id: string
  ok: boolean
  how?: string
  detail?: string
}

/** ACC → Sidecar：入站 relay 数据项（只带元数据 + inbox 路径；载荷在文件里） */
export interface SidecarRelayItem {
  id: string
  peer_id: string
  bytes: number
  sha256: string
  path: string
  root: string
  content_type?: string
  kind?: string
  meta?: unknown
  created_at?: string
}

export interface SidecarRelayFrame {
  v: typeof SIDECAR_VERSION
  type: 'relay'
  item: SidecarRelayItem
}

/** ACC → Sidecar：流式面帧（stream_open/data/control/end/pause/resume） */
export interface SidecarStreamOpenFrame {
  v: typeof SIDECAR_VERSION
  type: 'stream_open'
  id: string
  peer_id: string
  kind?: string
  content_type?: string
  meta?: unknown
  created_at: string
}

export interface SidecarStreamDataFrame {
  v: typeof SIDECAR_VERSION
  type: 'stream_data'
  id: string
  /** base64（任意二进制透明） */
  data: string
  bytes: number
}

export interface SidecarStreamControlFrame {
  v: typeof SIDECAR_VERSION
  type: 'stream_control'
  id: string
  control: unknown
}

export interface SidecarStreamEndFrame {
  v: typeof SIDECAR_VERSION
  type: 'stream_end'
  id: string
  reason?: string
}

export interface SidecarStreamPauseFrame {
  v: typeof SIDECAR_VERSION
  type: 'stream_pause' | 'stream_resume'
  id: string
}

// ── Sidecar → ACC ──────────────────────────────────────────────

export interface SidecarInjectFrame {
  v: typeof SIDECAR_VERSION
  type: 'inject'
  id: string
  text: string
  reason?: string
  delivery?: SidecarDelivery
}

export interface SidecarNoteFrame {
  v: typeof SIDECAR_VERSION
  type: 'note'
  text: string
}

/** Sidecar → ACC：订阅流式事件（目前只认 delta）；由 channel.onDelta 自动发 */
export interface SidecarSubscribeFrame {
  v: typeof SIDECAR_VERSION
  type: 'subscribe'
  events: string[]
}

/** Sidecar → ACC：出站提交（file 与 text 二选一） */
export interface SidecarRelaySendFrame {
  v: typeof SIDECAR_VERSION
  type: 'relay_send'
  id: string
  to: string
  file?: string
  text?: string
  meta?: unknown
  content_type?: string
  kind?: string
  item_id?: string
}

/** Sidecar → ACC：流式面帧（stream_send/control/end） */
export interface SidecarStreamSendFrame {
  v: typeof SIDECAR_VERSION
  type: 'stream_send'
  id: string
  /** base64（任意二进制透明） */
  data: string
  bytes: number
}

export type SidecarAccFrame =
  | SidecarHelloFrame
  | SidecarMessageFrame
  | SidecarDeltaFrame
  | SidecarAckFrame
  | SidecarRelayFrame
  | SidecarStreamOpenFrame
  | SidecarStreamDataFrame
  | SidecarStreamControlFrame
  | SidecarStreamEndFrame
  | SidecarStreamPauseFrame
export type SidecarChildFrame =
  | SidecarInjectFrame
  | SidecarNoteFrame
  | SidecarSubscribeFrame
  | SidecarRelaySendFrame
  | SidecarStreamSendFrame
  | SidecarStreamControlFrame
  | SidecarStreamEndFrame
export type SidecarFrame = SidecarAccFrame | SidecarChildFrame

/** 把一帧序列化成 NDJSON 一行（含换行） */
export function serializeSidecarFrame(frame: SidecarFrame): string {
  return `${JSON.stringify(frame)}\n`
}

// ── 解析：Sidecar → ACC（stdout 行）────────────────────────────────

export type ParsedChildLine =
  | { kind: 'inject'; frame: SidecarInjectFrame }
  | { kind: 'note'; frame: SidecarNoteFrame }
  | { kind: 'subscribe'; frame: SidecarSubscribeFrame }
  | { kind: 'relay_send'; frame: SidecarRelaySendFrame }
  | { kind: 'stream_send'; frame: SidecarStreamSendFrame }
  | { kind: 'stream_control'; frame: SidecarStreamControlFrame }
  | { kind: 'stream_end'; frame: SidecarStreamEndFrame }
  | { kind: 'ignore'; reason: string }
  | { kind: 'error'; code: string; error: string; id?: string }

function nonEmptyString(v: unknown): v is string {
  return typeof v === 'string' && v.trim() !== ''
}

/**
 * 解析 Sidecar 子进程写到 stdout 的一行。
 *
 * 判据（与 §3 一致）：
 *  · 空行 / 版本不是 1 / 未知 type ⇒ ignore（向前兼容，不抛）；
 *  · 超长 / 坏 JSON / 非对象 / 已知 type 缺必需字段 ⇒ error（调用方丢弃该行并记日志）；
 *  · `delivery` 不是允许值 ⇒ error（不静默改写成默认值 —— 写错就该被看见）。
 */
export function parseChildSidecarLine(line: string): ParsedChildLine {
  const trimmed = line.trim()
  if (trimmed === '') return { kind: 'ignore', reason: 'empty line' }
  if (Buffer.byteLength(trimmed, 'utf8') > SIDECAR_MAX_LINE_BYTES) {
    return { kind: 'error', code: 'sidecar-frame-too-large', error: `单行超过 ${SIDECAR_MAX_LINE_BYTES} 字节，已丢弃` }
  }
  let raw: unknown
  try {
    raw = JSON.parse(trimmed)
  } catch (err) {
    return { kind: 'error', code: 'sidecar-bad-json', error: `不是合法 JSON：${String((err as Error)?.message ?? err)}` }
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { kind: 'error', code: 'sidecar-not-object', error: '帧必须是 JSON 对象' }
  }
  const obj = raw as Record<string, unknown>
  if (obj.v !== SIDECAR_VERSION) return { kind: 'ignore', reason: `unknown protocol version: ${String(obj.v)}` }
  const type = obj.type
  if (typeof type !== 'string') return { kind: 'ignore', reason: 'missing type' }

  if (type === 'inject') {
    const id = typeof obj.id === 'string' ? obj.id.trim() : ''
    const text = typeof obj.text === 'string' ? obj.text : ''
    if (id === '' || text.trim() === '') {
      return {
        kind: 'error',
        code: 'sidecar-bad-inject',
        error: 'inject 帧需要非空 id 与非空 text',
        ...(id === '' ? {} : { id }),
      }
    }
    let delivery: SidecarDelivery | undefined
    if (obj.delivery !== undefined) {
      if (obj.delivery !== 'wake-now' && obj.delivery !== 'next-turn') {
        return {
          kind: 'error',
          code: 'sidecar-bad-inject',
          error: `inject.delivery 必须是 ${SIDECAR_DELIVERIES.join(' / ')}，收到 ${String(obj.delivery)}`,
          id,
        }
      }
      delivery = obj.delivery
    }
    const reason = nonEmptyString(obj.reason) ? obj.reason.trim() : undefined
    return {
      kind: 'inject',
      frame: {
        v: SIDECAR_VERSION,
        type: 'inject',
        id,
        text,
        ...(reason === undefined ? {} : { reason }),
        ...(delivery === undefined ? {} : { delivery }),
      },
    }
  }
  if (type === 'note') {
    const text = typeof obj.text === 'string' ? obj.text : ''
    if (text.trim() === '') {
      return { kind: 'error', code: 'sidecar-bad-note', error: 'note 帧需要非空 text' }
    }
    return { kind: 'note', frame: { v: SIDECAR_VERSION, type: 'note', text } }
  }
  if (type === 'subscribe') {
    const events = Array.isArray(obj.events)
      ? obj.events.filter((e): e is string => typeof e === 'string' && e.trim() !== '').map((e) => e.trim())
      : []
    if (events.length === 0) {
      return { kind: 'error', code: 'sidecar-bad-subscribe', error: 'subscribe 帧需要非空 events 数组' }
    }
    return { kind: 'subscribe', frame: { v: SIDECAR_VERSION, type: 'subscribe', events: [...new Set(events)] } }
  }
  if (type === 'relay_send') {
    const id = typeof obj.id === 'string' ? obj.id.trim() : ''
    const to = typeof obj.to === 'string' ? obj.to.trim() : ''
    const hasFile = typeof obj.file === 'string' && obj.file.trim() !== ''
    const hasText = typeof obj.text === 'string'
    if (id === '' || to === '') {
      return { kind: 'error', code: 'sidecar-bad-relay-send', error: 'relay_send 帧需要非空 id 与 to', ...(id === '' ? {} : { id }) }
    }
    if (hasFile === hasText) {
      return { kind: 'error', code: 'sidecar-bad-relay-send', error: 'relay_send 帧必须 file 与 text 二选一', id }
    }
    const itemId = nonEmptyString(obj.item_id) ? obj.item_id.trim() : undefined
    return {
      kind: 'relay_send',
      frame: {
        v: SIDECAR_VERSION,
        type: 'relay_send',
        id,
        to,
        ...(hasFile ? { file: (obj.file as string).trim() } : { text: obj.text as string }),
        ...(obj.meta !== undefined ? { meta: obj.meta } : {}),
        ...(nonEmptyString(obj.content_type) ? { content_type: obj.content_type.trim() } : {}),
        ...(nonEmptyString(obj.kind) ? { kind: obj.kind.trim() } : {}),
        ...(itemId === undefined ? {} : { item_id: itemId }),
      },
    }
  }
  if (type === 'stream_send') {
    const id = typeof obj.id === 'string' ? obj.id.trim() : ''
    if (id === '' || typeof obj.data !== 'string' || typeof obj.bytes !== 'number' || !Number.isInteger(obj.bytes) || obj.bytes < 0) {
      return { kind: 'error', code: 'sidecar-bad-stream-send', error: 'stream_send 帧需要 id / data(base64) / bytes', ...(id === '' ? {} : { id }) }
    }
    return { kind: 'stream_send', frame: { v: SIDECAR_VERSION, type: 'stream_send', id, data: obj.data, bytes: obj.bytes } }
  }
  if (type === 'stream_control') {
    const id = typeof obj.id === 'string' ? obj.id.trim() : ''
    if (id === '' || obj.control === undefined) {
      return { kind: 'error', code: 'sidecar-bad-stream-control', error: 'stream_control 帧需要 id 与 control', ...(id === '' ? {} : { id }) }
    }
    return { kind: 'stream_control', frame: { v: SIDECAR_VERSION, type: 'stream_control', id, control: obj.control } }
  }
  if (type === 'stream_end') {
    const id = typeof obj.id === 'string' ? obj.id.trim() : ''
    if (id === '') return { kind: 'error', code: 'sidecar-bad-stream-end', error: 'stream_end 帧需要 id' }
    return {
      kind: 'stream_end',
      frame: { v: SIDECAR_VERSION, type: 'stream_end', id, ...(nonEmptyString(obj.reason) ? { reason: obj.reason.trim() } : {}) },
    }
  }
  return { kind: 'ignore', reason: `unknown frame type: ${type}` }
}

// ── 解析：ACC → Sidecar（stdin 行，runner 侧用）────────────────────

export type ParsedAccLine =
  | { kind: 'hello'; frame: SidecarHelloFrame }
  | { kind: 'message'; frame: SidecarMessageFrame }
  | { kind: 'delta'; frame: SidecarDeltaFrame }
  | { kind: 'ack'; frame: SidecarAckFrame }
  | { kind: 'relay'; frame: SidecarRelayFrame }
  | { kind: 'stream_open'; frame: SidecarStreamOpenFrame }
  | { kind: 'stream_data'; frame: SidecarStreamDataFrame }
  | { kind: 'stream_control'; frame: SidecarStreamControlFrame }
  | { kind: 'stream_end'; frame: SidecarStreamEndFrame }
  | { kind: 'stream_pause'; frame: SidecarStreamPauseFrame }
  | { kind: 'stream_resume'; frame: SidecarStreamPauseFrame }
  | { kind: 'ignore'; reason: string }
  | { kind: 'error'; code: string; error: string }

/** 解析 ACC 写给 Sidecar 子进程的一行（runner 用） */
export function parseAccSidecarLine(line: string): ParsedAccLine {
  const trimmed = line.trim()
  if (trimmed === '') return { kind: 'ignore', reason: 'empty line' }
  if (Buffer.byteLength(trimmed, 'utf8') > SIDECAR_MAX_LINE_BYTES) {
    return { kind: 'error', code: 'sidecar-frame-too-large', error: `单行超过 ${SIDECAR_MAX_LINE_BYTES} 字节，已丢弃` }
  }
  let raw: unknown
  try {
    raw = JSON.parse(trimmed)
  } catch (err) {
    return { kind: 'error', code: 'sidecar-bad-json', error: `不是合法 JSON：${String((err as Error)?.message ?? err)}` }
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { kind: 'error', code: 'sidecar-not-object', error: '帧必须是 JSON 对象' }
  }
  const obj = raw as Record<string, unknown>
  if (obj.v !== SIDECAR_VERSION) return { kind: 'ignore', reason: `unknown protocol version: ${String(obj.v)}` }
  const type = obj.type
  if (type === 'hello') {
    if (!nonEmptyString(obj.dirName) || !nonEmptyString(obj.cccRoot)) {
      return { kind: 'error', code: 'sidecar-bad-hello', error: 'hello 帧缺少 dirName/cccRoot' }
    }
    return {
      kind: 'hello',
      frame: {
        v: SIDECAR_VERSION,
        type: 'hello',
        dirName: obj.dirName.trim(),
        cccRoot: obj.cccRoot,
        accVersion: typeof obj.accVersion === 'string' ? obj.accVersion : '',
      },
    }
  }
  if (type === 'message') {
    if (!nonEmptyString(obj.id) || typeof obj.text !== 'string') {
      return { kind: 'error', code: 'sidecar-bad-message', error: 'message 帧缺少 id/text' }
    }
    return {
      kind: 'message',
      frame: {
        v: SIDECAR_VERSION,
        type: 'message',
        id: obj.id.trim(),
        text: obj.text,
        ts: typeof obj.ts === 'string' ? obj.ts : '',
      },
    }
  }
  if (type === 'delta') {
    if (!nonEmptyString(obj.id) || typeof obj.delta !== 'string' || typeof obj.done !== 'boolean') {
      return { kind: 'error', code: 'sidecar-bad-delta', error: 'delta 帧需要 id / delta(string) / done(boolean)' }
    }
    const finish = nonEmptyString(obj.finish) ? obj.finish.trim() : undefined
    if (obj.done && finish === undefined) {
      return { kind: 'error', code: 'sidecar-bad-delta', error: 'done=true 的 delta 帧必须带非空 finish' }
    }
    return {
      kind: 'delta',
      frame: {
        v: SIDECAR_VERSION,
        type: 'delta',
        id: obj.id.trim(),
        delta: obj.delta,
        done: obj.done,
        ...(finish === undefined ? {} : { finish }),
      },
    }
  }
  if (type === 'ack') {
    if (!nonEmptyString(obj.id) || typeof obj.ok !== 'boolean') {
      return { kind: 'error', code: 'sidecar-bad-ack', error: 'ack 帧缺少 id/ok' }
    }
    return {
      kind: 'ack',
      frame: {
        v: SIDECAR_VERSION,
        type: 'ack',
        id: obj.id.trim(),
        ok: obj.ok,
        ...(typeof obj.how === 'string' ? { how: obj.how } : {}),
        ...(typeof obj.detail === 'string' ? { detail: obj.detail } : {}),
      },
    }
  }
  if (type === 'relay') {
    const item = obj.item as Record<string, unknown> | undefined
    if (
      item === undefined || item === null || typeof item !== 'object'
      || !nonEmptyString(item.id) || !nonEmptyString(item.peer_id)
      || typeof item.bytes !== 'number' || typeof item.sha256 !== 'string' || !nonEmptyString(item.path) || !nonEmptyString(item.root)
    ) {
      return { kind: 'error', code: 'sidecar-bad-relay', error: 'relay 帧需要 item{id,peer_id,bytes,sha256,path,root}' }
    }
    return {
      kind: 'relay',
      frame: {
        v: SIDECAR_VERSION,
        type: 'relay',
        item: {
          id: item.id as string,
          peer_id: item.peer_id as string,
          bytes: item.bytes as number,
          sha256: item.sha256 as string,
          path: item.path as string,
          root: item.root as string,
          ...(nonEmptyString(item.content_type) ? { content_type: item.content_type as string } : {}),
          ...(nonEmptyString(item.kind) ? { kind: item.kind as string } : {}),
          ...(item.meta !== undefined ? { meta: item.meta } : {}),
          ...(typeof item.created_at === 'string' ? { created_at: item.created_at } : {}),
        },
      },
    }
  }
  if (type === 'stream_open') {
    if (!nonEmptyString(obj.id) || !nonEmptyString(obj.peer_id)) {
      return { kind: 'error', code: 'sidecar-bad-stream-open', error: 'stream_open 帧需要 id/peer_id' }
    }
    return {
      kind: 'stream_open',
      frame: {
        v: SIDECAR_VERSION,
        type: 'stream_open',
        id: obj.id.trim(),
        peer_id: obj.peer_id.trim(),
        ...(nonEmptyString(obj.kind) ? { kind: obj.kind.trim() } : {}),
        ...(nonEmptyString(obj.content_type) ? { content_type: obj.content_type.trim() } : {}),
        ...(obj.meta !== undefined ? { meta: obj.meta } : {}),
        created_at: typeof obj.created_at === 'string' ? obj.created_at : '',
      },
    }
  }
  if (type === 'stream_data') {
    if (!nonEmptyString(obj.id) || typeof obj.data !== 'string' || typeof obj.bytes !== 'number') {
      return { kind: 'error', code: 'sidecar-bad-stream-data', error: 'stream_data 帧需要 id/data/bytes' }
    }
    return { kind: 'stream_data', frame: { v: SIDECAR_VERSION, type: 'stream_data', id: obj.id.trim(), data: obj.data, bytes: obj.bytes } }
  }
  if (type === 'stream_control') {
    if (!nonEmptyString(obj.id) || obj.control === undefined) {
      return { kind: 'error', code: 'sidecar-bad-stream-control', error: 'stream_control 帧需要 id 与 control' }
    }
    return { kind: 'stream_control', frame: { v: SIDECAR_VERSION, type: 'stream_control', id: obj.id.trim(), control: obj.control } }
  }
  if (type === 'stream_end') {
    if (!nonEmptyString(obj.id)) return { kind: 'error', code: 'sidecar-bad-stream-end', error: 'stream_end 帧需要 id' }
    return {
      kind: 'stream_end',
      frame: { v: SIDECAR_VERSION, type: 'stream_end', id: obj.id.trim(), ...(nonEmptyString(obj.reason) ? { reason: obj.reason.trim() } : {}) },
    }
  }
  if (type === 'stream_pause' || type === 'stream_resume') {
    if (!nonEmptyString(obj.id)) return { kind: 'error', code: 'sidecar-bad-stream-backpressure', error: `${type} 帧需要 id` }
    return { kind: type, frame: { v: SIDECAR_VERSION, type, id: obj.id.trim() } }
  }
  return { kind: 'ignore', reason: `unknown frame type: ${String(type)}` }
}
