/**
 * relay/peers.ts — peer 档案、key 与 peer↔轨迹绑定（trajectory.json 的 relay.peers）。
 *
 * key 只存 localstore credential（`RELAY_KEY_<PEER_ID>`）；回执/错误永不包含 key 值。
 * 绑定声明由轨迹自己交代（延续 D172）：读 `trajectory.json` 的 `relay.peers`，
 * 写回时原子替换且保留其它键；同一 peer 被多条轨迹点名 ⇒ 冲突（fail-closed）。
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync, type Dirent } from 'node:fs'
import { join } from 'node:path'
import { getEntry, unsetEntry, writeEntry } from '../tools/localstore/service.js'
import { isoLocal } from '../kernel/time.js'
import { sessionsRoot } from '../trajectory/core.js'
import { findTrajectoryFile, TRAJECTORY_FILENAME } from '../trajectory/policy/files.js'
import {
  keyRefForPeer,
  peerFile,
  peersDir,
  tmpDir,
  validatePeerId,
  validateTrajectoryDir,
} from './paths.js'
import type { PeerRecord } from './types.js'

function atomicWrite(path: string, data: string, tmpBase: string): void {
  mkdirSync(join(path, '..'), { recursive: true })
  mkdirSync(tmpBase, { recursive: true })
  const tmp = join(tmpBase, `${Date.now()}-${randomBytes(4).toString('hex')}.tmp`)
  writeFileSync(tmp, data, 'utf-8')
  renameSync(tmp, path)
}

function readJsonObject(path: string): Record<string, unknown> | null {
  try {
    if (!existsSync(path)) return null
    const v = JSON.parse(readFileSync(path, 'utf-8')) as unknown
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function genKey(): string {
  return randomBytes(32).toString('base64url')
}

export function readPeer(root: string, peerId: string): PeerRecord | null {
  if (!validatePeerId(peerId)) return null
  const obj = readJsonObject(peerFile(root, peerId))
  if (obj === null) return null
  if (obj.peer_id !== peerId || typeof obj.key_ref !== 'string') return null
  return {
    peer_id: peerId,
    display_name: typeof obj.display_name === 'string' ? obj.display_name : peerId,
    ...(typeof obj.owner === 'string' ? { owner: obj.owner } : {}),
    key_ref: obj.key_ref,
    enabled: obj.enabled === true,
    created_at: typeof obj.created_at === 'string' ? obj.created_at : '',
    ...(typeof obj.revoked_at === 'string' ? { revoked_at: obj.revoked_at } : {}),
    ...(typeof obj.rotated_at === 'string' ? { rotated_at: obj.rotated_at } : {}),
  }
}

export function listPeers(root: string): PeerRecord[] {
  let names: string[]
  try {
    names = readdirSync(peersDir(root))
  } catch {
    return []
  }
  const out: PeerRecord[] = []
  for (const name of names.sort()) {
    if (!name.endsWith('.json')) continue
    const rec = readPeer(root, name.slice(0, -'.json'.length))
    if (rec !== null) out.push(rec)
  }
  return out
}

export type PeerMutationResult =
  | { ok: true; peer: PeerRecord; key_ref: string; credential_key: string; key?: string; created?: boolean }
  | { ok: false; code: string; detail: string }

/** 登记新 peer（key 生成 → 写 localstore credential；回执不含 key 值，除非内部调用要一次性展示） */
export function addPeer(
  root: string,
  input: { peerId: string; displayName?: string; owner?: string },
  opts: { returnKey?: boolean } = {},
): PeerMutationResult {
  if (!validatePeerId(input.peerId)) {
    return { ok: false, code: 'BAD_REQUEST', detail: `invalid peer_id "${String(input.peerId)}" (^[a-z0-9][a-z0-9-]{0,63}$)` }
  }
  const keyRef = keyRefForPeer(input.peerId)
  const existing = readPeer(root, input.peerId)
  if (existing !== null) {
    return { ok: false, code: 'CONFLICT', detail: `peer "${input.peerId}" already exists` }
  }
  const key = genKey()
  writeEntry(root, 'credential', keyRef, key)
  const record: PeerRecord = {
    peer_id: input.peerId,
    display_name: typeof input.displayName === 'string' && input.displayName !== '' ? input.displayName : input.peerId,
    ...(typeof input.owner === 'string' && input.owner !== '' ? { owner: input.owner } : {}),
    key_ref: keyRef,
    enabled: true,
    created_at: isoLocal(),
  }
  atomicWrite(peerFile(root, input.peerId), JSON.stringify(record, null, 2) + '\n', tmpDir(root))
  return {
    ok: true,
    peer: record,
    key_ref: keyRef,
    credential_key: keyRef,
    created: true,
    ...(opts.returnKey === true ? { key } : {}),
  }
}

/** 吊销：enabled=false + 删除 credential（立即失效，无需重启） */
export function revokePeer(root: string, peerId: string): PeerMutationResult {
  const rec = readPeer(root, peerId)
  if (rec === null) return { ok: false, code: 'PEER_NOT_FOUND', detail: `peer "${peerId}" not found` }
  const next: PeerRecord = { ...rec, enabled: false, revoked_at: isoLocal() }
  atomicWrite(peerFile(root, peerId), JSON.stringify(next, null, 2) + '\n', tmpDir(root))
  try {
    unsetEntry(root, 'credential', rec.key_ref)
  } catch {
    /* key 已不存在 */
  }
  return { ok: true, peer: next, key_ref: rec.key_ref, credential_key: rec.key_ref }
}

/** 轮换：生成新 key 覆盖 localstore；旧 key 立即无效 */
export function rotatePeer(root: string, peerId: string): PeerMutationResult {
  const rec = readPeer(root, peerId)
  if (rec === null) return { ok: false, code: 'PEER_NOT_FOUND', detail: `peer "${peerId}" not found` }
  const key = genKey()
  writeEntry(root, 'credential', rec.key_ref, key)
  const next: PeerRecord = { ...rec, enabled: true, rotated_at: isoLocal() }
  delete next.revoked_at
  atomicWrite(peerFile(root, peerId), JSON.stringify(next, null, 2) + '\n', tmpDir(root))
  return { ok: true, peer: next, key_ref: rec.key_ref, credential_key: rec.key_ref }
}

// ── 绑定声明：trajectory.json 的 relay.peers ──────────────────────────────

function declarationsFile(root: string, dirName: string): string {
  const dir = join(sessionsRoot(root), dirName)
  return findTrajectoryFile(dir) ?? join(dir, TRAJECTORY_FILENAME)
}

/** 读一条轨迹声明的 relay.peers（永不抛；缺文件/坏声明 ⇒ []） */
export function readBindingPeers(root: string, dirName: string): string[] {
  if (!validateTrajectoryDir(dirName)) return []
  const obj = readJsonObject(declarationsFile(root, dirName))
  const relay = obj?.relay as { peers?: unknown } | undefined
  if (relay === undefined || relay === null || typeof relay !== 'object') return []
  const list = relay.peers
  if (!Array.isArray(list)) return []
  return list.filter((v): v is string => validatePeerId(v))
}

/** 全量扫描：peer_id → 声明它的轨迹目录名列表（多于一 ⇒ 冲突） */
export function readBindings(root: string): Map<string, string[]> {
  const out = new Map<string, string[]>()
  let entries: Dirent[]
  try {
    entries = readdirSync(sessionsRoot(root), { withFileTypes: true })
  } catch {
    return out
  }
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('_') || e.name.startsWith('.')) continue
    for (const peerId of readBindingPeers(root, e.name)) {
      const arr = out.get(peerId) ?? []
      arr.push(e.name)
      out.set(peerId, arr)
    }
  }
  return out
}

export type PeerTrajectoryResolution =
  | { state: 'bound'; dir: string }
  | { state: 'conflict'; dirs: string[] }
  | { state: 'unbound' }

export function resolvePeerTrajectory(root: string, peerId: string): PeerTrajectoryResolution {
  const dirs = readBindings(root).get(peerId) ?? []
  if (dirs.length === 0) return { state: 'unbound' }
  if (dirs.length > 1) return { state: 'conflict', dirs }
  return { state: 'bound', dir: dirs[0]! }
}

export type BindingWriteResult =
  | { ok: true; dir: string; peers: string[] }
  | { ok: false; code: string; detail: string }

/**
 * 把 peer_id 加入某轨迹的 `relay.peers`（原子写、保留其它键、保序去重）。
 * 若该 peer 已在别的轨迹声明 ⇒ ALREADY_BOUND（fail-closed，不悄悄迁移）。
 */
export function writeBinding(root: string, peerId: string, dirName: string): BindingWriteResult {
  if (!validatePeerId(peerId)) return { ok: false, code: 'BAD_REQUEST', detail: `invalid peer_id "${peerId}"` }
  if (!validateTrajectoryDir(dirName)) {
    return { ok: false, code: 'BAD_REQUEST', detail: `invalid trajectory dir "${dirName}"` }
  }
  if (readPeer(root, peerId) === null) {
    return { ok: false, code: 'PEER_NOT_FOUND', detail: `peer "${peerId}" not found` }
  }
  const dirPath = join(sessionsRoot(root), dirName)
  if (!existsSync(dirPath)) {
    return { ok: false, code: 'NOT_FOUND', detail: `trajectory dir "${dirName}" does not exist` }
  }
  const current = readBindings(root).get(peerId) ?? []
  const others = current.filter((d) => d !== dirName)
  if (others.length > 0) {
    return {
      ok: false,
      code: 'ALREADY_BOUND',
      detail: `peer "${peerId}" is already declared by: ${others.join(', ')}`,
    }
  }
  const file = declarationsFile(root, dirName)
  const obj = readJsonObject(file) ?? {}
  const relay = (obj.relay && typeof obj.relay === 'object' && !Array.isArray(obj.relay)
    ? { ...(obj.relay as Record<string, unknown>) }
    : {}) as Record<string, unknown>
  const peers = Array.isArray(relay.peers) ? relay.peers.filter((v): v is string => typeof v === 'string') : []
  const nextPeers = [...new Set([...peers, peerId])]
  const next = { ...obj, relay: { ...relay, peers: nextPeers } }
  atomicWrite(file, JSON.stringify(next, null, 2) + '\n', tmpDir(root))
  return { ok: true, dir: dirName, peers: nextPeers }
}

export type UnbindResult = { ok: true; dir: string; peers: string[] } | { ok: false; code: string; detail: string }

export function unbindPeer(root: string, peerId: string, dirName?: string): UnbindResult {
  if (!validatePeerId(peerId)) return { ok: false, code: 'BAD_REQUEST', detail: `invalid peer_id "${peerId}"` }
  const dirs = readBindings(root).get(peerId) ?? []
  if (dirs.length === 0) return { ok: false, code: 'NOT_FOUND', detail: `peer "${peerId}" is not bound` }
  const target = dirName ?? (dirs.length === 1 ? dirs[0]! : undefined)
  if (target === undefined) {
    return { ok: false, code: 'CONFLICT', detail: `peer "${peerId}" is declared by multiple trajectories: ${dirs.join(', ')}` }
  }
  if (!dirs.includes(target)) {
    return { ok: false, code: 'NOT_FOUND', detail: `peer "${peerId}" is not declared by "${target}"` }
  }
  const file = declarationsFile(root, target)
  const obj = readJsonObject(file) ?? {}
  const relay = (obj.relay && typeof obj.relay === 'object' && !Array.isArray(obj.relay)
    ? { ...(obj.relay as Record<string, unknown>) }
    : {}) as Record<string, unknown>
  const peers = Array.isArray(relay.peers) ? relay.peers.filter((v): v is string => typeof v === 'string') : []
  const nextPeers = peers.filter((p) => p !== peerId)
  const next = { ...obj, relay: { ...relay, peers: nextPeers } }
  atomicWrite(file, JSON.stringify(next, null, 2) + '\n', tmpDir(root))
  return { ok: true, dir: target, peers: nextPeers }
}

export type VerifyKeyResult =
  | { ok: true; peerId: string; peer: PeerRecord }
  | { ok: false; code: 'AUTH_INVALID' | 'PEER_DISABLED'; detail: string }

/**
 * 以一个根为范围校验 key：遍历该根 peer 档案，读 localstore 当前值做常量时间比较。
 * 吊销/轮换无需重启（每次以 localstore 当前值为准）。
 */
export function verifyKey(root: string, presented: string | null | undefined): VerifyKeyResult {
  if (typeof presented !== 'string' || presented === '') {
    return { ok: false, code: 'AUTH_INVALID', detail: 'missing key' }
  }
  const given = Buffer.from(presented, 'utf-8')
  for (const peer of listPeers(root)) {
    if (!peer.enabled) continue
    let stored: string | null = null
    try {
      stored = getEntry(root, 'credential', peer.key_ref)
    } catch {
      stored = null
    }
    if (stored === null || stored === '') continue
    const expected = Buffer.from(stored, 'utf-8')
    if (expected.length !== given.length) continue
    if (timingSafeEqual(expected, given)) return { ok: true, peerId: peer.peer_id, peer }
  }
  return { ok: false, code: 'AUTH_INVALID', detail: 'invalid key' }
}

/** key 的指纹（sha256，仅用于多根索引，不暴露原值） */
export function keyFingerprint(key: string): string {
  return createHash('sha256').update(key, 'utf-8').digest('hex')
}
