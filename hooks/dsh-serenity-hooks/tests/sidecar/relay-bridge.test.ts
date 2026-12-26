import { EventEmitter } from 'node:events'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { withTempCcc } from '../helpers/temp-dir.js'
import { addPeer } from '../../src/relay/peers.js'
import { placeInboundItem, submitInlineItem } from '../../src/relay/store.js'
import { isStreamProcessorAvailable } from '../../src/relay/stream-handoff.js'
import { setActiveRelayStreamController, type RelayStreamController } from '../../src/relay/stream.js'
import {
  __resetSidecarsForTest,
  __setSidecarManagerDepsForTest,
  reconcileSidecars,
  type SidecarChildLike,
  type SidecarInjectDeliver,
  type SidecarSpawner,
} from '../../src/sidecar/manager.js'
import type { SidecarChildFrame } from '../../src/sidecar/protocol.js'

const DIR = '2026-01-01--S1--x'

interface FakeChild {
  child: SidecarChildLike
  writes: string[]
  emitLine: (line: string) => void
  emitExit: (code: number | null, signal?: string | null) => void
}

let children: FakeChild[] = []

function makeFakeChild(pid: number): FakeChild {
  const ee = new EventEmitter()
  const stdout = new EventEmitter()
  const writes: string[] = []
  const child = {
    pid,
    stdin: { write: (s: string) => { writes.push(s); return true } },
    stdout,
    stderr: new EventEmitter(),
    on: (ev: string, listener: (...args: unknown[]) => void) => ee.on(ev, listener),
    kill: () => true,
  } as unknown as SidecarChildLike
  return {
    child,
    writes,
    emitLine: (line: string) => { stdout.emit('data', `${line}\n`) },
    emitExit: (code: number | null, signal: string | null = null) => { ee.emit('exit', code, signal) },
  }
}

const spawner: SidecarSpawner = async () => {
  const c = makeFakeChild(5000 + children.length)
  children.push(c)
  return { child: c.child }
}

const deliver: SidecarInjectDeliver = async () => ({ ok: true, detail: 'ok', how: 'steer' })

function parsedWrites(c: FakeChild): Array<Record<string, unknown>> {
  return c.writes.flatMap((w) => w.split('\n').filter((l) => l.trim() !== '').map((l) => JSON.parse(l) as Record<string, unknown>))
}

async function waitMicro(ms = 30): Promise<void> {
  await new Promise((r) => setTimeout(r, ms))
}

beforeEach(() => {
  __resetSidecarsForTest()
  children = []
  __setSidecarManagerDepsForTest({
    spawner,
    runnerPath: () => '/fake/sidecar-runner.js',
    selfHost: () => 'host-a',
  })
})

afterEach(() => {
  __resetSidecarsForTest()
  setActiveRelayStreamController(null)
})

function setup(t: { write: (rel: string, c: string) => string }, opts: { bind?: string; sidecar?: boolean } = {}): void {
  t.write(`AGENT_SESSIONS/${DIR}/SESSION.md`, '# x\n')
  t.write(`AGENT_SESSIONS/${DIR}/trajectory.json`, JSON.stringify({ relay: { peers: ['card-1'] } }))
  t.write(`AGENT_SESSIONS/${DIR}/cro-host-binding`, `${opts.bind ?? 'host-a'}\n`)
  if (opts.sidecar !== false) t.write(`AGENT_SESSIONS/${DIR}/sidecar.ts`, 'export default () => {}\n')
  addPeer(t.path, { peerId: 'card-1' })
}

describe('sidecar relay 桥：订阅快照与入站交接门', () => {
  test('订阅 relay ⇒ 置真并写 inbox 全量快照（含 path/root 不含载荷）；新入站随到随发 relay 帧', async () => {
    await withTempCcc(async (t) => {
      setup(t)
      submitInlineItem(t.path, 'card-1', { itemId: 'pre-1', bytes: Buffer.from('pre') })
      await reconcileSidecars(t.path, deliver, [])
      const c = children[0]!
      c.emitLine(JSON.stringify({ v: 1, type: 'subscribe', events: ['relay'] }))
      const snapshot = parsedWrites(c).filter((f) => f.type === 'relay')
      expect(snapshot).toHaveLength(1)
      const item = snapshot[0]!.item as Record<string, unknown>
      expect(item).toMatchObject({ id: 'pre-1', peer_id: 'card-1', root: t.path })
      expect(String(item.path)).toContain(`AGENT_SESSIONS/_relay/trajectories/${DIR}/inbox/card-1/pre-1.bin`)
      expect(JSON.stringify(item)).not.toContain('"payload"')
      // 新入站（绑定 peer 落 inbox）⇒ 交接帧
      placeInboundItem(t.path, 'card-1', { itemId: 'live-1', bytes: Buffer.from('live') })
      const relayFrames = parsedWrites(c).filter((f) => f.type === 'relay')
      expect(relayFrames).toHaveLength(2)
      expect((relayFrames[1]!.item as Record<string, unknown>).id).toBe('live-1')
    })
  })

  test('未订阅 relay / 无 sidecar.ts ⇒ 不写任何 relay 帧、不报错，数据留在 inbox', async () => {
    await withTempCcc(async (t) => {
      setup(t)
      await reconcileSidecars(t.path, deliver, [])
      const c = children[0]!
      const r = placeInboundItem(t.path, 'card-1', { itemId: 'i1', bytes: Buffer.from('x') })
      expect(r.target).toBe('inbox')
      expect(parsedWrites(c).filter((f) => f.type === 'relay')).toHaveLength(0)
      expect(existsSync(`${t.path}/AGENT_SESSIONS/_relay/trajectories/${DIR}/inbox/card-1/i1.bin`)).toBe(true)
      // 无 sidecar.ts 的轨迹
      const DIR2 = '2026-01-01--S2--y'
      t.write(`AGENT_SESSIONS/${DIR2}/SESSION.md`, '# y\n')
      t.write(`AGENT_SESSIONS/${DIR2}/trajectory.json`, JSON.stringify({ relay: { peers: ['card-2'] } }))
      addPeer(t.path, { peerId: 'card-2' })
      const r2 = placeInboundItem(t.path, 'card-2', { itemId: 'i2', bytes: Buffer.from('y') })
      expect(r2.target).toBe('inbox')
      expect(parsedWrites(c).filter((f) => f.type === 'relay')).toHaveLength(0)
    })
  })
})

describe('sidecar relay 桥：relay_send 出站校验与 ack', () => {
  test('合法 relay_send（text / file）⇒ outbox 入库 + ack ok（detail JSON）；重复 item_id 幂等', async () => {
    await withTempCcc(async (t) => {
      setup(t)
      t.write('AGENT_SESSIONS/_relay/payload.bin', '')
      t.write('AGENT_SESSIONS/_relay/payload.bin', 'binary')
      await reconcileSidecars(t.path, deliver, [])
      const c = children[0]!
      c.emitLine(JSON.stringify({ v: 1, type: 'relay_send', id: 'rs-1', to: 'card-1', text: 'hello', item_id: 'out-text', meta: { m: 1 } }))
      await waitMicro()
      const ack1 = parsedWrites(c).find((f) => f.type === 'ack' && f.id === 'rs-1')
      expect(ack1).toMatchObject({ ok: true, how: 'relay' })
      const detail = JSON.parse(String(ack1!.detail)) as Record<string, unknown>
      expect(detail).toMatchObject({ item_id: 'out-text', seq: 1, bytes: 5 })
      c.emitLine(JSON.stringify({ v: 1, type: 'relay_send', id: 'rs-2', to: 'card-1', file: 'AGENT_SESSIONS/_relay/payload.bin' }))
      await waitMicro()
      const ack2 = parsedWrites(c).find((f) => f.type === 'ack' && f.id === 'rs-2')
      expect(ack2).toMatchObject({ ok: true, how: 'relay' })
      expect(JSON.parse(String(ack2!.detail))).toMatchObject({ seq: 2, bytes: 6 })
      const outDir = `${t.path}/AGENT_SESSIONS/_relay/trajectories/${DIR}/outbox/card-1`
      const files = readdirSync(outDir).filter((n) => n.endsWith('.bin')).sort()
      expect(files).toHaveLength(2)
      expect(files[0]).toBe('1-out-text.bin')
      expect(files[1]).toMatch(/^2-out-/)
      expect(readFileSync(`${outDir}/${files[0]}`).toString()).toBe('hello')
      // 幂等
      c.emitLine(JSON.stringify({ v: 1, type: 'relay_send', id: 'rs-3', to: 'card-1', text: 'again', item_id: 'out-text' }))
      await waitMicro()
      const ack3 = parsedWrites(c).find((f) => f.type === 'ack' && f.id === 'rs-3')
      expect(ack3).toMatchObject({ ok: true })
      expect(readdirSync(outDir).filter((n) => n.endsWith('.bin'))).toHaveLength(2)
    })
  })

  test('非法 relay_send：未知 peer / 停用 peer / 未绑定轨迹 / file 越界 / 不存在 ⇒ ack ok:false 且 outbox 不变', async () => {
    await withTempCcc(async (t) => {
      setup(t)
      addPeer(t.path, { peerId: 'card-2' })
      addPeer(t.path, { peerId: 'card-3' })
      const { revokePeer } = await import('../../src/relay/peers.js')
      revokePeer(t.path, 'card-3')
      await reconcileSidecars(t.path, deliver, [])
      const c = children[0]!
      const lines = [
        { id: 'e1', to: 'nope', text: 'x' },
        { id: 'e2', to: 'card-3', text: 'x' },
        { id: 'e3', to: 'card-2', text: 'x' },
        { id: 'e4', to: 'card-1', file: '../../etc/passwd' },
        { id: 'e5', to: 'card-1', file: 'AGENT_SESSIONS/_relay/none.bin' },
      ]
      for (const l of lines) c.emitLine(JSON.stringify({ v: 1, type: 'relay_send', ...l }))
      await waitMicro()
      const acks = parsedWrites(c).filter((f) => f.type === 'ack')
      for (const l of lines) {
        const ack = acks.find((a) => a.id === l.id)!
        expect(ack.ok, l.id).toBe(false)
      }
      expect(String(acks.find((a) => a.id === 'e1')!.detail)).toContain('PEER_NOT_FOUND')
      expect(String(acks.find((a) => a.id === 'e4')!.detail)).toContain('BAD_REQUEST')
      expect(String(acks.find((a) => a.id === 'e5')!.detail)).toContain('NOT_FOUND')
      expect(existsSync(`${t.path}/AGENT_SESSIONS/_relay/trajectories/${DIR}/outbox/card-1`)).toBe(false)
    })
  })

  test('sidecar 重启后 relaySubscribed 复位；重新订阅再发快照', async () => {
    await withTempCcc(async (t) => {
      setup(t)
      submitInlineItem(t.path, 'card-1', { itemId: 'k1', bytes: Buffer.from('k') })
      await reconcileSidecars(t.path, deliver, [])
      const c1 = children[0]!
      c1.emitLine(JSON.stringify({ v: 1, type: 'subscribe', events: ['relay'] }))
      expect(parsedWrites(c1).filter((f) => f.type === 'relay')).toHaveLength(1)
      c1.emitExit(1, null)
      // 触发重启（等退避或主动修改文件）
      t.write(`AGENT_SESSIONS/${DIR}/sidecar.ts`, 'export default () => { /* v2 */ }\n')
      await reconcileSidecars(t.path, deliver, [])
      expect(children.length).toBeGreaterThanOrEqual(2)
      const c2 = children[children.length - 1]!
      // 新进程未订阅 ⇒ 无 relay 帧
      expect(parsedWrites(c2).filter((f) => f.type === 'relay')).toHaveLength(0)
      c2.emitLine(JSON.stringify({ v: 1, type: 'subscribe', events: ['relay'] }))
      expect(parsedWrites(c2).filter((f) => f.type === 'relay')).toHaveLength(1)
    })
  })
})

describe('sidecar relay 桥：stream 处理器门与槽位关闭', () => {
  test('订阅 stream 后处理器可用；未订阅不可用；framed 路由到控制器；子进程退出 ⇒ closeStreamsOfSlot(4404)', async () => {
    await withTempCcc(async (t) => {
      setup(t)
      const events: Array<{ kind: string; dir: string; frame?: SidecarChildFrame }> = []
      const stub: RelayStreamController = {
        handleUpgrade: () => {},
        activeStreamCount: () => 0,
        closeStreamsForPeer: () => {},
        closeStreamsOfSlot: (root, dir, code, reason) => events.push({ kind: `close:${code}:${reason}`, dir }),
        closeAllStreams: () => {},
        handleChildFrame: (root, dir, frame) => events.push({ kind: 'frame', dir, frame }),
      }
      setActiveRelayStreamController(stub)
      await reconcileSidecars(t.path, deliver, [])
      const c = children[0]!
      expect(isStreamProcessorAvailable(t.path, DIR)).toBe(false)
      c.emitLine(JSON.stringify({ v: 1, type: 'subscribe', events: ['stream'] }))
      expect(isStreamProcessorAvailable(t.path, DIR)).toBe(true)
      c.emitLine(JSON.stringify({ v: 1, type: 'stream_send', id: 's1', data: 'AQI=', bytes: 2 }))
      c.emitLine(JSON.stringify({ v: 1, type: 'stream_control', id: 's1', control: { type: 'x' } }))
      c.emitLine(JSON.stringify({ v: 1, type: 'stream_end', id: 's1' }))
      const routed = events.filter((e) => e.kind === 'frame')
      expect(routed.map((e) => e.frame!.type)).toEqual(['stream_send', 'stream_control', 'stream_end'])
      c.emitExit(1, null)
      expect(isStreamProcessorAvailable(t.path, DIR)).toBe(false)
      expect(events.some((e) => e.kind === 'close:4404:processor_gone' && e.dir === DIR)).toBe(true)
    })
  })

  test('无 sidecar 时 isStreamProcessorAvailable 恒 false；dispose 清空', async () => {
    await withTempCcc(async (t) => {
      setup(t, { sidecar: false })
      expect(isStreamProcessorAvailable(t.path, DIR)).toBe(false)
      await reconcileSidecars(t.path, deliver, [])
      expect(children).toHaveLength(0)
      expect(isStreamProcessorAvailable(t.path, DIR)).toBe(false)
    })
  })
})
