/**
 * trajectory-catalog-stream.test.ts — 侧边栏轨迹清单流（客户端半，`src/client/trajectory-catalog-stream.ts`）
 *
 * 判据（对应设计稿不变量）：
 *  - I4 每个工作区的 `trajectories` 整份替换（不得出现半份）；
 *  - I3 就绪门：`ready` 帧之后才 `ready: true`；等不到就由安全阀开门（⛔ 不许永久卡骨架）；
 *  - 工作区列表变了才重开（签名相同 ⛔ 不重开）；
 *  - 流断：保留上一轮清单，隔 `retryDelayMs` 重开；挂载失败 ⇒ 门照开（普通会话仍能渲染）。
 *
 * ⛔ 不碰真 gateway：`mount`／`openStream` 全部注入。
 */
import { describe, expect, it } from 'vitest'
import {
  applyTrajectoryCatalogFrame, createTrajectoryCatalogRuntime, EMPTY_TRAJECTORY_CATALOG_STATE,
  type TrajectoryCatalogState, type TrajectoryCatalogWorkspaceRequest,
} from '../src/client/trajectory-catalog-stream.js'
import type { TrajectoryCatalogEntry } from '../src/client/workspace/trajectory-catalog.js'

function entry(over: Partial<TrajectoryCatalogEntry> = {}): TrajectoryCatalogEntry {
  return {
    dirName: '2026-12-17--S1--甲', code: 'S1', name: '甲', carrierSessionId: 's1',
    carrierAlive: true, ageDays: 1, hasSessionMd: true, ...over,
  }
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function waitFor(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timeout')
    await delay(2)
  }
}

/** 一条发给定帧后挂住直到中止的流（模拟常开的流）。 */
function hangingStream(frames: readonly unknown[]) {
  return (signal: AbortSignal): AsyncIterable<unknown> => (async function* () {
    for (const frame of frames) yield frame
    await new Promise<void>((resolve) => {
      if (signal.aborted) { resolve(); return }
      signal.addEventListener('abort', () => { resolve() }, { once: true })
    })
  })()
}

describe('applyTrajectoryCatalogFrame —— 纯帧归约', () => {
  it('baseline 放进该工作区清单（root:null 也照放 = 非 CCC 的确定回答）', () => {
    const state = applyTrajectoryCatalogFrame(EMPTY_TRAJECTORY_CATALOG_STATE, {
      kind: 'baseline', workspaceId: 'w1', root: '/ccc', trajectories: [entry()],
    })
    expect(state.catalogs.get('w1')?.root).toBe('/ccc')
    expect(state.catalogs.get('w1')?.trajectories).toHaveLength(1)
    expect(state.ready, 'baseline 不是 ready').toBe(false)
    const plain = applyTrajectoryCatalogFrame(state, {
      kind: 'baseline', workspaceId: 'w2', root: null, trajectories: [],
    })
    expect(plain.catalogs.get('w2')?.root).toBeNull()
  })

  it('🔴 I4 update 整份替换（不是追加、不是合并）', () => {
    const first = applyTrajectoryCatalogFrame(EMPTY_TRAJECTORY_CATALOG_STATE, {
      kind: 'baseline', workspaceId: 'w1', root: '/ccc', trajectories: [entry(), entry({ code: 'S2', carrierSessionId: 's2', dirName: 'd2' })],
    })
    expect(first.catalogs.get('w1')?.trajectories).toHaveLength(2)
    const next = applyTrajectoryCatalogFrame(first, {
      kind: 'update', workspaceId: 'w1', root: '/ccc', trajectories: [entry({ code: 'S3', carrierSessionId: 's3', dirName: 'd3' })],
    })
    expect(next.catalogs.get('w1')?.trajectories.map(t => t.code)).toEqual(['S3'])
    expect(next.catalogs.get('w1')?.trajectories, '旧的两条不许残留').toHaveLength(1)
  })

  it('ready 只开门；已开过门不产生新状态对象', () => {
    const opened = applyTrajectoryCatalogFrame(EMPTY_TRAJECTORY_CATALOG_STATE, { kind: 'ready' })
    expect(opened.ready).toBe(true)
    expect(applyTrajectoryCatalogFrame(opened, { kind: 'ready' }), '第二次 ready 不该刷状态').toBe(opened)
  })

  it('坏帧忽略（null / 未知 kind / 缺 workspaceId / trajectories 非数组 ⇒ 空清单）', () => {
    const base = applyTrajectoryCatalogFrame(EMPTY_TRAJECTORY_CATALOG_STATE, {
      kind: 'baseline', workspaceId: 'w1', root: '/ccc', trajectories: [entry()],
    })
    expect(applyTrajectoryCatalogFrame(base, null)).toBe(base)
    expect(applyTrajectoryCatalogFrame(base, { kind: 'nope' })).toBe(base)
    expect(applyTrajectoryCatalogFrame(base, { kind: 'baseline', workspaceId: '', root: null, trajectories: [] })).toBe(base)
    const cleaned = applyTrajectoryCatalogFrame(base, { kind: 'update', workspaceId: 'w1', root: '/ccc', trajectories: 'oops' })
    expect(cleaned.catalogs.get('w1')?.trajectories).toEqual([])
  })
})

describe('createTrajectoryCatalogRuntime —— 订阅生命周期', () => {
  it('baseline → ready 帧照序落在快照里；stop() 卸载 mount', async () => {
    let state: TrajectoryCatalogState = EMPTY_TRAJECTORY_CATALOG_STATE
    let unmounted = 0
    const runtime = createTrajectoryCatalogRuntime({
      mount: async () => async () => { unmounted += 1 },
      openStream: (_request, signal) => hangingStream([
        { kind: 'baseline', workspaceId: 'w1', root: '/ccc', trajectories: [entry()] },
        { kind: 'baseline', workspaceId: 'w2', root: null, trajectories: [] },
        { kind: 'ready' },
      ])(signal),
      readWorkspaces: () => [{ workspaceId: 'w1', path: '/ccc' }, { workspaceId: 'w2', path: '/plain' }],
      subscribeWorkspaces: () => () => {},
      readState: () => state,
      publish: (next) => { state = next },
      retryDelayMs: 10_000,
      readyTimeoutMs: 10_000,
    })
    runtime.start()
    await waitFor(() => state.ready && state.catalogs.size === 2)
    expect(state.catalogs.get('w1')?.root).toBe('/ccc')
    expect(state.catalogs.get('w2')?.root).toBeNull()
    expect(state.catalogs.get('w1')?.trajectories).toHaveLength(1)
    runtime.stop()
    await waitFor(() => unmounted === 1)
  })

  it('🔴 工作区签名变了才重开（同签名 ⛔ 不重开）', async () => {
    let state: TrajectoryCatalogState = EMPTY_TRAJECTORY_CATALOG_STATE
    let workspaces: readonly TrajectoryCatalogWorkspaceRequest[] = [{ workspaceId: 'w1', path: '/ccc' }]
    let listener: (() => void) | undefined
    let opens = 0
    const runtime = createTrajectoryCatalogRuntime({
      mount: async () => async () => {},
      openStream: (_request, signal) => { opens += 1; return hangingStream([])(signal) },
      readWorkspaces: () => workspaces,
      subscribeWorkspaces: (l) => { listener = l; return () => { listener = undefined } },
      readState: () => state,
      publish: (next) => { state = next },
      retryDelayMs: 10_000,
      readyTimeoutMs: 10_000,
    })
    runtime.start()
    await waitFor(() => opens === 1)
    expect(listener, 'mount 之后必须订阅工作区变化').toBeDefined()
    listener?.()
    await delay(20)
    expect(opens, '签名没变不许重开').toBe(1)
    workspaces = [{ workspaceId: 'w1', path: '/ccc' }, { workspaceId: 'w2', path: '/plain' }]
    listener?.()
    await waitFor(() => opens === 2)
    runtime.stop()
  })

  it('🔴 流断：保留上一轮清单并隔 retryDelayMs 重开（断线不是清空）', async () => {
    let state: TrajectoryCatalogState = EMPTY_TRAJECTORY_CATALOG_STATE
    let opens = 0
    const runtime = createTrajectoryCatalogRuntime({
      mount: async () => async () => {},
      openStream: (_request, signal) => (async function* () {
        opens += 1
        if (opens === 1) {
          yield { kind: 'baseline', workspaceId: 'w1', root: '/ccc', trajectories: [entry()] }
          throw new Error('carrier lost')
        }
        yield { kind: 'baseline', workspaceId: 'w1', root: '/ccc', trajectories: [entry(), entry({ code: 'S2', carrierSessionId: 's2', dirName: 'd2' })] }
        yield { kind: 'ready' }
        await new Promise<void>((resolve) => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
      })(),
      readWorkspaces: () => [{ workspaceId: 'w1', path: '/ccc' }],
      subscribeWorkspaces: () => () => {},
      readState: () => state,
      publish: (next) => { state = next },
      retryDelayMs: 10,
      readyTimeoutMs: 10_000,
    })
    runtime.start()
    await waitFor(() => opens === 1 && state.catalogs.get('w1')?.trajectories.length === 1)
    expect(state.catalogs.has('w1'), '断线后上一轮清单必须留着').toBe(true)
    await waitFor(() => opens === 2)
    await waitFor(() => state.catalogs.get('w1')?.trajectories.length === 2 && state.ready)
    runtime.stop()
  })

  it('🔴 挂载失败（网关不可用）⇒ 门照开、普通会话照常渲染，⛔ 不卡骨架', async () => {
    let state: TrajectoryCatalogState = EMPTY_TRAJECTORY_CATALOG_STATE
    let opens = 0
    const runtime = createTrajectoryCatalogRuntime({
      mount: async () => { throw new Error('no gateway') },
      openStream: (_request, signal) => { opens += 1; return hangingStream([])(signal) },
      readWorkspaces: () => [],
      subscribeWorkspaces: () => () => {},
      readState: () => state,
      publish: (next) => { state = next },
      retryDelayMs: 10_000,
      readyTimeoutMs: 10_000,
    })
    runtime.start()
    await waitFor(() => state.ready)
    expect(opens, '挂不上就不该开流').toBe(0)
    expect(state.catalogs.size).toBe(0)
    runtime.stop()
  })

  it('🔴 等不到 ready ⇒ 安全阀超时开门（⛔ 永久骨架）', async () => {
    let state: TrajectoryCatalogState = EMPTY_TRAJECTORY_CATALOG_STATE
    const runtime = createTrajectoryCatalogRuntime({
      mount: async () => async () => {},
      openStream: (_request, signal) => hangingStream([])(signal),
      readWorkspaces: () => [{ workspaceId: 'w1', path: '/ccc' }],
      subscribeWorkspaces: () => () => {},
      readState: () => state,
      publish: (next) => { state = next },
      retryDelayMs: 10_000,
      readyTimeoutMs: 15,
    })
    runtime.start()
    await waitFor(() => state.ready)
    runtime.stop()
  })

  it('stop() 取消订阅并中止在开流（之后工作区变化不再重开）', async () => {
    let state: TrajectoryCatalogState = EMPTY_TRAJECTORY_CATALOG_STATE
    let listener: (() => void) | undefined
    let unsubscribed = 0
    let opens = 0
    let aborted = 0
    let workspaces: readonly TrajectoryCatalogWorkspaceRequest[] = [{ workspaceId: 'w1', path: '/ccc' }]
    const runtime = createTrajectoryCatalogRuntime({
      mount: async () => async () => {},
      openStream: (_request, signal) => {
        opens += 1
        signal.addEventListener('abort', () => { aborted += 1 }, { once: true })
        return hangingStream([])(signal)
      },
      readWorkspaces: () => workspaces,
      subscribeWorkspaces: (l) => { listener = l; return () => { unsubscribed += 1 } },
      readState: () => state,
      publish: (next) => { state = next },
      retryDelayMs: 10_000,
      readyTimeoutMs: 10_000,
    })
    runtime.start()
    await waitFor(() => opens === 1)
    runtime.stop()
    expect(unsubscribed).toBe(1)
    await waitFor(() => aborted === 1)
    workspaces = [{ workspaceId: 'w2', path: '/plain' }]
    listener?.()
    await delay(20)
    expect(opens, 'stop 之后不许再开流').toBe(1)
  })
})
