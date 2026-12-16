/**
 * workspace-trajectory-view.test.ts — 侧边栏轨迹主体视图（2026-12-16）
 *
 * 判据：CCC 工作区下，`deriveGroups` 只保留活跃轨迹的载体会话行（其余会话不占位）；
 * 非 CCC 或取数未达时保持宿主原样。交互层（hook）只做取数与投影，本测试直接测投影与树推导。
 */
import { describe, it, expect } from 'vitest'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { deriveGroups } from '../src/client/workspace/tree.js'
import { carrierIdsByWorkspace, type TrajectoryCatalog } from '../src/client/workspace/trajectory-catalog.js'

function summary(id: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    title: `会话 ${id}`,
    blank: false,
    origin: 'user',
    updatedAt: 100,
    cwd: '/ccc',
    retainedBy: { mainView: 0 },
    ...extra,
  }
}

function makeList(ids: string[], extra: Record<string, Record<string, unknown>> = {}): SessionListState {
  const byId: Record<string, Record<string, unknown>> = {}
  for (const id of ids) byId[id] = summary(id, extra[id] ?? {})
  return { phase: 'ready', ids, byId, projectionsBySession: {} } as unknown as SessionListState
}

function workspace(id: string, path: string, sessionIds: string[]): WorkspaceView {
  return {
    workspaceId: id,
    path,
    title: id,
    createdAt: '2026-01-01T00:00:00.000Z',
    sessionIds,
  } as unknown as WorkspaceView
}

const rowState = { pinnedSessionIds: [], archivedSessionIds: [], archivedFilter: 'default' as const }

describe('carrierIdsByWorkspace', () => {
  it('只把「CCC 且取到清单」的工作区放进 Map，并收集非空载体 id', () => {
    const workspaces = [workspace('w1', '/ccc', ['s1', 's2']), workspace('w2', '/plain', ['s3'])]
    const catalogs = new Map<string, TrajectoryCatalog>([
      ['w1', {
        root: '/ccc',
        trajectories: [
          { dirName: 'a', code: 'a', name: 'A', carrierSessionId: 's1', carrierAlive: null, ageDays: 1, hasSessionMd: true },
          { dirName: 'b', code: 'b', name: 'B', carrierSessionId: null, carrierAlive: null, ageDays: 1, hasSessionMd: false },
        ],
      }],
      ['w2', { root: null, trajectories: [] }],
    ])
    const map = carrierIdsByWorkspace(workspaces, catalogs)
    expect([...map.keys()]).toEqual(['w1'])
    expect([...(map.get('w1') ?? [])]).toEqual(['s1'])
  })

  it('非 CCC（root:null）或无清单 ⇒ 工作区不在 Map 里（保持宿主原样）', () => {
    const workspaces = [workspace('w1', '/plain', ['s3'])]
    expect(carrierIdsByWorkspace(workspaces, new Map()).size).toBe(0)
    expect(carrierIdsByWorkspace(workspaces, new Map([['w1', { root: null, trajectories: [] }]])).size).toBe(0)
  })
})

describe('deriveGroups 轨迹主体过滤', () => {
  it('CCC 工作区：只保留载体会话（非轨迹会话不占位）', () => {
    const list = makeList(['s1', 's2'], { s1: { retainedBy: { mainView: 1 } } })
    const groups = deriveGroups(
      list,
      [workspace('w1', '/ccc', ['s1', 's2'])],
      rowState,
      new Map(),
      { expandedGroups: ['w1'] },
      new Map<string, ReadonlySet<SessionId>>([['w1', new Set<SessionId>(['s1' as SessionId])]]),
    )
    expect(groups).toHaveLength(1)
    expect(groups[0]?.sessions.map(s => s.id)).toEqual(['s1'])
    expect(groups[0]?.sessionCount).toBe(1)
  })

  it('负控：同一批会话、没有载体过滤 ⇒ 全部保留（证明上面那条不是空转）', () => {
    const list = makeList(['s1', 's2'], { s1: { retainedBy: { mainView: 1 } } })
    const groups = deriveGroups(list, [workspace('w1', '/ccc', ['s1', 's2'])], rowState, new Map(), { expandedGroups: ['w1'] })
    expect(groups[0]?.sessions.map(s => s.id)).toEqual(['s1', 's2'])
  })

  it('非 CCC 工作区（不在 Map 里）保持原样', () => {
    const list = makeList(['s1', 's2'])
    const groups = deriveGroups(
      list,
      [workspace('w2', '/plain', ['s1', 's2'])],
      rowState,
      new Map(),
      { expandedGroups: ['w2'] },
      new Map<string, ReadonlySet<SessionId>>([['w1', new Set<SessionId>(['s1' as SessionId])]]),
    )
    expect(groups[0]?.sessions.map(s => s.id)).toEqual(['s1', 's2'])
  })
})
