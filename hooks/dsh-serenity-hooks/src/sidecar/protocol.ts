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

export type SidecarAccFrame = SidecarHelloFrame | SidecarMessageFrame | SidecarDeltaFrame | SidecarAckFrame
export type SidecarChildFrame = SidecarInjectFrame | SidecarNoteFrame | SidecarSubscribeFrame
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
  return { kind: 'ignore', reason: `unknown frame type: ${type}` }
}

// ── 解析：ACC → Sidecar（stdin 行，runner 侧用）────────────────────

export type ParsedAccLine =
  | { kind: 'hello'; frame: SidecarHelloFrame }
  | { kind: 'message'; frame: SidecarMessageFrame }
  | { kind: 'delta'; frame: SidecarDeltaFrame }
  | { kind: 'ack'; frame: SidecarAckFrame }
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
  return { kind: 'ignore', reason: `unknown frame type: ${String(type)}` }
}
