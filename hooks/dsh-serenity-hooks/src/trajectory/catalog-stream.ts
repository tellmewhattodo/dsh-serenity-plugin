/**
 * trajectory/catalog-stream.ts — 侧边栏轨迹清单的 typert remote stream（namespace `serenityTrajectory`）
 *
 * 帧模型（设计稿 docs/sidebar-trajectory-stream-design.md §3.2）：
 *   baseline（每工作区一条）→ ready → 之后只在清单变了时发 update（整份替换，不发 diff）。
 * 触发源两处：`notify()`（写动作落盘后）与 30 秒本地巡检（管不经过我们的变化：唤醒/年龄/别的轨迹建目录）。
 * 帧载荷直接复用服务端单构造点 `describeActiveTrajectories`（surface/http.ts）。
 */

import type { Context } from 'cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { cccRootForCwd } from '../kernel/ccc-roots.js'
import { describeActiveTrajectories, type TrajectoryCatalogEntry } from '../surface/http.js'

/** 巡检拍长：与旧的客户端轮询同频，只读盘不发网络。 */
const TICK_MS = 30_000

export interface TrajectoryCatalogWorkspaceRequest {
  readonly workspaceId: string
  readonly path: string
}

export interface TrajectoryCatalogRequest {
  readonly workspaces?: readonly unknown[]
}

export type TrajectoryCatalogFrame =
  | {
    readonly kind: 'baseline'
    readonly workspaceId: string
    readonly root: string | null
    readonly trajectories: readonly TrajectoryCatalogEntry[]
  }
  | {
    readonly kind: 'update'
    readonly workspaceId: string
    readonly root: string | null
    readonly trajectories: readonly TrajectoryCatalogEntry[]
  }
  | { readonly kind: 'ready' }

interface ResolvedWorkspace {
  readonly workspaceId: string
  readonly root: string | null
}

/**
 * 把请求里的工作区列表收敛成可安全使用的形状：坏条目直接丢弃（⛔ 不抛给整条流）。
 * @param request - 客户端传来的 wire 对象。
 * @returns 每个条目的 workspaceId 与其解析出的 CCC 根（非 CCC 为 null）。
 */
export function resolveCatalogWorkspaces(
  request: TrajectoryCatalogRequest,
): ResolvedWorkspace[] {
  const raw = (request as { workspaces?: unknown } | undefined)?.workspaces
  if (!Array.isArray(raw)) return []
  const out: ResolvedWorkspace[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'object' || item === null) continue
    const { workspaceId, path } = item as { workspaceId?: unknown; path?: unknown }
    if (typeof workspaceId !== 'string' || workspaceId === '') continue
    if (typeof path !== 'string' || path === '') continue
    if (seen.has(workspaceId)) continue
    seen.add(workspaceId)
    out.push({ workspaceId, root: cccRootForCwd(path) })
  }
  return out
}

/** 客户端在侧边栏操作结束后不需要自己造事件：写动作与巡检都经此把变更推出去。 */
export class SerenityTrajectoryCatalog extends TypertRemoteService {
  private readonly listeners = new Set<() => void>()

  constructor(ctx: Context) {
    super(ctx, 'serenityTrajectory', { namespace: 'serenityTrajectory' })
  }

  /**
   * 写动作落盘后立刻唤醒所有正在跑的流重算（当前清单变了才真的发帧）。
   * @returns 无。
   */
  notify(): void {
    for (const listener of [...this.listeners]) listener()
  }

  /**
   * 订阅一个或多个工作区的轨迹清单：baseline → ready → 变化时才发 update。
   * @param request - `{ workspaces: [{ workspaceId, path }] }`。
   * @param signal - 调用方生命周期；中止即结束迭代并清掉订阅。
   * @returns 帧流（纯 JSON）。
   */
  async *catalog(
    request: TrajectoryCatalogRequest,
    signal: AbortSignal,
  ): AsyncGenerator<TrajectoryCatalogFrame> {
    const workspaces = resolveCatalogWorkspaces(request)
    yield* catalogFrames(
      workspaces,
      {
        compute: (root) => this.compute(root),
        subscribe: (listener) => {
          this.listeners.add(listener)
          return () => { this.listeners.delete(listener) }
        },
        tickMs: TICK_MS,
      },
      signal,
    )
  }

  /** 读一个 CCC 根的活跃轨迹；非 CCC ⇒ 空表；读盘失败 ⇒ null（调用方决定不说话）。 */
  private compute(root: string | null): TrajectoryCatalogEntry[] | null {
    if (root === null) return []
    try {
      return describeActiveTrajectories(root, this.ctx)
    } catch {
      return null
    }
  }
}

export interface CatalogStreamDeps {
  /** 读一个 CCC 根的活跃轨迹；非 CCC ⇒ 空表；读盘失败 ⇒ null（不发帧）。 */
  readonly compute: (root: string | null) => TrajectoryCatalogEntry[] | null
  /** 注册「通知唤醒」回调；返回注销函数。 */
  readonly subscribe: (listener: () => void) => () => void
  /** 本地巡检拍长（默认 30 秒）。 */
  readonly tickMs?: number
}

/**
 * 轨迹清单的帧序列（与 Cordis 解耦，可直接测）：baseline 每工作区一条 → ready →
 * 之后每次被通知或巡检时重算，清单变了才发 update（整份替换）；signal 中止即退出。
 * @param workspaces - 已解析的工作区与 CCC 根。
 * @param deps - 取数、唤醒订阅与拍长。
 * @param signal - 生命周期。
 * @returns 帧流。
 */
export async function* catalogFrames(
  workspaces: readonly ResolvedWorkspace[],
  deps: CatalogStreamDeps,
  signal: AbortSignal,
): AsyncGenerator<TrajectoryCatalogFrame> {
  const tickMs = deps.tickMs ?? TICK_MS
  const last = new Map<string, string>()
  let wake: (() => void) | undefined
  let pendingWake = false
  const listener = (): void => {
    const pending = wake
    wake = undefined
    if (pending !== undefined) pending()
    else pendingWake = true // 还没进入等待就被通知：记下来，下一轮等待立刻返回
  }
  const detach = deps.subscribe(listener)
  const onAbort = (): void => { wake?.() }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    for (const workspace of workspaces) {
      const trajectories = deps.compute(workspace.root)
      if (trajectories === null) continue
      last.set(workspace.workspaceId, JSON.stringify(trajectories))
      yield {
        kind: 'baseline',
        workspaceId: workspace.workspaceId,
        root: workspace.root,
        trajectories,
      }
    }
    if (signal.aborted) return
    yield { kind: 'ready' }
    while (!signal.aborted) {
      await waitNext(tickMs, signal, (resume) => {
        wake = resume
        if (pendingWake) {
          pendingWake = false
          resume()
        }
        return () => {
          if (wake === resume) wake = undefined
        }
      })
      if (signal.aborted) return
      for (const workspace of workspaces) {
        const trajectories = deps.compute(workspace.root)
        // 整次重算读不到 ⇒ 不发帧、保留上一份（「读不到 ≠ 不存在」）
        if (trajectories === null) continue
        const serialized = JSON.stringify(trajectories)
        if (serialized === last.get(workspace.workspaceId)) continue
        last.set(workspace.workspaceId, serialized)
        yield {
          kind: 'update',
          workspaceId: workspace.workspaceId,
          root: workspace.root,
          trajectories,
        }
      }
    }
  } finally {
    signal.removeEventListener('abort', onAbort)
    detach()
  }
}

/**
 * 等「定时到 / notify 到 / signal 中止」三者先发生的一个。
 * @param ms - 最长等待毫秒。
 * @param signal - 中止即立刻返回。
 * @param register - 注册唤醒回调；返回注销函数。
 * @returns 等待结束后 resolve。
 */
function waitNext(
  ms: number,
  signal: AbortSignal,
  register: (resume: () => void) => () => void,
): Promise<void> {
  return new Promise((resolve) => {
    let done = false
    let unregister: () => void = () => {}
    const finish = (): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      unregister()
      signal.removeEventListener('abort', finish)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    signal.addEventListener('abort', finish, { once: true })
    unregister = register(finish)
  })
}

/**
 * tsdown（oxc）不降级 TS5 标准装饰器：`@Remote(...)` 会原样留在产物里成 JS 语法错误（探针实测）。
 * 改为手工调用协议自己的 `Remote` 装饰器，并立刻在类原型上执行它排的 initializer。
 */
function markRemoteStream(target: { prototype: object }, method: string): void {
  const prototype = target.prototype
  const decorate = (Remote as unknown as (
    options: { mode: 'stream' },
  ) => (value: unknown, context: unknown) => void)({ mode: 'stream' })
  decorate((prototype as Record<string, unknown>)[method], {
    private: false,
    static: false,
    name: method,
    addInitializer(initializer: (this: object) => void) {
      initializer.call(Object.create(prototype) as object)
    },
  })
}

markRemoteStream(SerenityTrajectoryCatalog, 'catalog')
