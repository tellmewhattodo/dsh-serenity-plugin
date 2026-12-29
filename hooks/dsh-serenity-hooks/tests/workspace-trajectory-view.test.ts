/**
 * workspace-trajectory-view.test.ts — 侧边栏轨迹主体视图（2026-12-16）
 *
 * 判据（2026-12-17 起 = 设计稿 I1）：**行＝会话** —— CCC 工作区下 `deriveGroups` 保留每一条会话行
 * （非轨迹会话照常占位，⛔ 不再过滤）；
 * 轨迹行带 `trajectory` 行身份、按**轨迹级**置顶排前（宿主 session pin 不参与）；
 * 非 CCC 或取数未达时保持宿主原样。交互层（hook）只做取数与投影，本测试直接测投影与树推导。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { deriveFlat, deriveGroups } from '../src/client/workspace/tree.js'
import {
  trajectoryRowsBySession, trajectoryRowsByWorkspace,
  type TrajectoryCatalog, type TrajectoryRowView,
} from '../src/client/workspace/trajectory-catalog.js'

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

function catalogOf(root: string | null, entries: Array<Partial<TrajectoryCatalog['trajectories'][number]> & { dirName: string }>): TrajectoryCatalog {
  return {
    root,
    trajectories: entries.map(e => ({
      code: e.dirName, name: e.dirName, carrierSessionId: null, carrierAlive: null,
      ageDays: 1, hasSessionMd: true, ...e,
    })),
  }
}

describe('trajectoryRowsByWorkspace —— 工作区 → 轨迹行身份', () => {
  it('只把「CCC 且取到清单」的工作区放进 Map，行身份含 root/code/name/pinned', () => {
    const workspaces = [workspace('w1', '/ccc', ['s1']), workspace('w2', '/plain', ['s3'])]
    const catalogs = new Map<string, TrajectoryCatalog>([
      ['w1', catalogOf('/ccc', [
        { dirName: 'a', code: 'A1', name: '轨迹甲', carrierSessionId: 's1', pinned: true },
        { dirName: 'b', carrierSessionId: null },
      ])],
      ['w2', catalogOf(null, [])],
    ])
    const rows = trajectoryRowsByWorkspace(workspaces, catalogs)
    expect([...rows.keys()]).toEqual(['w1'])
    expect([...rows.get('w1')!.entries()]).toEqual([
      ['s1', { root: '/ccc', dirName: 'a', code: 'A1', name: '轨迹甲', pinned: true }],
    ])
  })

  it('code/name 空串回退目录名；pinned 缺省 = false（⛔ 不是永远 true）', () => {
    const workspaces = [workspace('w1', '/ccc', ['s1'])]
    const catalogs = new Map<string, TrajectoryCatalog>([
      ['w1', catalogOf('/ccc', [{ dirName: 'only-dir', code: '', name: '', carrierSessionId: 's1' }])],
    ])
    const row = trajectoryRowsByWorkspace(workspaces, catalogs).get('w1')!.get('s1' as SessionId)
    expect(row).toMatchObject({ code: 'only-dir', name: 'only-dir', pinned: false })
  })

  it('非 CCC（root:null）或无清单 ⇒ 工作区不在 Map 里（保持宿主原样）', () => {
    const workspaces = [workspace('w1', '/plain', ['s3'])]
    expect(trajectoryRowsByWorkspace(workspaces, new Map()).size).toBe(0)
    expect(trajectoryRowsByWorkspace(workspaces, new Map([['w1', { root: null, trajectories: [] }]])).size).toBe(0)
  })

  it('trajectoryRowsBySession 合并多工作区（flat 视图用）', () => {
    const rows = new Map<string, ReadonlyMap<SessionId, TrajectoryRowView>>([
      ['w1', new Map<SessionId, TrajectoryRowView>([
        ['s1', { root: '/a', dirName: 'a', code: 'A1', name: '甲', pinned: false }] as const,
      ])],
      ['w2', new Map<SessionId, TrajectoryRowView>([
        ['s2', { root: '/b', dirName: 'b', code: 'B1', name: '乙', pinned: true }] as const,
      ])],
    ])
    expect([...trajectoryRowsBySession(rows).keys()]).toEqual(['s1', 's2'])
  })
})

describe('deriveGroups 轨迹主体过滤与轨迹级置顶', () => {
  it('🔴 I1 行＝会话：CCC 工作区的非轨迹会话照常出现，轨迹行带 trajectory 身份', () => {
    const list = makeList(['s1', 's2'], { s1: { retainedBy: { mainView: 1 } } })
    const rows = trajectoryRowsByWorkspace([workspace('w1', '/ccc', ['s1', 's2'])], new Map<string, TrajectoryCatalog>([
      ['w1', catalogOf('/ccc', [{ dirName: 'a', code: 'A1', name: '轨迹甲', carrierSessionId: 's1' }])],
    ]))
    const groups = deriveGroups(list, [workspace('w1', '/ccc', ['s1', 's2'])], rowState, new Map(), { expandedGroups: ['w1'] }, rows)
    expect(groups).toHaveLength(1)
    expect(groups[0]?.sessions.map(s => s.id)).toEqual(['s1', 's2'])
    expect(groups[0]?.sessionCount).toBe(2)
    expect(groups[0]?.sessions[0]?.trajectory).toEqual({ root: '/ccc', dirName: 'a', code: 'A1', name: '轨迹甲', pinned: false })
    expect(groups[0]?.sessions[1]?.trajectory, '非轨迹会话没有 trajectory 字段').toBeUndefined()
  })

  it('负控：同一批会话、没有轨迹行表 ⇒ 全部保留（证明上面那条不是空转）', () => {
    const list = makeList(['s1', 's2'], { s1: { retainedBy: { mainView: 1 } } })
    const groups = deriveGroups(list, [workspace('w1', '/ccc', ['s1', 's2'])], rowState, new Map(), { expandedGroups: ['w1'] })
    expect(groups[0]?.sessions.map(s => s.id)).toEqual(['s1', 's2'])
    expect(groups[0]?.sessions[0]?.trajectory).toBeUndefined()
  })

  it('非 CCC 工作区（不在 Map 里）保持原样', () => {
    const list = makeList(['s1', 's2'])
    const rows = trajectoryRowsByWorkspace([workspace('w2', '/plain', ['s1', 's2'])], new Map<string, TrajectoryCatalog>([
      ['w1', catalogOf('/ccc', [])],
    ]))
    const groups = deriveGroups(list, [workspace('w2', '/plain', ['s1', 's2'])], rowState, new Map(), { expandedGroups: ['w2'] }, rows)
    expect(groups[0]?.sessions.map(s => s.id)).toEqual(['s1', 's2'])
  })

  it('🔴 轨迹级置顶排前；宿主 session pin 对轨迹行不生效（两条正负成对）', () => {
    const list = makeList(['s1', 's2', 's3'])
    const wsRow = workspace('w1', '/ccc', ['s1', 's2', 's3'])
    const catalogs = new Map<string, TrajectoryCatalog>([
      ['w1', catalogOf('/ccc', [
        { dirName: 'a', carrierSessionId: 's1', pinned: false },
        { dirName: 'b', carrierSessionId: 's2', pinned: true },
        { dirName: 'c', carrierSessionId: 's3', pinned: false },
      ])],
    ])
    const rows = trajectoryRowsByWorkspace([wsRow], catalogs)
    // 宿主把 s3 标了 session pin ⇒ 轨迹行上不得因此排前
    const groups = deriveGroups(list, [wsRow], {
      pinnedSessionIds: ['s1', 's3'] as SessionId[],
      archivedSessionIds: [],
      archivedFilter: 'default',
    }, new Map(), { expandedGroups: ['w1'] }, rows)
    expect(groups[0]?.sessions.map(s => s.id)).toEqual(['s2', 's1', 's3'])
    expect(groups[0]?.sessions.map(s => s.pinned)).toEqual([true, false, false])
  })
})

describe('deriveFlat 轨迹行身份与轨迹级置顶', () => {
  it('轨迹行带 trajectory，轨迹级置顶排前；普通行仍认宿主 session pin', () => {
    const list = makeList(['t1', 'p1', 't2'])
    const trajectoryBySession = new Map<SessionId, TrajectoryRowView>([
      ['t1', { root: '/ccc', dirName: 'a', code: 'A1', name: '甲', pinned: false }],
      ['t2', { root: '/ccc', dirName: 'b', code: 'B1', name: '乙', pinned: true }],
    ])
    const rows = deriveFlat(
      list,
      ['t1', 'p1', 't2'] as SessionId[],
      { pinnedSessionIds: ['p1'] as SessionId[], archivedSessionIds: [], archivedFilter: 'default' },
      new Map(),
      trajectoryBySession,
    )
    // 置顶块在前（p1 宿主 session pin ＋ t2 轨迹级置顶，保持各自原序），其余 t1 在后
    expect(rows.map(r => r.id)).toEqual(['p1', 't2', 't1'])
    expect(rows.map(r => r.pinned)).toEqual([true, true, false])
    expect(rows[0]?.trajectory).toBeUndefined()
    expect(rows[1]?.trajectory?.dirName).toBe('b')
  })
})

/**
 * 🔴 I1/I3/I7 的**形态判据**（client 侧无 DOM 测试环境 ⇒ 钉装配点，⛔ 不钉计算样式）。
 * 行为侧的 I1 由上面 `deriveGroups` 的用例钉；这里防的是「有人把过滤／门／旧装饰加回来」。
 */
describe('I1 / I3 / I7 形态判据（设计稿 §6）', () => {
  const read = (...parts: string[]): string =>
    readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'client', ...parts), 'utf-8')
  const browserSrc = [
    'WorkspaceBrowser.tsx', 'WorkspaceBrowserHeader.tsx', 'WorkspaceBrowserSearch.tsx',
    'WorkspaceBrowserGrouped.tsx', 'WorkspaceBrowserFlat.tsx',
  ].map(file => read('workspace', 'rows', file)).join('\n')
  const treeSrc = read('workspace', 'tree.ts')
  const stripComments = (s: string): string =>
    s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')

  it('🔴 I1 行＝会话：tree.ts 不再按轨迹载体过滤行（变异：把那行加回去 ⇒ 本用例与行为用例同时红）', () => {
    expect(stripComments(treeSrc), '⛔ 非轨迹会话不再被过滤掉（行＝会话）').not.toContain('carriers.has(id)')
  })

  it('🔴 I3 就绪门：三条基线都到齐才渲染列表，否则骨架行（变异：门恒 true ⇒ 第一条断言红）', () => {
    expect(browserSrc).toContain("const listReady = list.phase === 'ready' && workspaceReady && catalogReady")
    expect(browserSrc, '正控：未就绪那条分支真的渲染骨架').toContain('<SessionListSkeleton t={t} />')
    expect(browserSrc, '正控：骨架组件还在').toContain('function SessionListSkeleton')
  })

  it('🔴 I7 C 层装饰零残留：不引用旧的 DOM 装饰模块，也不叫第二套轨迹端点', () => {
    expect(browserSrc).not.toContain('trajectory-sidebar')
    expect(browserSrc).not.toContain('/serenity/trajectories?sessionIds=')
  })
})
