/**
 * gateway/dsh-peer.ts — 3081 网关的**身份来源**：宿主官方 Peer 门
 *
 * ## 三次沿革（每一版都被真机推翻前一次假设，⛔ 别再押宿主"可能有"的东西）
 *
 * | 版本 | 押的东西 | 真机结果 |
 * |---|---|---|
 * | v1.28.2 | `connection.authenticatedUrl` ＋ `authorizeIndex` | 0.3.0 **删了这两个成员** |
 * | v1.141.0 | `webApp.getAdvertisedUrl()` | 当前装配**没有 `webApp` 服务**（degraded 行逐字报了） |
 * | v1.141.1 | `connection.createPeer` ＋ 反代带身份 | 🔴 **Peer 造出来了，却没有一行代码读它** ⇒ 真机仍 `401 unauthorized` |
 *
 * ⇒ 判据：**押宿主服务之前，必须先拿到"它在本机装配里在"的读数**，
 *   ⛔ 不能只看"文档/类型里有它"。`hostContract` 每次装载都会报 degraded，那就是读数。
 *
 * ## 🔴 v1.141.2：从"造一把没人用的钥匙"改成"**把钥匙插进宿主认的锁孔**"
 *
 * v1.141.1 的失败形态很值钱：`buildDshPeerSource` 在 `startGateway` 里被 `warm()`，
 * 缓存了一个合法 Peer，然后**整条反代链路一次都没读过它**（`grep peerSource` 15 处命中，
 * 除形参与 warm 外零消费者）。真机读数因此是 `401 unauthorized` ——
 * 12 B 纯文本，与宿主 `host-webserver` 的 `authorize()` 里那句逐字一致：
 *
 * ```js
 * if (policy === "required" && admission.peer === void 0) return { kind: "deny", status: 503 }
 * // 无 Peer ⇒ deny；401 来自 authentication.authenticate() 返回 rejection
 * ```
 *
 * **正解不是"在反代里塞 Peer"**（那需要改写宿主 webServer 的调度，撞 D4），
 * 而是宿主 0.3.0 自己给出的扩展点：
 *
 * ```js
 * ctx.connection.authentication.register({ authenticate(request) { … return peer } })
 * ```
 *
 * `ConnectionAuthentication` 是**有序凭据校验注册表**（`client-connection` 的
 * `authentication.js`）：`authenticate()` 遍历每个 provider，**第一个返回 Peer 的胜出**。
 * 宿主自己的 Token provider 也在同一个表里认 `dsh-auth-*` cookie。
 *
 * ⇒ 我们的网关会话（`serenity_session`，已过 TOTP ＋ CSRF ＋ 失败锁定）
 *   **本身就是一个凭据**，把它注册进去 = 让宿主承认"这个请求代表 owner"。
 *   ⛔ 不伪造浏览器 cookie，⛔ 不改宿主一行代码。
 *
 * ## 为什么这不是"自己给自己发通行证"
 *
 * ① **凭据是真的**：`serenity_session` 由 3081 登录（TOTP）现场签发，落盘、可吊销、
 *    双 TTL（空闲滑动 ＋ 30 天绝对上限）—— 校验走的是 `gateway/auth.ts` 的 `validateToken`，
 *    与网关自己用的**同一个函数**。
 * ② **网络面没被放大**：3080 只绑 `127.0.0.1`，外部够不着；3081 才是公网面且它自己的
 *    登录门一点没松。⇒ 这个 provider 只把"3081 已经做过的那次认证"告诉同进程的宿主。
 * ③ **失败方向是关闭的**：凭证无效 / 取不到 Peer ⇒ 返回 `undefined`
 *    ⇒ 宿主继续试下一个 provider，最终仍是 401。⛔ 不返回一个"空 Peer"假装成功。
 *
 * ## 降级方向
 *
 * 取不到 `connection.authentication`（旧宿主 / 非 web 装配）⇒ 不注册，
 * 网关按**匿名反代**继续跑，⛔ 不让"身份能力缺失"变成"网关起不来"。
 */

import { hostService } from '../host/access.js'

import type { DshPeerSource } from './dsh-auth.js'

/** 宿主 `connection` 的最小可测面（只用 createPeer；避免硬依赖官方类型） */
export interface DshConnectionLike {
  createPeer?: (options: {
    principal: { kind: 'owner' }
    interactions?: 'answer' | 'none'
  }) => unknown
}

/** 宿主 `connection.authentication` 的最小可测面（有序凭据校验注册表） */
export interface DshAuthenticationLike {
  register?: (provider: { authenticate: (request: unknown) => unknown }) => unknown
}

/**
 * 从 ctx 构造 Peer 提供者。
 *
 * 🔴 **每次现取 `connection`**：网关 sync 在 apply 早期跑，那时宿主服务可能还没装配完。
 * 申请失败**不缓存**（下一个请求还能再试）；成功后缓存（一个进程一个 Peer 就够，
 * 它代表"本网关进程以 owner 身份行动"）。
 *
 * `interactions`：v1.141.2 起默认 `'answer'` —— 这个 Peer 现在代表**一个真人浏览器会话**
 * （3081 登录后点开的就是 Web UI），审批/追问这类交互必须能回到人。
 * v1.141.1 用 `'none'` 是因为那时它只做只读转发，且根本没被用上。
 */
export function buildDshPeerSource(ctx: unknown, interactions: 'answer' | 'none' = 'answer'): DshPeerSource {
  let cached: unknown
  let inflight: Promise<unknown> | undefined

  const tryCreate = (): unknown => {
    const connection = hostService<DshConnectionLike>(ctx, 'connection')
    try {
      // 🔴 `createPeer` 的**读取本身**就要包在 try 里：cordis 的 Proxy 对未经 inject 声明的
      //    服务名会在**取属性时抛**（`cannot get property "createPeer" without inject`），
      //    把读取放在 try 外会让整个 gateway sync 失败 ⇒ 网关起不来。
      //    本条由真机形态的用例逼出（gateway-dsh-cookie ②）。
      const create = connection?.createPeer
      if (typeof create !== 'function') return undefined
      return create.call(connection, { principal: { kind: 'owner' }, interactions })
    } catch {
      return undefined
    }
  }

  return {
    get: () => cached,
    warm: () => {
      if (cached !== undefined) return Promise.resolve(cached)
      if (inflight !== undefined) return inflight
      const peer = tryCreate()
      if (peer !== undefined) {
        cached = peer
        return Promise.resolve(cached)
      }
      // 现在拿不到 ⇒ 允许下次再来（宿主服务可能稍后才就绪）
      inflight = Promise.resolve(undefined).finally(() => { inflight = undefined })
      return inflight
    },
  }
}

/** 从 Cookie 头取一个具名 cookie（与 `gateway/auth.ts` 的 `cookieValue` 同语义，此处自持以可单测） */
export function cookieFromHeader(headerValue: unknown, name: string): string | undefined {
  const raw = Array.isArray(headerValue)
    ? headerValue.join('; ')
    : typeof headerValue === 'string'
      ? headerValue
      : undefined
  if (raw === undefined) return undefined
  for (const segment of raw.split(';')) {
    const at = segment.indexOf('=')
    if (at === -1) continue
    if (segment.slice(0, at).trim() === name) return segment.slice(at + 1).trim()
  }
  return undefined
}

/** 读请求头（Headers 与 node:http 两种形态都吃） */
function readHeader(headers: unknown, name: string): unknown {
  if (headers instanceof Headers) return headers.get(name) ?? undefined
  if (typeof headers === 'object' && headers !== null) {
    return (headers as Record<string, unknown>)[name]
  }
  return undefined
}

/**
 * 把网关会话注册成宿主的一个凭据校验器。
 *
 * @param ctx - 插件上下文（`connection.authentication` 从这里读）
 * @param peerSource - Peer 来源（`buildDshPeerSource` 的产物）
 * @param validate - 校验 `serenity_session` 值是否有效（注入以便纯测；生产传 `validateToken`）
 * @param cookieName - 网关会话 cookie 名（生产恒为 `serenity_session`）
 * @returns 注销函数（宿主卸载/重建时调用）；注册不成功返回 `undefined`
 */
export function registerSessionVoucher(
  ctx: unknown,
  peerSource: DshPeerSource,
  validate: (token: string | undefined) => unknown,
  cookieName = 'serenity_session',
): (() => void) | undefined {
  const auth = hostService<DshAuthenticationLike>(ctx, 'connection.authentication')
  let register = auth?.register
  if (typeof register !== 'function') {
    // `connection.authentication` 本身是 lazy 读取；有些装配下它挂在 `connection` 上
    const connection = hostService<{ authentication?: DshAuthenticationLike }>(ctx, 'connection')
    register = connection?.authentication?.register
    if (typeof register !== 'function') return undefined
  }

  const provider = {
    authenticate: (request: unknown): unknown => {
      const headers = (request as { headers?: unknown } | undefined)?.headers
      const token = cookieFromHeader(readHeader(headers, 'cookie'), cookieName)
      // ⛔ 无凭证就静默让位给下一个 provider（宿主 Token 认的是 dsh-auth-*）
      if (token === undefined) return undefined
      if (validate(token) === undefined) return undefined
      // 🔴 凭证有效但 Peer 还没造好（宿主服务晚就绪）⇒ 返回 undefined 而不是"造个假的"：
      //   失败必须落在"宿主继续试下一个 provider ⇒ 最终 401"，⛔ 不是伪装成功。
      return peerSource.get()
    },
  }

  // 注册前先把 Peer 备好：第一个请求到来时 Peer 就该在，否则第一屏会白拿一次 401
  void peerSource.warm()
  const disposer = register.call(auth, provider)
  return typeof disposer === 'function' ? (disposer as () => void) : () => {}
}
