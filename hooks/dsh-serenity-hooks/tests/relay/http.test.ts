import { createServer, type Server } from 'node:http'
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, test } from 'vitest'
import { withTempCcc } from '../helpers/temp-dir.js'
import { addPeer, revokePeer, writeBinding } from '../../src/relay/peers.js'
import { createRelayHandler } from '../../src/relay/http.js'
import { enqueueOutbound, submitInlineItem } from '../../src/relay/store.js'
import { RELAY_DEFAULT_LIMITS, type RelayLimits } from '../../src/relay/types.js'

const DIR = '2026-01-01--S1--x'

async function startRelay(roots: string[], limits: Partial<RelayLimits> = {}, now?: () => number): Promise<{ base: string; server: Server; close: () => Promise<void> }> {
  const handler = createRelayHandler({
    roots: () => roots,
    limits: () => ({ ...RELAY_DEFAULT_LIMITS, ...limits }),
    ...(now === undefined ? {} : { now }),
  })
  const server = createServer((req, res) => { void handler(req, res) })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  return {
    base: `http://127.0.0.1:${port}`,
    server,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

function auth(key: string): Record<string, string> {
  return { authorization: `Bearer ${key}` }
}

function setupPeer(t: { write: (rel: string, c: string) => string }, peerId = 'card-1', dir = DIR): string {
  t.write(`AGENT_SESSIONS/${dir}/SESSION.md`, '# x\n')
  t.write(`AGENT_SESSIONS/${dir}/trajectory.json`, JSON.stringify({ relay: { peers: [peerId] } }))
  const r = addPeer(t.path, { peerId }, { returnKey: true })
  if (!r.ok || r.key === undefined) throw new Error('addPeer failed')
  return r.key
}

let closers: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const c of closers) await c()
  closers = []
})

describe('relay http: 鉴权与路由边界', () => {
  test('无 key 401 AUTH_REQUIRED；错 key 401 AUTH_INVALID；域外路径 404；未知路由 404；方法错 405', async () => {
    await withTempCcc(async (t) => {
      const key = setupPeer(t)
      const srv = await startRelay([t.path])
      closers.push(srv.close)

      const noKey = await fetch(`${srv.base}/relay/v1/health`)
      expect(noKey.status).toBe(401)
      expect(await noKey.json()).toMatchObject({ ok: false, error: { code: 'AUTH_REQUIRED' } })

      const bad = await fetch(`${srv.base}/relay/v1/health`, { headers: auth('wrong-key') })
      expect(bad.status).toBe(401)
      expect(await bad.json()).toMatchObject({ ok: false, error: { code: 'AUTH_INVALID' } })

      // 域外路径：不认证不路由
      const outside = await fetch(`${srv.base}/health`, { headers: auth(key) })
      expect(outside.status).toBe(404)

      const unknown = await fetch(`${srv.base}/relay/v1/nope`, { headers: auth(key) })
      expect(unknown.status).toBe(404)
      expect(await unknown.json()).toMatchObject({ ok: false, error: { code: 'NOT_FOUND' } })

      const wrongMethod = await fetch(`${srv.base}/relay/v1/health`, { method: 'POST', headers: auth(key) })
      expect(wrongMethod.status).toBe(405)

      const ok = await fetch(`${srv.base}/relay/v1/health`, { headers: auth(key) })
      expect(ok.status).toBe(200)
      const body = (await ok.json()) as { ok: boolean; protocol: string; server_time: string }
      expect(body).toMatchObject({ ok: true, protocol: 'v1' })
      expect(typeof body.server_time).toBe('string')
    })
  })

  test('吊销后旧 key 立即 401；审计/响应不含 key 原文', async () => {
    await withTempCcc(async (t) => {
      const key = setupPeer(t)
      const srv = await startRelay([t.path])
      closers.push(srv.close)
      const bad = await fetch(`${srv.base}/relay/v1/nope`, { headers: auth(key) })
      const text = await bad.text()
      expect(text).not.toContain(key)
      // 产生一条审计（inline），校验审计不含 key 原文
      await fetch(`${srv.base}/relay/v1/items?item_id=audit-1`, { method: 'POST', headers: auth(key), body: Buffer.from('x') })
      revokePeer(t.path, 'card-1')
      const after = await fetch(`${srv.base}/relay/v1/health`, { headers: auth(key) })
      expect(after.status).toBe(401)
      const audit = readFileSync(`${t.path}/AGENT_SESSIONS/_relay/audit/relay-audit.jsonl`, 'utf-8')
      expect(audit).not.toContain(key)
    })
  })
})

describe('relay http: 上行（一步 + 分片）与下行', () => {
  test('一步提交任意二进制（含 NUL/全字节/非 UTF-8）+ meta 头 + 重复幂等 + 绑定 inbox', async () => {
    await withTempCcc(async (t) => {
      const key = setupPeer(t)
      const srv = await startRelay([t.path])
      closers.push(srv.close)
      const bytes = Buffer.from(Array.from({ length: 256 }, (_, i) => i))
      const metaParam = Buffer.from(JSON.stringify({ note: '中文' })).toString('base64url')
      const url = `${srv.base}/relay/v1/items?item_id=bin-1&kind=blob&content_type=application/x-weird&meta=${metaParam}`
      const res = await fetch(url, {
        method: 'POST',
        headers: { ...auth(key), 'content-type': 'application/x-weird' },
        body: bytes,
      })
      expect(res.status).toBe(200)
      const body = (await res.json()) as { ok: boolean; item_id: string; bytes: number; sha256: string; target: string }
      expect(body).toMatchObject({ ok: true, item_id: 'bin-1', bytes: 256, target: 'inbox' })
      const disk = readFileSync(`${t.path}/AGENT_SESSIONS/_relay/trajectories/${DIR}/inbox/card-1/bin-1.bin`)
      expect(Buffer.compare(disk, bytes)).toBe(0)
      const meta = JSON.parse(readFileSync(`${t.path}/AGENT_SESSIONS/_relay/trajectories/${DIR}/inbox/card-1/bin-1.json`, 'utf-8')) as Record<string, unknown>
      expect(meta).toMatchObject({ kind: 'blob', content_type: 'application/x-weird', meta: { note: '中文' } })
      // 重复
      const dup = await fetch(url, { method: 'POST', headers: auth(key), body: Buffer.from('other') })
      expect(await dup.json()).toMatchObject({ ok: true, duplicate: true })
      // 未绑定 peer 落 unbound
      addPeer(t.path, { peerId: 'card-2' })
      const k2 = (await import('../../src/tools/localstore/service.js')).getEntry(t.path, 'credential', 'RELAY_KEY_CARD_2')!
      const unbound = await fetch(`${srv.base}/relay/v1/items?item_id=u-1`, { method: 'POST', headers: auth(k2), body: Buffer.from('x') })
      expect(await unbound.json()).toMatchObject({ ok: true, target: 'unbound' })
      // 缺 item_id / 坏 meta / 超限
      const noId = await fetch(`${srv.base}/relay/v1/items`, { method: 'POST', headers: auth(key), body: Buffer.from('x') })
      expect(noId.status).toBe(400)
      const badMeta = await fetch(`${srv.base}/relay/v1/items?item_id=m1&meta=not-base64-json`, { method: 'POST', headers: auth(key), body: Buffer.from('x') })
      expect(badMeta.status).toBe(400)
    })
  })

  test('分片上传 start/chunk/end + 409 offset 冲突 + 422 校验失败 + 413 超限', async () => {
    await withTempCcc(async (t) => {
      const key = setupPeer(t)
      const srv = await startRelay([t.path], { maxChunkBytes: 4, maxItemBytes: 8 })
      closers.push(srv.close)
      const payload = Buffer.from('abcdef')
      const sha = (await import('../../src/relay/store.js')).sha256Hex(payload)
      const start = await fetch(`${srv.base}/relay/v1/upload/start`, {
        method: 'POST',
        headers: { ...auth(key), 'content-type': 'application/json' },
        body: JSON.stringify({ item_id: 'up-1', bytes: payload.length, sha256: sha, kind: 'file' }),
      })
      expect(await start.json()).toMatchObject({ ok: true, status: 'in_progress', offset: 0 })
      const c1 = await fetch(`${srv.base}/relay/v1/upload/chunk?item_id=up-1&offset=0`, { method: 'PUT', headers: auth(key), body: payload.subarray(0, 3) })
      expect(await c1.json()).toMatchObject({ ok: true, offset: 3 })
      const conflict = await fetch(`${srv.base}/relay/v1/upload/chunk?item_id=up-1&offset=0`, { method: 'PUT', headers: auth(key), body: payload.subarray(0, 1) })
      expect(conflict.status).toBe(409)
      expect(await conflict.json()).toMatchObject({ ok: false, error: { code: 'OFFSET_CONFLICT' } })
      const tooBig = await fetch(`${srv.base}/relay/v1/upload/chunk?item_id=up-1&offset=3`, { method: 'PUT', headers: auth(key), body: Buffer.alloc(9) })
      expect(tooBig.status).toBe(413)
      const badOffset = await fetch(`${srv.base}/relay/v1/upload/chunk?item_id=up-1&offset=x`, { method: 'PUT', headers: auth(key), body: payload.subarray(0, 1) })
      expect(badOffset.status).toBe(400)
      const c2 = await fetch(`${srv.base}/relay/v1/upload/chunk?item_id=up-1&offset=3`, { method: 'PUT', headers: auth(key), body: payload.subarray(3) })
      expect(await c2.json()).toMatchObject({ ok: true, offset: 6 })
      const end = await fetch(`${srv.base}/relay/v1/upload/end`, { method: 'POST', headers: { ...auth(key), 'content-type': 'application/json' }, body: JSON.stringify({ item_id: 'up-1' }) })
      expect(await end.json()).toMatchObject({ ok: true, status: 'stored', target: 'inbox', bytes: 6, sha256: sha })

      // 坏 sha ⇒ 422
      await fetch(`${srv.base}/relay/v1/upload/start`, {
        method: 'POST',
        headers: { ...auth(key), 'content-type': 'application/json' },
        body: JSON.stringify({ item_id: 'up-2', bytes: 3, sha256: '0'.repeat(64) }),
      })
      await fetch(`${srv.base}/relay/v1/upload/chunk?item_id=up-2&offset=0`, { method: 'PUT', headers: auth(key), body: Buffer.from('abc') })
      const end2 = await fetch(`${srv.base}/relay/v1/upload/end?item_id=up-2`, { method: 'POST', headers: auth(key) })
      expect(end2.status).toBe(422)
      expect(await end2.json()).toMatchObject({ ok: false, error: { code: 'CHECKSUM_MISMATCH' } })

      // 错误 payload
      const badJson = await fetch(`${srv.base}/relay/v1/upload/start`, { method: 'POST', headers: { ...auth(key), 'content-type': 'application/json' }, body: 'not json' })
      expect(badJson.status).toBe(400)
      const tooLargeStart = await fetch(`${srv.base}/relay/v1/upload/start`, {
        method: 'POST',
        headers: { ...auth(key), 'content-type': 'application/json' },
        body: JSON.stringify({ item_id: 'big', bytes: 999, sha256: 'a'.repeat(64) }),
      })
      expect(tooLargeStart.status).toBe(413)
      const missingEnd = await fetch(`${srv.base}/relay/v1/upload/end`, { method: 'POST', headers: auth(key) })
      expect(missingEnd.status).toBe(400)
      const oneShotTooLarge = await fetch(`${srv.base}/relay/v1/items?item_id=big2`, { method: 'POST', headers: auth(key), body: Buffer.alloc(20) })
      expect(oneShotTooLarge.status).toBe(413)
    })
  })

  test('下行 pull / 原字节下载（offset/limit）/ ack；未绑定 peer 空列表与 404', async () => {
    await withTempCcc(async (t) => {
      const key = setupPeer(t)
      const srv = await startRelay([t.path])
      closers.push(srv.close)
      const bin = Buffer.from([0, 255, 10, 13, 200, 7])
      await enqueueOutbound(t.path, DIR, 'card-1', bin, { itemId: 'o1', requireBound: true, contentType: 'application/octet-stream' })
      await enqueueOutbound(t.path, DIR, 'card-1', Buffer.from('second'), { itemId: 'o2', requireBound: true })

      const pull = await fetch(`${srv.base}/relay/v1/items?cursor=0&limit=1`, { headers: auth(key) })
      const pulled = (await pull.json()) as { ok: boolean; items: Array<{ id: string; seq: number }>; next_cursor: number }
      expect(pulled.ok).toBe(true)
      expect(pulled.items.map((i) => i.id)).toEqual(['o1'])
      expect(pulled.next_cursor).toBe(1)
      const pull2 = await fetch(`${srv.base}/relay/v1/items?cursor=1`, { headers: auth(key) })
      expect(((await pull2.json()) as { items: Array<{ id: string }> }).items.map((i) => i.id)).toEqual(['o2'])
      const badCursor = await fetch(`${srv.base}/relay/v1/items?cursor=x`, { headers: auth(key) })
      expect(badCursor.status).toBe(400)

      const content = await fetch(`${srv.base}/relay/v1/items/o1/content`, { headers: auth(key) })
      expect(content.status).toBe(200)
      expect(content.headers.get('content-type')).toBe('application/octet-stream')
      expect(content.headers.get('x-relay-sha256')).toHaveLength(64)
      expect(Buffer.from(await content.arrayBuffer()).equals(bin)).toBe(true)
      const slice = await fetch(`${srv.base}/relay/v1/items/o1/content?offset=2&limit=2`, { headers: auth(key) })
      expect(Buffer.from(await slice.arrayBuffer())).toEqual(bin.subarray(2, 4))
      const missing = await fetch(`${srv.base}/relay/v1/items/nope/content`, { headers: auth(key) })
      expect(missing.status).toBe(404)

      const ack = await fetch(`${srv.base}/relay/v1/ack`, { method: 'POST', headers: { ...auth(key), 'content-type': 'application/json' }, body: JSON.stringify({ up_to: 1 }) })
      expect(await ack.json()).toEqual({ ok: true, ack_up_to: 1 })
      const ackBack = await fetch(`${srv.base}/relay/v1/ack`, { method: 'POST', headers: { ...auth(key), 'content-type': 'application/json' }, body: JSON.stringify({ up_to: 0 }) })
      expect(ackBack.status).toBe(409)
      const ackBad = await fetch(`${srv.base}/relay/v1/ack`, { method: 'POST', headers: { ...auth(key), 'content-type': 'application/json' }, body: JSON.stringify({ up_to: 99 }) })
      expect(ackBad.status).toBe(400)
      const ackBadBody = await fetch(`${srv.base}/relay/v1/ack`, { method: 'POST', headers: auth(key), body: '{}' })
      expect(ackBadBody.status).toBe(400)

      // 未绑定 peer
      addPeer(t.path, { peerId: 'card-2' })
      const k2 = (await import('../../src/tools/localstore/service.js')).getEntry(t.path, 'credential', 'RELAY_KEY_CARD_2')!
      const unboundPull = await fetch(`${srv.base}/relay/v1/items`, { headers: auth(k2) })
      expect(await unboundPull.json()).toEqual({ ok: true, items: [], next_cursor: 0 })
      const unboundContent = await fetch(`${srv.base}/relay/v1/items/o1/content`, { headers: auth(k2) })
      expect(unboundContent.status).toBe(404)
      const unboundAck = await fetch(`${srv.base}/relay/v1/ack`, { method: 'POST', headers: { ...auth(k2), 'content-type': 'application/json' }, body: JSON.stringify({ up_to: 1 }) })
      expect(unboundAck.status).toBe(404)
    })
  })
})

describe('relay http: 限流与多根隔离', () => {
  test('每 peer 限流 429 + Retry-After；不同 peer 独立计数', async () => {
    await withTempCcc(async (t) => {
      const key = setupPeer(t)
      addPeer(t.path, { peerId: 'card-2' })
      const k2 = (await import('../../src/tools/localstore/service.js')).getEntry(t.path, 'credential', 'RELAY_KEY_CARD_2')!
      const fixed = 1_700_000_000_000
      const srv = await startRelay([t.path], { maxRequestsPerMinutePerPeer: 2 }, () => fixed)
      closers.push(srv.close)
      expect((await fetch(`${srv.base}/relay/v1/health`, { headers: auth(key) })).status).toBe(200)
      expect((await fetch(`${srv.base}/relay/v1/health`, { headers: auth(key) })).status).toBe(200)
      const limited = await fetch(`${srv.base}/relay/v1/health`, { headers: auth(key) })
      expect(limited.status).toBe(429)
      expect(limited.headers.get('retry-after')).toBeTruthy()
      expect(await limited.json()).toMatchObject({ ok: false, error: { code: 'RATE_LIMITED' } })
      // 另一 peer 照常
      expect((await fetch(`${srv.base}/relay/v1/health`, { headers: auth(k2) })).status).toBe(200)
    })
  })

  test('多 CCC 根：key A 只能访问根 A 的数据，读不到根 B', async () => {
    await withTempCcc(async (t) => {
      t.mkdir('r1')
      t.write('r1/.serenity', 'one')
      t.mkdir('r2')
      t.write('r2/.serenity', 'two')
      const r1 = `${t.path}/r1`
      const r2 = `${t.path}/r2`
      t.write(`r1/AGENT_SESSIONS/${DIR}/SESSION.md`, '# a\n')
      t.write(`r2/AGENT_SESSIONS/${DIR}/SESSION.md`, '# b\n')
      t.write(`r2/AGENT_SESSIONS/${DIR}/trajectory.json`, JSON.stringify({ relay: { peers: ['card-2'] } }))
      const a = addPeer(r1, { peerId: 'card-1' }, { returnKey: true })
      const b = addPeer(r2, { peerId: 'card-2' }, { returnKey: true })
      if (!a.ok || !b.ok) throw new Error('addPeer failed')
      await submitInlineItem(r1, 'card-1', { itemId: 'secret-1', bytes: Buffer.from('r1') })
      await submitInlineItem(r2, 'card-2', { itemId: 'secret-2', bytes: Buffer.from('r2') })
      await enqueueOutbound(r2, DIR, 'card-2', Buffer.from('down-2'), { requireBound: true, itemId: 'd2' })
      await submitInlineItem(r1, 'card-1', { itemId: 'x', bytes: Buffer.from('tie') })
      // 让同名 peer 在 r1 也绑定到同一 DIR，便于检查隔离：r1 peer 拉不到 r2 的 down-2
      writeBinding(r1, 'card-1', DIR)
      const srv = await startRelay([r1, r2])
      closers.push(srv.close)
      const pullA = await fetch(`${srv.base}/relay/v1/items`, { headers: auth(a.key!) })
      const bodyA = (await pullA.json()) as { items: Array<{ id: string }> }
      expect(bodyA.items).toEqual([])
      const pullB = await fetch(`${srv.base}/relay/v1/items`, { headers: auth(b.key!) })
      const bodyB = (await pullB.json()) as { items: Array<{ id: string }> }
      expect(bodyB.items.map((i) => i.id)).toEqual(['d2'])
      // 根 A 文件在 r1，不在 r2
      expect(readFileSync(`${r1}/AGENT_SESSIONS/_relay/unbound/card-1/secret-1.bin`).toString()).toBe('r1')
      expect(readFileSync(`${r2}/AGENT_SESSIONS/_relay/trajectories/${DIR}/inbox/card-2/secret-2.bin`).toString()).toBe('r2')
    })
  })
})
