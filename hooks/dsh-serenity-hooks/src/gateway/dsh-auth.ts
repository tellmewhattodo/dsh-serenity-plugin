/**
 * gateway/dsh-auth.ts — 3081 网关对 DSH 主端口鉴权的适配
 *
 * 历史：v1.28.2 起走 `ctx.connection` 的 `authenticatedUrl` + `authorizeIndex` 在内存换 cookie。
 * 🔴 **2026-12-13（DSH 0.3.0-rc.1）**：官方升级指南 `v0.2.2-rc.2/connection-page-peer` 逐字写明
 * Connection **移除** BrowserAuth / `authorizeIndex` / `authenticatedUrl`，Token 验证与 HTTP 登录
 * 交换迁入 `@deepseek-ai/dsh-host-authentication-token`，且**「只有根 Token query 执行凭据交换」**。
 * 运行态核对（`cordis_inspect` 的 `connection`）现已无那两个函数 ⇒ 旧通道换成 `undefined`
 * ⇒ 反代不带 cookie ⇒ 上游 401（外部访问面整体失效）。
 *
 * 新形态（不换架构，只换换取通道）：宿主 WebApp 暴露**签名入口 URL**（`getAdvertisedUrl()`，
 * 形如 `http://127.0.0.1:3080/?token=…`）。对它做一次**本机** HTTP GET，响应头里的
 * `set-cookie` 就是 authority 绑定的 `dsh-auth-*` cookie；取到后内存缓存、注入所有反代请求。
 *
 * 为什么还是"内存换 + 缓存"而不是把 cookie 落盘：零落盘、无第二份凭据副本，重启即失效重取。
 * 为什么用 HTTP 而不是读 token 自己签：签名的 HMAC 逻辑在宿主私有实现里，
 * 复刻它会随宿主版本漂移（D 系列里反复付过代价的形态），而这条 GET 走的是官方入口。
 */

/** 从一组 set-cookie 头提取 `dsh-auth-*` cookie（browser-auth sessionCookie 首段） */
export function pickDshCookie(setCookieHeader: string | string[] | undefined): string | undefined {
  const entries = Array.isArray(setCookieHeader) ? setCookieHeader : setCookieHeader === undefined ? [] : [setCookieHeader]
  for (const entry of entries) {
    const first = entry.split(';', 1)[0]!.trim()
    if (first.startsWith('dsh-auth-') && first.includes('=')) return first
  }
  return undefined
}

/**
 * 把 dsh browser cookie 合并进现有 Cookie 头（保持外部既有 cookie——serenity_session 等）。
 * 现有头可为 string / string[]（node 头形态）；无现有 → 只返回 dsh cookie。
 */
export function mergeCookieHeader(
  existing: string | string[] | number | undefined,
  dshCookie: string,
): string {
  const existingStr = Array.isArray(existing)
    ? existing.join('; ')
    : typeof existing === 'string' && existing !== ''
      ? existing
      : undefined
  return existingStr !== undefined ? `${existingStr}; ${dshCookie}` : dshCookie
}

/** 取一次 set-cookie（可注入 ⇒ 单测不需要真起 HTTP 服务） */
export type SetCookieFetcher = (url: string) => Promise<string | string[] | undefined>

/** 签名入口 URL 的来源（每次现取 —— 宿主重启后 token 会变） */
export type EntryUrlSource = () => string | undefined

/**
 * 用签名入口 URL 换 cookie。
 * @returns cookie 头值（如 `dsh-auth-xxx=v1.…`）；无 token / 请求失败 / 响应无该 cookie → undefined
 */
export async function exchangeDshCookieFromEntryUrl(
  entryUrl: string,
  fetchSetCookie: SetCookieFetcher,
): Promise<string | undefined> {
  let url: URL
  try {
    url = new URL(entryUrl)
  } catch {
    return undefined
  }
  // 无 token 时这次 GET 只会拿到登录页/401，白跑一次还会让"换取失败"变得难判 ⇒ 直接放弃
  if (url.searchParams.get('token') === null) return undefined
  try {
    return pickDshCookie(await fetchSetCookie(url.toString()))
  } catch {
    return undefined
  }
}

/** 网关侧只读缓存面：请求路径是同步的，热身是异步的（两者分离） */
export interface DshCookieProvider {
  /** 同步读缓存；未热身/热身失败 → undefined（调用方照常反代，只是不带 cookie） */
  get(): string | undefined
  /** 幂等热身：并发调用共享同一次换取，失败不缓存（下次可重试） */
  warm(): Promise<string | undefined>
}

/**
 * 构建带内存缓存的 cookie 提供者（S142 拍板：内存缓存，不落盘）。
 * 惰性 + 幂等：`warm()` 可被启动期与每个反代请求重复调用，都不会打出并发的重复换取。
 */
export function createDshCookieProvider(
  entryUrl: EntryUrlSource,
  fetchSetCookie: SetCookieFetcher,
): DshCookieProvider {
  let cached: string | undefined
  let inflight: Promise<string | undefined> | undefined
  return {
    get: () => cached,
    warm: () => {
      if (cached !== undefined) return Promise.resolve(cached)
      if (inflight !== undefined) return inflight
      const url = entryUrl()
      if (url === undefined) return Promise.resolve(undefined)
      const started = exchangeDshCookieFromEntryUrl(url, fetchSetCookie).then(
        (cookie) => {
          if (cookie !== undefined) cached = cookie
          inflight = undefined
          return cookie
        },
        () => {
          inflight = undefined
          return undefined
        },
      )
      inflight = started
      return started
    },
  }
}
