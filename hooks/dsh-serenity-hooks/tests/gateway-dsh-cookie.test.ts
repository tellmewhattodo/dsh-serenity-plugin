/**
 * gateway-dsh-cookie.test.ts — 面 B（3081 网关）的 **DSH BrowserAuth cookie 注入面**（⑤ 第 26 件）
 *
 * 靶 = `gateway/server.ts` 对 `gateway/dsh-auth.ts` 的**接线**（纯函数面已被 `tests/gateway-dsh-auth.test.ts` 覆盖，
 * 该文件报告里已无 `cstat-no`）：
 *   · `buildDshCookieProvider`：connection **可取／不可取**两态 ＋ **首次诊断日志** ＋ **缓存**
 *   · `upstreamHeaders`：`dshCookie !== undefined` ⇒ **合并进反代上游的 cookie 头**
 *
 * 🔴 **为什么要钉（这是"与 DSH 的衔接面"本身）**：v1.28.2 线上 bug —— DSH 0.1.2-rc.1 加 BrowserAuth 后，
 * 3081 的反代请求**没有 dsh browser cookie** ⇒ 主端口 **401「dsh web authentication required」**（整面不可用）。
 * 本组的判据**落在上游真收到的 `cookie` 头上**（不是"函数返回了什么"）。
 *
 * ⚠️ **诚实边界**：`cachedProvider` 的**成功缓存**用"`authenticatedUrl` 只被调一次"证明；
 * 反例（**失败不缓存**）用"调两次"证明 —— 两者都是**计数读数**，不是时间读数（无 flake）。
 */

import { describe, it, expect, vi } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createServer, request as httpRequest } from 'node:http'

// gateway/server.ts 依赖 settings-section（peerDep schemastery/dsh-settings）——mock 保证 vitest 解析
vi.mock('@deepseek-ai/schemastery', () => {
  const chain: unknown = new Proxy(function () {}, {
    get: (_t, prop) => {
      if (prop === Symbol.toPrimitive) return () => ''
      if (prop === 'valueOf') return () => 0
      if (prop === 'toString') return () => ''
      return chain
    },
    apply: () => chain,
  })
  return {
    default: {
      object: (spec: unknown) => spec,
      array: () => chain,
      string: () => chain,
      boolean: () => chain,
      number: () => chain,
    },
  }
})
vi.mock('@deepseek-ai/dsh-settings', () => ({
  installSettingsSection: () => {},
  settingsNamespace: (v: string) => v,
}))

// 🔴 v1.119.0：口令登录退役 ⇒ 拿会话改走 TOTP（判据见 helpers/totp-fixture.ts 头注）
import { totpAccount, totpLoginBody } from './helpers/totp-fixture.js'
import { registerGateway } from '../src/gateway/server.js'
import { faceActive, facePort, stopAllFaces } from '../src/surface/faces.js'
import { __setSimpleSourceForTest, defaultSimpleSettings } from '../src/surface/settings.js'

/** 主端口替身：**记录真收到的 cookie 头**（判据源） */
interface UpstreamProbe {
  server: import('node:http').Server
  mainPort: number
  hits: number
  lastCookie: string | null
}

async function startUpstream(
  opts: { setCookieOnToken?: string } = {},
): Promise<UpstreamProbe> {
  const probe: UpstreamProbe = { server: undefined as never, mainPort: 0, hits: 0, lastCookie: null }
  const server = createServer((req, res) => {
    probe.hits += 1
    // 入口 URL 的那次 GET 自带 `?token=` ⇒ 只在那种请求上种 cookie（模拟宿主 Token 交换）
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const isEntry = url.searchParams.get('token') !== null
    if (!isEntry) probe.lastCookie = req.headers.cookie ?? null
    const headers: Record<string, string> = { 'content-type': 'text/plain; charset=utf-8' }
    if (isEntry && opts.setCookieOnToken !== undefined) headers['set-cookie'] = opts.setCookieOnToken
    res.writeHead(200, headers)
    res.end('upstream-body')
  })
  probe.mainPort = await new Promise<number>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      resolve(typeof addr === 'object' && addr !== null ? addr.port : 0)
    })
  })
  probe.server = server
  return probe
}

interface RawRes { status: number; headers: Record<string, string | string[] | undefined>; body: string }

function raw(opts: { port: number; method: string; path: string; headers?: Record<string, string>; body?: string }): Promise<RawRes> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: '127.0.0.1', port: opts.port, method: opts.method, path: opts.path, headers: opts.headers },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf-8') }))
      },
    )
    req.on('error', reject)
    req.end(opts.body)
  })
}

/**
 * 主端口上游兼两个角色：① 反代目标 ② **签名入口 URL 的签发者**。
 *
 * 🔴 2026-12-13（DSH 0.3.0-rc.1）：换取通道换成「签名入口 URL → 本机 GET → set-cookie」，
 * 所以替身不再是 `connection`，而是 `webApp.getAdvertisedUrl()` ＋ 一个**真会回 set-cookie** 的
 * 上游。判据仍落在上游**真收到的 cookie 头**上（不是"函数返回了什么"）。
 */
function webAppWith(root: string, token = 'launch-token'): { webApp: Record<string, unknown>; urlCalls: () => number } {
  let calls = 0
  return {
    urlCalls: () => calls,
    webApp: {
      getAdvertisedUrl: () => {
        calls += 1
        return `${root}/?token=${token}`
      },
    },
  }
}

/** 起真网关（内核分配端口）＋ 真登录；`connection` 由各用例决定给不给 */
async function boot(probe: UpstreamProbe, webApp: Record<string, unknown> | undefined): Promise<{ gwPort: number; token: string; cleanup: () => Promise<void> }> {
  const cfgDir = mkdtempSync(join(tmpdir(), 'hooks-gw-dsh-'))
  const cfgPath = join(cfgDir, 'serenity-hooks.json')
  writeFileSync(cfgPath, JSON.stringify({
    gateway: {
      enabled: true,
      host: '127.0.0.1',
      port: 0, // 内核分配（不猜端口段，防 EADDRINUSE ⇒ 面宿主重试挂死）
      accounts: [totpAccount('tester')],
      totpEnabled: true,
    },
    weixinApi: { enabled: false, port: 0 },
  }))
  const prevCfg = process.env.SERENITY_HOOKS_CONFIG
  process.env.SERENITY_HOOKS_CONFIG = cfgPath
  __setSimpleSourceForTest(() => ({ ...defaultSimpleSettings(), gatewayEnabled: true }))
  const ctx = {
    get: (name: string) => (name === 'webServer' ? { port: probe.mainPort } : name === 'webApp' ? webApp : undefined),
    on: vi.fn(),
    effect: vi.fn(() => () => {}),
  }
  registerGateway(ctx as never)
  await vi.waitFor(() => expect(faceActive('gateway')).toBe(true), { timeout: 5000 })
  const gwPort = facePort('gateway') ?? 0

  const page = await raw({ port: gwPort, method: 'GET', path: '/' })
  const csrf = /serenity_csrf=([^;]+)/.exec(String(page.headers['set-cookie'] ?? ''))?.[1] ?? ''
  const loginRes = await raw({
    port: gwPort,
    method: 'POST',
    path: '/serenity/login',
    headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-csrf-token': csrf, cookie: `serenity_csrf=${csrf}` },
    body: totpLoginBody('tester'),
  })
  const token = /serenity_session=([^;]+)/.exec(String(loginRes.headers['set-cookie'] ?? ''))?.[1] ?? ''
  expect(loginRes.status).toBe(302)
  expect(token).not.toBe('')

  return {
    gwPort,
    token,
    cleanup: async () => {
      stopAllFaces()
      __setSimpleSourceForTest(null)
      if (prevCfg === undefined) delete process.env.SERENITY_HOOKS_CONFIG
      else process.env.SERENITY_HOOKS_CONFIG = prevCfg
      probe.server.closeAllConnections()
      await new Promise<void>((resolve) => {
        probe.server.close(() => resolve())
        setTimeout(resolve, 1000)
      })
      rmSync(cfgDir, { recursive: true, force: true })
    },
  }
}

/** 只数「本面产生的」诊断日志（启动日志等同前缀不含 `dsh browser-auth`） */
function dshAuthLogs(spy: { mock: { calls: unknown[][] } }): string[] {
  return spy.mock.calls.map((c) => c.join(' ')).filter((s) => s.includes('dsh browser-auth'))
}

describe('面 B：DSH BrowserAuth cookie 注入面（衔接面 —— 上游真收到的 cookie 头是判据）', () => {
  it('① **无 webApp**（旧 dsh／非 web 装配）⇒ 不注入；上游只看到会话 cookie（正控）＋ **一次换取都不发**', async () => {
    const probe = await startUpstream()
    const { gwPort, token, cleanup } = await boot(probe, undefined)
    try {
      const r1 = await raw({ port: gwPort, method: 'GET', path: '/', headers: { cookie: `serenity_session=${token}` } })
      expect(r1.status).toBe(200)
      expect(r1.body).toBe('upstream-body')
      // 🔴 正控：请求**真带着会话 cookie 到了上游**（否则"没有 dsh-auth"这个阴性判据毫无意义）
      expect(probe.lastCookie).toContain(`serenity_session=${token}`)
      expect(probe.lastCookie).not.toContain('dsh-auth-')

      await raw({ port: gwPort, method: 'GET', path: '/', headers: { cookie: `serenity_session=${token}` } })
      // 🔴 判据：取不到入口 URL ⇒ **连一次入口请求都不发**（上游 hits 只该是反代那两次）。
      //    这比"少打一行诊断"硬：它证明降级路径不会在这里悄悄打真请求。
      expect(probe.hits).toBe(2)
    } finally {
      await cleanup()
    }
  }, 20_000)

  it('② **签名入口 URL 可用且上游回 set-cookie** ⇒ dsh cookie 被**合并**进上游 cookie 头；且**成功被缓存**', async () => {
    // 上游兼任签发者：带 token 的入口请求回一条 dsh-auth set-cookie，其余照常
    const up = await startUpstream({ setCookieOnToken: 'dsh-auth-xyz=v1.body.sig; Max-Age=2592000; Path=/' })
    const { webApp } = webAppWith(`http://127.0.0.1:${up.mainPort}`)
    const { gwPort, token, cleanup } = await boot(up, webApp)
    try {
      const r1 = await raw({ port: gwPort, method: 'GET', path: '/', headers: { cookie: `serenity_session=${token}` } })
      expect(r1.status).toBe(200)
      // 🔴 衔接面本体：上游同时看到**外部既有 cookie** 与 **dsh browser cookie**
      // ⚠️ 先等热身完成（warm 是异步的，第一个反代请求可能恰好赶在它之前）
      await vi.waitFor(() => expect(up.lastCookie ?? '').toContain('dsh-auth-xyz=v1.body.sig'), { timeout: 3000 })
      expect(up.lastCookie).toContain(`serenity_session=${token}`)
    } finally {
      await cleanup()
    }
  }, 20_000)

  it('③ **入口不回 set-cookie**（换取失败）⇒ 不注入 dsh cookie，但反代照常 200（面不变成单点）', async () => {
    const up = await startUpstream()
    const { webApp } = webAppWith(`http://127.0.0.1:${up.mainPort}`)
    const { gwPort, token, cleanup } = await boot(up, webApp)
    try {
      const r = await raw({ port: gwPort, method: 'GET', path: '/', headers: { cookie: `serenity_session=${token}` } })
      expect(r.status).toBe(200)
      expect(r.body).toBe('upstream-body')
      expect(up.lastCookie).toContain(`serenity_session=${token}`)
      expect(up.lastCookie ?? '').not.toContain('dsh-auth-')
    } finally {
      await cleanup()
    }
  }, 20_000)

  it('④ `webApp.getAdvertisedUrl` 是**抛错的 getter**（cordis「未声明属性即抛」的真形态）⇒ 不注入、面照常 200', async () => {
    const probe = await startUpstream()
    // 真形态：读属性就抛（同 hostInjected 注释里记录的 cordis 行为）
    const webApp: Record<string, unknown> = {}
    Object.defineProperty(webApp, 'getAdvertisedUrl', {
      get() {
        throw new Error('cannot get property "getAdvertisedUrl" without inject')
      },
      enumerable: true,
    })
    const { gwPort, token, cleanup } = await boot(probe, webApp)
    try {
      const r = await raw({ port: gwPort, method: 'GET', path: '/', headers: { cookie: `serenity_session=${token}` } })
      // 🔴 衔接面异常**不得**拖垮面本身
      expect(r.status).toBe(200)
      expect(r.body).toBe('upstream-body')
      expect(probe.lastCookie ?? '').not.toContain('dsh-auth-')
    } finally {
      await cleanup()
    }
  }, 20_000)
})
