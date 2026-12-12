/**
 * gateway/dsh-peer.ts — 用宿主官方门拿一个**进程内 Peer**（3081 网关的身份来源）
 *
 * ## 为什么不伪造 cookie
 *
 * DSH 0.3.0 的身份模型是 Peer：`connection.createPeer({ principal })` → `PeerScope`，
 * 而 `webServer.readResource(request, peer)` 的文档逐字写明它**不检查 cookie / Host / Origin**
 * —— 因为**调用方负责先准入**。⇒ 进程内要的是 Peer，不是一张自己拼的浏览器 cookie。
 *
 * ## 🔴 三次都栽在同一件事上（这条是本文件的全部意义）
 *
 * | 版本 | 押的东西 | 真机结果 |
 * |---|---|---|
 * | v1.28.2 | `connection.authenticatedUrl` ＋ `authorizeIndex` | 0.3.0 **删了这两个成员** |
 * | v1.141.0 | `webApp.getAdvertisedUrl()` | 当前装配**没有 `webApp` 服务**（degraded 行逐字报了） |
 * | 本版 | `connection.createPeer` | ✅ 见下 |
 *
 * ⇒ 判据：**押宿主服务之前，必须先拿到"它在本机装配里在"的读数**，
 *   ⛔ 不能只看"文档/类型里有它"。`hostContract` 每次装载都会报 degraded，那就是读数。
 *
 * ## 降级方向
 *
 * 取不到 `connection`（旧宿主 / 非 web 装配）⇒ 返回 undefined ⇒ 网关按**匿名反代**继续跑，
 * ⛔ 不让"身份能力缺失"变成"网关起不来"。
 */

import { hostService } from '../host/access.js'

import type { DshPeerSource } from './dsh-auth.js'

/** 宿主 `connection` 的最小可测面（只用 createPeer；避免硬依赖官方类型） */
export interface DshConnectionLike {
  createPeer?: (options: { principal: { kind: 'owner' }; interactions?: 'answer' | 'none' }) => unknown
}

/**
 * 从 ctx 构造 Peer 提供者。
 *
 * 🔴 **每次现取 `connection`**：网关 sync 在 apply 早期跑，那时宿主服务可能还没装配完。
 * 申请失败**不缓存**（下一个请求还能再试）；成功后缓存（一个进程一个 Peer 就够，
 * 它代表"本网关进程以 owner 身份行动"）。
 *
 * `interactions: 'none'`：网关只读/转发，不参与需要人回答的交互
 * ⇒ 少一处"等待一个永远不会来的回答"的风险。
 */
export function buildDshPeerSource(ctx: unknown): DshPeerSource {
  let cached: unknown
  let inflight: Promise<unknown> | undefined

  const tryCreate = (): unknown => {
    const connection = hostService<DshConnectionLike>(ctx, 'connection')
    try {
      // 🔴 `create` 的**读取本身**就要包在 try 里：cordis 的 Proxy 对未经 inject 声明的
      //    服务名会在**取属性时抛**（`cannot get property "createPeer" without inject`），
      //    把读取放在 try 外会让整个 gateway sync 失败 ⇒ 网关起不来。
      //    本条由真机形态的用例逼出（gateway-dsh-cookie ②）。
      const create = connection?.createPeer
      if (typeof create !== 'function') return undefined
      return create.call(connection, { principal: { kind: 'owner' }, interactions: 'none' })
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
