/**
 * gateway-dsh-peer.test.ts — 3081 网关的**身份来源**：宿主 `connection.createPeer`
 *
 * 本文件存在的理由（本轨迹连栽三次的那个坑）：前两版都把身份押在"宿主可能有"的东西上
 * （`connection.authenticatedUrl` → 被 0.3.0 删；`webApp.getAdvertisedUrl` → 该装配没有 webApp）。
 * ⇒ 这里的判据全部落在**服务在不在 / 成员在不在**，而不是"我以为它会返回什么"。
 *
 * ⚠️ 诚实边界：本文件用替身，**证明不了真宿主会不会给 Peer**。那一格只能真机首读
 * （见 LOG 的 `peer-live` 取证）。替身只钉三件：可取 / 不可取 / 失败不缓存。
 */
import { describe, it, expect, vi } from 'vitest'
import {
  buildDshPeerSource,
  registerSessionVoucher,
  type DshConnectionLike,
} from '../src/gateway/dsh-peer.js'
import { cookieValue } from '../src/gateway/auth.js'

/** 宿主替身：`ctx.get('connection')` 返回给定对象（模拟 cordis 的 get 通道） */
function ctxWith(connection: unknown): { get: (n: string) => unknown } {
  return { get: (n: string) => (n === 'connection' ? connection : undefined) }
}

describe('buildDshPeerSource：用宿主官方门拿进程内 Peer', () => {
  it('connection.createPeer 可用 ⇒ 取到 Peer，且传的是 owner principal', async () => {
    const seen: unknown[] = []
    const peer = { id: 'peer-1' }
    const connection: DshConnectionLike = {
      createPeer: (opts) => {
        seen.push(opts)
        return peer
      },
    }
    const src = buildDshPeerSource(ctxWith(connection))
    expect(src.get()).toBeUndefined() // 未热身
    expect(await src.warm()).toBe(peer)
    expect(src.get()).toBe(peer)
    expect(seen).toHaveLength(1)
    // 🔴 v1.141.2：`interactions` 由 'none' 改为 'answer'。
    // 理由（⛔ 不是"顺手改个默认值"）：这个 Peer 现在代表**一个真人浏览器会话**
    // （3081 登录后点开的就是 Web UI），审批/追问这类交互必须能回到人。
    // v1.141.1 用 'none' 是因为那时它只打算做只读转发 —— 而且**根本没被用上**。
    expect(seen[0]).toEqual({ principal: { kind: 'owner' }, interactions: 'answer' })
  })

  it('显式传 interactions 能覆盖默认（将来若要只读转发仍有出口）', async () => {
    const seen: unknown[] = []
    const src = buildDshPeerSource(ctxWith({
      createPeer: (opts) => {
        seen.push(opts)
        return { id: 'p' }
      },
    }), 'none')
    await src.warm()
    expect(seen[0]).toEqual({ principal: { kind: 'owner' }, interactions: 'none' })
  })

  it('🔴 无 connection 服务（旧宿主 / 非 web 装配）⇒ undefined 且不抛（网关不得变成启动单点）', async () => {
    const src = buildDshPeerSource(ctxWith(undefined))
    expect(await src.warm()).toBeUndefined()
    expect(src.get()).toBeUndefined()
  })

  it('🔴 connection 在但没有 createPeer 成员（宿主改名/删除的典型形态）⇒ undefined', async () => {
    const src = buildDshPeerSource(ctxWith({ authenticatedUrl: () => 'stale' }))
    expect(await src.warm()).toBeUndefined()
  })

  it('🔴 createPeer 抛错 ⇒ undefined 且不缓存（下次仍可重试）', async () => {
    let attempts = 0
    const src = buildDshPeerSource(ctxWith({
      createPeer: () => {
        attempts++
        if (attempts === 1) throw new Error('not ready')
        return { id: 'peer-late' }
      },
    }))
    expect(await src.warm()).toBeUndefined() // 第一次失败
    expect(await src.warm()).toEqual({ id: 'peer-late' }) // 第二次成功（证明失败未被缓存）
    expect(attempts).toBe(2)
  })

  it('成功后被缓存：再 warm 不再向宿主申请（一个进程一个 Peer 就够）', async () => {
    const create = vi.fn(() => ({ id: 'peer-once' }))
    const src = buildDshPeerSource(ctxWith({ createPeer: create }))
    await src.warm()
    await src.warm()
    await src.warm()
    expect(create).toHaveBeenCalledTimes(1)
  })

  it('🔴 每次 warm 都现取 connection（网关 sync 早于宿主服务就绪 ⇒ 不能绑定一次性读取）', async () => {
    let ready = false
    const ctx = {
      get: (n: string) => (n === 'connection'
        ? (ready ? { createPeer: () => ({ id: 'peer-now' }) } : undefined)
        : undefined),
    }
    const src = buildDshPeerSource(ctx)
    expect(await src.warm()).toBeUndefined() // 宿主还没装配完
    ready = true
    expect(await src.warm()).toEqual({ id: 'peer-now' }) // 稍后再问就拿到了
  })
})

/**
 * 🔴 v1.141.2 的核心判据：**把会话注册进宿主认的校验表**。
 *
 * ## 这一组为什么必须存在（v1.141.1 的失败形态）
 *
 * 上一版把 Peer 造出来、缓存好、传进 `startGateway`，然后**反代链路一次都没读过它**
 * ⇒ 真机 `401 unauthorized`。上面那 6 条测试**全绿**，因为每条都在问
 * "`buildDshPeerSource` 造没造出 Peer" —— **没有一条问"谁在用"**。
 *
 * ⇒ 本组钉的是**注册这件事本身**：provider 有没有真的交给宿主、认不认我们的 cookie、
 * 凭证无效时会不会乖乖让位。⛔ 不要再加一条"能造出 Peer"的同族测试。
 */
describe('registerSessionVoucher：把 serenity_session 注册成宿主凭据', () => {
  /** 宿主 `connection.authentication` 替身：记下注册进来的 provider */
  function authCtx(sink: { providers: { authenticate: (r: unknown) => unknown }[] }): unknown {
    const authentication = {
      register: (provider: { authenticate: (r: unknown) => unknown }) => {
        sink.providers.push(provider)
        return () => { /* disposer */ }
      },
    }
    return { get: (n: string) => (n === 'connection:authentication' ? authentication : undefined) }
  }

  /** 构造一个"总能拿到 Peer"的来源 */
  function readyPeer(peer: unknown = { id: 'peer-live' }): DshPeerSourceLike {
    return { get: () => peer, warm: () => Promise.resolve(peer) }
  }

  it('注册成功 ⇒ 宿主那张表里真的多了一个 provider，并返回 disposer', () => {
    const sink = { providers: [] as { authenticate: (r: unknown) => unknown }[] }
    const dispose = registerSessionVoucher(authCtx(sink), readyPeer(), () => ({ user: 'admin' }))
    expect(sink.providers).toHaveLength(1)
    expect(typeof dispose).toBe('function')
  })

  it('🔴 带有效 serenity_session ⇒ 返回 Peer（宿主据此认定"代表 owner"）', () => {
    const sink = { providers: [] as { authenticate: (r: unknown) => unknown }[] }
    const peer = { id: 'peer-mine' }
    registerSessionVoucher(authCtx(sink), readyPeer(peer), () => ({ user: 'admin' }))
    const got = sink.providers[0]!.authenticate({
      headers: { cookie: 'serenity_csrf=abc; serenity_session=tok-valid; other=1' },
    })
    expect(got).toBe(peer)
  })

  it('🔴 凭证无效 ⇒ undefined（让位给宿主自己的 provider，最终 401 而不是伪装成功）', () => {
    const sink = { providers: [] as { authenticate: (r: unknown) => unknown }[] }
    registerSessionVoucher(authCtx(sink), readyPeer(), () => undefined)
    expect(sink.providers[0]!.authenticate({ headers: { cookie: 'serenity_session=bad' } })).toBeUndefined()
  })

  it('🔴 根本没有 serenity_session（浏览器的 dsh-auth cookie 请求）⇒ 不拦路，返回 undefined', () => {
    const sink = { providers: [] as { authenticate: (r: unknown) => unknown }[] }
    const validate = vi.fn(() => ({ user: 'admin' }))
    registerSessionVoucher(authCtx(sink), readyPeer(), validate)
    expect(sink.providers[0]!.authenticate({ headers: { cookie: 'dsh-auth-xxx=v1.abc' } })).toBeUndefined()
    // 让位时**不该白跑一次校验**
    expect(validate).not.toHaveBeenCalled()
  })

  it('🔴 凭证有效但 Peer 还没造好 ⇒ undefined（⛔ 不造个假的冒充成功）', () => {
    const sink = { providers: [] as { authenticate: (r: unknown) => unknown }[] }
    const notReady = { get: () => undefined, warm: () => Promise.resolve(undefined) }
    registerSessionVoucher(authCtx(sink), notReady, () => ({ user: 'admin' }))
    expect(sink.providers[0]!.authenticate({ headers: { cookie: 'serenity_session=tok' } })).toBeUndefined()
  })

  it('注册成功后顺带 warm 一次（第一个请求到来时 Peer 就该在）', () => {
    const sink = { providers: [] as { authenticate: (r: unknown) => unknown }[] }
    const warm = vi.fn(() => Promise.resolve({ id: 'p' }))
    registerSessionVoucher(authCtx(sink), { get: () => ({ id: 'p' }), warm }, () => ({ user: 'admin' }))
    expect(warm).toHaveBeenCalledTimes(1)
  })

  it('🔴 宿主没有 connection.authentication ⇒ 返回 undefined 且不抛（网关不得变启动单点）', () => {
    const ctx = { get: () => undefined }
    expect(() => registerSessionVoucher(ctx, readyPeer(), () => ({ user: 'admin' }))).not.toThrow()
    expect(registerSessionVoucher(ctx, readyPeer(), () => ({ user: 'admin' }))).toBeUndefined()
  })

  it('回落：服务只在 connection.authentication 属性上（不在 ctx.get 通道）也能注册', () => {
    const sink = { providers: [] as { authenticate: (r: unknown) => unknown }[] }
    const authentication = {
      register: (provider: { authenticate: (r: unknown) => unknown }) => {
        sink.providers.push(provider)
        return () => {}
      },
    }
    const ctx = { get: (n: string) => (n === 'connection' ? { authentication } : undefined) }
    expect(registerSessionVoucher(ctx, readyPeer(), () => ({ user: 'admin' }))).toBeDefined()
    expect(sink.providers).toHaveLength(1)
  })

  /**
   * 🔴 **lazy 服务晚就绪 ⇒ 必须可重试**（v1.141.2 自查补的判据）。
   *
   * `apply()` 跑在装载早期，而宿主的 `new ConnectionAuthentication(ctx)` 在
   * `client-connection` 的 `apply` 里才发生 —— 谁先谁后不由我们决定。
   * 若一次性失败就放弃，v1.141.1 的 401 会**原样复发**，而日志里只有一行 warn，
   * 与"宿主真没有这个服务"**不可分**。
   */
  it('🔴 第一次取不到服务（lazy 未装配）⇒ undefined；装配好之后再调能注册上', () => {
    const sink = { providers: [] as { authenticate: (r: unknown) => unknown }[] }
    let ready = false
    const ctx = {
      get: (n: string) => {
        if (n !== 'connection:authentication') return undefined
        return ready
          ? {
            register: (provider: { authenticate: (r: unknown) => unknown }) => {
              sink.providers.push(provider)
              return () => {}
            },
          }
          : undefined
      },
    }
    expect(registerSessionVoucher(ctx, readyPeer(), () => ({ user: 'admin' }))).toBeUndefined()
    expect(sink.providers).toHaveLength(0)
    ready = true
    expect(registerSessionVoucher(ctx, readyPeer(), () => ({ user: 'admin' }))).toBeDefined()
    expect(sink.providers).toHaveLength(1)
  })

  it('Headers 形态的请求头也认（宿主可能传 Fetch Request 而非 node 头）', () => {
    const sink = { providers: [] as { authenticate: (r: unknown) => unknown }[] }
    const peer = { id: 'peer-h' }
    registerSessionVoucher(authCtx(sink), readyPeer(peer), () => ({ user: 'admin' }))
    const headers = new Headers({ cookie: 'serenity_session=tok-h' })
    expect(sink.providers[0]!.authenticate({ headers })).toBe(peer)
  })
})

describe('cookieValue：从 Cookie 头取具名 cookie（网关唯一一份解析）', () => {
  it('取中间那一条（⛔ 不是只认第一个）', () => {
    expect(cookieValue('a=1; serenity_session=tok; b=2', 'serenity_session')).toBe('tok')
  })
  it('值里含 `=` 时保留整段（base64 常见）', () => {
    expect(cookieValue('serenity_session=abc==', 'serenity_session')).toBe('abc==')
  })
  it('名字是别的 cookie 的前缀时**不误命中**', () => {
    expect(cookieValue('serenity_session_x=nope', 'serenity_session')).toBeUndefined()
  })
  it('数组形态（node 头可能给 string[]）', () => {
    expect(cookieValue(['a=1', 'serenity_session=tok'], 'serenity_session')).toBe('tok')
  })
  it('无 Cookie 头 / 非字符串 ⇒ undefined', () => {
    expect(cookieValue(undefined, 'serenity_session')).toBeUndefined()
    expect(cookieValue(42, 'serenity_session')).toBeUndefined()
  })
  it('🔴 正控：同一份头里用**不存在的名字**取不到（证明上面几条不是恒真）', () => {
    expect(cookieValue('a=1; serenity_session=tok', 'no-such-cookie')).toBeUndefined()
  })
})

/** 本文件内部用的窄接口（与 `src/gateway/dsh-peer.ts` 的 `DshPeerSource` 同形） */
interface DshPeerSourceLike {
  get(): unknown
  warm(): Promise<unknown>
}
