/**
 * catalog-stream.test.ts — 侧边栏轨迹清单的 typert remote stream 服务端
 *
 * 覆盖三面：
 *   ① `resolveCatalogWorkspaces`：坏条目丢弃、CCC 根解析、非 CCC ⇒ null
 *   ② `catalogFrames`：baseline → ready → 变了才发 update；同值/读不到/读盘失败都不发帧；notify 与巡检两条唤醒路
 *   ③ `SerenityTrajectoryCatalog`：手工 Remote 装饰标记（`remoteMethods` 读出 `mode:'stream'`）
 */
import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import { makeTempCcc, makeTempDir, type TempDir } from './helpers/temp-dir.js'
import {
  SerenityTrajectoryCatalog, catalogFrames, resolveCatalogWorkspaces,
  type CatalogStreamDeps, type TrajectoryCatalogFrame,
} from '../src/trajectory/catalog-stream.js'
import type { TrajectoryCatalogEntry } from '../src/surface/http.js'

let cccDir: TempDir
let plainDir: TempDir
let ccc: string
let plain: string

beforeEach(() => {
  cccDir = makeTempCcc('hooks-cat-ccc-')
  plainDir = makeTempDir('hooks-cat-plain-')
  ccc = cccDir.path
  plain = plainDir.path
})

afterEach(() => {
  cccDir.cleanup()
  plainDir.cleanup()
})

function entry(dirName: string, extra: Partial<TrajectoryCatalogEntry> = {}): TrajectoryCatalogEntry {
  return {
    dirName,
    code: dirName,
    name: dirName,
    carrierSessionId: null,
    carrierAlive: null,
    ageDays: 0,
    hasSessionMd: true,
    cro: false,
    hasPrompt: false,
    resident: false,
    pinned: false,
    ...extra,
  }
}

/** 取下一帧；`ms` 内没有帧则判超时（用来证「此刻不该有帧」）。 */
async function nextFrame(
  iterator: AsyncIterator<TrajectoryCatalogFrame>,
  ms = 500,
): Promise<TrajectoryCatalogFrame | 'timeout'> {
  const timeout = new Promise<'timeout'>((resolve) => { setTimeout(() => resolve('timeout'), ms) })
  return Promise.race([iterator.next().then((r) => r.value as TrajectoryCatalogFrame), timeout])
}

describe('resolveCatalogWorkspaces', () => {
  it('坏请求 / 坏条目直接丢弃；CCC 工作区解析出根，非 CCC 工作区 root:null', () => {
    expect(resolveCatalogWorkspaces({})).toEqual([])
    expect(resolveCatalogWorkspaces({ workspaces: [] as unknown[] as never })).toEqual([])
    expect(resolveCatalogWorkspaces(undefined as never)).toEqual([])
    const out = resolveCatalogWorkspaces({
      workspaces: [
        null,
        { workspaceId: '', path: ccc },
        { workspaceId: 'w0' },
        { workspaceId: 'w1', path: '' },
        { workspaceId: 'w1', path: ccc },
        { workspaceId: 'w1', path: plain },
        { workspaceId: 'w2', path: plain },
        { workspaceId: 'w3', path: ccc },
      ],
    })
    expect(out).toEqual([
      { workspaceId: 'w1', root: ccc },
      { workspaceId: 'w2', root: null },
      { workspaceId: 'w3', root: ccc },
    ])
  })
})

describe('catalogFrames —— baseline / ready / 变了才 update', () => {
  function harness(values: Array<Record<string, TrajectoryCatalogEntry[] | null>>) {
    const listeners = new Set<() => void>()
    let value: TrajectoryCatalogEntry[] | null = values[0]![ccc] ?? null
    const deps: CatalogStreamDeps = {
      compute: (root) => (root === null ? [] : value),
      subscribe: (listener) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      tickMs: 60_000,
    }
    return {
      deps,
      setValue: (next: TrajectoryCatalogEntry[] | null): void => { value = next },
      wake: () => { for (const l of [...listeners]) l() },
      listeners,
    }
  }

  it('两条工作区各一条 baseline（非 CCC 为空表）→ ready；同值重算不发帧；变值发 update；读不到/读盘失败都不发', async () => {
    const first = entry('2026-12-17--a--A', { carrierSessionId: 's1' })
    const changed = entry('2026-12-17--a--A', { carrierSessionId: 's1', pinned: true })
    const h = harness([{ [ccc]: [first] }])
    const abort = new AbortController()
    const it = catalogFrames(
      [{ workspaceId: 'w1', root: ccc }, { workspaceId: 'w2', root: null }],
      h.deps,
      abort.signal,
    )

    expect(await nextFrame(it)).toMatchObject({ kind: 'baseline', workspaceId: 'w1', root: ccc, trajectories: [first] })
    expect(await nextFrame(it)).toMatchObject({ kind: 'baseline', workspaceId: 'w2', root: null, trajectories: [] })
    expect(await nextFrame(it)).toEqual({ kind: 'ready' })

    // 同值重算：唤醒一次，不发帧（下一次唤醒出的 update 才是第一帧）
    h.wake()
    await new Promise((r) => { setTimeout(r, 30) })

    // 值变了
    h.setValue([changed])
    h.wake()
    const update = await nextFrame(it)
    expect(update).toMatchObject({ kind: 'update', workspaceId: 'w1', root: ccc })
    expect((update as { trajectories: TrajectoryCatalogEntry[] }).trajectories[0]?.pinned).toBe(true)

    // w1 读盘失败（null）且 w2 非 CCC：不发帧
    h.setValue(null)
    h.wake()
    await new Promise((r) => { setTimeout(r, 30) })
    abort.abort()
    const done = await it.next()
    expect(done.done).toBe(true)
    expect(h.listeners.size, '流结束后必须摘掉唤醒订阅').toBe(0)
  })

  it('巡检到点也会重算（tickMs 小）：不等 notify 也能收到 update', async () => {
    let value = entry('2026-12-17--b--B')
    const deps: CatalogStreamDeps = {
      compute: (root) => (root === null ? [] : [value]),
      subscribe: () => () => {},
      tickMs: 10,
    }
    const abort = new AbortController()
    const it = catalogFrames([{ workspaceId: 'w1', root: ccc }], deps, abort.signal)
    expect(await nextFrame(it)).toMatchObject({ kind: 'baseline' })
    expect(await nextFrame(it)).toEqual({ kind: 'ready' })
    value = entry('2026-12-17--b--B', { pinned: true })
    const update = await nextFrame(it)
    expect(update).toMatchObject({ kind: 'update', workspaceId: 'w1' })
    abort.abort()
    await it.next()
  })
})

describe('SerenityTrajectoryCatalog', () => {
  it('手工 Remote 装饰写入与语法版相同的原型标记（mode: stream / direct）', () => {
    const ctx = new Context()
    const service = new SerenityTrajectoryCatalog(ctx)
    expect(remoteMethods(service)).toEqual([
      { method: 'catalog', mode: 'stream', invocation: { kind: 'direct' } },
    ])
  })
})
