import { describe, expect, it, vi } from 'vitest'
import { registerBoundSessionNoCompaction } from '../src/seams/no-compaction.js'
import { withTempCcc, type TempDir } from './helpers/temp-dir.js'

type Handler = (...args: never[]) => unknown

/** 记录两个自动入口是否被调用；手动 compactNow 故意保留原样。 */
class FakeCompactionEngine {
  ifNeededCalls: Array<{ agent: unknown; trigger: unknown }> = []
  pressureCalls: Array<{ agent: unknown; header: unknown; requireBelow: unknown }> = []

  async compactIfNeeded(agent: unknown, trigger: unknown, _signal: AbortSignal): Promise<unknown> {
    this.ifNeededCalls.push({ agent, trigger })
    return { kind: 'if-needed' }
  }

  async compactPressure(
    agent: unknown,
    header: unknown,
    _signal: AbortSignal,
    requireBelow: boolean,
  ): Promise<unknown> {
    this.pressureCalls.push({ agent, header, requireBelow })
    return { kind: 'pressure' }
  }

  async compactNow(): Promise<unknown> {
    return { kind: 'manual' }
  }
}

function setup(options: {
  engine?: FakeCompactionEngine | null
  presetsAvailable?: boolean
} = {}): {
  engine: FakeCompactionEngine
  handlers: Map<string, Handler[]>
  fire: (name: string, ...args: unknown[]) => Promise<void>
  ctx: { on: (name: string, fn: Handler) => void; get: (name: string) => unknown }
} {
  const engine = options.engine === undefined ? new FakeCompactionEngine() : options.engine
  const handlers = new Map<string, Handler[]>()
  const ctx = {
    on: (name: string, fn: Handler) => {
      const list = handlers.get(name) ?? []
      list.push(fn)
      handlers.set(name, list)
    },
    get: (name: string) => {
      if (name !== 'agentPresets' || options.presetsAvailable === false) return undefined
      return {
        serviceFor: (_agent: unknown, serviceName: string) =>
          serviceName === 'compaction' ? engine : undefined,
      }
    },
  }
  registerBoundSessionNoCompaction(ctx as never)
  const fire = async (name: string, ...args: unknown[]): Promise<void> => {
    for (const handler of handlers.get(name) ?? []) {
      await (handler as (...a: unknown[]) => unknown)(...args)
    }
  }
  return { engine: engine as FakeCompactionEngine, handlers, fire, ctx }
}

function agentAt(cwd: string, sessionId: string): {
  session: { id: string; header: { cwd: string } }
} {
  return { session: { id: sessionId, header: { cwd } } }
}

function bind(t: TempDir, dirName: string, sessionId: string): void {
  t.write(
    `AGENT_SESSIONS/${dirName}/current.dsh_session_bind`,
    JSON.stringify({ sessionId, at: 1, action: 'activate' }),
  )
}

describe('绑定轨迹的会话不自动压缩', () => {
  it('绑定会话：两条自动入口都短路为 null，且不触原实现；手动 compactNow 仍可用', async () => {
    await withTempCcc(async (t) => {
      bind(t, '2026-01-01--S001--test', 'sess-bound')
      const { engine, fire } = setup()
      const agent = agentAt(t.path, 'sess-bound')
      await fire('agent/created', { agent })

      const signal = new AbortController().signal
      expect(await engine.compactIfNeeded(agent, 'pressure', signal)).toBeNull()
      expect(await engine.compactIfNeeded(agent, 'context-overflow', signal)).toBeNull()
      expect(await engine.compactPressure(agent, {}, signal, false)).toBeNull()
      expect(engine.ifNeededCalls).toHaveLength(0)
      expect(engine.pressureCalls).toHaveLength(0)

      expect(await engine.compactNow()).toEqual({ kind: 'manual' })
    })
  })

  it('正控：同一引擎上的未绑定会话仍走原实现（判定逐 agent，不是逐引擎）', async () => {
    await withTempCcc(async (t) => {
      bind(t, '2026-01-01--S001--test', 'sess-bound')
      const { engine, fire } = setup()
      const bound = agentAt(t.path, 'sess-bound')
      const unbound = agentAt(t.path, 'sess-unbound')
      await fire('agent/created', { agent: bound })
      await fire('agent/created', { agent: unbound })

      const signal = new AbortController().signal
      expect(await engine.compactIfNeeded(unbound, 'pressure', signal)).toEqual({ kind: 'if-needed' })
      expect(await engine.compactPressure(unbound, {}, signal, true)).toEqual({ kind: 'pressure' })
      expect(engine.ifNeededCalls).toHaveLength(1)
      expect(engine.pressureCalls).toHaveLength(1)
    })
  })

  it('运行中新建绑定：下一次自动压缩立刻被拦截（逐次查绑定，不缓存旧答案）', async () => {
    await withTempCcc(async (t) => {
      const { engine, fire } = setup()
      const agent = agentAt(t.path, 'sess-later')
      await fire('agent/created', { agent })

      const signal = new AbortController().signal
      expect(await engine.compactIfNeeded(agent, 'pressure', signal)).toEqual({ kind: 'if-needed' })
      bind(t, '2026-01-01--S001--test', 'sess-later')
      expect(await engine.compactIfNeeded(agent, 'pressure', signal)).toBeNull()
      expect(engine.ifNeededCalls).toHaveLength(1)
    })
  })

  it('同一引擎重复装配不重复包装（函数身份不变）', async () => {
    await withTempCcc(async (t) => {
      const { engine, fire } = setup()
      const agent = agentAt(t.path, 'sess-bound')
      await fire('agent/created', { agent })
      const patchedIfNeeded = engine.compactIfNeeded
      const patchedPressure = engine.compactPressure
      await fire('agent/created', { agent })
      expect(engine.compactIfNeeded).toBe(patchedIfNeeded)
      expect(engine.compactPressure).toBe(patchedPressure)
    })
  })

  it('兜底挂载点 agent/status=running 也能装上拦截；agent/pre-step 原样委托 next()', async () => {
    await withTempCcc(async (t) => {
      bind(t, '2026-01-01--S001--test', 'sess-bound')
      const { engine, fire, handlers } = setup()
      const agent = agentAt(t.path, 'sess-bound')
      await fire('agent/status', { agent, status: 'running' })
      expect(await engine.compactIfNeeded(agent, 'pressure', new AbortController().signal)).toBeNull()

      const decision = { kind: 'continue' }
      const next = vi.fn(() => decision)
      const preStep = handlers.get('agent/pre-step') ?? []
      expect(preStep).toHaveLength(1)
      const out = await (preStep[0] as (...a: unknown[]) => unknown)({ agent }, next)
      expect(out).toBe(decision)
      expect(next).toHaveBeenCalledTimes(1)
    })
  })

  it('agentPresets 服务缺失：不抛错，原压缩照常（可降级）', async () => {
    await withTempCcc(async (t) => {
      bind(t, '2026-01-01--S001--test', 'sess-bound')
      const { engine, fire } = setup({ presetsAvailable: false })
      const agent = agentAt(t.path, 'sess-bound')
      await fire('agent/created', { agent })
      expect(await engine.compactIfNeeded(agent, 'pressure', new AbortController().signal)).toEqual({
        kind: 'if-needed',
      })
    })
  })

  it('引擎缺 compactPressure：仍拦 compactIfNeeded，并只告警一次', async () => {
    await withTempCcc(async (t) => {
      bind(t, '2026-01-01--S001--test', 'sess-bound')
      const engine = new FakeCompactionEngine() as FakeCompactionEngine & {
        compactPressure?: undefined
      }
      Object.defineProperty(engine, 'compactPressure', { value: undefined, configurable: true })
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const { fire } = setup({ engine })
        const agent = agentAt(t.path, 'sess-bound')
        await fire('agent/created', { agent })
        await fire('agent/created', { agent })
        expect(await engine.compactIfNeeded(agent, 'pressure', new AbortController().signal)).toBeNull()
        expect(warn).toHaveBeenCalledTimes(1)
        expect(String(warn.mock.calls[0]?.[0])).toContain('compactPressure')
      } finally {
        warn.mockRestore()
      }
    })
  })

  it('subagent 会话（owner 2026-12-16）：不被拦截，走宿主原生压缩', async () => {
    await withTempCcc(async (t) => {
      bind(t, '2026-01-01--S001--test', 'sess-main')
      const { engine, fire } = setup()
      const sub = {
        session: { id: 'sess-sub', header: { cwd: t.path, origin: 'subagent', delegationDepth: 1 } },
      }
      await fire('agent/created', { agent: sub })
      const signal = new AbortController().signal
      expect(await engine.compactIfNeeded(sub, 'pressure', signal)).toEqual({ kind: 'if-needed' })
      expect(await engine.compactPressure(sub, {}, signal, true)).toEqual({ kind: 'pressure' })
      expect(engine.ifNeededCalls).toHaveLength(1)
      expect(engine.pressureCalls).toHaveLength(1)
    })
  })
})
