import { describe, expect, test } from 'vitest'
import { parseAccSidecarLine, parseChildSidecarLine, SIDECAR_MAX_LINE_BYTES } from '../../src/sidecar/protocol.js'

describe('sidecar relay/stream 帧解析（ACC→child）', () => {
  test('relay 帧：字段齐全通过；缺必需字段 error；未知帧忽略', () => {
    const ok = parseAccSidecarLine(JSON.stringify({
      v: 1,
      type: 'relay',
      item: { id: 'i1', peer_id: 'p', bytes: 3, sha256: 'a'.repeat(64), path: 'AGENT_SESSIONS/x/inbox/p/i1.bin', root: '/r', meta: { k: 1 }, created_at: 't' },
    }))
    expect(ok.kind).toBe('relay')
    if (ok.kind === 'relay') {
      expect(ok.frame.item).toMatchObject({ id: 'i1', peer_id: 'p', bytes: 3, path: 'AGENT_SESSIONS/x/inbox/p/i1.bin', root: '/r', meta: { k: 1 } })
    }
    expect(parseAccSidecarLine(JSON.stringify({ v: 1, type: 'relay', item: { id: 'i1' } })).kind).toBe('error')
    expect(parseAccSidecarLine(JSON.stringify({ v: 1, type: 'relay' })).kind).toBe('error')
    expect(parseAccSidecarLine(JSON.stringify({ v: 1, type: 'something-new' })).kind).toBe('ignore')
  })

  test('stream_open / stream_data / stream_control / stream_end / pause / resume 解析与坏帧', () => {
    const open = parseAccSidecarLine(JSON.stringify({ v: 1, type: 'stream_open', id: 's1', peer_id: 'p', kind: 'audio', content_type: 'audio/pcm', meta: { m: 1 }, created_at: 't' }))
    expect(open.kind).toBe('stream_open')
    if (open.kind === 'stream_open') expect(open.frame).toMatchObject({ id: 's1', peer_id: 'p', kind: 'audio', content_type: 'audio/pcm' })
    expect(parseAccSidecarLine(JSON.stringify({ v: 1, type: 'stream_open', id: 's1' })).kind).toBe('error')

    const data = parseAccSidecarLine(JSON.stringify({ v: 1, type: 'stream_data', id: 's1', data: Buffer.from([1, 2]).toString('base64'), bytes: 2 }))
    expect(data.kind).toBe('stream_data')
    expect(parseAccSidecarLine(JSON.stringify({ v: 1, type: 'stream_data', id: 's1' })).kind).toBe('error')

    const ctrl = parseAccSidecarLine(JSON.stringify({ v: 1, type: 'stream_control', id: 's1', control: { type: 'x' } }))
    expect(ctrl.kind).toBe('stream_control')
    expect(parseAccSidecarLine(JSON.stringify({ v: 1, type: 'stream_control', id: 's1' })).kind).toBe('error')

    const end = parseAccSidecarLine(JSON.stringify({ v: 1, type: 'stream_end', id: 's1', reason: 'done' }))
    expect(end.kind).toBe('stream_end')
    if (end.kind === 'stream_end') expect(end.frame.reason).toBe('done')
    expect(parseAccSidecarLine(JSON.stringify({ v: 1, type: 'stream_end' })).kind).toBe('error')

    expect(parseAccSidecarLine(JSON.stringify({ v: 1, type: 'stream_pause', id: 's1' })).kind).toBe('stream_pause')
    expect(parseAccSidecarLine(JSON.stringify({ v: 1, type: 'stream_resume', id: 's1' })).kind).toBe('stream_resume')
    expect(parseAccSidecarLine(JSON.stringify({ v: 1, type: 'stream_pause' })).kind).toBe('error')
  })
})

describe('sidecar relay/stream 帧解析（child→ACC）', () => {
  test('relay_send：file/text 二选一；id/to 必填；非法 ⇒ error', () => {
    const withFile = parseChildSidecarLine(JSON.stringify({ v: 1, type: 'relay_send', id: 'rs1', to: 'card-1', file: 'a/b.bin', meta: { x: 1 }, content_type: 'application/octet-stream', kind: 'k', item_id: 'it-1' }))
    expect(withFile.kind).toBe('relay_send')
    if (withFile.kind === 'relay_send') expect(withFile.frame).toMatchObject({ id: 'rs1', to: 'card-1', file: 'a/b.bin', item_id: 'it-1', kind: 'k' })
    const withText = parseChildSidecarLine(JSON.stringify({ v: 1, type: 'relay_send', id: 'rs2', to: 'card-1', text: 'hi' }))
    expect(withText.kind).toBe('relay_send')
    expect(parseChildSidecarLine(JSON.stringify({ v: 1, type: 'relay_send', id: 'rs3', to: 'card-1' })).kind).toBe('error')
    expect(parseChildSidecarLine(JSON.stringify({ v: 1, type: 'relay_send', id: 'rs3', to: 'card-1', file: 'a', text: 'b' })).kind).toBe('error')
    expect(parseChildSidecarLine(JSON.stringify({ v: 1, type: 'relay_send', id: '', to: 'card-1', text: 'x' })).kind).toBe('error')
    expect(parseChildSidecarLine(JSON.stringify({ v: 1, type: 'relay_send', id: 'rs4', text: 'x' })).kind).toBe('error')
  })

  test('stream_send / stream_control / stream_end 解析与坏帧', () => {
    const send = parseChildSidecarLine(JSON.stringify({ v: 1, type: 'stream_send', id: 's1', data: 'AQI=', bytes: 2 }))
    expect(send.kind).toBe('stream_send')
    expect(parseChildSidecarLine(JSON.stringify({ v: 1, type: 'stream_send', id: 's1', data: 'AQI=' })).kind).toBe('error')
    expect(parseChildSidecarLine(JSON.stringify({ v: 1, type: 'stream_send', id: '', data: 'AQI=', bytes: 2 })).kind).toBe('error')
    expect(parseChildSidecarLine(JSON.stringify({ v: 1, type: 'stream_control', id: 's1', control: { a: 1 } })).kind).toBe('stream_control')
    expect(parseChildSidecarLine(JSON.stringify({ v: 1, type: 'stream_control', id: 's1' })).kind).toBe('error')
    expect(parseChildSidecarLine(JSON.stringify({ v: 1, type: 'stream_end', id: 's1', reason: 'r' })).kind).toBe('stream_end')
    expect(parseChildSidecarLine(JSON.stringify({ v: 1, type: 'stream_end' })).kind).toBe('error')
  })

  test('subscribe 接受 relay / stream 事件；超长行拒绝', () => {
    const sub = parseChildSidecarLine(JSON.stringify({ v: 1, type: 'subscribe', events: ['relay', 'stream', 'relay'] }))
    expect(sub.kind).toBe('subscribe')
    if (sub.kind === 'subscribe') expect(sub.frame.events).toEqual(['relay', 'stream'])
    expect(parseChildSidecarLine(JSON.stringify({ v: 1, type: 'subscribe', events: [] })).kind).toBe('error')
    const huge = JSON.stringify({ v: 1, type: 'inject', id: 'a', text: 'x'.repeat(SIDECAR_MAX_LINE_BYTES) })
    expect(parseChildSidecarLine(huge).kind).toBe('error')
  })
})
