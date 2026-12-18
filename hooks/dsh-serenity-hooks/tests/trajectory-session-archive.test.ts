import { describe, it, expect } from 'vitest'
import { archiveCarrierSession } from '../src/trajectory/session-archive.js'

function ctxWithWorkspaceRegistry(reg: unknown): unknown {
  return { get: (name: string) => (name === 'workspaceRegistry' ? reg : undefined) }
}

describe('archiveCarrierSession —— 归档轨迹时一并归档载体会话', () => {
  it('成功：调 archiveSession（stopActivity:true）并用 archivedSessionIds 回读确认', async () => {
    const archivedSessionIds: string[] = []
    const calls: Array<{ id: string; stopActivity?: boolean }> = []
    const res = await archiveCarrierSession(ctxWithWorkspaceRegistry({
      archivedSessionIds,
      archiveSession: async (id: string, opts?: { stopActivity?: boolean }) => {
        calls.push({ id, ...(opts ?? {}) })
        archivedSessionIds.push(id)
      },
    }), 'session-a')
    expect(res).toEqual({ outcome: 'archived' })
    expect(calls).toEqual([{ id: 'session-a', stopActivity: true }])
    expect(archivedSessionIds).toContain('session-a')
  })

  it('已在归档集：不重复调用，报 already-archived', async () => {
    const calls: string[] = []
    const res = await archiveCarrierSession(ctxWithWorkspaceRegistry({
      archivedSessionIds: ['session-a'],
      archiveSession: async (id: string) => { calls.push(id) },
    }), 'session-a')
    expect(res).toEqual({ outcome: 'already-archived' })
    expect(calls).toEqual([])
  })

  it('服务不可用：报 unavailable（无 workspaceRegistry 或无 archiveSession 方法）', async () => {
    expect(await archiveCarrierSession({}, 'session-a')).toMatchObject({ outcome: 'unavailable' })
    expect(await archiveCarrierSession(ctxWithWorkspaceRegistry({}), 'session-a')).toMatchObject({ outcome: 'unavailable' })
  })

  it('失败两条：archiveSession 抛错；resolve 但归档集不含它', async () => {
    const thrown = await archiveCarrierSession(ctxWithWorkspaceRegistry({
      archivedSessionIds: [],
      archiveSession: async () => { throw new Error('boom') },
    }), 'session-a')
    expect(thrown.outcome).toBe('failed')
    expect(thrown.detail).toContain('boom')

    const notListed = await archiveCarrierSession(ctxWithWorkspaceRegistry({
      archivedSessionIds: [],
      archiveSession: async () => {},
    }), 'session-a')
    expect(notListed.outcome).toBe('failed')
    expect(notListed.detail).toContain('archivedSessionIds')
  })
})
