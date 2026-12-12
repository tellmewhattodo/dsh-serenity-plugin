/**
 * gateway-dsh-auth.test.ts — 3081 网关对 DSH 主端口鉴权的适配
 *
 * 覆盖四件：pickDshCookie 提取 / 签名入口 URL 换取 / createDshCookieProvider 的缓存与重试语义 /
 * mergeCookieHeader 合并。
 *
 * 🔴 2026-12-13（DSH 0.3.0-rc.1）改写：旧通道 `connection.authorizedUrl + authorizeIndex`
 * 已被宿主移除，换取改为「签名入口 URL → 一次本机 GET → 收 set-cookie」。
 * 本文件因此把换取函数改成**注入 fetcher**（`SetCookieFetcher`）——判据不变，只是不再需要伪 connection。
 */
import { describe, it, expect } from 'vitest'
import {
  pickDshCookie,
  mergeCookieHeader,
  exchangeDshCookieFromEntryUrl,
  createDshCookieProvider,
  type SetCookieFetcher,
} from '../src/gateway/dsh-auth.js'

/** 造一个只回固定头的 fetcher，并记录它被调了几次、拿到的 URL 是什么 */
function fetcherReturning(cookie: string | string[] | undefined): { fetcher: SetCookieFetcher; calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    fetcher: (url: string) => {
      calls.push(url)
      return Promise.resolve(cookie)
    },
  }
}

describe('pickDshCookie：从 set-cookie 提取 dsh-auth-* cookie', () => {
  it('提取 dsh-auth- 前缀 cookie（含属性）', () => {
    const header = 'dsh-auth-abcd=v1.x.y; Max-Age=2592000; Path=/; HttpOnly; SameSite=Strict'
    expect(pickDshCookie(header)).toBe('dsh-auth-abcd=v1.x.y')
  })

  it('多 cookie（数组）→ 提取 dsh-auth 那个', () => {
    const headers = ['serenity_csrf=abc; Path=/', 'dsh-auth-xyz=v1.a.b; Max-Age=100']
    expect(pickDshCookie(headers)).toBe('dsh-auth-xyz=v1.a.b')
  })

  it('无 dsh-auth → undefined', () => {
    expect(pickDshCookie('serenity_csrf=abc; Path=/')).toBeUndefined()
    expect(pickDshCookie(undefined)).toBeUndefined()
    expect(pickDshCookie([])).toBeUndefined()
  })

  it('dsh-auth- 前缀但无 = → undefined（非 cookie）', () => {
    expect(pickDshCookie('dsh-auth-justname')).toBeUndefined()
  })
})

describe('exchangeDshCookieFromEntryUrl：签名入口 URL → cookie', () => {
  it('URL 带 token → GET 一次，取回 dsh cookie', async () => {
    const { fetcher, calls } = fetcherReturning('dsh-auth-test=v1.body.sig; Path=/; HttpOnly')
    const cookie = await exchangeDshCookieFromEntryUrl('http://127.0.0.1:3080/?token=abc', fetcher)
    expect(cookie).toBe('dsh-auth-test=v1.body.sig')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toBe('http://127.0.0.1:3080/?token=abc')
  })

  it('🔴 URL 无 token → 一次请求都不发（只拿登录页，白跑且让失败难判）', async () => {
    const { fetcher, calls } = fetcherReturning('dsh-auth-should-not-be-used=v1')
    expect(await exchangeDshCookieFromEntryUrl('http://127.0.0.1:3080/', fetcher)).toBeUndefined()
    expect(calls).toHaveLength(0)
  })

  it('URL 非法 / fetcher 抛错 / 响应无该 cookie → undefined（不崩）', async () => {
    const { fetcher } = fetcherReturning('dsh-auth-a=v1')
    expect(await exchangeDshCookieFromEntryUrl('::::not a url', fetcher)).toBeUndefined()
    expect(await exchangeDshCookieFromEntryUrl('http://x/?token=t', () => Promise.reject(new Error('boom'))))
      .toBeUndefined()
    expect(await exchangeDshCookieFromEntryUrl('http://x/?token=t', fetcherReturning(undefined).fetcher))
      .toBeUndefined()
    expect(await exchangeDshCookieFromEntryUrl('http://x/?token=t', fetcherReturning('serenity_csrf=z').fetcher))
      .toBeUndefined()
  })
})

describe('mergeCookieHeader：dsh cookie 合并进现有 Cookie 头（保持外部会话）', () => {
  it('无现有 cookie → 只返回 dsh cookie', () => {
    expect(mergeCookieHeader(undefined, 'dsh-auth-a=v1')).toBe('dsh-auth-a=v1')
    expect(mergeCookieHeader('', 'dsh-auth-a=v1')).toBe('dsh-auth-a=v1')
  })

  it('有现有 cookie（string）→ 追加 dsh cookie', () => {
    expect(mergeCookieHeader('serenity_session=tok', 'dsh-auth-a=v1')).toBe('serenity_session=tok; dsh-auth-a=v1')
  })

  it('现有 cookie 为数组（node 头形态）→ join 后追加', () => {
    expect(mergeCookieHeader(['a=1', 'b=2'], 'dsh-auth-a=v1')).toBe('a=1; b=2; dsh-auth-a=v1')
  })
})

describe('createDshCookieProvider：同步读缓存 + 幂等热身（拍板：不落盘）', () => {
  it('get 在热身完成前是 undefined；warm 之后 get 给值', async () => {
    const { fetcher, calls } = fetcherReturning('dsh-auth-mem=v1.x')
    const provider = createDshCookieProvider(() => 'http://127.0.0.1:3080/?token=t', fetcher)
    expect(provider.get()).toBeUndefined()
    expect(await provider.warm()).toBe('dsh-auth-mem=v1.x')
    expect(provider.get()).toBe('dsh-auth-mem=v1.x')
    expect(calls).toHaveLength(1)
  })

  it('并发 warm 共享同一次换取（不打出重复请求）', async () => {
    const { fetcher, calls } = fetcherReturning('dsh-auth-conc=v1')
    const provider = createDshCookieProvider(() => 'http://x/?token=t', fetcher)
    const [a, b, c] = await Promise.all([provider.warm(), provider.warm(), provider.warm()])
    expect([a, b, c]).toEqual(['dsh-auth-conc=v1', 'dsh-auth-conc=v1', 'dsh-auth-conc=v1'])
    expect(calls).toHaveLength(1)
  })

  it('已缓存后 warm 不再发请求', async () => {
    const { fetcher, calls } = fetcherReturning('dsh-auth-once=v1')
    const provider = createDshCookieProvider(() => 'http://x/?token=t', fetcher)
    await provider.warm()
    await provider.warm()
    expect(calls).toHaveLength(1)
  })

  it('入口 URL 取不到 → 恒 undefined 且不发请求（旧宿主/非 web 装配兼容）', async () => {
    const { fetcher, calls } = fetcherReturning('dsh-auth-never=v1')
    const provider = createDshCookieProvider(() => undefined, fetcher)
    expect(await provider.warm()).toBeUndefined()
    expect(provider.get()).toBeUndefined()
    expect(calls).toHaveLength(0)
  })

  it('🔴 换取失败不缓存 ⇒ 下次可重试；成功后不再试', async () => {
    let ok = false
    let attempts = 0
    const fetcher: SetCookieFetcher = () => {
      attempts++
      return Promise.resolve(ok ? 'dsh-auth-retry=v1' : undefined)
    }
    const provider = createDshCookieProvider(() => 'http://x/?token=t', fetcher)
    expect(await provider.warm()).toBeUndefined()
    expect(await provider.warm()).toBeUndefined()
    expect(attempts).toBe(2) // 两次都真去换了（失败未缓存）
    ok = true
    expect(await provider.warm()).toBe('dsh-auth-retry=v1')
    expect(await provider.warm()).toBe('dsh-auth-retry=v1')
    expect(attempts).toBe(3) // 成功那次之后不再换
  })

  it('🔴 入口 URL 每次现取（宿主换 token 后能换到新 cookie），不缓存 URL', async () => {
    let token = 'first'
    const seen: string[] = []
    const provider = createDshCookieProvider(
      () => `http://x/?token=${token}`,
      (url) => {
        seen.push(url)
        return Promise.resolve(undefined) // 一直失败 ⇒ 每次 warm 都会重新取 URL
      },
    )
    await provider.warm()
    token = 'second'
    await provider.warm()
    expect(seen).toEqual(['http://x/?token=first', 'http://x/?token=second'])
  })
})
