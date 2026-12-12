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
import { buildDshPeerSource, type DshConnectionLike } from '../src/gateway/dsh-peer.js'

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
