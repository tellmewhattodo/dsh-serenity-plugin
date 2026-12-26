/**
 * relay/paths.ts — relay 存储布局与 id 校验（根内路径派生，客户端永不提供路径）。
 *
 * 布局（`<root>/AGENT_SESSIONS/_relay/`）：
 *   peers/<peer_id>.json
 *   trajectories/<dir>/inbox/<peer_id>/<item_id>.{bin,json}
 *   trajectories/<dir>/outbox/<peer_id>/<seq>-<item_id>.{bin,json}
 *   trajectories/<dir>/state.json
 *   unbound/<peer_id>/<item_id>.{bin,json}
 *   uploads/<peer_id>/<item_id>.{json,part}
 *   audit/relay-audit.jsonl
 *   tmp/
 */

import { join } from 'node:path'
import { RELAY_KEY_REF_PREFIX } from './types.js'

const PEER_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
const ITEM_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const SHA256_RE = /^[a-f0-9]{64}$/i
/** 轨迹目录名：禁分隔符 / `..` / 控制字符 / `_` `.` 前缀（`_relay` 与 `_archived` 同类系统区） */
const TRAJECTORY_DIR_RE = /^[A-Za-z0-9\u4e00-\u9fff][^/\\\u0000-\u001f]*$/

export function validatePeerId(id: unknown): id is string {
  return typeof id === 'string' && PEER_ID_RE.test(id)
}

export function validateItemId(id: unknown): id is string {
  if (typeof id !== 'string' || !ITEM_ID_RE.test(id)) return false
  if (id.includes('..')) return false
  return true
}

export function validateTrajectoryDir(name: unknown): name is string {
  if (typeof name !== 'string' || name === '' || name.length > 255) return false
  if (name === '.' || name === '..' || name.startsWith('.') || name.startsWith('_')) return false
  if (name.includes('/') || name.includes('\\')) return false
  return TRAJECTORY_DIR_RE.test(name)
}

export function validateSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && SHA256_RE.test(value)
}

export function relayDir(root: string): string {
  return join(root, 'AGENT_SESSIONS', '_relay')
}
export function peersDir(root: string): string {
  return join(relayDir(root), 'peers')
}
export function peerFile(root: string, peerId: string): string {
  return join(peersDir(root), `${peerId}.json`)
}
export function trajectoriesDir(root: string): string {
  return join(relayDir(root), 'trajectories')
}
export function trajectoryRelayDir(root: string, dirName: string): string {
  return join(trajectoriesDir(root), dirName)
}
export function inboxDir(root: string, dirName: string, peerId: string): string {
  return join(trajectoryRelayDir(root, dirName), 'inbox', peerId)
}
export function outboxDir(root: string, dirName: string, peerId: string): string {
  return join(trajectoryRelayDir(root, dirName), 'outbox', peerId)
}
export function trajectoryStateFile(root: string, dirName: string): string {
  return join(trajectoryRelayDir(root, dirName), 'state.json')
}
export function unboundDir(root: string, peerId: string): string {
  return join(relayDir(root), 'unbound', peerId)
}
export function uploadsDir(root: string, peerId: string): string {
  return join(relayDir(root), 'uploads', peerId)
}
export function uploadSessionFile(root: string, peerId: string, itemId: string): string {
  return join(uploadsDir(root, peerId), `${itemId}.json`)
}
export function uploadPartFile(root: string, peerId: string, itemId: string): string {
  return join(uploadsDir(root, peerId), `${itemId}.part`)
}
export function auditFile(root: string): string {
  return join(relayDir(root), 'audit', 'relay-audit.jsonl')
}
export function tmpDir(root: string): string {
  return join(relayDir(root), 'tmp')
}

/** localstore credential 键名：`RELAY_KEY_<PEER_ID>`（连字符转下划线；单射） */
export function keyRefForPeer(peerId: string): string {
  return `${RELAY_KEY_REF_PREFIX}${peerId.toUpperCase().replaceAll('-', '_')}`
}
