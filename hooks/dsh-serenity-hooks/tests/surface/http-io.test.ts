import { describe, expect, it } from 'vitest'
import type { ServerResponse } from 'node:http'
import { sendJson } from '../../src/surface/http-io.js'

function fakeRes(): { res: ServerResponse; state: { code: number; headers: Record<string, string>; body: string } } {
  const state = { code: 0, headers: {} as Record<string, string>, body: '' }
  const res = {
    set statusCode(v: number) { state.code = v },
    get statusCode() { return state.code },
    setHeader(k: string, v: string) { state.headers[k.toLowerCase()] = v },
    end(b?: string) { state.body = String(b ?? '') },
  } as unknown as ServerResponse
  return { res, state }
}

describe('surface/http-io：/serenity/* 共用的 JSON 写出', () => {
  it('写状态码 + JSON content-type + no-store + 序列化体', () => {
    const { res, state } = fakeRes()
    sendJson(res, 201, { ok: true, n: 1 })
    expect(state.code).toBe(201)
    expect(state.headers['content-type']).toContain('application/json')
    expect(state.headers['cache-control']).toBe('no-store')
    expect(state.body).toBe('{"ok":true,"n":1}')
  })
})
