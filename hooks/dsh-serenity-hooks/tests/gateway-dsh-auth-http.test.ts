/**
 * gateway-dsh-auth-http.test.ts — 签名入口 URL 的**那一次真实 HTTP GET**。
 *
 * 为什么单独测它：`dsh-auth.ts` 是纯函数（用注入的 fetcher 就能测完），
 * 而「怎么发这个请求」是唯一与 node 运行时耦合的一段 —— 它出错的方式（超时、连接拒绝、
 * 响应体没被消费）在纯函数面**一个都看不见**。
 *
 * 判据落在真 socket 上：真起一个 listener，真发请求，看拿到什么。
 */
import { describe, it, expect } from 'vitest'
import { createServer } from 'node:http'
import { createSetCookieFetcher } from '../src/gateway/dsh-auth-http.js'

/** 起一个可控的上游：`onRequest` 决定怎么回 */
async function listen(
  onRequest: (url: URL, res: import('node:http').ServerResponse) => void,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    onRequest(new URL(req.url ?? '/', 'http://127.0.0.1'), res)
  })
  const port = await new Promise<number>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      resolve(typeof addr === 'object' && addr !== null ? addr.port : 0)
    })
  })
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}

describe('createSetCookieFetcher：真发一次 GET，只取 set-cookie', () => {
  it('上游回 set-cookie ⇒ 原样取回（并真带了 token query）', async () => {
    let seen: URL | undefined
    const up = await listen((url, res) => {
      seen = url
      res.writeHead(200, { 'set-cookie': 'dsh-auth-real=v1.body.sig; Path=/' })
      res.end('<html>page</html>')
    })
    try {
      const got = await createSetCookieFetcher()(`${up.url}/?token=abc`)
      // ⚠️ node 对 set-cookie 一律给数组（即使只有一条）⇒ 本层**原样转交**，归一化交给 pickDshCookie
      expect(got).toContain('dsh-auth-real=v1.body.sig; Path=/')
      expect(seen?.searchParams.get('token')).toBe('abc')
    } finally {
      await up.close()
    }
  }, 15_000)

  it('多条 set-cookie ⇒ 原样以数组交回（提取交给 pickDshCookie，本层不做判断）', async () => {
    const up = await listen((_url, res) => {
      res.writeHead(200, { 'set-cookie': ['a=1; Path=/', 'dsh-auth-multi=v1.x; Path=/'] })
      res.end('ok')
    })
    try {
      const got = await createSetCookieFetcher()(`${up.url}/?token=t`)
      expect(Array.isArray(got)).toBe(true)
      expect(got).toContain('dsh-auth-multi=v1.x; Path=/')
    } finally {
      await up.close()
    }
  }, 15_000)

  it('🔴 大响应体必须被消费掉（入口 URL 返回整页 HTML）：body 越大也不能卡住', async () => {
    const big = 'x'.repeat(512 * 1024)
    const up = await listen((_url, res) => {
      res.writeHead(200, { 'set-cookie': 'dsh-auth-big=v1; Path=/' })
      res.end(big)
    })
    try {
      // 只要它 resolve 就说明 resume 生效（不消费会被背压卡死到超时 ⇒ undefined）
      const got = await createSetCookieFetcher()(`${up.url}/?token=t`)
      expect(got).toContain('dsh-auth-big=v1; Path=/')
    } finally {
      await up.close()
    }
  }, 15_000)

  it('🔴 连不上 ⇒ undefined（不崩、不抛）', async () => {
    // 先起再关，拿一个**确定无人监听**的端口
    const up = await listen((_u, res) => res.end('x'))
    await up.close()
    expect(await createSetCookieFetcher(1_000)(`${up.url}/?token=t`)).toBeUndefined()
  }, 15_000)
})
