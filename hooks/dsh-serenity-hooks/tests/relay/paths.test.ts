import { describe, expect, test } from 'vitest'
import {
  auditFile,
  inboxDir,
  keyRefForPeer,
  outboxDir,
  peerFile,
  relayDir,
  trajectoryRelayDir,
  trajectoriesDir,
  unboundDir,
  uploadsDir,
  validateItemId,
  validatePeerId,
  validateSha256Hex,
  validateTrajectoryDir,
} from '../../src/relay/paths.js'

describe('relay paths: id 校验', () => {
  test('peer_id 合法/非法表', () => {
    expect(validatePeerId('cardputer-1')).toBe(true)
    expect(validatePeerId('a')).toBe(true)
    expect(validatePeerId('A1')).toBe(false)
    expect(validatePeerId('-a')).toBe(false)
    expect(validatePeerId('a_b')).toBe(false)
    expect(validatePeerId('a/b')).toBe(false)
    expect(validatePeerId('a'.repeat(65))).toBe(false)
    expect(validatePeerId(123)).toBe(false)
    expect(validatePeerId('')).toBe(false)
  })

  test('item_id 合法/非法表（禁 .. / 分隔符 / 控制字符 / 超长）', () => {
    expect(validateItemId('abc-123_x.min')).toBe(true)
    expect(validateItemId('a..b')).toBe(false)
    expect(validateItemId('../x')).toBe(false)
    expect(validateItemId('a/b')).toBe(false)
    expect(validateItemId('a\\b')).toBe(false)
    expect(validateItemId('a\u0000b')).toBe(false)
    expect(validateItemId('')).toBe(false)
    expect(validateItemId('a'.repeat(129))).toBe(false)
    expect(validateItemId(null)).toBe(false)
  })

  test('轨迹目录名校验', () => {
    expect(validateTrajectoryDir('2026-01-01--S1--x')).toBe(true)
    expect(validateTrajectoryDir('轨迹目录')).toBe(true)
    expect(validateTrajectoryDir('_archived')).toBe(false)
    expect(validateTrajectoryDir('.hidden')).toBe(false)
    expect(validateTrajectoryDir('..')).toBe(false)
    expect(validateTrajectoryDir('a/b')).toBe(false)
    expect(validateTrajectoryDir('a\\b')).toBe(false)
    expect(validateTrajectoryDir('')).toBe(false)
    expect(validateTrajectoryDir('a'.repeat(256))).toBe(false)
  })

  test('sha256 校验', () => {
    expect(validateSha256Hex('a'.repeat(64))).toBe(true)
    expect(validateSha256Hex('A'.repeat(64))).toBe(true)
    expect(validateSha256Hex('a'.repeat(63))).toBe(false)
    expect(validateSha256Hex('g'.repeat(64))).toBe(false)
  })

  test('key_ref 单射（不同 peer 不碰撞）', () => {
    const a = keyRefForPeer('card-1')
    const b = keyRefForPeer('card-1x')
    expect(a).toBe('RELAY_KEY_CARD_1')
    expect(a).not.toBe(b)
    expect(keyRefForPeer('card-1')).toBe(a)
  })

  test('根内布局路径派生且不逃出 _relay', () => {
    const root = '/tmp/ccc-root'
    expect(relayDir(root)).toBe('/tmp/ccc-root/AGENT_SESSIONS/_relay')
    expect(peerFile(root, 'p')).toContain('/_relay/peers/p.json')
    expect(trajectoriesDir(root)).toContain('/_relay/trajectories')
    expect(trajectoryRelayDir(root, 'D')).toContain('/_relay/trajectories/D')
    expect(inboxDir(root, 'D', 'p')).toContain('/trajectories/D/inbox/p')
    expect(outboxDir(root, 'D', 'p')).toContain('/trajectories/D/outbox/p')
    expect(unboundDir(root, 'p')).toContain('/_relay/unbound/p')
    expect(uploadsDir(root, 'p')).toContain('/_relay/uploads/p')
    expect(auditFile(root)).toContain('/_relay/audit/relay-audit.jsonl')
    expect(inboxDir(root, 'D', 'p').startsWith('/tmp/ccc-root/')).toBe(true)
  })
})
