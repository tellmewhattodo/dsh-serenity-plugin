import { describe, expect, test } from 'vitest'
import {
  SIDECAR_MAX_LINE_BYTES,
  SIDECAR_VERSION,
  parseAccSidecarLine,
  parseChildSidecarLine,
  serializeSidecarFrame,
} from '../src/sidecar/protocol.js'

describe('Sidecar 协议 · child → ACC（stdout 行）', () => {
  test('inject 帧：必需字段齐全 ⇒ 通过，未给 delivery 不补默认', () => {
    const r = parseChildSidecarLine(JSON.stringify({ v: 1, type: 'inject', id: 'a', text: 'hello' }))
    expect(r).toEqual({ kind: 'inject', frame: { v: SIDECAR_VERSION, type: 'inject', id: 'a', text: 'hello' } })
  })

  test('inject 帧：reason/delivery 保留（两档合法值）', () => {
    const r1 = parseChildSidecarLine(
      JSON.stringify({ v: 1, type: 'inject', id: 'a', text: 't', reason: ' r ', delivery: 'wake-now' }),
    )
    expect(r1.kind).toBe('inject')
    if (r1.kind === 'inject') {
      expect(r1.frame.reason).toBe('r')
      expect(r1.frame.delivery).toBe('wake-now')
    }
    const r2 = parseChildSidecarLine(JSON.stringify({ v: 1, type: 'inject', id: 'b', text: 't', delivery: 'next-turn' }))
    expect(r2.kind).toBe('inject')
    if (r2.kind === 'inject') expect(r2.frame.delivery).toBe('next-turn')
  })

  test('note 帧', () => {
    const r = parseChildSidecarLine(JSON.stringify({ v: 1, type: 'note', text: 'hi' }))
    expect(r).toEqual({ kind: 'note', frame: { v: SIDECAR_VERSION, type: 'note', text: 'hi' } })
  })

  test('未知 type / 未知版本 / 空行 ⇒ ignore（向前兼容）', () => {
    expect(parseChildSidecarLine(JSON.stringify({ v: 1, type: 'future' })).kind).toBe('ignore')
    expect(parseChildSidecarLine(JSON.stringify({ v: 2, type: 'inject', id: 'a', text: 't' })).kind).toBe('ignore')
    expect(parseChildSidecarLine('   ').kind).toBe('ignore')
  })

  test('坏 JSON / 非对象 ⇒ error（带稳定 code）', () => {
    expect(parseChildSidecarLine('{not json')).toMatchObject({ kind: 'error', code: 'sidecar-bad-json' })
    expect(parseChildSidecarLine('[1,2]')).toMatchObject({ kind: 'error', code: 'sidecar-not-object' })
    expect(parseChildSidecarLine('null')).toMatchObject({ kind: 'error', code: 'sidecar-not-object' })
  })

  test('inject 缺 id 或 text ⇒ error；有 id 时回显 id', () => {
    expect(parseChildSidecarLine(JSON.stringify({ v: 1, type: 'inject', id: 'a', text: '   ' }))).toMatchObject({
      kind: 'error',
      code: 'sidecar-bad-inject',
      id: 'a',
    })
    expect(parseChildSidecarLine(JSON.stringify({ v: 1, type: 'inject', id: '', text: 't' }))).toMatchObject({
      kind: 'error',
      code: 'sidecar-bad-inject',
    })
    expect(parseChildSidecarLine(JSON.stringify({ v: 1, type: 'inject', id: 'a', text: 't', delivery: 'bogus' }))).toMatchObject({
      kind: 'error',
      code: 'sidecar-bad-inject',
      id: 'a',
    })
  })

  test('note 缺 text ⇒ error', () => {
    expect(parseChildSidecarLine(JSON.stringify({ v: 1, type: 'note', text: '' }))).toMatchObject({
      kind: 'error',
      code: 'sidecar-bad-note',
    })
  })

  test('subscribe 帧：events 去空白去重；空/非数组 ⇒ error', () => {
    const r = parseChildSidecarLine(JSON.stringify({ v: 1, type: 'subscribe', events: [' delta ', 'delta'] }))
    expect(r).toEqual({ kind: 'subscribe', frame: { v: SIDECAR_VERSION, type: 'subscribe', events: ['delta'] } })
    expect(parseChildSidecarLine(JSON.stringify({ v: 1, type: 'subscribe' }))).toMatchObject({
      kind: 'error',
      code: 'sidecar-bad-subscribe',
    })
    expect(parseChildSidecarLine(JSON.stringify({ v: 1, type: 'subscribe', events: [] }))).toMatchObject({
      kind: 'error',
      code: 'sidecar-bad-subscribe',
    })
  })

  test('超长行 ⇒ sidecar-frame-too-large（在解析前拦截）', () => {
    const line = 'x'.repeat(SIDECAR_MAX_LINE_BYTES + 1)
    expect(parseChildSidecarLine(line)).toMatchObject({ kind: 'error', code: 'sidecar-frame-too-large' })
  })
})

describe('Sidecar 协议 · ACC → child（stdin 行）', () => {
  test('hello / message / ack 解析', () => {
    expect(parseAccSidecarLine(JSON.stringify({ v: 1, type: 'hello', dirName: 'd', cccRoot: '/r', accVersion: '1.0.0' }))).toMatchObject({
      kind: 'hello',
      frame: { type: 'hello', dirName: 'd', cccRoot: '/r', accVersion: '1.0.0' },
    })
    expect(parseAccSidecarLine(JSON.stringify({ v: 1, type: 'message', id: 'm', text: 'hi', ts: 't' }))).toMatchObject({
      kind: 'message',
      frame: { id: 'm', text: 'hi', ts: 't' },
    })
    expect(parseAccSidecarLine(JSON.stringify({ v: 1, type: 'ack', id: 'i', ok: true, how: 'steer', detail: 'x' }))).toMatchObject({
      kind: 'ack',
      frame: { id: 'i', ok: true, how: 'steer', detail: 'x' },
    })
  })

  test('未知 type / 版本不匹配 ⇒ ignore', () => {
    expect(parseAccSidecarLine(JSON.stringify({ v: 1, type: 'whatever' })).kind).toBe('ignore')
    expect(parseAccSidecarLine(JSON.stringify({ v: 9, type: 'message', id: 'a', text: 't' })).kind).toBe('ignore')
  })

  test('已知 type 字段残缺 ⇒ error', () => {
    expect(parseAccSidecarLine(JSON.stringify({ v: 1, type: 'hello' }))).toMatchObject({ kind: 'error', code: 'sidecar-bad-hello' })
    expect(parseAccSidecarLine(JSON.stringify({ v: 1, type: 'message', id: 'a' }))).toMatchObject({ kind: 'error', code: 'sidecar-bad-message' })
    expect(parseAccSidecarLine(JSON.stringify({ v: 1, type: 'ack', id: 'a' }))).toMatchObject({ kind: 'error', code: 'sidecar-bad-ack' })
  })

  test('delta 帧：中间增量 / 收尾（done 带 finish）；done 缺 finish 或缺字段 ⇒ error', () => {
    expect(parseAccSidecarLine(JSON.stringify({ v: 1, type: 'delta', id: 'a1', delta: '你', done: false }))).toEqual({
      kind: 'delta',
      frame: { v: SIDECAR_VERSION, type: 'delta', id: 'a1', delta: '你', done: false },
    })
    expect(parseAccSidecarLine(JSON.stringify({ v: 1, type: 'delta', id: 'a1', delta: '', done: true, finish: 'stop' }))).toEqual({
      kind: 'delta',
      frame: { v: SIDECAR_VERSION, type: 'delta', id: 'a1', delta: '', done: true, finish: 'stop' },
    })
    expect(parseAccSidecarLine(JSON.stringify({ v: 1, type: 'delta', id: 'a1', delta: '', done: true }))).toMatchObject({
      kind: 'error',
      code: 'sidecar-bad-delta',
    })
    expect(parseAccSidecarLine(JSON.stringify({ v: 1, type: 'delta', id: 'a1', done: false }))).toMatchObject({
      kind: 'error',
      code: 'sidecar-bad-delta',
    })
  })

  test('serializeSidecarFrame ⇒ 一行 NDJSON（含换行）', () => {
    const s = serializeSidecarFrame({ v: SIDECAR_VERSION, type: 'note', text: 'n' })
    expect(s.endsWith('\n')).toBe(true)
    expect(s.trim().split('\n')).toHaveLength(1)
    expect(JSON.parse(s)).toEqual({ v: 1, type: 'note', text: 'n' })
  })
})
