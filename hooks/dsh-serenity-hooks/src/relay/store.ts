/**
 * relay/store.ts — 数据项持久化（单写者、原子写、幂等、二进制透明）。
 *
 * 上行：分片上传（start/chunk/end）或一步提交 → 校验 bytes+sha256 → 落绑定轨迹 inbox（未绑定/冲突 ⇒ unbound）。
 * 下行：enqueueOutbound 入 outbox 并分配每 peer 单调 seq；pull/内容读取/ack 水位。
 * 审计：append-only JSONL（无 key、无 meta、无载荷）。入站交接经 handoff.ts（无回调 ⇒ no-op）。
 */

import { createHash, randomBytes } from 'node:crypto'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  truncateSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { isoLocal } from '../kernel/time.js'
import { notifyRelayInbound } from './handoff.js'
import {
  auditFile,
  inboxDir,
  outboxDir,
  tmpDir as relayTmpDir,
  trajectoryRelayDir,
  trajectoriesDir,
  unboundDir,
  uploadPartFile,
  uploadSessionFile,
  uploadsDir,
  validateItemId,
  validatePeerId,
  validateSha256Hex,
  validateTrajectoryDir,
} from './paths.js'
import { readBindings, resolvePeerTrajectory } from './peers.js'
import {
  RELAY_DEFAULT_LIMITS,
  RELAY_OUTBOX_CURSOR_LIMIT_DEFAULT,
  RELAY_OUTBOX_CURSOR_LIMIT_MAX,
  type RelayAuditEntry,
  type RelayInboundItem,
  type RelayItemMeta,
  type RelayLimits,
  type RelayOutboundItem,
  type RelayTrajectoryState,
  type RelayUploadSession,
} from './types.js'

function atomicWrite(path: string, data: string | Buffer, root: string): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmpRoot = relayTmpDir(root)
  mkdirSync(tmpRoot, { recursive: true })
  const tmp = join(tmpRoot, `${Date.now()}-${randomBytes(4).toString('hex')}.tmp`)
  writeFileSync(tmp, data)
  renameSync(tmp, path)
}

export function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex')
}

function readJson(path: string): Record<string, unknown> | null {
  try {
    if (!existsSync(path)) return null
    const v = JSON.parse(readFileSync(path, 'utf-8')) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

// ── 进程内单写者锁（同一 key 串行；不同 key 并行） ──

const locks = new Map<string, Promise<unknown>>()

function withLock<T>(key: string, fn: () => T | Promise<T>): Promise<T> {
  const prev = locks.get(key) ?? Promise.resolve()
  const next = prev.then(fn, fn)
  const settled = next.then(
    () => undefined,
    () => undefined,
  )
  locks.set(key, settled)
  void settled.finally(() => {
    if (locks.get(key) === settled) locks.delete(key)
  })
  return next
}

// ── 审计 ──────────────────────────────────────────────────────────────

export function appendAudit(root: string, entry: Omit<RelayAuditEntry, 'ts'>, limits: RelayLimits = RELAY_DEFAULT_LIMITS, now = Date.now()): void {
  const path = auditFile(root)
  try {
    mkdirSync(dirname(path), { recursive: true })
    appendFileSync(path, JSON.stringify({ ts: isoLocal(now), ...entry }) + '\n', 'utf-8')
    pruneAudit(root, limits, now)
  } catch {
    /* 审计失败不影响主流程 */
  }
}

function pruneAudit(root: string, limits: RelayLimits, now: number): void {
  const path = auditFile(root)
  if (!existsSync(path)) return
  const cutoff = now - Math.max(1, limits.auditRetentionDays) * 24 * 60 * 60 * 1000
  const lines = readFileSync(path, 'utf-8').split('\n').filter((l) => l.trim() !== '')
  const kept: string[] = []
  let changed = false
  for (const line of lines) {
    try {
      const obj = JSON.parse(line) as { ts?: string }
      const t = typeof obj.ts === 'string' ? Date.parse(obj.ts) : NaN
      if (Number.isFinite(t) && t < cutoff) {
        changed = true
        continue
      }
      kept.push(line)
    } catch {
      changed = true
    }
  }
  if (changed) writeFileSync(path, kept.join('\n') + (kept.length > 0 ? '\n' : ''), 'utf-8')
}

// ── 上游：上行项落盘 ──────────────────────────────────────────────────

function targetOf(root: string, peerId: string): { home: string; dir?: string } {
  const res = resolvePeerTrajectory(root, peerId)
  if (res.state === 'bound') return { home: inboxDir(root, res.dir, peerId), dir: res.dir }
  return { home: unboundDir(root, peerId) }
}

function findInboundExisting(root: string, peerId: string, itemId: string): { bin: string; meta: string; dir?: string } | null {
  const paths: Array<{ base: string; dir?: string }> = [{ base: unboundDir(root, peerId) }]
  try {
    for (const d of readdirSync(trajectoriesDir(root))) {
      if (validateTrajectoryDir(d)) paths.push({ base: inboxDir(root, d, peerId), dir: d })
    }
  } catch {
    /* 无 trajectories 目录 */
  }
  for (const p of paths) {
    const meta = join(p.base, `${itemId}.json`)
    if (existsSync(meta)) return { bin: join(p.base, `${itemId}.bin`), meta, ...(p.dir === undefined ? {} : { dir: p.dir }) }
  }
  return null
}

function toMeta(itemId: string, peerId: string, bytes: number, sha256: string, opts: { contentType?: string; kind?: string; meta?: unknown }, createdAt: string): RelayItemMeta {
  return {
    id: itemId,
    peer_id: peerId,
    bytes,
    sha256,
    ...(opts.contentType !== undefined && opts.contentType !== '' ? { content_type: opts.contentType } : {}),
    ...(opts.kind !== undefined && opts.kind !== '' ? { kind: opts.kind } : {}),
    ...(opts.meta !== undefined ? { meta: opts.meta } : {}),
    created_at: createdAt,
  }
}

export interface PlaceInboundResult {
  ok: true
  duplicate?: boolean
  item: RelayInboundItem
  target: 'inbox' | 'unbound'
  dir?: string
}

/**
 * 校验通过的字节落盘到目标位置（绑定 → inbox；未绑定/冲突 → unbound），写元数据后调交接回调。
 * 幂等：同 (peer_id, item_id) 完成态已存在 ⇒ duplicate，不重写。
 */
export function placeInboundItem(
  root: string,
  peerId: string,
  input: {
    itemId: string
    bytes: Buffer
    sha256?: string
    contentType?: string
    kind?: string
    meta?: unknown
  },
): PlaceInboundResult {
  const { itemId, bytes } = input
  const sha = sha256Hex(bytes)
  const existing = findInboundExisting(root, peerId, itemId)
  if (existing !== null) {
    const obj = readJson(existing.meta) ?? {}
    const rel = existing.bin.slice(root.length + 1).split('\\').join('/')
    return {
      ok: true,
      duplicate: true,
      target: existing.dir === undefined ? 'unbound' : 'inbox',
      ...(existing.dir === undefined ? {} : { dir: existing.dir }),
      item: {
        id: itemId,
        peer_id: peerId,
        bytes: typeof obj.bytes === 'number' ? obj.bytes : bytes.length,
        sha256: typeof obj.sha256 === 'string' ? obj.sha256 : sha,
        ...(typeof obj.content_type === 'string' ? { content_type: obj.content_type } : {}),
        ...(typeof obj.kind === 'string' ? { kind: obj.kind } : {}),
        ...(obj.meta !== undefined ? { meta: obj.meta } : {}),
        created_at: typeof obj.created_at === 'string' ? obj.created_at : isoLocal(),
        path: rel,
      },
    }
  }
  const t = targetOf(root, peerId)
  const binPath = join(t.home, `${itemId}.bin`)
  const metaPath = join(t.home, `${itemId}.json`)
  const meta = toMeta(itemId, peerId, bytes.length, sha, {
    ...(input.contentType === undefined ? {} : { contentType: input.contentType }),
    ...(input.kind === undefined ? {} : { kind: input.kind }),
    ...(input.meta === undefined ? {} : { meta: input.meta }),
  }, isoLocal())
  atomicWrite(binPath, bytes, root)
  atomicWrite(metaPath, JSON.stringify(meta, null, 2) + '\n', root)
  const rel = binPath.slice(root.length + 1).split('\\').join('/')
  const item: RelayInboundItem = { ...meta, path: rel }
  if (t.dir !== undefined) notifyRelayInbound(root, t.dir, item)
  return { ok: true, item, target: t.dir === undefined ? 'unbound' : 'inbox', ...(t.dir === undefined ? {} : { dir: t.dir }) }
}

/** 一步提交：任意字节直接入库 */
export function submitInlineItem(
  root: string,
  peerId: string,
  input: { itemId: string; bytes: Buffer; contentType?: string; kind?: string; meta?: unknown },
  limits: RelayLimits = RELAY_DEFAULT_LIMITS,
): { ok: true; duplicate?: boolean; item: RelayInboundItem; target: 'inbox' | 'unbound'; dir?: string } | { ok: false; code: string; detail: string } {
  if (!validatePeerId(peerId)) return { ok: false, code: 'BAD_REQUEST', detail: 'invalid peer_id' }
  if (!validateItemId(input.itemId)) return { ok: false, code: 'BAD_REQUEST', detail: 'invalid item_id' }
  if (input.bytes.length > limits.maxItemBytes) {
    return { ok: false, code: 'TOO_LARGE', detail: `item exceeds maxItemBytes (${limits.maxItemBytes})` }
  }
  if (input.meta !== undefined && Buffer.byteLength(JSON.stringify(input.meta), 'utf-8') > limits.maxMetaBytes) {
    return { ok: false, code: 'TOO_LARGE', detail: `meta exceeds maxMetaBytes (${limits.maxMetaBytes})` }
  }
  return placeInboundItem(root, peerId, input)
}

// ── 上传会话（分片/续传） ────────────────────────────────────────────

export interface UploadStartResult {
  ok: true
  status: 'in_progress' | 'duplicate'
  offset?: number
  item_id: string
  target?: 'inbox' | 'unbound'
  dir?: string
}

export function startUpload(
  root: string,
  peerId: string,
  input: { itemId: string; bytes: number; sha256: string; contentType?: string; kind?: string; meta?: unknown },
  limits: RelayLimits = RELAY_DEFAULT_LIMITS,
): UploadStartResult | { ok: false; code: string; detail: string } {
  if (!validatePeerId(peerId)) return { ok: false, code: 'BAD_REQUEST', detail: 'invalid peer_id' }
  if (!validateItemId(input.itemId)) return { ok: false, code: 'BAD_REQUEST', detail: 'invalid item_id' }
  if (!validateSha256Hex(input.sha256)) return { ok: false, code: 'BAD_REQUEST', detail: 'sha256 must be 64 hex chars' }
  if (!Number.isInteger(input.bytes) || input.bytes < 0) return { ok: false, code: 'BAD_REQUEST', detail: 'bytes must be a non-negative integer' }
  if (input.bytes > limits.maxItemBytes) return { ok: false, code: 'TOO_LARGE', detail: `item exceeds maxItemBytes (${limits.maxItemBytes})` }
  if (input.meta !== undefined && Buffer.byteLength(JSON.stringify(input.meta), 'utf-8') > limits.maxMetaBytes) {
    return { ok: false, code: 'TOO_LARGE', detail: `meta exceeds maxMetaBytes (${limits.maxMetaBytes})` }
  }
  const existing = findInboundExisting(root, peerId, input.itemId)
  if (existing !== null) {
    return { ok: true, status: 'duplicate', item_id: input.itemId, target: existing.dir === undefined ? 'unbound' : 'inbox', ...(existing.dir === undefined ? {} : { dir: existing.dir }) }
  }
  const sessPath = uploadSessionFile(root, peerId, input.itemId)
  const partPath = uploadPartFile(root, peerId, input.itemId)
  const cur = readJson(sessPath)
  if (cur !== null) {
    if (cur.bytes !== input.bytes || String(cur.sha256).toLowerCase() !== input.sha256.toLowerCase()) {
      return { ok: false, code: 'CONFLICT', detail: 'upload session exists with different bytes/sha256 (finish or drop it first)' }
    }
    let offset = typeof cur.offset === 'number' ? cur.offset : 0
    // 对账：.part 与已报 offset 不一致（崩溃窗口）⇒ 截断回实有字节数
    const actual = existsSync(partPath) ? statSync(partPath).size : 0
    if (actual !== offset) {
      offset = Math.min(actual, offset)
      if (existsSync(partPath)) truncateSync(partPath, offset)
      const next: RelayUploadSession = { ...(cur as unknown as RelayUploadSession), offset }
      atomicWrite(sessPath, JSON.stringify(next, null, 2) + '\n', root)
    }
    return { ok: true, status: 'in_progress', offset, item_id: input.itemId }
  }
  const session: RelayUploadSession = {
    item_id: input.itemId,
    peer_id: peerId,
    bytes: input.bytes,
    sha256: input.sha256.toLowerCase(),
    ...(input.contentType === undefined ? {} : { content_type: input.contentType }),
    ...(input.kind === undefined ? {} : { kind: input.kind }),
    ...(input.meta === undefined ? {} : { meta: input.meta }),
    offset: 0,
    status: 'in_progress',
    created_at: isoLocal(),
  }
  mkdirSync(uploadsDir(root, peerId), { recursive: true })
  writeFileSync(partPath, Buffer.alloc(0))
  atomicWrite(sessPath, JSON.stringify(session, null, 2) + '\n', root)
  return { ok: true, status: 'in_progress', offset: 0, item_id: input.itemId }
}

export type UploadChunkResult =
  | { ok: true; offset: number }
  | { ok: false; code: string; detail: string; expected_offset?: number }

export function writeChunk(
  root: string,
  peerId: string,
  itemId: string,
  offset: number,
  chunk: Buffer,
  limits: RelayLimits = RELAY_DEFAULT_LIMITS,
): UploadChunkResult {
  if (!validateItemId(itemId)) return { ok: false, code: 'BAD_REQUEST', detail: 'invalid item_id' }
  if (!Number.isInteger(offset) || offset < 0) return { ok: false, code: 'BAD_REQUEST', detail: 'offset must be a non-negative integer' }
  if (chunk.length > limits.maxChunkBytes) {
    return { ok: false, code: 'TOO_LARGE', detail: `chunk exceeds maxChunkBytes (${limits.maxChunkBytes})` }
  }
  const sessPath = uploadSessionFile(root, peerId, itemId)
  const cur = readJson(sessPath)
  if (cur === null) return { ok: false, code: 'NOT_FOUND', detail: 'no upload session for this item_id' }
  const session = cur as unknown as RelayUploadSession
  if (offset !== session.offset) {
    return { ok: false, code: 'OFFSET_CONFLICT', detail: 'offset does not match server offset', expected_offset: session.offset }
  }
  if (session.offset + chunk.length > session.bytes) {
    return { ok: false, code: 'TOO_LARGE', detail: `chunk exceeds declared total bytes (${session.bytes})` }
  }
  const partPath = uploadPartFile(root, peerId, itemId)
  try {
    const prevSize = existsSync(partPath) ? statSync(partPath).size : 0
    if (prevSize !== session.offset) {
      // 写前截断回已提交 offset（写失败不前进）
      writeFileSync(partPath, prevSize > session.offset ? readFileSync(partPath).subarray(0, session.offset) : Buffer.alloc(0))
    }
    appendFileSync(partPath, chunk)
  } catch (err) {
    return { ok: false, code: 'UNAVAILABLE', detail: `write failed: ${String((err as Error)?.message ?? err)}` }
  }
  const nextOffset = session.offset + chunk.length
  const next: RelayUploadSession = { ...session, offset: nextOffset }
  atomicWrite(sessPath, JSON.stringify(next, null, 2) + '\n', root)
  return { ok: true, offset: nextOffset }
}

export type UploadEndResult =
  | { ok: true; item: RelayInboundItem; target: 'inbox' | 'unbound'; dir?: string; duplicate?: boolean }
  | { ok: false; code: string; detail: string }

export function finishUpload(root: string, peerId: string, itemId: string): UploadEndResult {
  if (!validateItemId(itemId)) return { ok: false, code: 'BAD_REQUEST', detail: 'invalid item_id' }
  const sessPath = uploadSessionFile(root, peerId, itemId)
  const cur = readJson(sessPath)
  if (cur === null) {
    const existing = findInboundExisting(root, peerId, itemId)
    if (existing !== null) {
      const obj = readJson(existing.meta) ?? {}
      const rel = existing.bin.slice(root.length + 1).split('\\').join('/')
      return {
        ok: true,
        duplicate: true,
        target: existing.dir === undefined ? 'unbound' : 'inbox',
        ...(existing.dir === undefined ? {} : { dir: existing.dir }),
        item: {
          id: itemId,
          peer_id: peerId,
          bytes: typeof obj.bytes === 'number' ? obj.bytes : 0,
          sha256: typeof obj.sha256 === 'string' ? obj.sha256 : '',
          ...(typeof obj.content_type === 'string' ? { content_type: obj.content_type } : {}),
          ...(typeof obj.kind === 'string' ? { kind: obj.kind } : {}),
          ...(obj.meta !== undefined ? { meta: obj.meta } : {}),
          created_at: typeof obj.created_at === 'string' ? obj.created_at : '',
          path: rel,
        },
      }
    }
    return { ok: false, code: 'NOT_FOUND', detail: 'no upload session for this item_id' }
  }
  const session = cur as unknown as RelayUploadSession
  const partPath = uploadPartFile(root, peerId, itemId)
  if (session.offset !== session.bytes) {
    return { ok: false, code: 'BAD_REQUEST', detail: `incomplete upload: offset=${session.offset} declared=${session.bytes}` }
  }
  if (!existsSync(partPath)) return { ok: false, code: 'NOT_FOUND', detail: 'upload part file missing' }
  const bytes = readFileSync(partPath)
  const actualSha = sha256Hex(bytes)
  const cleanup = (): void => {
    try {
      rmSync(sessPath, { force: true })
    } catch {
      /* 清理失败留待下次 */
    }
    try {
      rmSync(partPath, { force: true })
    } catch {
      /* 同上 */
    }
  }
  if (bytes.length !== session.bytes || actualSha !== session.sha256) {
    cleanup()
    return { ok: false, code: 'CHECKSUM_MISMATCH', detail: 'bytes/sha256 mismatch; session dropped' }
  }
  const placed = placeInboundItem(root, peerId, {
    itemId,
    bytes,
    contentType: session.content_type,
    kind: session.kind,
    meta: session.meta,
  })
  cleanup()
  return {
    ok: true,
    item: placed.item,
    target: placed.target,
    ...(placed.dir === undefined ? {} : { dir: placed.dir }),
    ...(placed.duplicate === true ? { duplicate: true } : {}),
  }
}

/** 绑定出现后：把该 peer 的未绑定项原子转入绑定轨迹 inbox（返回转入条数） */
export function moveUnboundToInbox(root: string, peerId: string, dirName: string): number {
  const src = unboundDir(root, peerId)
  const dst = inboxDir(root, dirName, peerId)
  if (!existsSync(src)) return 0
  const moved: RelayInboundItem[] = []
  for (const name of readdirSync(src)) {
    if (!name.endsWith('.json')) continue
    const itemId = name.slice(0, -'.json'.length)
    if (!validateItemId(itemId)) continue
    const binSrc = join(src, `${itemId}.bin`)
    if (!existsSync(binSrc)) continue
    const binDst = join(dst, `${itemId}.bin`)
    const metaDst = join(dst, `${itemId}.json`)
    if (existsSync(metaDst)) continue
    mkdirSync(dst, { recursive: true })
    renameSync(binSrc, binDst)
    renameSync(join(src, name), metaDst)
    const obj = readJson(metaDst) ?? {}
    moved.push({
      id: itemId,
      peer_id: peerId,
      bytes: typeof obj.bytes === 'number' ? obj.bytes : 0,
      sha256: typeof obj.sha256 === 'string' ? obj.sha256 : '',
      ...(typeof obj.content_type === 'string' ? { content_type: obj.content_type } : {}),
      ...(typeof obj.kind === 'string' ? { kind: obj.kind } : {}),
      ...(obj.meta !== undefined ? { meta: obj.meta } : {}),
      created_at: typeof obj.created_at === 'string' ? obj.created_at : '',
      path: binDst.slice(root.length + 1).split('\\').join('/'),
    })
  }
  for (const item of moved) notifyRelayInbound(root, dirName, item)
  return moved.length
}

// ── 下行：outbox / seq / ack ─────────────────────────────────────────

function readState(root: string, dirName: string): RelayTrajectoryState {
  const obj = readJson(join(trajectoryRelayDir(root, dirName), 'state.json'))
  const peers = (obj?.peers && typeof obj.peers === 'object' ? obj.peers : {}) as Record<string, { next_seq?: unknown; ack_up_to?: unknown }>
  const out: RelayTrajectoryState['peers'] = {}
  for (const [k, v] of Object.entries(peers)) {
    out[k] = {
      next_seq: typeof v?.next_seq === 'number' && v.next_seq >= 1 ? v.next_seq : 1,
      ack_up_to: typeof v?.ack_up_to === 'number' && v.ack_up_to >= 0 ? v.ack_up_to : 0,
    }
  }
  return { peers: out }
}

function writeState(root: string, dirName: string, state: RelayTrajectoryState): void {
  atomicWrite(join(trajectoryRelayDir(root, dirName), 'state.json'), JSON.stringify(state, null, 2) + '\n', root)
}

export interface EnqueueOutboundResult {
  ok: true
  item: RelayOutboundItem
  duplicate?: boolean
}

/** 下行入 outbox（校验由调用方或本函数完成）：幂等按 item_id，每 peer seq 单调 */
export async function enqueueOutbound(
  root: string,
  dirName: string,
  peerId: string,
  bytes: Buffer,
  opts: {
    itemId?: string
    contentType?: string
    kind?: string
    meta?: unknown
    limits?: RelayLimits
    /** 要求该 peer 必须绑定到这条轨迹（relay_send/relay send 传 true） */
    requireBound?: boolean
  } = {},
): Promise<EnqueueOutboundResult | { ok: false; code: string; detail: string }> {
  const limits = opts.limits ?? RELAY_DEFAULT_LIMITS
  if (!validatePeerId(peerId)) return { ok: false, code: 'BAD_REQUEST', detail: 'invalid peer_id' }
  if (bytes.length > limits.maxItemBytes) return { ok: false, code: 'TOO_LARGE', detail: `item exceeds maxItemBytes (${limits.maxItemBytes})` }
  if (opts.meta !== undefined && Buffer.byteLength(JSON.stringify(opts.meta), 'utf-8') > limits.maxMetaBytes) {
    return { ok: false, code: 'TOO_LARGE', detail: `meta exceeds maxMetaBytes (${limits.maxMetaBytes})` }
  }
  const itemId = opts.itemId ?? `out-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`
  if (!validateItemId(itemId)) return { ok: false, code: 'BAD_REQUEST', detail: 'invalid item_id' }
  if (!validateTrajectoryDir(dirName)) return { ok: false, code: 'BAD_REQUEST', detail: 'invalid trajectory dir' }
  if (opts.requireBound === true) {
    const res = resolvePeerTrajectory(root, peerId)
    if (res.state === 'conflict') {
      return { ok: false, code: 'CONFLICT', detail: `peer "${peerId}" binding conflict: ${res.dirs.join(', ')}` }
    }
    if (res.state !== 'bound' || res.dir !== dirName) {
      return { ok: false, code: 'NOT_BOUND', detail: `peer "${peerId}" is not bound to trajectory "${dirName}"` }
    }
  }
  return withLock(`out:${root}\u0000${dirName}\u0000${peerId}`, () => {
    const dir = outboxDir(root, dirName, peerId)
    mkdirSync(dir, { recursive: true })
    // 幂等：outbox 里已有同 item_id ⇒ 返回原项
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.json')) continue
      const obj = readJson(join(dir, name))
      if (obj?.id === itemId) return { ok: true as const, duplicate: true, item: obj as unknown as RelayOutboundItem }
    }
    const state = readState(root, dirName)
    const cur = state.peers[peerId] ?? { next_seq: 1, ack_up_to: 0 }
    const seq = cur.next_seq
    const sha = sha256Hex(bytes)
    const item: RelayOutboundItem = {
      seq,
      id: itemId,
      peer_id: peerId,
      bytes: bytes.length,
      sha256: sha,
      ...(opts.contentType !== undefined && opts.contentType !== '' ? { content_type: opts.contentType } : {}),
      ...(opts.kind !== undefined && opts.kind !== '' ? { kind: opts.kind } : {}),
      ...(opts.meta !== undefined ? { meta: opts.meta } : {}),
      created_at: isoLocal(),
    }
    const base = `${seq}-${itemId}`
    atomicWrite(join(dir, `${base}.bin`), bytes, root)
    atomicWrite(join(dir, `${base}.json`), JSON.stringify(item, null, 2) + '\n', root)
    state.peers[peerId] = { next_seq: seq + 1, ack_up_to: cur.ack_up_to }
    writeState(root, dirName, state)
    return { ok: true as const, item }
  })
}

/** 该 peer 必须绑定的轨迹名（多根/多轨迹解析后调用方保证 dirName 正确） */
export function listOutbound(
  root: string,
  dirName: string,
  peerId: string,
  cursor = 0,
  limit = RELAY_OUTBOX_CURSOR_LIMIT_DEFAULT,
): { items: RelayOutboundItem[]; next_cursor: number } {
  const dir = outboxDir(root, dirName, peerId)
  const all: RelayOutboundItem[] = []
  try {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.json')) continue
      const obj = readJson(join(dir, name)) as unknown as RelayOutboundItem | null
      if (obj && typeof obj.seq === 'number' && typeof obj.id === 'string' && obj.seq > cursor) all.push(obj)
    }
  } catch {
    return { items: [], next_cursor: cursor }
  }
  all.sort((a, b) => a.seq - b.seq)
  const cap = Math.max(1, Math.min(Number.isInteger(limit) && limit > 0 ? limit : RELAY_OUTBOX_CURSOR_LIMIT_DEFAULT, RELAY_OUTBOX_CURSOR_LIMIT_MAX))
  const items = all.slice(0, cap)
  const nextCursor = items.length > 0 ? items[items.length - 1]!.seq : cursor
  return { items, next_cursor: nextCursor }
}

export function readOutboundContent(
  root: string,
  dirName: string,
  peerId: string,
  itemId: string,
  opts: { offset?: number; limit?: number } = {},
): { meta: RelayOutboundItem; bytes: Buffer } | null {
  if (!validateItemId(itemId)) return null
  const dir = outboxDir(root, dirName, peerId)
  let metaPath: string | null = null
  try {
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.json')) continue
      if (name === `${itemId}.json` || name.endsWith(`-${itemId}.json`)) {
        const obj = readJson(join(dir, name))
        if (obj?.id === itemId) {
          metaPath = join(dir, name)
          break
        }
      }
    }
  } catch {
    return null
  }
  if (metaPath === null) return null
  const meta = readJson(metaPath) as unknown as RelayOutboundItem
  const binPath = metaPath.replace(/\.json$/, '.bin')
  if (!existsSync(binPath)) return null
  let bytes = readFileSync(binPath)
  const offset = Number.isInteger(opts.offset) && opts.offset! >= 0 ? opts.offset! : 0
  const limit = Number.isInteger(opts.limit) && opts.limit! >= 0 ? opts.limit! : undefined
  if (offset > 0) bytes = bytes.subarray(offset)
  if (limit !== undefined) bytes = bytes.subarray(0, limit)
  return { meta, bytes }
}

export type AckResult = { ok: true; ack_up_to: number } | { ok: false; code: string; detail: string }

export function ackUpTo(root: string, dirName: string, peerId: string, upTo: number): Promise<AckResult> {
  return withLock(`out:${root}\u0000${dirName}\u0000${peerId}`, () => {
    if (!Number.isInteger(upTo) || upTo < 0) return { ok: false as const, code: 'BAD_REQUEST', detail: 'up_to must be a non-negative integer' }
    const state = readState(root, dirName)
    const cur = state.peers[peerId] ?? { next_seq: 1, ack_up_to: 0 }
    const maxSeq = cur.next_seq - 1
    if (upTo < cur.ack_up_to) {
      return { ok: false as const, code: 'CONFLICT', detail: `up_to ${upTo} is below current ack_up_to ${cur.ack_up_to} (ack only advances)` }
    }
    if (upTo > maxSeq) {
      return { ok: false as const, code: 'BAD_REQUEST', detail: `up_to ${upTo} exceeds last issued seq ${maxSeq}` }
    }
    state.peers[peerId] = { next_seq: cur.next_seq, ack_up_to: upTo }
    writeState(root, dirName, state)
    return { ok: true as const, ack_up_to: upTo }
  })
}

// ── inbox 列表与状态汇总 ──────────────────────────────────────────────

function readInboundDirs(root: string, dir: string, peerId?: string): RelayInboundItem[] {
  const out: RelayInboundItem[] = []
  let peers: string[] = []
  try {
    peers = readdirSync(dir)
  } catch {
    return out
  }
  for (const peer of peers) {
    if (peerId !== undefined && peer !== peerId) continue
    if (!validatePeerId(peer)) continue
    const pdir = join(dir, peer)
    let names: string[] = []
    try {
      names = readdirSync(pdir)
    } catch {
      continue
    }
    for (const name of names) {
      if (!name.endsWith('.json')) continue
      const obj = readJson(join(pdir, name))
      if (obj === null) continue
      const bin = join(pdir, name.replace(/\.json$/, '.bin'))
      out.push({
        id: typeof obj.id === 'string' ? obj.id : name.slice(0, -'.json'.length),
        peer_id: typeof obj.peer_id === 'string' ? obj.peer_id : peer,
        bytes: typeof obj.bytes === 'number' ? obj.bytes : 0,
        sha256: typeof obj.sha256 === 'string' ? obj.sha256 : '',
        ...(typeof obj.content_type === 'string' ? { content_type: obj.content_type } : {}),
        ...(typeof obj.kind === 'string' ? { kind: obj.kind } : {}),
        ...(obj.meta !== undefined ? { meta: obj.meta } : {}),
        created_at: typeof obj.created_at === 'string' ? obj.created_at : '',
        path: bin.slice(root.length + 1).split('\\').join('/'),
      })
    }
  }
  out.sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id.localeCompare(b.id)))
  return out
}

export function listInbox(root: string, dirName: string, peerId?: string): RelayInboundItem[] {
  return readInboundDirs(root, join(trajectoryRelayDir(root, dirName), 'inbox'), peerId)
}

export function listUnbound(root: string, peerId?: string): RelayInboundItem[] {
  return readInboundDirs(root, join(root, 'AGENT_SESSIONS', '_relay', 'unbound'), peerId)
}

export interface RelayStats {
  peers: number
  boundPeers: number
  unboundItems: number
  uploadsInProgress: number
  inboxItems: number
  outboxItems: number
  unackedItems: number
  auditWarning: string | null
  orphanBlobs: string[]
}

export function relayStats(root: string): RelayStats {
  const relayRoot = join(root, 'AGENT_SESSIONS', '_relay')
  const unboundItems = readInboundDirs(root, join(relayRoot, 'unbound')).length
  let uploadsInProgress = 0
  const orphanBlobs: string[] = []
  let inboxItems = 0
  let outboxItems = 0
  let unackedItems = 0
  let peersCount = 0
  try {
    peersCount = readdirSync(join(relayRoot, 'peers')).filter((n) => n.endsWith('.json')).length
  } catch {
    peersCount = 0
  }
  try {
    for (const p of readdirSync(join(relayRoot, 'uploads'))) {
      for (const n of readdirSync(join(relayRoot, 'uploads', p))) if (n.endsWith('.json')) uploadsInProgress += 1
    }
  } catch {
    /* 无 uploads */
  }
  try {
    for (const d of readdirSync(join(relayRoot, 'trajectories'))) {
      const tdir = join(relayRoot, 'trajectories', d)
      inboxItems += readInboundDirs(root, join(tdir, 'inbox')).length
      let peerDirs: string[] = []
      try {
        peerDirs = readdirSync(join(tdir, 'outbox'))
      } catch {
        peerDirs = []
      }
      for (const p of peerDirs) {
        const odir = join(tdir, 'outbox', p)
        let names: string[] = []
        try {
          names = readdirSync(odir)
        } catch {
          continue
        }
        const seqs: number[] = []
        for (const n of names) {
          if (n.endsWith('.json')) {
            outboxItems += 1
            const obj = readJson(join(odir, n))
            if (obj && typeof obj.seq === 'number') seqs.push(obj.seq)
          } else if (n.endsWith('.bin') && !existsSync(join(odir, n.replace(/\.bin$/, '.json')))) {
            orphanBlobs.push(join(d, 'outbox', p, n).split('\\').join('/'))
          }
        }
        const st = readState(root, d).peers[p]
        const ack = st?.ack_up_to ?? 0
        unackedItems += seqs.filter((s) => s > ack).length
      }
      // 孤儿 blob（inbox 下无元数据）
      try {
        for (const p of readdirSync(join(tdir, 'inbox'))) {
          for (const n of readdirSync(join(tdir, 'inbox', p))) {
            if (n.endsWith('.bin') && !existsSync(join(tdir, 'inbox', p, n.replace(/\.bin$/, '.json')))) {
              orphanBlobs.push(join(d, 'inbox', p, n).split('\\').join('/'))
            }
          }
        }
      } catch {
        /* 无 inbox */
      }
    }
  } catch {
    /* 无 trajectories */
  }
  let boundPeers = 0
  try {
    const map = readBindings(root)
    boundPeers = [...map.values()].filter((v) => v.length === 1).length
  } catch {
    boundPeers = 0
  }
  return {
    peers: peersCount,
    boundPeers,
    unboundItems,
    uploadsInProgress,
    inboxItems,
    outboxItems,
    unackedItems,
    auditWarning: orphanBlobs.length > 0 ? `${orphanBlobs.length} orphan blob(s) without metadata` : null,
    orphanBlobs,
  }
}
