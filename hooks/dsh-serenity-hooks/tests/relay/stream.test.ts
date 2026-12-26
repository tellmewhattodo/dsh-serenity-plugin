import { createServer, request as httpRequest, type Server } from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { WebSocket } from 'ws'
import { withTempCcc } from '../helpers/temp-dir.js'
import { addPeer } from '../../src/relay/peers.js'
import {
  createRelayStreamController,
  setActiveRelayStreamController,
  type RelayStreamController,
} from '../../src/relay/stream.js'
import { clearStreamBridge, setStreamBridge } from '../../src/relay/stream-handoff.js'
import { RELAY_DEFAULT_LIMITS, type RelayLimits } from '../../src/relay/types.js'
import type { SidecarChildFrame, SidecarFrame } from '../../src/sidecar/protocol.js'

const DIR = '2026-01-01--S1--x'

interface Harness {
  base: string
  wsBase: string
  server: Server
  controller: RelayStreamController
  frames: SidecarFrame[]
  setProcessor: (v: boolean) => void
  close: () => Promise<void>
}

let harnesses: Harness[] = []
let processorAvailable = true
let sidecarFrames: SidecarFrame[] = []

beforeEach(() => {
  processorAvailable = true
  sidecarFrames = []
  setStreamBridge({
    isProcessorAvailable: () => processorAvailable,
    writeFrame: (_root, _dir, frame) => {
      sidecarFrames.push(frame)
      return processorAvailable
    },
  })
})

afterEach(async () => {
  for (const h of harnesses) await h.close()
  harnesses = []
  setActiveRelayStreamController(null)
  clearStreamBridge()
})

async function startStreamServer(roots: string[], limits: Partial<RelayLimits> = {}): Promise<Harness> {
  const controller = createRelayStreamController({
    roots: () => roots,
    limits: () => ({ ...RELAY_DEFAULT_LIMITS, ...limits }),
  })
  setActiveRelayStreamController(controller)
  const server = createServer((_req, res) => {
    res.writeHead(404)
    res.end()
  })
  server.on('upgrade', (req, socket, head) => controller.handleUpgrade(req, socket, head))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as { port: number }).port
  const h: Harness = {
    base: `http://127.0.0.1:${port}`,
    wsBase: `ws://127.0.0.1:${port}`,
    server,
    controller,
    frames: sidecarFrames,
    setProcessor: (v) => { processorAvailable = v },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
  harnesses.push(h)
  return h
}

function setupPeer(t: { write: (rel: string, c: string) => string }, peerId = 'card-1'): string {
  t.write(`AGENT_SESSIONS/${DIR}/SESSION.md`, '# x\n')
  t.write(`AGENT_SESSIONS/${DIR}/trajectory.json`, JSON.stringify({ relay: { peers: [peerId] } }))
  const r = addPeer(t.path, { peerId }, { returnKey: true })
  if (!r.ok || r.key === undefined) throw new Error('addPeer failed')
  return r.key
}

interface Msg {
  binary: boolean
  buf: Buffer
  text: string
  json: Record<string, unknown> | null
}

function track(ws: WebSocket): Msg[] {
  const out: Msg[] = []
  ws.on('message', (data, isBinary) => {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer)
    const text = isBinary ? '' : buf.toString('utf-8')
    let json: Record<string, unknown> | null = null
    if (!isBinary) {
      try {
        json = JSON.parse(text) as Record<string, unknown>
      } catch {
        json = null
      }
    }
    out.push({ binary: isBinary, buf, text, json })
  })
  return out
}

async function waitFor<T>(fn: () => T | undefined | false | null, timeoutMs = 2000): Promise<T> {
  const start = Date.now()
  for (;;) {
    const v = fn()
    if (v !== undefined && v !== false && v !== null) return v
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timeout')
    await new Promise((r) => setTimeout(r, 10))
  }
}

function closeInfo(ws: WebSocket): Promise<{ code: number; reason: string }> {
  return new Promise((resolve) => {
    ws.once('close', (code, reason) => resolve({ code, reason: reason.toString() }))
  })
}

function rawGet(url: string, headers: Record<string, string> = {}, method = 'GET'): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method, headers }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (c: Buffer) => chunks.push(c))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf-8') }))
    })
    req.on('error', reject)
    req.end()
  })
}

describe('relay stream: 鉴权与处理器门', () => {
  test('无处理器 ⇒ 升级前 503 NO_STREAM_PROCESSOR；错 key 401；未绑定 403', async () => {
    await withTempCcc(async (t) => {
      const key = setupPeer(t)
      const h = await startStreamServer([t.path])
      processorAvailable = false
      const res = await rawGet(`${h.base}/relay/v1/stream`, { authorization: `Bearer ${key}`, connection: 'upgrade', upgrade: 'websocket' })
      expect(res.status).toBe(503)
      expect(JSON.parse(res.body)).toMatchObject({ ok: false, error: { code: 'NO_STREAM_PROCESSOR' } })
      processorAvailable = true
      const badKey = await rawGet(`${h.base}/relay/v1/stream`, { authorization: 'Bearer nope', connection: 'upgrade', upgrade: 'websocket' })
      expect(badKey.status).toBe(401)
      addPeer(t.path, { peerId: 'unbound-1' })
      const { getEntry } = await import('../../src/tools/localstore/service.js')
      const k2 = getEntry(t.path, 'credential', 'RELAY_KEY_UNBOUND_1')!
      const unbound = await rawGet(`${h.base}/relay/v1/stream`, { authorization: `Bearer ${k2}`, connection: 'upgrade', upgrade: 'websocket' })
      expect(unbound.status).toBe(403)
      // 非 /relay/v1/stream 路径的升级 ⇒ 404；非 WS 请求 ⇒ 426
      const wrongPath = await rawGet(`${h.base}/relay/v1/other`, { authorization: `Bearer ${key}`, connection: 'upgrade', upgrade: 'websocket' })
      expect(wrongPath.status).toBe(404)
      const noUpgrade = await rawGet(`${h.base}/relay/v1/stream`, { authorization: `Bearer ${key}`, connection: 'upgrade', upgrade: 'websocket' }, 'POST')
      expect(noUpgrade.status).toBe(426)
    })
  })

  test('header 鉴权成功：ready；无头发送首帧 auth：错 key 关 4401、正确 key 收 ready', async () => {
    await withTempCcc(async (t) => {
      const key = setupPeer(t)
      const h = await startStreamServer([t.path])
      const ws = new WebSocket(`${h.wsBase}/relay/v1/stream`, { headers: { authorization: `Bearer ${key}` } })
      const msgs = track(ws)
      await new Promise((r) => ws.once('open', r))
      await waitFor(() => msgs.find((m) => m.json?.type === 'ready'))
      ws.close()

      // 无头 + 首帧 auth 正确
      const ws2 = new WebSocket(`${h.wsBase}/relay/v1/stream`)
      const msgs2 = track(ws2)
      await new Promise((r) => ws2.once('open', r))
      ws2.send(JSON.stringify({ type: 'auth', key }))
      await waitFor(() => msgs2.find((m) => m.json?.type === 'ready'))
      ws2.close()

      // 无头 + 首帧 auth 错 ⇒ 4401
      const ws3 = new WebSocket(`${h.wsBase}/relay/v1/stream`)
      const closed3 = closeInfo(ws3)
      await new Promise((r) => ws3.once('open', r))
      ws3.send(JSON.stringify({ type: 'auth', key: 'wrong' }))
      expect((await closed3).code).toBe(4401)

      // 未鉴权直接发二进制 ⇒ 4401
      const ws4 = new WebSocket(`${h.wsBase}/relay/v1/stream`)
      const closed4 = closeInfo(ws4)
      await new Promise((r) => ws4.once('open', r))
      ws4.send(Buffer.from([1, 2, 3]))
      expect((await closed4).code).toBe(4401)
      // 无头非 auth 文本忽略，不关闭
      const ws5 = new WebSocket(`${h.wsBase}/relay/v1/stream`)
      const msgs5 = track(ws5)
      await new Promise((r) => ws5.once('open', r))
      ws5.send('not json')
      ws5.send(JSON.stringify({ type: 'open' }))
      await new Promise((r) => setTimeout(r, 30))
      expect(ws5.readyState).toBe(WebSocket.OPEN)
      ws5.send(JSON.stringify({ type: 'auth', key }))
      await waitFor(() => msgs5.find((m) => m.json?.type === 'ready'))
      ws5.close()
    })
  })
})

describe('relay stream: 双向任意二进制与控制帧', () => {
  test('open 元数据并入 stream_open；二进制逐字节透明；sidecar stream_send/control/end 回到 peer', async () => {
    await withTempCcc(async (t) => {
      const key = setupPeer(t)
      const h = await startStreamServer([t.path])
      const ws = new WebSocket(`${h.wsBase}/relay/v1/stream`, { headers: { authorization: `Bearer ${key}` } })
      const msgs = track(ws)
      await new Promise((r) => ws.once('open', r))
      await waitFor(() => msgs.find((m) => m.json?.type === 'ready'))
      ws.send(JSON.stringify({ type: 'open', kind: 'audio', content_type: 'audio/pcm', meta: { rate: 24000 } }))
      const bin = Buffer.from([0, 1, 255, 128, 10, 13, 0])
      ws.send(bin)
      const dataFrame = await waitFor(() => sidecarFrames.find((f) => f.type === 'stream_data') as { id: string; data: string; bytes: number } | undefined)
      const streamId = dataFrame.id
      const openFrame = sidecarFrames.find((f) => f.type === 'stream_open') as unknown as { kind?: string; content_type?: string; meta?: unknown; peer_id: string; id: string }
      expect(openFrame.peer_id).toBe('card-1')
      expect(openFrame.kind).toBe('audio')
      expect(openFrame.content_type).toBe('audio/pcm')
      expect(openFrame.meta).toEqual({ rate: 24000 })
      expect(Buffer.from(dataFrame.data, 'base64').equals(bin)).toBe(true)
      expect(dataFrame.bytes).toBe(bin.length)

      // peer 通用控制帧透传
      ws.send(JSON.stringify({ type: 'barge-in', at: 3 }))
      await waitFor(() => sidecarFrames.find((f) => f.type === 'stream_control'))
      expect(sidecarFrames.find((f) => f.type === 'stream_control')).toMatchObject({ id: streamId, control: { type: 'barge-in', at: 3 } })

      // sidecar → peer 二进制
      const reply = Buffer.from([255, 0, 7, 200])
      h.controller.handleChildFrame(t.path, DIR, {
        ...({ v: 1, type: 'stream_send', id: streamId, data: reply.toString('base64'), bytes: reply.length } as SidecarChildFrame),
      })
      const gotBin = await waitFor(() => msgs.find((m) => m.binary && m.buf.equals(reply)))
      expect(gotBin.binary).toBe(true)
      // sidecar 控制帧（带 type）透传为文本 JSON
      h.controller.handleChildFrame(t.path, DIR, { v: 1, type: 'stream_control', id: streamId, control: { type: 'speaking', level: 2 } })
      await waitFor(() => msgs.find((m) => m.json?.type === 'speaking'))
      // sidecar 结束 ⇒ end 文本 + close 1000
      const closed = closeInfo(ws)
      h.controller.handleChildFrame(t.path, DIR, { v: 1, type: 'stream_end', id: streamId, reason: 'done' })
      const endMsg = await waitFor(() => msgs.find((m) => m.json?.type === 'end'))
      expect(endMsg.json).toMatchObject({ type: 'end', reason: 'done' })
      expect((await closed).code).toBe(1000)
      // 瞬态：无 inbox/outbox 新增
      expect(existsSync(`${t.path}/AGENT_SESSIONS/_relay/trajectories/${DIR}/inbox`)).toBe(false)
      expect(existsSync(`${t.path}/AGENT_SESSIONS/_relay/trajectories/${DIR}/outbox`)).toBe(false)
    })
  })

  test('peer 发送 end ⇒ 1000 且 sidecar 收 stream_end；帧超限 ⇒ 1009', async () => {
    await withTempCcc(async (t) => {
      const key = setupPeer(t)
      const h = await startStreamServer([t.path], { streamMaxFrameBytes: 4 })
      const ws = new WebSocket(`${h.wsBase}/relay/v1/stream`, { headers: { authorization: `Bearer ${key}` } })
      const msgs = track(ws)
      await new Promise((r) => ws.once('open', r))
      await waitFor(() => msgs.find((m) => m.json?.type === 'ready'))
      const closed = closeInfo(ws)
      ws.send(Buffer.alloc(10))
      expect((await closed).code).toBe(1009)
      await waitFor(() => sidecarFrames.find((f) => f.type === 'stream_end'))

      const ws2 = new WebSocket(`${h.wsBase}/relay/v1/stream`, { headers: { authorization: `Bearer ${key}` } })
      const msgs2 = track(ws2)
      await new Promise((r) => ws2.once('open', r))
      await waitFor(() => msgs2.find((m) => m.json?.type === 'ready'))
      const closed2 = closeInfo(ws2)
      ws2.send(JSON.stringify({ type: 'end' }))
      expect((await closed2).code).toBe(1000)
    })
  })

  test('处理器消失/插件 dispose ⇒ 4404 / 1001 关闭在途流；并发超限 429', async () => {
    await withTempCcc(async (t) => {
      const key = setupPeer(t)
      const h = await startStreamServer([t.path], { maxStreamsPerPeer: 1 })
      const ws = new WebSocket(`${h.wsBase}/relay/v1/stream`, { headers: { authorization: `Bearer ${key}` } })
      const msgs = track(ws)
      await new Promise((r) => ws.once('open', r))
      await waitFor(() => msgs.find((m) => m.json?.type === 'ready'))
      // 并发超限
      const second = await rawGet(`${h.base}/relay/v1/stream`, { authorization: `Bearer ${key}`, connection: 'upgrade', upgrade: 'websocket' })
      expect(second.status).toBe(429)
      expect(h.controller.activeStreamCount(t.path, 'card-1')).toBe(1)
      // sidecar 槽位关闭 ⇒ 4404
      const closed = closeInfo(ws)
      h.controller.closeStreamsOfSlot(t.path, DIR, 4404, 'processor_gone')
      const c = await closed
      expect(c.code).toBe(4404)
      await waitFor(() => sidecarFrames.find((f) => f.type === 'stream_end' && (f as { reason?: string }).reason === 'processor_gone'))
      // 重新连一条再验 dispose 1001
      const ws2 = new WebSocket(`${h.wsBase}/relay/v1/stream`, { headers: { authorization: `Bearer ${key}` } })
      const msgs2 = track(ws2)
      await new Promise((r) => ws2.once('open', r))
      await waitFor(() => msgs2.find((m) => m.json?.type === 'ready'))
      const closed2 = closeInfo(ws2)
      h.controller.closeAllStreams(1001, 'plugin_dispose')
      expect((await closed2).code).toBe(1001)
    })
  })

  test('预算外：sidecar 晚到 open（openSent 之后）作为控制帧透传；审计只记元数据', async () => {
    await withTempCcc(async (t) => {
      const key = setupPeer(t)
      const h = await startStreamServer([t.path])
      const ws = new WebSocket(`${h.wsBase}/relay/v1/stream`, { headers: { authorization: `Bearer ${key}` } })
      const msgs = track(ws)
      await new Promise((r) => ws.once('open', r))
      await waitFor(() => msgs.find((m) => m.json?.type === 'ready'))
      // 等 20ms 使 stream_open 自动发出
      await waitFor(() => sidecarFrames.find((f) => f.type === 'stream_open'))
      ws.send(JSON.stringify({ type: 'open', meta: { late: true } }))
      await waitFor(() => sidecarFrames.find((f) => f.type === 'stream_control'))
      ws.send('not json')
      ws.send(JSON.stringify([1, 2]))
      await new Promise((r) => setTimeout(r, 30))
      ws.close()
      await new Promise((r) => setTimeout(r, 30))
      const audit = readFileSync(`${t.path}/AGENT_SESSIONS/_relay/audit/relay-audit.jsonl`, 'utf-8')
      expect(audit).toContain('stream_open')
      expect(audit).toContain('stream_close')
      expect(audit).not.toContain(key)
      // 对端关闭 ⇒ sidecar 收 stream_end(peer_closed)
      expect(sidecarFrames.some((f) => f.type === 'stream_end' && (f as { reason?: string }).reason === 'peer_closed')).toBe(true)
      expect(h.controller.activeStreamCount()).toBe(0)
    })
  })
})
