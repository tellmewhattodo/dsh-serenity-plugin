/**
 * gateway/dsh-auth.ts — 3081 网关对 DSH 主端口鉴权的适配
 *
 * ## 沿革（三次，每次都被真机推翻前一次的假设）
 *
 * 1. **v1.28.2**：走 `ctx.connection` 的 `authenticatedUrl` ＋ `authorizeIndex` 在内存换 cookie。
 * 2. **v1.141.0**：0.3.0 删了那两个成员，改走 `webApp.getAdvertisedUrl()` 的签名入口 URL →
 *    本机 GET → 收 `set-cookie`。**这一版在真机上无效**：当前装配**没有 `webApp` 服务**
 *    （`hostContract` 的 degraded 行逐字报了 `service "webApp" not available (lazy)`），
 *    ⇒ 恒 `undefined` ⇒ 永不换取 ⇒ 3081 登录后被弹到 DSH 自己的「连接到此 Host」。
 * 3. **本版（2026-12-13，owner 裁「按 A」）**：不再伪造浏览器 cookie。
 *
 * ## 为什么"换 cookie"这条路根本是错的
 *
 * 0.3.0 的身份模型是 **Peer**，不是 cookie：cookie 只是浏览器携带凭据的载体，
 * 真正决定"这个请求代表谁"的是 `connection.createPeer({ principal })` 产生的 `PeerScope`。
 * 而 `webServer.readResource(request, peer)` 的文档逐字写着它**不检查 cookie / Host / Origin**
 * —— 因为调用方负责先准入。⇒ 进程内要的是 Peer，⛔ 不是一张自己拼出来的 cookie。
 *
 * 本次真机取证（⛔ 不是推测）：
 * - 用**当前进程**的真 token 请求 `http://127.0.0.1:3080/?token=…` 得 `303` ＋ `set-cookie: dsh-auth-…`
 *   ⇒ 换取动作本身没问题，**缺的是"从哪拿到那个 URL"**；
 * - 用**上一个进程**的 token 请求同一 URL 得 `401 dsh web authentication required` ——
 *   ⚠️ 我一度据此否定自己的实现，那是**用过期凭据判机制**，条件变了结论不能跟着搬。
 *
 * ## 本模块的边界
 *
 * 只做**纯判定**：给定一个 Peer 提供者，决定"这次反代要不要带身份、怎么带"。
 * 真正的 Peer 申请在 `gateway/dsh-peer.ts`（依赖宿主服务，必须可与本层分开测）。
 */

/** 能给出"代表本网关的进程内 Peer"的东西（宿主 `connection.createPeer` 的窄接口） */
export interface DshPeerSource {
  /** 取一个可用的 Peer；宿主未装配 / 申请失败 → undefined（调用方降级为匿名反代） */
  get(): unknown
  /** 幂等申请：并发调用共享同一次，失败不缓存（下次可重试） */
  warm(): Promise<unknown>
}

/** 取一次 set-cookie（保留给仍走 URL 交换的旧宿主；可注入 ⇒ 单测不需要真起 HTTP 服务） */
export type SetCookieFetcher = (url: string) => Promise<string | string[] | undefined>

/** 签名入口 URL 的来源（每次现取 —— 宿主重启后 token 会变） */
export type EntryUrlSource = () => string | undefined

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

/**
 * 用签名入口 URL 换 cookie。
 *
 * ⚠️ **只在旧宿主导入路径上使用**：当前装配没有 `webApp`，拿不到 entry URL，这条恒不触发。
 * 保留它是因为它已被证明"给定一个真 URL 就能换到 cookie"（当前进程真 token 实测 303），
 * 将来宿主若重新暴露入口 URL，这条是最短的路。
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
 * 构建带内存缓存的 cookie 提供者（内存缓存，不落盘）。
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
