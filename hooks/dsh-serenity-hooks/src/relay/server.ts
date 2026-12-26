/**
 * relay/server.ts — relay 装配：registerRelay(ctx)（读配置 → startFace → 挂 WS upgrade → 运行时表）。
 *
 * 监听面走 `surface/faces.ts` 的 `startFace`（新 face `relay`，默认 3083 / 127.0.0.1 / 默认关）。
 * 一个插件进程一个监听面服务本机全部 CCC（按 key 解析根）。配置变化经签名对比重建。
 */

import type { Context } from 'cordis'
import { readAdvancedSettings } from '../kernel/config.js'
import { listCccs } from '../kernel/ccc-roots.js'
import { FACE_PORTS } from '../kernel/ports.js'
import { startFace, type FaceHandle } from '../surface/faces.js'
import { registerDisposer } from '../host/effect.js'
import { createRelayHandler } from './http.js'
import { createRelayStreamController, setActiveRelayStreamController, type RelayStreamController } from './stream.js'
import { relayStreamActiveCount } from './stream.js'
import { getRelayRuntime, setRelayListener, setRelayRoots } from './runtime.js'
import { relayStats } from './store.js'
import { readBindings, listPeers } from './peers.js'
import type { RelayLimits } from './types.js'

export const FACE_RELAY = 'relay'

function limitsOf(): RelayLimits {
  const r = readAdvancedSettings().relay
  return r
}

function rootsProvider(ctx: Context): () => Promise<string[]> {
  return async () => {
    try {
      const entries = await listCccs(ctx)
      const roots = entries.map((e) => e.root)
      setRelayRoots(roots)
      return roots
    } catch {
      return getRelayRuntime().roots
    }
  }
}

export interface RelayStatusOf {
  listener: { host: string; port: number; enabled: boolean } | null
  lastError: string | null
  activeStreams: number
  peers: Array<{
    peer_id: string
    display_name: string
    enabled: boolean
    key_ref: string
    binding: { state: 'bound'; dir: string } | { state: 'conflict'; dirs: string[] } | { state: 'unbound' }
  }>
  stats: ReturnType<typeof relayStats>
}

/** `relay status` 的数据来源：监听状态（runtime）+ 存储计数 + peer 摘要（绝不输出 key 值） */
export function relayStatusOf(root: string): RelayStatusOf {
  const rt = getRelayRuntime()
  const bindings = readBindings(root)
  const peers = listPeers(root).map((p) => {
    const dirs = bindings.get(p.peer_id) ?? []
    return {
      peer_id: p.peer_id,
      display_name: p.display_name,
      enabled: p.enabled,
      key_ref: p.key_ref,
      binding: dirs.length === 0
        ? ({ state: 'unbound' } as const)
        : dirs.length === 1
          ? ({ state: 'bound', dir: dirs[0]! } as const)
          : ({ state: 'conflict', dirs } as const),
    }
  })
  return {
    listener: rt.listener,
    lastError: rt.lastError,
    activeStreams: relayStreamActiveCount(),
    peers,
    stats: relayStats(root),
  }
}

/**
 * 注册 relay 面（index.ts apply 调用）。幂等 sync：配置签名变化才重建监听器。
 * 事件驱动：config-updated / settings-changed / agent/created → 重新 sync。
 */
export function registerRelay(ctx: Context): void {
  let current: FaceHandle | null = null
  let controller: RelayStreamController | null = null
  let lastSig: string | null = null
  let queue: Promise<void> = Promise.resolve()
  let disposed = false

  const teardown = (): void => {
    if (controller !== null) {
      try {
        controller.closeAllStreams(1001, 'plugin_dispose')
      } catch {
        /* 关闭失败继续拆卸 */
      }
      setActiveRelayStreamController(null)
      controller = null
    }
    if (current !== null) {
      try {
        current.dispose()
      } catch {
        /* 已停 */
      }
      current = null
    }
    setRelayListener(null)
  }

  const doSync = async (force = false): Promise<void> => {
    if (disposed) return
    const settings = readAdvancedSettings().relay
    const sig = JSON.stringify(settings)
    if (!force && sig === lastSig) return
    lastSig = sig
    teardown()
    if (!settings.enabled) return
    const roots = rootsProvider(ctx)
    try {
      const handler = createRelayHandler({ roots, limits: limitsOf })
      const handle = await startFace({
        name: FACE_RELAY,
        port: settings.port,
        host: settings.host,
        enabled: () => readAdvancedSettings().relay.enabled,
        handler,
      })
      current = handle
      const c = createRelayStreamController({ roots, limits: limitsOf })
      controller = c
      setActiveRelayStreamController(c)
      handle.server.on('upgrade', (req, socket, head) => {
        try {
          c.handleUpgrade(req, socket, head)
        } catch {
          socket.destroy()
        }
      })
      setRelayListener({ host: handle.host, port: handle.port, enabled: true })
      console.log(`[serenity-hooks] relay 已启动: http://${handle.host}:${handle.port}/relay/v1/*`)
    } catch (err) {
      const msg = String((err as Error)?.message ?? err)
      setRelayListener({ host: settings.host, port: settings.port, enabled: false }, msg)
      console.warn(`[serenity-hooks] relay 启动失败: ${msg}`)
    }
  }

  const sync = (force = false): void => {
    queue = queue.then(() => doSync(force)).catch((err) => {
      console.warn(`[serenity-hooks] relay 同步失败: ${String((err as Error)?.message ?? err)}`)
    })
  }

  sync()
  ctx.on('agent/created', async () => { sync() })
  ctx.on('serenity/config-updated', () => { sync(true) })
  ctx.on('serenity/settings-changed', () => { sync() })

  registerDisposer(ctx, 'Relay 通道（监听 + 流式面）', () => {
    disposed = true
    teardown()
  })
  void FACE_PORTS
}
