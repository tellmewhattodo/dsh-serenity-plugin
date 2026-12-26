/**
 * trajectory/reconstruct-guard.test.ts — 交接（reconstruct）遇未完成 subagent 的守卫判据
 *
 * owner 2026-12-23 令：1000m 交接时仍有 subagent 在跑 ⇒ 不硬性重建。
 * 判据三态：none / running / unknown（服务缺失、读失败、诊断项、超时）。
 */

import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  hasRunningSubagentDescendants,
  SUBAGENT_GUARD_TIMEOUT_MS,
} from '../../src/trajectory/reconstruct-guard.js'
import {
  performReconstruct,
  __resetPendingReconstructForTest,
  __resetReconstructDiagForTest,
} from '../../src/trajectory/reconstruct.js'
import { withTempCcc } from '../helpers/temp-dir.js'

function ctxWith(impl: ((signal?: AbortSignal) => Promise<unknown>) | undefined): unknown {
  return {
    get: (n: string) => n === 'subagents' && impl !== undefined
      ? { listDescendants: (_root: string, signal?: AbortSignal) => impl(signal) }
      : undefined,
  }
}

interface LiveRow {
  id: string
  header: { origin?: string; parentSession?: string }
}

/**
 * 快路径（sessions.list + header.parentSession 链）。
 * 传 `descendants` 时若快路径仍调到 listDescendants 就抛错——用来钉「快路径不落慢路径」。
 */
function ctxWithLive(
  sessions: { list?: () => unknown } | undefined,
  descendants?: () => Promise<unknown>,
): unknown {
  return {
    get: (n: string) => {
      if (n === 'sessions') return sessions
      if (n === 'subagents' && descendants !== undefined) {
        return { listDescendants: () => descendants() }
      }
      return undefined
    },
  }
}

const liveCtx = (rows: LiveRow[]): unknown => ctxWithLive({ list: () => rows })

afterEach(() => {
  __resetPendingReconstructForTest()
  __resetReconstructDiagForTest()
  vi.useRealTimers()
})

describe('reconstruct-guard: 三态判定', () => {
  it('无后代（[]）⇒ none', async () => {
    const r = await hasRunningSubagentDescendants(ctxWith(async () => []), 's-parent')
    expect(r.state).toBe('none')
    expect([...r.running]).toEqual([])
  })

  it('只有 inactive 后代 ⇒ none', async () => {
    const r = await hasRunningSubagentDescendants(
      ctxWith(async () => [{ kind: 'child', id: 'sub-1', activity: 'inactive' }]),
      's-parent',
    )
    expect(r.state).toBe('none')
  })

  it('有 running 后代 ⇒ running，并列出其 session id', async () => {
    const r = await hasRunningSubagentDescendants(
      ctxWith(async () => [
        { kind: 'child', id: 'sub-1', activity: 'running' },
        { kind: 'child', id: 'sub-2', activity: 'inactive' },
        { kind: 'child', id: 'sub-3', activity: 'running' },
      ]),
      's-parent',
    )
    expect(r.state).toBe('running')
    expect([...r.running]).toEqual(['sub-1', 'sub-3'])
  })

  it('诊断项（unavailable/corrupt）⇒ unknown（树可能不完整）', async () => {
    const r = await hasRunningSubagentDescendants(
      ctxWith(async () => [{ kind: 'diagnostic', id: 'sub-x', reason: 'unavailable' }]),
      's-parent',
    )
    expect(r.state).toBe('unknown')
    expect(r.detail).toContain('diagnostic=1')
  })

  it('诊断项 ＋ running 同行 ⇒ unknown，但仍列出 running id', async () => {
    const r = await hasRunningSubagentDescendants(
      ctxWith(async () => [
        { kind: 'child', id: 'sub-1', activity: 'running' },
        { kind: 'diagnostic', id: 'sub-x', reason: 'corrupt' },
      ]),
      's-parent',
    )
    expect(r.state).toBe('unknown')
    expect([...r.running]).toEqual(['sub-1'])
  })

  it('subagents 服务缺失 ⇒ unknown', async () => {
    const r = await hasRunningSubagentDescendants(ctxWith(undefined), 's-parent')
    expect(r.state).toBe('unknown')
    expect(r.detail).toContain('listDescendants unavailable')
  })

  it('ctx 没有 get ⇒ unknown（不抛）', async () => {
    const r = await hasRunningSubagentDescendants({}, 's-parent')
    expect(r.state).toBe('unknown')
  })

  it('listDescendants 抛错 ⇒ unknown（不抛）', async () => {
    const r = await hasRunningSubagentDescendants(
      ctxWith(async () => { throw new Error('boom') }),
      's-parent',
    )
    expect(r.state).toBe('unknown')
    expect(r.detail).toContain('boom')
  })

  it('返回非数组 ⇒ unknown', async () => {
    const r = await hasRunningSubagentDescendants(ctxWith(async () => null), 's-parent')
    expect(r.state).toBe('unknown')
    expect(r.detail).toContain('non-array')
  })

  it('超时不返回 ⇒ unknown（abort 被发出）', async () => {
    vi.useFakeTimers()
    let aborted = false
    const pending = new Promise<unknown>(() => {})
    const ctx = ctxWith((signal) => {
      signal?.addEventListener('abort', () => { aborted = true })
      return pending
    })
    const p = hasRunningSubagentDescendants(ctx, 's-parent')
    await vi.advanceTimersByTimeAsync(SUBAGENT_GUARD_TIMEOUT_MS + 1)
    const r = await p
    expect(r.state).toBe('unknown')
    expect(r.detail).toContain('timeout')
    expect(aborted).toBe(true)
  })
})

describe('reconstruct-guard: 执行处再判一次', () => {
  it('performReconstruct 开头发现 running ⇒ 返回 null、不建新会话、落诊断 aborted-subagents', async () => {
    await withTempCcc(async (t) => {
      const mdPath = join(t.path, 'AGENT_SESSIONS', '2026-09-25--S900--alpha', 'SESSION.md')
      const ctx = ctxWith(async () => [{ kind: 'child', id: 'sub-1', activity: 'running' }])
      const out = await performReconstruct(ctx, t.path, 'old-session', {
        anchor: 'anchor', mdPath, queuedAt: Date.now(),
      })
      expect(out).toBeNull()
      const diag = JSON.parse(readFileSync(join(t.path, 'AGENT_SESSIONS', '.reconstruct-diag.json'), 'utf-8'))
      expect(diag.lastEvent).toBe('aborted-subagents')
      expect(String(diag.detail)).toContain('sub-1')
    })
  })

  it('performReconstruct 开头判不明（unknown）⇒ 同样返回 null（fail-safe）', async () => {
    await withTempCcc(async (t) => {
      const mdPath = join(t.path, 'AGENT_SESSIONS', '2026-09-25--S900--alpha', 'SESSION.md')
      const out = await performReconstruct({} as never, t.path, 'old-session', {
        anchor: 'anchor', mdPath, queuedAt: Date.now(),
      })
      expect(out).toBeNull()
      const diag = JSON.parse(readFileSync(join(t.path, 'AGENT_SESSIONS', '.reconstruct-diag.json'), 'utf-8'))
      expect(diag.lastEvent).toBe('aborted-guard-unknown')
    })
  })
})

describe('reconstruct-guard: live 会话快路径（零磁盘，2026-12-26）', () => {
  it('直接 live 子会话（origin=subagent, parentSession=root）⇒ running，列其 id', async () => {
    const r = await hasRunningSubagentDescendants(liveCtx([
      { id: 's-parent', header: {} },
      { id: 'sub-1', header: { origin: 'subagent', parentSession: 's-parent' } },
    ]), 's-parent')
    expect(r.state).toBe('running')
    expect([...r.running]).toEqual(['sub-1'])
  })

  it('多级血缘链（root → mid → leaf）⇒ 两个都列出', async () => {
    const r = await hasRunningSubagentDescendants(liveCtx([
      { id: 's-parent', header: {} },
      { id: 'sub-mid', header: { origin: 'subagent', parentSession: 's-parent' } },
      { id: 'sub-leaf', header: { origin: 'subagent', parentSession: 'sub-mid' } },
    ]), 's-parent')
    expect(r.state).toBe('running')
    expect([...r.running].sort()).toEqual(['sub-leaf', 'sub-mid'])
  })

  it('别的树的 subagent 与 side 会话都不算 ⇒ none', async () => {
    const r = await hasRunningSubagentDescendants(liveCtx([
      { id: 's-parent', header: {} },
      { id: 's-other', header: {} },
      { id: 'sub-other', header: { origin: 'subagent', parentSession: 's-other' } },
      { id: 'side-1', header: { origin: 'side', parentSession: 's-parent' } },
    ]), 's-parent')
    expect(r.state).toBe('none')
  })

  it('血缘链断（父会话不在 live 表）⇒ unknown（不误判 none）', async () => {
    const r = await hasRunningSubagentDescendants(liveCtx([
      { id: 's-parent', header: {} },
      { id: 'sub-orphan', header: { origin: 'subagent', parentSession: 'ghost-parent' } },
    ]), 's-parent')
    expect(r.state).toBe('unknown')
    expect(r.detail).toContain('ancestry unresolved')
    expect(r.detail).toContain('sub-orphan')
  })

  it('快路径能判（全 inactive / 无后代）就不调 listDescendants（大树的 3s 超时不再发生）', async () => {
    const shouldNot = async (): Promise<never> => { throw new Error('slow path called') }
    const r = await hasRunningSubagentDescendants(ctxWithLive({
      list: () => [{ id: 's-parent', header: {} }],
    }, shouldNot), 's-parent')
    expect(r.state).toBe('none')
  })

  it('sessions 服务缺失 ⇒ 回退 listDescendants 慢路径', async () => {
    const r = await hasRunningSubagentDescendants(
      ctxWithLive(undefined, async () => [{ kind: 'child', id: 'sub-1', activity: 'running' }]),
      's-parent',
    )
    expect(r.state).toBe('running')
    expect([...r.running]).toEqual(['sub-1'])
  })

  it('sessions.list 抛错 ⇒ 回退 listDescendants 慢路径', async () => {
    const r = await hasRunningSubagentDescendants(
      ctxWithLive({ list: () => { throw new Error('list boom') } }, async () => [{ kind: 'child', id: 'sub-1', activity: 'running' }]),
      's-parent',
    )
    expect(r.state).toBe('running')
  })
})
