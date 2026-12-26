import { EventEmitter } from 'node:events'
import { describe, expect, test } from 'vitest'
import { createSidecarChannel } from '../../src/sidecar/runner-core.js'
import { parseChildSidecarLine } from '../../src/sidecar/protocol.js'

describe('sidecar stream 帧整行预算与编解码', () => {
  test('16KiB 原始字节的 base64 stream_send 整行 < 64KiB', () => {
    const out: string[] = []
    const rt = createSidecarChannel({ write: (s) => out.push(s) })
    let send: ((chunk: Buffer) => void) | null = null
    rt.channel.onStream((s) => { send = s.send })
    rt.handleLine(JSON.stringify({ v: 1, type: 'stream_open', id: 's1', peer_id: 'p' }))
    out.length = 0
    send!(Buffer.alloc(16 * 1024, 0xff))
    expect(out).toHaveLength(1)
    expect(Buffer.byteLength(out[0]!, 'utf-8')).toBeLessThan(64 * 1024)
    const parsed = parseChildSidecarLine(out[0]!.trim())
    expect(parsed.kind).toBe('stream_send')
    if (parsed.kind === 'stream_send') {
      expect(parsed.frame.bytes).toBe(16 * 1024)
      expect(Buffer.from(parsed.frame.data, 'base64').length).toBe(16 * 1024)
    }
  })

  test('stream 帧进 onStream 不干扰 onMessage/onDelta；坏 stream 帧走协议错误回调', () => {
    const out: string[] = []
    const errs: string[] = []
    const rt = createSidecarChannel({ write: (s) => out.push(s), onProtocolError: (m) => errs.push(m) })
    const msgs: unknown[] = []
    const deltas: unknown[] = []
    rt.channel.onMessage((m) => msgs.push(m))
    rt.channel.onDelta((d) => deltas.push(d))
    rt.channel.onStream(() => {})
    rt.handleLine(JSON.stringify({ v: 1, type: 'message', id: 'm1', text: 'hi', ts: 't' }))
    rt.handleLine(JSON.stringify({ v: 1, type: 'delta', id: 'a1', delta: 'x', done: false }))
    rt.handleLine(JSON.stringify({ v: 1, type: 'stream_open', id: 's1' }))
    expect(msgs).toHaveLength(1)
    expect(deltas).toHaveLength(1)
    expect(errs.some((e) => e.includes('sidecar-bad-stream-open'))).toBe(true)
  })

  test('Emitter 假进程示例：relay + stream 订阅/帧互不串台', () => {
    const ee = new EventEmitter()
    void ee
    const out: string[] = []
    const rt = createSidecarChannel({ write: (s) => out.push(s) })
    const relayItems: string[] = []
    rt.channel.onRelay((item) => relayItems.push(item.id))
    const subs = out.map((l) => JSON.parse(l) as { type: string; events?: string[] }).filter((f) => f.type === 'subscribe')
    expect(subs.some((s) => s.events?.includes('relay'))).toBe(true)
    rt.handleLine(JSON.stringify({ v: 1, type: 'relay', item: { id: 'r1', peer_id: 'p', bytes: 0, sha256: 'a'.repeat(64), path: 'p/r1.bin', root: '/r' } }))
    rt.handleLine(JSON.stringify({ v: 1, type: 'message', id: 'm1', text: 'hi', ts: 't' }))
    expect(relayItems).toEqual(['r1'])
  })
})
