import { describe, expect, test } from 'vitest'
import { createSidecarChannel, type SidecarIncomingStream } from '../../src/sidecar/runner-core.js'

describe('sidecar channel: onRelay / relaySend', () => {
  test('onRelay 首次注册发 subscribe relay（一次）；分发 relay 帧；注销后不再分发', () => {
    const out: string[] = []
    const rt = createSidecarChannel({ write: (s) => out.push(s) })
    const got: Array<{ id: string }> = []
    const off1 = rt.channel.onRelay((item) => got.push(item))
    const off2 = rt.channel.onRelay((item) => got.push(item))
    const subs = out.map((l) => JSON.parse(l) as { type: string; events?: string[] }).filter((f) => f.type === 'subscribe')
    expect(subs).toEqual([{ v: 1, type: 'subscribe', events: ['relay'] }])
    rt.handleLine(JSON.stringify({ v: 1, type: 'relay', item: { id: 'i1', peer_id: 'p', bytes: 1, sha256: 'a'.repeat(64), path: 'p/i1.bin', root: '/r' } }))
    expect(got).toHaveLength(2)
    off1()
    off2()
    rt.handleLine(JSON.stringify({ v: 1, type: 'relay', item: { id: 'i2', peer_id: 'p', bytes: 1, sha256: 'a'.repeat(64), path: 'p/i2.bin', root: '/r' } }))
    expect(got).toHaveLength(2)
  })

  test('relaySend：写 relay_send 帧并等 ack（结构化 relay 字段）', async () => {
    const out: string[] = []
    const rt = createSidecarChannel({ write: (s) => out.push(s) })
    const p = rt.channel.relaySend({ to: 'card-1', text: 'hello', meta: { r: 1 }, contentType: 'text/plain', kind: 'msg', itemId: 'it-1' })
    const frame = JSON.parse(out[0]!) as Record<string, unknown>
    expect(frame).toMatchObject({ v: 1, type: 'relay_send', to: 'card-1', text: 'hello', meta: { r: 1 }, content_type: 'text/plain', kind: 'msg', item_id: 'it-1' })
    rt.handleLine(JSON.stringify({ v: 1, type: 'ack', id: frame.id, ok: true, how: 'relay', detail: JSON.stringify({ item_id: 'it-1', seq: 1, bytes: 5, sha256: 'b'.repeat(64) }) }))
    const r = await p
    expect(r.ok).toBe(true)
    expect(r.relay).toEqual({ item_id: 'it-1', seq: 1, bytes: 5, sha256: 'b'.repeat(64) })
  })

  test('relaySend：非法参数/超长 text/超时/写失败 ⇒ ok:false 不抛', async () => {
    const rt = createSidecarChannel({ write: () => {}, ackTimeoutMs: 10 })
    expect((await rt.channel.relaySend({ to: '', text: 'x' })).ok).toBe(false)
    expect((await rt.channel.relaySend({ to: 'p' })).ok).toBe(false)
    expect((await rt.channel.relaySend({ to: 'p', file: 'a', text: 'b' })).ok).toBe(false)
    const big = await rt.channel.relaySend({ to: 'p', text: 'x'.repeat(17 * 1024) })
    expect(big.ok).toBe(false)
    expect(big.detail).toContain('file')
    const timeout = await rt.channel.relaySend({ to: 'p', file: 'a.bin' })
    expect(timeout.ok).toBe(false)
    expect(timeout.detail).toContain('timeout')
    const failing = createSidecarChannel({ write: () => { throw new Error('boom') } })
    const w = await failing.channel.relaySend({ to: 'p', file: 'a.bin' })
    expect(w).toMatchObject({ ok: false })
    expect(w.detail).toContain('write failed')
  })
})

describe('sidecar channel: onStream 与 stream 帧', () => {
  test('onStream 发 subscribe stream（一次）；stream_open 分发给 handler；数据/控制/暂停/结束回调', () => {
    const out: string[] = []
    const rt = createSidecarChannel({ write: (s) => out.push(s) })
    const streams: SidecarIncomingStream[] = []
    rt.channel.onStream((s) => streams.push(s))
    rt.channel.onStream((s) => streams.push(s))
    const subs = out.map((l) => JSON.parse(l) as { type: string; events?: string[] }).filter((f) => f.type === 'subscribe')
    expect(subs).toEqual([{ v: 1, type: 'subscribe', events: ['stream'] }])
    rt.handleLine(JSON.stringify({ v: 1, type: 'stream_open', id: 's1', peer_id: 'card-1', kind: 'audio', content_type: 'audio/pcm', meta: { m: 1 }, created_at: 't' }))
    expect(streams).toHaveLength(2)
    const s = streams[0]!
    expect(s).toMatchObject({ id: 's1', peerId: 'card-1', kind: 'audio', contentType: 'audio/pcm', meta: { m: 1 }, createdAt: 't' })
    const gotData: Buffer[] = []
    const gotCtrl: unknown[] = []
    const gotEnd: Array<string | undefined> = []
    let pauses = 0
    let resumes = 0
    s.onData((c) => gotData.push(c))
    s.onControl((c) => gotCtrl.push(c))
    s.onEnd((r) => gotEnd.push(r))
    s.onPause(() => { pauses += 1 })
    s.onResume(() => { resumes += 1 })
    const bin = Buffer.from([0, 255, 1])
    rt.handleLine(JSON.stringify({ v: 1, type: 'stream_data', id: 's1', data: bin.toString('base64'), bytes: 3 }))
    expect(gotData).toHaveLength(1)
    expect(gotData[0]!.equals(bin)).toBe(true)
    rt.handleLine(JSON.stringify({ v: 1, type: 'stream_control', id: 's1', control: { type: 'barge-in' } }))
    expect(gotCtrl).toEqual([{ type: 'barge-in' }])
    rt.handleLine(JSON.stringify({ v: 1, type: 'stream_pause', id: 's1' }))
    rt.handleLine(JSON.stringify({ v: 1, type: 'stream_resume', id: 's1' }))
    expect(pauses).toBe(1)
    expect(resumes).toBe(1)
    rt.handleLine(JSON.stringify({ v: 1, type: 'stream_end', id: 's1', reason: 'done' }))
    expect(gotEnd).toEqual(['done'])
    // 流结束后未知 id 忽略
    expect(() => rt.handleLine(JSON.stringify({ v: 1, type: 'stream_data', id: 's1', data: 'AQ==', bytes: 1 }))).not.toThrow()
    expect(() => rt.handleLine(JSON.stringify({ v: 1, type: 'stream_control', id: 's1', control: 1 }))).not.toThrow()
    expect(() => rt.handleLine(JSON.stringify({ v: 1, type: 'stream_pause', id: 's1' }))).not.toThrow()
    expect(() => rt.handleLine(JSON.stringify({ v: 1, type: 'stream_resume', id: 's1' }))).not.toThrow()
    expect(() => rt.handleLine(JSON.stringify({ v: 1, type: 'stream_end', id: 's1' }))).not.toThrow()
  })

  test('stream.send/sendControl/end 写回对应帧；send 超 16KiB 截断', () => {
    const out: string[] = []
    const rt = createSidecarChannel({ write: (s) => out.push(s) })
    let st: SidecarIncomingStream | null = null
    rt.channel.onStream((s) => { st = s })
    rt.handleLine(JSON.stringify({ v: 1, type: 'stream_open', id: 's1', peer_id: 'p' }))
    out.length = 0
    st!.send(Buffer.from([1, 2, 3]))
    st!.send(new Uint8Array(20_000))
    st!.sendControl({ type: 'end-turn' })
    st!.end('bye')
    const frames = out.map((l) => JSON.parse(l) as Record<string, unknown>)
    expect(frames[0]).toMatchObject({ type: 'stream_send', id: 's1', bytes: 3 })
    expect(Buffer.from(frames[0]!.data as string, 'base64').equals(Buffer.from([1, 2, 3]))).toBe(true)
    expect(frames[1]).toMatchObject({ type: 'stream_send', id: 's1', bytes: 16_384 })
    expect(frames[2]).toEqual({ v: 1, type: 'stream_control', id: 's1', control: { type: 'end-turn' } })
    expect(frames[3]).toEqual({ v: 1, type: 'stream_end', id: 's1', reason: 'bye' })
  })

  test('stream 写帧失败走 onProtocolError 不抛；未知 stream id 忽略', () => {
    const errs: string[] = []
    const rt = createSidecarChannel({ write: () => { throw new Error('dead') }, onProtocolError: (m) => errs.push(m) })
    let st: SidecarIncomingStream | null = null
    rt.channel.onStream((s) => { st = s })
    rt.handleLine(JSON.stringify({ v: 1, type: 'stream_open', id: 's1', peer_id: 'p' }))
    st!.send(Buffer.from('x'))
    st!.sendControl({})
    st!.end()
    expect(errs.length).toBeGreaterThanOrEqual(3)
    expect(() => rt.handleLine(JSON.stringify({ v: 1, type: 'stream_data', id: 'unknown', data: 'AQ==', bytes: 1 }))).not.toThrow()
    // 未知 stream_open 字段缺 peer_id ⇒ error 回调
    const rt2 = createSidecarChannel({ write: () => {}, onProtocolError: (m) => errs.push(m) })
    rt2.handleLine(JSON.stringify({ v: 1, type: 'stream_open', id: 'x' }))
    expect(errs.some((e) => e.includes('sidecar-bad-stream-open'))).toBe(true)
  })
})
