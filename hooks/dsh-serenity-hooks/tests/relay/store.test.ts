import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { afterEach, describe, expect, test } from 'vitest'
import { withTempCcc } from '../helpers/temp-dir.js'
import { addPeer, writeBinding } from '../../src/relay/peers.js'
import {
  ackUpTo,
  appendAudit,
  enqueueOutbound,
  finishUpload,
  listInbox,
  listOutbound,
  listUnbound,
  placeInboundItem,
  readOutboundContent,
  relayStats,
  sha256Hex,
  startUpload,
  submitInlineItem,
  writeChunk,
} from '../../src/relay/store.js'
import { clearRelayInboundHandler, setRelayInboundHandler } from '../../src/relay/handoff.js'
import { RELAY_DEFAULT_LIMITS, type RelayInboundItem } from '../../src/relay/types.js'

const DIR = '2026-01-01--S1--x'
const DIR2 = '2026-01-01--S2--y'

function setup(t: { write: (rel: string, c: string) => string }, dir = DIR): void {
  t.write(`AGENT_SESSIONS/${dir}/SESSION.md`, '# x\n')
  t.write(`AGENT_SESSIONS/${dir}/trajectory.json`, JSON.stringify({ relay: { peers: ['card-1'] } }))
}

afterEach(() => {
  clearRelayInboundHandler()
})

describe('relay store: 一步提交与 inbox/unbound', () => {
  test('绑定 peer 上行落 inbox（元数据+字节逐字节一致，含 NUL/非 UTF-8/全 256 字节）', async () => {
    await withTempCcc(async (t) => {
      addPeer(t.path, { peerId: 'card-1' })
      setup(t)
      const bytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i))
      const r = submitInlineItem(t.path, 'card-1', { itemId: 'it-1', bytes, contentType: 'application/octet-stream', kind: 'blob', meta: { a: 1 } })
      expect(r.ok).toBe(true)
      if (!r.ok) return
      expect(r.target).toBe('inbox')
      expect(r.item.sha256).toBe(sha256Hex(bytes))
      expect(r.item.path).toBe(`AGENT_SESSIONS/_relay/trajectories/${DIR}/inbox/card-1/it-1.bin`)
      const abs = `${t.path}/${r.item.path}`
      expect(Buffer.compare(readFileSync(abs), bytes)).toBe(0)
      const metaJson = JSON.parse(readFileSync(`${t.path}/AGENT_SESSIONS/_relay/trajectories/${DIR}/inbox/card-1/it-1.json`, 'utf-8')) as Record<string, unknown>
      expect(metaJson).toMatchObject({ id: 'it-1', peer_id: 'card-1', bytes: 256, kind: 'blob', meta: { a: 1 } })
      // 重复 item_id ⇒ duplicate，不重写
      const again = submitInlineItem(t.path, 'card-1', { itemId: 'it-1', bytes: Buffer.from('other') })
      expect(again).toMatchObject({ ok: true, duplicate: true })
      expect(JSON.parse(readFileSync(`${t.path}/AGENT_SESSIONS/_relay/trajectories/${DIR}/inbox/card-1/it-1.json`, 'utf-8')).bytes).toBe(256)
    })
  })

  test('未绑定 peer 落 unbound；绑定出现后 moveUnboundToInbox 转入 inbox 并触发回调', async () => {
    await withTempCcc(async (t) => {
      addPeer(t.path, { peerId: 'card-1' })
      const seen: Array<{ dir: string; item: RelayInboundItem }> = []
      setRelayInboundHandler((_root, dir, item) => seen.push({ dir, item }))
      const r = submitInlineItem(t.path, 'card-1', { itemId: 'u-1', bytes: Buffer.from('hello') })
      expect(r).toMatchObject({ ok: true, target: 'unbound' })
      expect(seen).toHaveLength(0)
      expect(listUnbound(t.path)).toHaveLength(1)
      setup(t)
      writeBinding(t.path, 'card-1', DIR)
      const moved = (await import('../../src/relay/store.js')).moveUnboundToInbox(t.path, 'card-1', DIR)
      expect(moved).toBe(1)
      expect(seen).toHaveLength(1)
      expect(seen[0]!.dir).toBe(DIR)
      expect(seen[0]!.item.id).toBe('u-1')
      expect(listUnbound(t.path)).toHaveLength(0)
      expect(listInbox(t.path, DIR)).toHaveLength(1)
    })
  })

  test('绑定冲突 peer 落 unbound；入站回调抛错不阻断落盘', async () => {
    await withTempCcc(async (t) => {
      addPeer(t.path, { peerId: 'card-1' })
      setup(t)
      setup(t, DIR2)
      t.write(`AGENT_SESSIONS/${DIR2}/trajectory.json`, JSON.stringify({ relay: { peers: ['card-1'] } }))
      setRelayInboundHandler(() => { throw new Error('boom') })
      const r = placeInboundItem(t.path, 'card-1', { itemId: 'c-1', bytes: Buffer.from('x') })
      expect(r.target).toBe('unbound')
    })
  })

  test('非法 id / 超上限 / meta 超上限 ⇒ 错误', async () => {
    await withTempCcc(async (t) => {
      addPeer(t.path, { peerId: 'card-1' })
      setup(t)
      expect(submitInlineItem(t.path, 'card-1', { itemId: 'BAD/ID', bytes: Buffer.from('x') })).toMatchObject({ ok: false, code: 'BAD_REQUEST' })
      expect(submitInlineItem(t.path, 'BAD', { itemId: 'a', bytes: Buffer.from('x') })).toMatchObject({ ok: false, code: 'BAD_REQUEST' })
      expect(submitInlineItem(t.path, 'card-1', { itemId: 'a', bytes: Buffer.alloc(10) }, { ...RELAY_DEFAULT_LIMITS, maxItemBytes: 5 })).toMatchObject({ ok: false, code: 'TOO_LARGE' })
      expect(submitInlineItem(t.path, 'card-1', { itemId: 'a', bytes: Buffer.from('x'), meta: { big: 'x'.repeat(100) } }, { ...RELAY_DEFAULT_LIMITS, maxMetaBytes: 10 })).toMatchObject({ ok: false, code: 'TOO_LARGE' })
    })
  })
})

describe('relay store: 分片上传与断点续传', () => {
  test('start/chunk/end 完整闭环；offset 冲突 409；断连续传', async () => {
    await withTempCcc(async (t) => {
      addPeer(t.path, { peerId: 'card-1' })
      setup(t)
      const bytes = Buffer.from('\u0000\u0001hello\xff', 'latin1')
      const sha = sha256Hex(bytes)
      const started = startUpload(t.path, 'card-1', { itemId: 'up-1', bytes: bytes.length, sha256: sha })
      expect(started).toMatchObject({ ok: true, status: 'in_progress', offset: 0 })
      const c1 = writeChunk(t.path, 'card-1', 'up-1', 0, bytes.subarray(0, 3))
      expect(c1).toEqual({ ok: true, offset: 3 })
      // offset 冲突
      expect(writeChunk(t.path, 'card-1', 'up-1', 0, bytes.subarray(3))).toMatchObject({ ok: false, code: 'OFFSET_CONFLICT', expected_offset: 3 })
      // 「重连」：再次 start 返回当前 offset
      expect(startUpload(t.path, 'card-1', { itemId: 'up-1', bytes: bytes.length, sha256: sha })).toMatchObject({ ok: true, status: 'in_progress', offset: 3 })
      // 续完
      expect(writeChunk(t.path, 'card-1', 'up-1', 3, bytes.subarray(3))).toEqual({ ok: true, offset: bytes.length })
      const ended = finishUpload(t.path, 'card-1', 'up-1')
      expect(ended.ok).toBe(true)
      if (!ended.ok) return
      expect(ended.target).toBe('inbox')
      expect(Buffer.compare(readFileSync(`${t.path}/${ended.item.path}`), bytes)).toBe(0)
      // 会话已清理；再次 end ⇒ duplicate
      expect(finishUpload(t.path, 'card-1', 'up-1')).toMatchObject({ ok: true, duplicate: true })
    })
  })

  test('坏 sha ⇒ 422 CHECKSUM_MISMATCH 且会话清理（不落完成态，可重新 start）', async () => {
    await withTempCcc(async (t) => {
      addPeer(t.path, { peerId: 'card-1' })
      setup(t)
      const bytes = Buffer.from('payload')
      startUpload(t.path, 'card-1', { itemId: 'up-2', bytes: bytes.length, sha256: '0'.repeat(64) })
      writeChunk(t.path, 'card-1', 'up-2', 0, bytes)
      const ended = finishUpload(t.path, 'card-1', 'up-2')
      expect(ended).toMatchObject({ ok: false, code: 'CHECKSUM_MISMATCH' })
      expect(existsSync(`${t.path}/AGENT_SESSIONS/_relay/trajectories/${DIR}/inbox/card-1/up-2.bin`)).toBe(false)
      expect(existsSync(`${t.path}/AGENT_SESSIONS/_relay/uploads/card-1/up-2.json`)).toBe(false)
      // 重新 start 成功
      expect(startUpload(t.path, 'card-1', { itemId: 'up-2', bytes: bytes.length, sha256: sha256Hex(bytes) })).toMatchObject({ ok: true, status: 'in_progress', offset: 0 })
    })
  })

  test('0 字节项可上传；上传错误路径', async () => {
    await withTempCcc(async (t) => {
      addPeer(t.path, { peerId: 'card-1' })
      setup(t)
      const empty = Buffer.alloc(0)
      expect(startUpload(t.path, 'card-1', { itemId: 'z', bytes: 0, sha256: sha256Hex(empty) })).toMatchObject({ ok: true, offset: 0 })
      expect(finishUpload(t.path, 'card-1', 'z').ok).toBe(true)
      expect(startUpload(t.path, 'card-1', { itemId: 'BAD/ID', bytes: 1, sha256: 'a'.repeat(64) })).toMatchObject({ ok: false, code: 'BAD_REQUEST' })
      expect(startUpload(t.path, 'card-1', { itemId: 'a', bytes: 1, sha256: 'zz' })).toMatchObject({ ok: false, code: 'BAD_REQUEST' })
      expect(startUpload(t.path, 'card-1', { itemId: 'a', bytes: -1, sha256: 'a'.repeat(64) })).toMatchObject({ ok: false, code: 'BAD_REQUEST' })
      expect(startUpload(t.path, 'card-1', { itemId: 'a', bytes: 99, sha256: 'a'.repeat(64) }, { ...RELAY_DEFAULT_LIMITS, maxItemBytes: 10 })).toMatchObject({ ok: false, code: 'TOO_LARGE' })
      expect(writeChunk(t.path, 'card-1', 'nope', 0, Buffer.from('x'))).toMatchObject({ ok: false, code: 'NOT_FOUND' })
      expect(writeChunk(t.path, 'card-1', 'BAD/ID', 0, Buffer.from('x'))).toMatchObject({ ok: false, code: 'BAD_REQUEST' })
      expect(writeChunk(t.path, 'card-1', 'z', 0, Buffer.from('x'))).toMatchObject({ ok: false, code: 'NOT_FOUND' })
      expect(finishUpload(t.path, 'card-1', 'nope')).toMatchObject({ ok: false, code: 'NOT_FOUND' })
      expect(finishUpload(t.path, 'card-1', 'BAD/ID')).toMatchObject({ ok: false, code: 'BAD_REQUEST' })
      // 进行中但未传完 ⇒ BAD_REQUEST
      startUpload(t.path, 'card-1', { itemId: 'half', bytes: 5, sha256: 'a'.repeat(64) })
      expect(finishUpload(t.path, 'card-1', 'half')).toMatchObject({ ok: false, code: 'BAD_REQUEST' })
      // 分片超上限
      expect(writeChunk(t.path, 'card-1', 'half', 0, Buffer.alloc(20), { ...RELAY_DEFAULT_LIMITS, maxChunkBytes: 10 })).toMatchObject({ ok: false, code: 'TOO_LARGE' })
      // 声明总字节小于 chunk
      expect(writeChunk(t.path, 'card-1', 'half', 0, Buffer.alloc(6))).toMatchObject({ ok: false, code: 'TOO_LARGE' })
    })
  })

  test('进行中会话 bytes/sha 变更 ⇒ CONFLICT；part 与 offset 不一致时对账截断', async () => {
    await withTempCcc(async (t) => {
      addPeer(t.path, { peerId: 'card-1' })
      setup(t)
      startUpload(t.path, 'card-1', { itemId: 'r', bytes: 4, sha256: 'a'.repeat(64) })
      writeChunk(t.path, 'card-1', 'r', 0, Buffer.from('ab'))
      expect(startUpload(t.path, 'card-1', { itemId: 'r', bytes: 5, sha256: 'a'.repeat(64) })).toMatchObject({ ok: false, code: 'CONFLICT' })
      expect(startUpload(t.path, 'card-1', { itemId: 'r', bytes: 4, sha256: 'b'.repeat(64) })).toMatchObject({ ok: false, code: 'CONFLICT' })
      // 让 part 比 offset 短（模拟崩溃）
      writeFileSync(`${t.path}/AGENT_SESSIONS/_relay/uploads/card-1/r.part`, 'a')
      expect(startUpload(t.path, 'card-1', { itemId: 'r', bytes: 4, sha256: 'a'.repeat(64) })).toMatchObject({ ok: true, offset: 1 })
    })
  })
})

describe('relay store: outbox / seq / ack / content', () => {
  test('enqueueOutbound：seq 单调、幂等、requireBound 拒绝、类型透明', async () => {
    await withTempCcc(async (t) => {
      addPeer(t.path, { peerId: 'card-1' })
      addPeer(t.path, { peerId: 'card-2' })
      setup(t)
      const r1 = await enqueueOutbound(t.path, DIR, 'card-1', Buffer.from([0, 1, 255, 2]), { itemId: 'o-1', requireBound: true })
      expect(r1.ok).toBe(true)
      if (!r1.ok) return
      expect(r1.item.seq).toBe(1)
      const r2 = await enqueueOutbound(t.path, DIR, 'card-1', Buffer.from('two'), { requireBound: true })
      expect(r2.ok && r2.item.seq).toBe(2)
      const dup = await enqueueOutbound(t.path, DIR, 'card-1', Buffer.from('other'), { itemId: 'o-1', requireBound: true })
      expect(dup).toMatchObject({ ok: true, duplicate: true })
      // 未绑定 peer 被拒
      expect(await enqueueOutbound(t.path, DIR, 'card-2', Buffer.from('x'), { requireBound: true })).toMatchObject({ ok: false, code: 'NOT_BOUND' })
      // 绑定到别的轨迹的 peer
      setup(t, DIR2)
      t.write(`AGENT_SESSIONS/${DIR2}/trajectory.json`, JSON.stringify({ relay: { peers: ['card-2'] } }))
      expect(await enqueueOutbound(t.path, DIR, 'card-2', Buffer.from('x'), { requireBound: true })).toMatchObject({ ok: false, code: 'NOT_BOUND' })
      expect(await enqueueOutbound(t.path, DIR, 'card-1', Buffer.from('x'), { requireBound: true, itemId: 'BAD/ID' })).toMatchObject({ ok: false, code: 'BAD_REQUEST' })
      expect(await enqueueOutbound(t.path, DIR, 'card-1', Buffer.alloc(20), { requireBound: true, limits: { ...RELAY_DEFAULT_LIMITS, maxItemBytes: 10 } })).toMatchObject({ ok: false, code: 'TOO_LARGE' })
      expect(await enqueueOutbound(t.path, DIR, 'BAD', Buffer.from('x'))).toMatchObject({ ok: false, code: 'BAD_REQUEST' })
    })
  })

  test('listOutbound 分页/游标幂等；readOutboundContent offset/limit；未绑定轨迹无项', async () => {
    await withTempCcc(async (t) => {
      addPeer(t.path, { peerId: 'card-1' })
      setup(t)
      await enqueueOutbound(t.path, DIR, 'card-1', Buffer.from('aa'), { itemId: 'i1', requireBound: true })
      await enqueueOutbound(t.path, DIR, 'card-1', Buffer.from('bbb'), { itemId: 'i2', requireBound: true })
      await enqueueOutbound(t.path, DIR, 'card-1', Buffer.from('cccc'), { itemId: 'i3', requireBound: true })
      const p1 = listOutbound(t.path, DIR, 'card-1', 0, 2)
      expect(p1.items.map((i) => i.seq)).toEqual([1, 2])
      expect(p1.next_cursor).toBe(2)
      const p1again = listOutbound(t.path, DIR, 'card-1', 0, 2)
      expect(p1again).toEqual(p1)
      const p2 = listOutbound(t.path, DIR, 'card-1', 2, 2)
      expect(p2.items.map((i) => i.seq)).toEqual([3])
      expect(listOutbound(t.path, DIR, 'nobody', 0, 10)).toEqual({ items: [], next_cursor: 0 })
      const content = readOutboundContent(t.path, DIR, 'card-1', 'i2')
      expect(content?.bytes.toString()).toBe('bbb')
      const slice = readOutboundContent(t.path, DIR, 'card-1', 'i2', { offset: 1, limit: 1 })
      expect(slice?.bytes.toString()).toBe('b')
      expect(readOutboundContent(t.path, DIR, 'card-1', 'nope')).toBeNull()
      expect(readOutboundContent(t.path, DIR, 'card-1', 'BAD/ID')).toBeNull()
      expect(readOutboundContent(t.path, DIR, 'card-2', 'i1')).toBeNull()
    })
  })

  test('ackUpTo：只前进不后退、不得超 maxSeq；非法值 400', async () => {
    await withTempCcc(async (t) => {
      addPeer(t.path, { peerId: 'card-1' })
      setup(t)
      await enqueueOutbound(t.path, DIR, 'card-1', Buffer.from('a'), { itemId: 'i1', requireBound: true })
      await enqueueOutbound(t.path, DIR, 'card-1', Buffer.from('b'), { itemId: 'i2', requireBound: true })
      expect(await ackUpTo(t.path, DIR, 'card-1', -1)).toMatchObject({ ok: false, code: 'BAD_REQUEST' })
      expect(await ackUpTo(t.path, DIR, 'card-1', 5)).toMatchObject({ ok: false, code: 'BAD_REQUEST' })
      expect(await ackUpTo(t.path, DIR, 'card-1', 1)).toEqual({ ok: true, ack_up_to: 1 })
      expect(await ackUpTo(t.path, DIR, 'card-1', 0)).toMatchObject({ ok: false, code: 'CONFLICT' })
      expect(await ackUpTo(t.path, DIR, 'card-1', 2)).toEqual({ ok: true, ack_up_to: 2 })
    })
  })
})

describe('relay store: 审计、列表与状态统计', () => {
  test('appendAudit 写行不含 key/meta；按保留天数裁剪旧行', async () => {
    await withTempCcc(async (t) => {
      appendAudit(t.path, { peer_id: 'card-1', action: 'inline', item_id: 'i1', bytes: 3, result: 'ok' })
      const path = `${t.path}/AGENT_SESSIONS/_relay/audit/relay-audit.jsonl`
      const line = readFileSync(path, 'utf-8').trim()
      expect(JSON.parse(line)).toMatchObject({ peer_id: 'card-1', action: 'inline', item_id: 'i1', bytes: 3, result: 'ok' })
      // 写一条很旧的 + 坏行，再触发裁剪
      writeFileSync(path, JSON.stringify({ ts: '2000-01-01T00:00:00+08:00', peer_id: 'p', action: 'x', result: 'ok' }) + '\nnot-json\n' + readFileSync(path, 'utf-8'))
      appendAudit(t.path, { peer_id: 'card-1', action: 'pull', result: 'ok' }, { ...RELAY_DEFAULT_LIMITS, auditRetentionDays: 1 })
      const after = readFileSync(path, 'utf-8').trim().split('\n')
      expect(after).toHaveLength(2)
      expect(after.join('\n')).not.toContain('2000-01-01')
      expect(after.join('\n')).not.toContain('not-json')
    })
  })

  test('relayStats 与 listInbox 统计', async () => {
    await withTempCcc(async (t) => {
      addPeer(t.path, { peerId: 'card-1' })
      setup(t)
      submitInlineItem(t.path, 'card-1', { itemId: 'a', bytes: Buffer.from('1') })
      submitInlineItem(t.path, 'card-1', { itemId: 'b', bytes: Buffer.from('2') })
      await enqueueOutbound(t.path, DIR, 'card-1', Buffer.from('x'), { itemId: 'o1', requireBound: true })
      await enqueueOutbound(t.path, DIR, 'card-1', Buffer.from('y'), { itemId: 'o2', requireBound: true })
      await ackUpTo(t.path, DIR, 'card-1', 1)
      startUpload(t.path, 'card-1', { itemId: 'up', bytes: 3, sha256: 'a'.repeat(64) })
      // 孤儿 blob
      t.write(`AGENT_SESSIONS/_relay/trajectories/${DIR}/inbox/card-1/orphan.bin`, 'zz')
      const st = relayStats(t.path)
      expect(st.peers).toBe(1)
      expect(st.boundPeers).toBe(1)
      expect(st.inboxItems).toBe(2)
      expect(st.outboxItems).toBe(2)
      expect(st.unackedItems).toBe(1)
      expect(st.uploadsInProgress).toBe(1)
      expect(st.orphanBlobs).toHaveLength(1)
      expect(st.auditWarning).toContain('orphan')
      expect(listInbox(t.path, DIR, 'card-1')).toHaveLength(2)
      expect(listInbox(t.path, DIR, 'nobody')).toHaveLength(0)
      expect(listInbox(t.path, 'no-such-dir')).toHaveLength(0)
    })
  })
})
