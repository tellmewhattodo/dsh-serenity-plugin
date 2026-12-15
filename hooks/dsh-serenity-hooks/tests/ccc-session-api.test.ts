import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchSessionInCcc } from '../src/client/ccc-session-api.js'

describe('ccc-session-api: fetchSessionInCcc', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    fetchMock.mockReset()
  })

  it('root 非空 ⇒ true（查的是 /serenity/status，与状态面板同源）', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ root: '/tmp/example-ccc' }) })
    expect(await fetchSessionInCcc('sess-1')).toBe(true)
    const [url, init] = fetchMock.mock.calls[0] as [string, { headers: Record<string, string> }]
    expect(url).toBe('/serenity/status?sessionId=sess-1')
    expect(init.headers.accept).toBe('application/json')
  })

  it('root null ⇒ false', async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ root: null }) })
    expect(await fetchSessionInCcc('sess-1')).toBe(false)
  })

  it('非 2xx / 网络失败 / root 缺失 ⇒ false（失败方向：交还 DSH，不误伤非 CCC）', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) })
    expect(await fetchSessionInCcc('s')).toBe(false)
    fetchMock.mockRejectedValueOnce(new Error('network'))
    expect(await fetchSessionInCcc('s')).toBe(false)
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({}) })
    expect(await fetchSessionInCcc('s')).toBe(false)
  })
})
