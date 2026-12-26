import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { withTempCcc } from '../helpers/temp-dir.js'
import {
  addPeer,
  keyFingerprint,
  listPeers,
  readBindings,
  readPeer,
  resolvePeerTrajectory,
  revokePeer,
  rotatePeer,
  unbindPeer,
  verifyKey,
  writeBinding,
} from '../../src/relay/peers.js'
import { getEntry } from '../../src/tools/localstore/service.js'

const DIR_A = '2026-01-01--S1--a'
const DIR_B = '2026-01-01--S2--b'

function setupTrajectory(t: { write: (rel: string, c: string) => string }, dir: string, extra: Record<string, unknown> = {}): void {
  t.write(`AGENT_SESSIONS/${dir}/SESSION.md`, '# x\n')
  t.write(`AGENT_SESSIONS/${dir}/trajectory.json`, JSON.stringify({ code: 'S1', ...extra }))
}

describe('relay peers: peer CRUD 与 key', () => {
  test('addPeer 写 localstore credential 且回执不含 key 值', async () => {
    await withTempCcc(async (t) => {
      const r = addPeer(t.path, { peerId: 'card-1', displayName: 'Cardputer', owner: 'yh' })
      expect(r.ok).toBe(true)
      if (!r.ok) return
      expect(r.key_ref).toBe('RELAY_KEY_CARD_1')
      expect('key' in r).toBe(false)
      const storedKey = getEntry(t.path, 'credential', 'RELAY_KEY_CARD_1')
      expect(storedKey).not.toBeNull()
      expect(JSON.stringify(r)).not.toContain(storedKey!)
      expect(readPeer(t.path, 'card-1')).toMatchObject({ peer_id: 'card-1', display_name: 'Cardputer', owner: 'yh', enabled: true })
      expect(listPeers(t.path)).toHaveLength(1)
    })
  })

  test('addPeer 非法 id / 重复 ⇒ 错误', async () => {
    await withTempCcc(async (t) => {
      expect(addPeer(t.path, { peerId: 'BAD_ID' })).toMatchObject({ ok: false, code: 'BAD_REQUEST' })
      expect(addPeer(t.path, { peerId: 'card-1' }).ok).toBe(true)
      expect(addPeer(t.path, { peerId: 'card-1' })).toMatchObject({ ok: false, code: 'CONFLICT' })
    })
  })

  test('verifyKey：正确 key 通过、错误/空 key 失败、吊销/轮换立即生效', async () => {
    await withTempCcc(async (t) => {
      const added = addPeer(t.path, { peerId: 'card-1' }, { returnKey: true })
      expect(added.ok).toBe(true)
      if (!added.ok) return
      const oldKey = added.key!
      expect(verifyKey(t.path, oldKey)).toMatchObject({ ok: true, peerId: 'card-1' })
      expect(verifyKey(t.path, 'wrong').ok).toBe(false)
      expect(verifyKey(t.path, '')).toMatchObject({ ok: false, code: 'AUTH_INVALID' })
      expect(verifyKey(t.path, undefined).ok).toBe(false)

      const rotated = rotatePeer(t.path, 'card-1')
      expect(rotated.ok).toBe(true)
      const newKey = getEntry(t.path, 'credential', 'RELAY_KEY_CARD_1')!
      expect(newKey !== oldKey).toBe(true)
      expect(verifyKey(t.path, oldKey).ok).toBe(false)
      expect(verifyKey(t.path, newKey)).toMatchObject({ ok: true, peerId: 'card-1' })
      expect(readPeer(t.path, 'card-1')?.rotated_at).toBeDefined()

      const revoked = revokePeer(t.path, 'card-1')
      expect(revoked.ok).toBe(true)
      expect(readPeer(t.path, 'card-1')?.enabled).toBe(false)
      expect(getEntry(t.path, 'credential', 'RELAY_KEY_CARD_1')).toBeNull()
      expect(verifyKey(t.path, newKey).ok).toBe(false)
    })
  })

  test('revoke/rotate 未知 peer ⇒ PEER_NOT_FOUND；key 指纹稳定', async () => {
    await withTempCcc(async (t) => {
      expect(revokePeer(t.path, 'nope')).toMatchObject({ ok: false, code: 'PEER_NOT_FOUND' })
      expect(rotatePeer(t.path, 'nope')).toMatchObject({ ok: false, code: 'PEER_NOT_FOUND' })
      expect(keyFingerprint('k')).toHaveLength(64)
      expect(readPeer(t.path, 'nope')).toBeNull()
      expect(readPeer(t.path, 'BAD')).toBeNull()
    })
  })
})

describe('relay peers: 绑定声明（trajectory.json relay.peers）', () => {
  test('writeBinding 写入并保留其它键；readBindings / resolvePeerTrajectory 一致', async () => {
    await withTempCcc(async (t) => {
      addPeer(t.path, { peerId: 'card-1' })
      setupTrajectory(t, DIR_A, { cro: { host: 'h' } })
      const r = writeBinding(t.path, 'card-1', DIR_A)
      expect(r).toMatchObject({ ok: true, dir: DIR_A, peers: ['card-1'] })
      const decl = JSON.parse(readFileSync(`${t.path}/AGENT_SESSIONS/${DIR_A}/trajectory.json`, 'utf-8')) as Record<string, unknown>
      expect((decl.cro as Record<string, unknown>).host).toBe('h')
      expect((decl.relay as { peers: string[] }).peers).toEqual(['card-1'])
      expect(readBindings(t.path).get('card-1')).toEqual([DIR_A])
      expect(resolvePeerTrajectory(t.path, 'card-1')).toEqual({ state: 'bound', dir: DIR_A })
      expect(resolvePeerTrajectory(t.path, 'other')).toEqual({ state: 'unbound' })
      // 再次绑定到同一轨迹幂等
      expect(writeBinding(t.path, 'card-1', DIR_A)).toMatchObject({ ok: true, peers: ['card-1'] })
    })
  })

  test('同 peer 两处声明 ⇒ ALREADY_BOUND fail-closed；多处声明读出 conflict', async () => {
    await withTempCcc(async (t) => {
      addPeer(t.path, { peerId: 'card-1' })
      setupTrajectory(t, DIR_A)
      setupTrajectory(t, DIR_B)
      expect(writeBinding(t.path, 'card-1', DIR_A).ok).toBe(true)
      expect(writeBinding(t.path, 'card-1', DIR_B)).toMatchObject({ ok: false, code: 'ALREADY_BOUND' })
      // 手工制造冲突
      t.write(`AGENT_SESSIONS/${DIR_B}/trajectory.json`, JSON.stringify({ relay: { peers: ['card-1'] } }))
      expect(resolvePeerTrajectory(t.path, 'card-1').state).toBe('conflict')
    })
  })

  test('writeBinding / unbindPeer 错误路径', async () => {
    await withTempCcc(async (t) => {
      setupTrajectory(t, DIR_A)
      expect(writeBinding(t.path, 'BAD', DIR_A)).toMatchObject({ ok: false, code: 'BAD_REQUEST' })
      expect(writeBinding(t.path, 'card-1', '_x')).toMatchObject({ ok: false, code: 'BAD_REQUEST' })
      expect(writeBinding(t.path, 'card-1', DIR_A)).toMatchObject({ ok: false, code: 'PEER_NOT_FOUND' })
      addPeer(t.path, { peerId: 'card-1' })
      expect(writeBinding(t.path, 'card-1', '2026-99-99--S9--nope')).toMatchObject({ ok: false, code: 'NOT_FOUND' })
      expect(unbindPeer(t.path, 'card-1')).toMatchObject({ ok: false, code: 'NOT_FOUND' })
      expect(unbindPeer(t.path, 'BAD')).toMatchObject({ ok: false, code: 'BAD_REQUEST' })
      expect(writeBinding(t.path, 'card-1', DIR_A).ok).toBe(true)
      expect(unbindPeer(t.path, 'card-1', DIR_A)).toMatchObject({ ok: true, dir: DIR_A, peers: [] })
      expect(existsSync(`${t.path}/AGENT_SESSIONS/${DIR_A}/trajectory.json`)).toBe(true)
    })
  })

  test('冲突多处点名时 unbind 不指定轨迹 ⇒ CONFLICT；指定则从该轨迹移除', async () => {
    await withTempCcc(async (t) => {
      addPeer(t.path, { peerId: 'card-1' })
      setupTrajectory(t, DIR_A)
      setupTrajectory(t, DIR_B)
      writeBinding(t.path, 'card-1', DIR_A)
      t.write(`AGENT_SESSIONS/${DIR_B}/trajectory.json`, JSON.stringify({ relay: { peers: ['card-1', 'x'] } }))
      expect(unbindPeer(t.path, 'card-1')).toMatchObject({ ok: false, code: 'CONFLICT' })
      expect(unbindPeer(t.path, 'card-1', DIR_B)).toMatchObject({ ok: true, dir: DIR_B, peers: ['x'] })
    })
  })

  test('坏 trajectory.json 容错读空；目录信息无声明也安全', async () => {
    await withTempCcc(async (t) => {
      t.write(`AGENT_SESSIONS/${DIR_A}/trajectory.json`, '{bad json')
      t.write('AGENT_SESSIONS/_archived/x/trajectory.json', JSON.stringify({ relay: { peers: ['card-1'] } }))
      expect(readBindings(t.path).size).toBe(0)
    })
  })
})
