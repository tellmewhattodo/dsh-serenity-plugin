/**
 * client/trajectory-catalog-stream.ts — 侧边栏轨迹清单的客户端订阅（typert remote stream）
 *
 * 一条常开的 `serenityTrajectory/catalog` 流取代旧的 30 秒轮询：
 *   baseline（每工作区一条）→ ready → 服务端变了就推 update（整份替换）。
 * 工作区列表变了 ⇒ 重开这条流（`request.workspaces` 随请求固定）。
 * 流断 ⇒ 保留上一轮清单并重开；挂载/流失败或超时 ⇒ 仍把就绪门打开（⛔ 不许把侧边栏永久卡在骨架上）。
 */

import type { TrajectoryCatalog, TrajectoryCatalogEntry } from './workspace/trajectory-catalog.js'

export interface TrajectoryCatalogState {
  readonly catalogs: ReadonlyMap<string, TrajectoryCatalog>
  /** 轨迹侧基线到齐（`ready` 帧或失败/超时的安全阀） */
  readonly ready: boolean
}

export const EMPTY_TRAJECTORY_CATALOG_STATE: TrajectoryCatalogState = {
  catalogs: new Map(),
  ready: false,
}

export interface TrajectoryCatalogWorkspaceRequest {
  readonly workspaceId: string
  readonly path: string
}

export type TrajectoryCatalogFrame =
  | {
    readonly kind: 'baseline' | 'update'
    readonly workspaceId: string
    readonly root: string | null
    readonly trajectories: readonly TrajectoryCatalogEntry[]
  }
  | { readonly kind: 'ready' }

/** 服务端帧 → 新状态（纯函数）：baseline/update 整份替换该工作区清单；ready 只开门。 */
export function applyTrajectoryCatalogFrame(
  state: TrajectoryCatalogState,
  rawFrame: unknown,
): TrajectoryCatalogState {
  const frame = rawFrame as Partial<TrajectoryCatalogFrame> | null | undefined
  if (frame === null || typeof frame !== 'object') return state
  if (frame.kind === 'ready') return state.ready ? state : { ...state, ready: true }
  if (frame.kind !== 'baseline' && frame.kind !== 'update') return state
  if (typeof frame.workspaceId !== 'string' || frame.workspaceId === '') return state
  const catalogs = new Map(state.catalogs)
  catalogs.set(frame.workspaceId, {
    root: typeof frame.root === 'string' && frame.root !== '' ? frame.root : null,
    trajectories: Array.isArray(frame.trajectories) ? [...frame.trajectories] : [],
  })
  return { ...state, catalogs }
}

export interface TrajectoryCatalogRuntimeOptions {
  /** 挂载手写 contribution；返回卸载函数 */
  readonly mount: () => Promise<() => Promise<void>>
  /** 打开一条流（按当前工作区列表） */
  readonly openStream: (
    request: { workspaces: readonly TrajectoryCatalogWorkspaceRequest[] },
    signal: AbortSignal,
  ) => AsyncIterable<unknown>
  readonly readWorkspaces: () => readonly TrajectoryCatalogWorkspaceRequest[]
  readonly subscribeWorkspaces: (listener: () => void) => () => void
  readonly readState: () => TrajectoryCatalogState
  readonly publish: (state: TrajectoryCatalogState) => void
  /** 流断后多久重开（默认 2 秒） */
  readonly retryDelayMs?: number
  /** 等不到首帧/ready 时多久强制开门（默认 5 秒；⛔ 不许永久卡骨架） */
  readonly readyTimeoutMs?: number
}

export interface TrajectoryCatalogRuntime {
  start: () => void
  stop: () => void
}

const DEFAULT_RETRY_DELAY_MS = 2_000
const DEFAULT_READY_TIMEOUT_MS = 5_000

/**
 * 建一个目录流运行时：管理挂载、工作区签名变化重开、断线重开与就绪门安全阀。
 * @param opts - 远端动作、工作区来源与状态读写（全部注入，测试不碰真 gateway）。
 * @returns `start()` / `stop()`（幂等）。
 */
export function createTrajectoryCatalogRuntime(opts: TrajectoryCatalogRuntimeOptions): TrajectoryCatalogRuntime {
  const retryDelayMs = opts.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS
  const readyTimeoutMs = opts.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS
  let started = false
  let disposed = false
  let generation = 0
  let unmount: (() => Promise<void>) | undefined
  let unsubscribe: (() => void) | undefined
  let abort: AbortController | undefined
  let retryTimer: ReturnType<typeof setTimeout> | undefined
  let readyTimer: ReturnType<typeof setTimeout> | undefined
  let lastSignature = ''

  const clearRetry = (): void => {
    if (retryTimer !== undefined) {
      clearTimeout(retryTimer)
      retryTimer = undefined
    }
  }
  const clearReadyTimer = (): void => {
    if (readyTimer !== undefined) {
      clearTimeout(readyTimer)
      readyTimer = undefined
    }
  }
  /** 安全阀：没等到 ready 也把门打开（空清单照常渲染普通会话） */
  const ensureReady = (): void => {
    clearReadyTimer()
    const state = opts.readState()
    if (!state.ready) opts.publish({ ...state, ready: true })
  }

  const scheduleRetry = (forGeneration: number): void => {
    if (disposed || generation !== forGeneration) return
    clearRetry()
    retryTimer = setTimeout(() => {
      retryTimer = undefined
      if (disposed || generation !== forGeneration) return
      void openGeneration()
    }, retryDelayMs)
  }

  const openGeneration = async (): Promise<void> => {
    if (disposed) return
    const current = ++generation
    abort?.abort()
    const controller = new AbortController()
    abort = controller
    const workspaces = [...opts.readWorkspaces()]
    lastSignature = signatureOf(workspaces)
    clearReadyTimer()
    readyTimer = setTimeout(() => {
      readyTimer = undefined
      if (generation === current) ensureReady()
    }, readyTimeoutMs)
    try {
      for await (const frame of opts.openStream({ workspaces }, controller.signal)) {
        if (controller.signal.aborted || generation !== current) return
        opts.publish(applyTrajectoryCatalogFrame(opts.readState(), frame))
        if (opts.readState().ready) clearReadyTimer()
      }
      // 流正常结束（服务端收尾/取消）：没进门就先开门，然后按断线重开
      if (generation === current) ensureReady()
    } catch {
      if (controller.signal.aborted || generation !== current) return
      // 流断：保留上一轮清单，稍后重开（已开门的不重置）
      ensureReady()
    }
    if (generation !== current) return
    scheduleRetry(current)
  }

  const onWorkspacesChanged = (): void => {
    if (disposed) return
    if (signatureOf(opts.readWorkspaces()) === lastSignature) return
    clearRetry()
    void openGeneration()
  }

  return {
    start: (): void => {
      if (started) return
      started = true
      disposed = false
      void (async () => {
        try {
          const disposer = await opts.mount()
          if (disposed) {
            await disposer().catch(() => {})
            return
          }
          unmount = disposer
        } catch {
          // 挂载失败（contribution 被拒 / 网关不可用）：门照开，列表照常渲染普通会话。
          // ⛔ 不开流也不重试：mount 是本运行时唯一的挂载点，重开流只会每一步都撞同一个空服务。
          ensureReady()
          return
        }
        if (disposed) return
        unsubscribe = opts.subscribeWorkspaces(onWorkspacesChanged)
        await openGeneration()
      })()
    },
    stop: (): void => {
      if (!started) return
      started = false
      disposed = true
      generation += 1
      clearRetry()
      clearReadyTimer()
      abort?.abort()
      abort = undefined
      unsubscribe?.()
      unsubscribe = undefined
      const pending = unmount
      unmount = undefined
      if (pending !== undefined) void pending().catch(() => {})
    },
  }
}

function signatureOf(workspaces: readonly TrajectoryCatalogWorkspaceRequest[]): string {
  return JSON.stringify(workspaces.map(w => `${w.workspaceId}\u0000${w.path}`))
}
