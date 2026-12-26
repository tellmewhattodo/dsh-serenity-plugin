/**
 * relay/types.ts — ACC 数据收发通道（relay）共享类型与常量。
 *
 * 设计基线：可执行方案 v4（`proposals/…-acc-data-relay-executable-plan.md`）＋ 需求稿 v5。
 * 本文件只放类型与字面量；运行逻辑在各模块。
 */

export const RELAY_PROTOCOL = 'v1'

/** `serenity_bash relay` 的动作（规划器与能力壳共用） */
export const RELAY_ACTIONS = ['status', 'peers', 'inbox', 'send', 'peer', 'bind', 'unbind', 'guide'] as const
export const RELAY_PEER_ACTIONS = ['add', 'revoke', 'rotate', 'list'] as const

export const RELAY_ERROR_CODES = [
  'AUTH_REQUIRED',
  'AUTH_INVALID',
  'PEER_DISABLED',
  'NOT_FOUND',
  'BAD_REQUEST',
  'OFFSET_CONFLICT',
  'CHECKSUM_MISMATCH',
  'TOO_LARGE',
  'RATE_LIMITED',
  'UNAVAILABLE',
  'NO_STREAM_PROCESSOR',
  'PEER_NOT_FOUND',
  'NOT_BOUND',
  'ALREADY_BOUND',
  'RELAY_DISABLED',
  'CONFLICT',
] as const
export type RelayErrorCode = (typeof RELAY_ERROR_CODES)[number]

/** 内联 `relay_send.text` 原始字节上限（保证 sidecar 整行 < 64KiB） */
export const RELAY_INLINE_TEXT_MAX_BYTES = 16 * 1024
/** 流式帧原始字节上限（单帧；base64 后整行 < 64KiB） */
export const RELAY_STREAM_MAX_CHUNK_BYTES = 16 * 1024
export const RELAY_KEY_REF_PREFIX = 'RELAY_KEY_'
export const RELAY_MAX_META_BYTES_HARD = 1024 * 1024
export const RELAY_OUTBOX_CURSOR_LIMIT_DEFAULT = 50
export const RELAY_OUTBOX_CURSOR_LIMIT_MAX = 100

/** 一个数据项（item）的元数据；上行与下行同一形状（下行多 `seq`） */
export interface RelayItemMeta {
  id: string
  peer_id: string
  bytes: number
  sha256: string
  content_type?: string
  kind?: string
  meta?: unknown
  created_at: string
}

/** 上行落盘后的项（带 bin 相对 CCC 根的路径，sidecar `relay` 帧 pointer 用） */
export interface RelayInboundItem extends RelayItemMeta {
  path: string
}

/** 下行项（带单调 seq） */
export interface RelayOutboundItem extends RelayItemMeta {
  seq: number
}

/** peer 档案（不含 key 值；key 只在 localstore credential） */
export interface PeerRecord {
  peer_id: string
  display_name: string
  owner?: string
  key_ref: string
  enabled: boolean
  created_at: string
  revoked_at?: string
  rotated_at?: string
}

/** 上传会话（`_relay/uploads/<peer>/<item_id>.json`） */
export interface RelayUploadSession {
  item_id: string
  peer_id: string
  bytes: number
  sha256: string
  content_type?: string
  kind?: string
  meta?: unknown
  offset: number
  status: 'in_progress'
  created_at: string
}

/** 每个轨迹每个 peer 的下行游标（`_relay/trajectories/<dir>/state.json`） */
export interface RelayTrajectoryState {
  peers: Record<string, { next_seq: number; ack_up_to: number }>
}

/** store/http 用的限值视图（`RelaySettings` 结构兼容） */
export interface RelayLimits {
  maxItemBytes: number
  maxChunkBytes: number
  maxMetaBytes: number
  maxRequestsPerMinutePerPeer: number
  auditRetentionDays: number
  streamMaxFrameBytes: number
  streamHighWaterBytes: number
  streamMaxBufferBytes: number
  streamIdleTimeoutSec: number
  streamPingIntervalSec: number
  maxStreamsPerPeer: number
}

export const RELAY_DEFAULT_LIMITS: RelayLimits = {
  maxItemBytes: 268_435_456,
  maxChunkBytes: 4_194_304,
  maxMetaBytes: 16_384,
  maxRequestsPerMinutePerPeer: 60,
  auditRetentionDays: 30,
  streamMaxFrameBytes: 16_384,
  streamHighWaterBytes: 131_072,
  streamMaxBufferBytes: 524_288,
  streamIdleTimeoutSec: 120,
  streamPingIntervalSec: 30,
  maxStreamsPerPeer: 4,
}

export type RelayResult<T> = ({ ok: true } & T) | { ok: false; code: string; detail: string }

export interface RelayAuditEntry {
  ts: string
  peer_id: string
  action: string
  item_id?: string
  bytes?: number
  result: 'ok' | 'fail'
  error?: string
  stream_id?: string
  dir?: string
  bytes_in?: number
  bytes_out?: number
  duration_ms?: number
  reason?: string
}
