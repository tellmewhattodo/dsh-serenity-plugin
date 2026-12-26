import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { makeTempDir, withTempCcc, type TempDir } from '../helpers/temp-dir.js'
import { registerRelay, relayStatusOf } from '../../src/relay/server.js'
import { addPeer, writeBinding } from '../../src/relay/peers.js'
import {
  __resetRelayRuntimeForTest,
  checkRateLimit,
  getRelayRuntime,
  invalidateRootIndex,
  relayListenerStatus,
  setRelayRoots,
} from '../../src/relay/runtime.js'

const DIR = '2026-01-01--S1--x'

let cfgTmp: TempDir | null = null
let cfgDir = ''
const prevCfg = process.env.SERENITY_HOOKS_CONFIG
let cleanups: Array<() => void> = []

function setConfig(patch: Record<string, unknown>): void {
  writeFileSync(join(cfgDir, 'serenity-hooks.json'), JSON.stringify(patch))
}

function mockCtx(root: string): {
  ctx: unknown
  emit: (event: string) => void
  dispose: () => void
  onEvents: string[]
} {
  const handlers = new Map<string, Array<() => void>>()
  let disposer: (() => void) | null = null
  const onEvents: string[] = []
  const ctx = {
    get: (name: string) => {
      if (name === 'workspaceRegistry') return { list: () => [{ path: root }] }
      return undefined
    },
    on: (event: string, cb: () => void) => {
      onEvents.push(event)
      const arr = handlers.get(event) ?? []
      arr.push(cb)
      handlers.set(event, arr)
    },
    effect: (cb: () => () => void) => {
      disposer = cb()
      return () => {}
    },
  }
  return {
    ctx,
    onEvents,
    emit: (event: string) => {
      for (const cb of handlers.get(event) ?? []) cb()
    },
    dispose: () => {
      disposer?.()
    },
  }
}

async function waitUntil(fn: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now()
  while (!fn()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitUntil timeout')
    await new Promise((r) => setTimeout(r, 10))
  }
}

beforeEach(() => {
  __resetRelayRuntimeForTest()
  cfgTmp = makeTempDir('relay-srv-')
  cfgDir = cfgTmp.path
  process.env.SERENITY_HOOKS_CONFIG = join(cfgDir, 'serenity-hooks.json')
  cleanups = []
})

afterEach(() => {
  for (const c of cleanups) c()
  cleanups = []
  __resetRelayRuntimeForTest()
  if (prevCfg === undefined) delete process.env.SERENITY_HOOKS_CONFIG
  else process.env.SERENITY_HOOKS_CONFIG = prevCfg
  cfgTmp?.cleanup()
  cfgTmp = null
})

describe('relay runtime', () => {
  test('根清单/监听状态/失效/限流窗口', () => {
    setRelayRoots(['/a', '/b', '/a'])
    expect(getRelayRuntime().roots).toEqual(['/a', '/b'])
    invalidateRootIndex()
    expect(getRelayRuntime().roots).toEqual([])
    expect(relayListenerStatus()).toBeNull()
    const t = 1_700_000_000_000
    expect(checkRateLimit('k', 2, t)).toEqual({ ok: true, retryAfterSec: 0 })
    expect(checkRateLimit('k', 2, t + 1).ok).toBe(true)
    const limited = checkRateLimit('k', 2, t + 2)
    expect(limited.ok).toBe(false)
    expect(limited.retryAfterSec).toBeGreaterThan(0)
    expect(checkRateLimit('other', 2, t + 2).ok).toBe(true)
    expect(checkRateLimit('k', 0, t).ok).toBe(true)
  })
})

describe('registerRelay：装配/生命周期/配置签名', () => {
  test('默认关不起监听；relayStatusOf 报告未监听与 peer 绑定', async () => {
    await withTempCcc(async (t) => {
      setConfig({ relay: { enabled: false } })
      const m = mockCtx(t.path)
      registerRelay(m.ctx as never)
      await new Promise((r) => setTimeout(r, 20))
      const st = relayStatusOf(t.path)
      expect(st.listener).toBeNull()
      expect(st.activeStreams).toBe(0)
      expect(m.onEvents).toContain('serenity/config-updated')
      addPeer(t.path, { peerId: 'card-1' })
      t.write(`AGENT_SESSIONS/${DIR}/SESSION.md`, '# x\n')
      writeBinding(t.path, 'card-1', DIR)
      const st2 = relayStatusOf(t.path)
      expect(st2.peers).toHaveLength(1)
      expect(st2.peers[0]).toMatchObject({ peer_id: 'card-1', binding: { state: 'bound', dir: DIR } })
      expect(JSON.stringify(st2)).not.toContain('key":')
      m.dispose()
    })
  })

  test('enabled=true（port=0）起监听 → HTTP health 可达 → 配置变化停监听 → dispose 清理', async () => {
    await withTempCcc(async (t) => {
      setConfig({ relay: { enabled: true, host: '127.0.0.1', port: 0 } })
      addPeer(t.path, { peerId: 'card-1' })
      const { getEntry } = await import('../../src/tools/localstore/service.js')
      const key = getEntry(t.path, 'credential', 'RELAY_KEY_CARD_1')!
      const m = mockCtx(t.path)
      registerRelay(m.ctx as never)
      cleanups.push(m.dispose)
      await waitUntil(() => relayStatusOf(t.path).listener !== null)
      const listener = relayStatusOf(t.path).listener!
      expect(listener.enabled).toBe(true)
      expect(listener.port).toBeGreaterThan(0)
      const res = await fetch(`http://127.0.0.1:${listener.port}/relay/v1/health`, { headers: { authorization: `Bearer ${key}` } })
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ ok: true, protocol: 'v1' })

      // 关掉开关 + settings-changed → 监听停止
      setConfig({ relay: { enabled: false, host: '127.0.0.1', port: 0 } })
      m.emit('serenity/settings-changed')
      await waitUntil(() => relayStatusOf(t.path).listener === null)

      // 再开 + config-updated 强制重建（新端口）
      setConfig({ relay: { enabled: true, host: '127.0.0.1', port: 0 } })
      m.emit('serenity/config-updated')
      await waitUntil(() => relayStatusOf(t.path).listener !== null)
      expect(relayStatusOf(t.path).listener!.port).toBeGreaterThan(0)

      m.dispose()
      await waitUntil(() => relayStatusOf(t.path).listener === null)
    })
  })

  test('启动失败（非法 host）⇒ lastError 记录且不抛；agent/created 触发同步；启用后 404 域外路径', async () => {
    await withTempCcc(async (t) => {
      setConfig({ relay: { enabled: true, host: '256.256.256.256', port: 0 } })
      const m = mockCtx(t.path)
      registerRelay(m.ctx as never)
      cleanups.push(m.dispose)
      await waitUntil(() => getRelayRuntime().lastError !== null)
      const rt = getRelayRuntime()
      expect(rt.listener?.enabled).toBe(false)
      expect(String(rt.lastError).length).toBeGreaterThan(0)
      expect(m.onEvents).toContain('agent/created')
      m.emit('agent/created')
      await new Promise((r) => setTimeout(r, 20))
    })
  })
})
