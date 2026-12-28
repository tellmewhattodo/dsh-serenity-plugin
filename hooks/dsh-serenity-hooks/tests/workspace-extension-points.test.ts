/**
 * workspace-extension-points.test.ts — Desktop 0.16.0 `uiWorkspace` 扩展点回归
 *
 * 来源：DSH Desktop 0.16.0 的 `dsh-desktop-workbenches` 在 `apply` 里无 typeof 守卫调用
 * `registerSessionReuseFilter` / `registerSessionOpener`；dsp fork 的 `UiWorkspaceService`
 * 原先缺少这些方法 ⇒ 普通模式启动直接 TypeError。本文件钉住补齐后的十个扩展点及其语义。
 */
import { describe, it, expect, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { UiWorkspaceService } from '../src/client/workspace/navigation.js'

vi.mock('@deepseek-ai/dsh-client-store', () => ({
  createSnapshotStore: (initial: unknown) => {
    let value = initial
    const listeners = new Set<() => void>()
    return {
      getSnapshot: () => value,
      subscribe: (listener: () => void) => {
        listeners.add(listener)
        return () => { listeners.delete(listener) }
      },
      set: (next: unknown) => {
        value = next
        for (const listener of [...listeners]) listener()
      },
    }
  },
}))

const sid = (value: string): SessionId => value as SessionId
const wid = (value: string): WorkspaceId => value as WorkspaceId

function observable<T>(initial: T) {
  let value = initial
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => value,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    set: (next: T) => {
      value = next
      for (const listener of [...listeners]) listener()
    },
  }
}

function sessionSummary(id: SessionId, extra: Record<string, unknown> = {}) {
  return {
    id,
    title: String(id),
    blank: false,
    origin: 'user',
    updatedAt: 1,
    cwd: '/w1',
    retainedBy: { mainView: 0 },
    ...extra,
  }
}

async function makeHarness(options: { withSessionsDelete?: boolean } = {}) {
  const sessionList = observable<any>({
    phase: 'ready', ids: [], byId: {}, projectionsBySession: {},
  })
  const workspaceList = observable<any>({
    phase: 'ready', state: 'ready', items: [], archivedSessionIds: [], pinnedSessionIds: [],
  })
  const limit = observable<number | undefined>(undefined)
  const status = observable(new Map<string, unknown>())
  const calls: string[] = []
  const createRequests: Array<Record<string, unknown>> = []
  const notifications: unknown[] = []
  const retained: SessionId[] = []
  const releases: SessionId[] = []
  const deleteCalls: SessionId[] = []
  const workspaceDeleteCalls: WorkspaceId[] = []
  let retentionCount = 0

  const sessions: any = {
    list: sessionList,
    searchResultLimit: 20,
    retain: (target: SessionId) => {
      retained.push(target)
      return {
        sessionId: target,
        release: () => { releases.push(target) },
      }
    },
    retainInfo: () => observable({ referenceCount: retentionCount }),
    subagentAddress: () => undefined,
    create: async (request: Record<string, unknown>) => {
      createRequests.push(request)
      return (request.sessionId as SessionId | undefined) ?? sid('created-session')
    },
    refreshProjections: async () => {},
    binding: () => undefined,
    fork: async () => sid('forked-session'),
  }
  if (options.withSessionsDelete !== false) {
    sessions.delete = async (sessionId: SessionId) => { deleteCalls.push(sessionId) }
  }

  const workspaces: any = {
    list: workspaceList,
    delete: async (workspaceId: WorkspaceId) => { workspaceDeleteCalls.push(workspaceId) },
    archiveSession: async () => {},
    unarchiveSession: async () => {},
    archiveAllSessions: async () => [],
    pinSession: async () => {},
    unpinSession: async () => {},
    initializeDefault: async () => undefined,
  }

  const ctx = new Context()
  ctx.provide('uiSession', {
    sessionStatus: {
      getSnapshot: () => status.getSnapshot(),
      get: (id: string) => status.getSnapshot().get(id),
      subscribe: (listener: () => void) => status.subscribe(listener),
    },
  })
  ctx.provide('layout', {
    beginNavigation: () => new AbortController().signal,
    selectPanel: () => {},
  })
  ctx.provide('locale', { bind: () => (key: string) => key })
  ctx.provide('remoteAccess', { whenResourceAccess: () => () => {} })

  const notify = (toast: unknown) => { notifications.push(toast) }
  const directoryPicker: any = {
    pick: async () => ({ ok: true, value: null }),
    list: async () => ({ ok: true, value: { entries: [], breadcrumbs: [] } }),
    createDirectory: async () => ({ ok: true, value: '/w1/new' }),
  }
  const view: any = { pinSessionOrder: () => {}, placeForkOrder: () => {} }
  const service = new UiWorkspaceService(ctx, directoryPicker, workspaces, sessions, view, notify, limit)

  // 等启动 restoration 的第一次异步 reconcile 收束，避免后续设置 list 触发自动 connectWorkspace。
  await new Promise(resolve => setTimeout(resolve, 0))

  return {
    service, sessions, workspaces, sessionList, workspaceList, status,
    calls, createRequests, notifications, retained, releases,
    deleteCalls, workspaceDeleteCalls,
    setRetentionCount: (value: number) => { retentionCount = value },
  }
}

function setOneBlankWorkspace(
  stores: { sessionList: { set: (value: any) => void }; workspaceList: { set: (value: any) => void } },
  id = 's1',
) {
  const sessionId = sid(id)
  stores.sessionList.set({
    phase: 'ready',
    ids: [sessionId],
    byId: { [sessionId]: sessionSummary(sessionId, { blank: true, cwd: '/w1' }) },
    projectionsBySession: {},
  })
  stores.workspaceList.set({
    phase: 'ready', state: 'ready',
    items: [{ workspaceId: wid('w1'), path: '/w1', title: 'w1', createdAt: '2026-01-01T00:00:00.000Z', sessionIds: [sessionId] }],
    archivedSessionIds: [], pinnedSessionIds: [],
  })
  return { sessionId, workspaceId: wid('w1') }
}

describe('UiWorkspaceService —— Desktop 0.16.0 扩展点齐全', () => {
  it('十个扩展方法全部存在（workbenches 启动的无守卫调用不再 TypeError）', async () => {
    const { service } = await makeHarness()
    for (const name of [
      'registerSessionOpener',
      'registerSessionReuseFilter',
      'registerSessionFilter',
      'isSessionVisible',
      'registerWorkspaceFilter',
      'isWorkspaceVisible',
      'registerWorkspaceDeleteHandler',
      'deleteWorkspace',
      'deleteSession',
      'registerSessionStarter',
    ]) {
      expect(typeof (service as unknown as Record<string, unknown>)[name], name).toBe('function')
    }
  })

  it('registerSessionFilter：注册即失效、订阅回调失效、注销后回到全可见且只递增一次', async () => {
    const { service } = await makeHarness()
    let notifyFilterOwner: (() => void) | undefined
    const events: string[] = []
    const dispose = service.registerSessionFilter(
      sessionId => sessionId !== sid('hidden'),
      (listener) => {
        notifyFilterOwner = listener
        events.push('subscribed')
        return () => { events.push('unsubscribed') }
      },
    )
    expect(service.isSessionVisible(sid('visible'))).toBe(true)
    expect(service.isSessionVisible(sid('hidden'))).toBe(false)
    expect(service.sessionVisibility.getSnapshot()).toBe(1)

    notifyFilterOwner?.()
    expect(service.sessionVisibility.getSnapshot()).toBe(2)
    expect(() => service.registerSessionFilter(() => true, () => () => {})).toThrow('already registered')

    dispose()
    expect(events).toEqual(['subscribed', 'unsubscribed'])
    expect(service.isSessionVisible(sid('hidden'))).toBe(true)
    expect(service.sessionVisibility.getSnapshot()).toBe(3)
    dispose()
    expect(service.sessionVisibility.getSnapshot()).toBe(3)
  })

  it('registerWorkspaceFilter：过滤工作区、失效计数与注销幂等', async () => {
    const { service } = await makeHarness()
    let notifyFilterOwner: (() => void) | undefined
    const dispose = service.registerWorkspaceFilter(
      workspaceId => workspaceId !== wid('hidden'),
      (listener) => {
        notifyFilterOwner = listener
        return () => {}
      },
    )
    expect(service.isWorkspaceVisible(wid('visible'))).toBe(true)
    expect(service.isWorkspaceVisible(wid('hidden'))).toBe(false)
    expect(service.workspaceVisibility.getSnapshot()).toBe(1)
    notifyFilterOwner?.()
    expect(service.workspaceVisibility.getSnapshot()).toBe(2)
    expect(() => service.registerWorkspaceFilter(() => true, () => () => {})).toThrow('already registered')
    dispose()
    expect(service.isWorkspaceVisible(wid('hidden'))).toBe(true)
    expect(service.workspaceVisibility.getSnapshot()).toBe(3)
    dispose()
    expect(service.workspaceVisibility.getSnapshot()).toBe(3)
  })

  it('registerSessionOpener：返回 true 接管导航（不 retain mainView），返回 false 落回原生', async () => {
    const { service, sessionList, retained } = await makeHarness()
    const id = sid('linked')
    sessionList.set({
      phase: 'ready',
      ids: [id],
      byId: { [id]: sessionSummary(id) },
      projectionsBySession: {},
    })
    const opener = vi.fn((sessionId: SessionId, source?: string) => {
      expect(source).toBe('explicit-session')
      return sessionId === id
    })
    const dispose = service.registerSessionOpener(opener)
    expect(() => service.registerSessionOpener(() => false)).toThrow('already registered')

    service.openSession(id)
    expect(opener).toHaveBeenCalledWith(id, 'explicit-session')
    expect(retained).toEqual([])

    service.openSession(sid('other'))
    expect(retained).toEqual([sid('other')])
    dispose()
    expect(() => service.registerSessionOpener(() => false)).not.toThrow()
  })

  it('registerSessionOpener 在 openWorkspace 路径收到 workspace 来源与 created 标记', async () => {
    const { service, sessionList, workspaceList } = await makeHarness()
    const id = sid('s1')
    sessionList.set({
      phase: 'ready',
      ids: [id],
      byId: { [id]: sessionSummary(id, { blank: true, cwd: '/w1' }) },
      projectionsBySession: {},
    })
    workspaceList.set({
      phase: 'ready', state: 'ready',
      items: [{ workspaceId: wid('w1'), path: '/w1', title: 'w1', createdAt: '2026-01-01T00:00:00.000Z', sessionIds: [id] }],
      archivedSessionIds: [], pinnedSessionIds: [],
    })
    const opener = vi.fn(() => true)
    service.registerSessionOpener(opener)
    await service.openWorkspace(wid('w1'))
    expect(opener).toHaveBeenCalledWith(id, 'workspace', { workspaceId: wid('w1'), created: false })
  })

  it('registerSessionReuseFilter：返回 false 时 connectWorkspace 不复用空白会话', async () => {
    const { service, sessionList, workspaceList, createRequests } = await makeHarness()
    const id = sid('s1')
    sessionList.set({
      phase: 'ready',
      ids: [id],
      byId: { [id]: sessionSummary(id, { blank: true, cwd: '/w1' }) },
      projectionsBySession: {},
    })
    workspaceList.set({
      phase: 'ready', state: 'ready',
      items: [{ workspaceId: wid('w1'), path: '/w1', title: 'w1', createdAt: '2026-01-01T00:00:00.000Z', sessionIds: [id] }],
      archivedSessionIds: [], pinnedSessionIds: [],
    })
    service.registerSessionReuseFilter(() => false)
    const created = await service.connectWorkspace(wid('w1'))
    expect(created).toBe(sid('created-session'))
    expect(createRequests[0]).toEqual({ workspaceId: wid('w1') })
    expect(() => service.registerSessionReuseFilter(() => true)).toThrow('already registered')
  })

  it('registerSessionStarter：返回 true 时 startSession 被接管，不创建会话', async () => {
    const { service, sessionList, workspaceList, createRequests } = await makeHarness()
    setOneBlankWorkspace({ sessionList, workspaceList })
    const starter = vi.fn(() => true)
    const dispose = service.registerSessionStarter(starter)
    expect(() => service.registerSessionStarter(() => false)).toThrow('already registered')
    service.startSession(wid('w1'))
    expect(starter).toHaveBeenCalledWith(wid('w1'))
    expect(createRequests).toEqual([])
    dispose()

    setOneBlankWorkspace({ sessionList, workspaceList })
    service.startSession(wid('w1'))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(createRequests.length).toBe(1)
  })

  it('registerWorkspaceDeleteHandler / deleteWorkspace：true 拦截、false 回落、非布尔拒绝', async () => {
    const { service, workspaceDeleteCalls } = await makeHarness()
    const handler = vi.fn(() => true)
    const dispose = service.registerWorkspaceDeleteHandler(handler)
    expect(() => service.registerWorkspaceDeleteHandler(() => false)).toThrow('already registered')

    await service.deleteWorkspace(wid('w1'))
    expect(handler).toHaveBeenCalledWith(wid('w1'))
    expect(workspaceDeleteCalls).toEqual([])
    dispose()

    service.registerWorkspaceDeleteHandler(() => false)
    await service.deleteWorkspace(wid('w2'))
    expect(workspaceDeleteCalls).toEqual([wid('w2')])
  })

  it('deleteWorkspace：无 handler 时回落原生删除；handler 返回非布尔抛错且不回落', async () => {
    const { service, workspaceDeleteCalls } = await makeHarness()
    await service.deleteWorkspace(wid('native'))
    expect(workspaceDeleteCalls).toEqual([wid('native')])

    service.registerWorkspaceDeleteHandler(async () => undefined as unknown as boolean)
    await expect(service.deleteWorkspace(wid('bad'))).rejects.toThrow('must return a boolean')
    expect(workspaceDeleteCalls).toEqual([wid('native')])
  })

  it('deleteSession：先清当前选择并等待 retain 释放到零，再调 Host Session 删除', async () => {
    const { service, sessionList, deleteCalls, setRetentionCount } = await makeHarness()
    const id = sid('current')
    sessionList.set({
      phase: 'ready',
      ids: [id],
      byId: { [id]: sessionSummary(id) },
      projectionsBySession: {},
    })
    service.openSession(id)
    expect(deleteCalls).toEqual([])
    setRetentionCount(0)
    await service.deleteSession(id)
    expect(deleteCalls).toEqual([id])
  })

  it('deleteSession：Host 无 Session 删除能力时给出明确错误', async () => {
    const { service } = await makeHarness({ withSessionsDelete: false })
    await expect(service.deleteSession(sid('s1'))).rejects.toThrow('Host Session delete capability')
  })
})
