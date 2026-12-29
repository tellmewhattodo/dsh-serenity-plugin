/**
 * workspace-scope-tabs.test.ts — 侧栏宁静号/认知容器切换（方案 Q「标题行标签条」，
 * 2026-12-29 owner 选定；取代 2026-12-28 的左侧活动栏）
 *
 * 判据（不渲染 DOM，读投影函数 + 源码/样式/文案）：
 *  ① 缩写 workspaceRailLabel（不变）：前两词首字母，撞名加长/数字后缀，空名兜 '?'。
 *  ② WorkspaceBrowser.tsx：scope 状态（actions.setScope）＋标题行标签条
 *     （data-sidebar-scope-tabs，「全部」＋每个工作区一个 data-scope 按钮）；
 *     旧的左侧活动栏（data-sidebar-activity-bar / ActivityBar 组件）已拆除。
 *  ③ 单宁静号视图：隐藏组头 + 标题行出现「新会话」按钮（data-sidebar-new-session，
 *     startSession(scopeWorkspaceId)）——打开具体 CCC 后仍有创建会话按钮；
 *     作用域题注（data-sidebar-scope-caption）对认知容器标 data-cognitive-container。
 *  ④ 认知容器标识：cognitiveContainerWorkspaceIds / isCognitiveContainer 只把 root 非空
 *     的工作区算 CCC；标签条与题注用 workspace.cognitiveContainer；Rows 组头带 cccBadge。
 *  ⑤ 样式与 8 语言文案齐备（rail.* × 4 + workspace.cognitiveContainer）。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { scopeSessionList, workspaceRailLabel } from '../src/client/workspace/tree.js'
import {
  cognitiveContainerWorkspaceIds, isCognitiveContainer, type TrajectoryCatalog,
} from '../src/client/workspace/trajectory-catalog.js'

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'client', 'workspace')
const readRows = (...files: string[]): string =>
  files.map(file => readFileSync(join(dir, 'rows', file), 'utf-8')).join('\n')
const tsx = readRows(
  'WorkspaceBrowser.tsx', 'WorkspaceBrowserHeader.tsx', 'WorkspaceBrowserSearch.tsx',
  'WorkspaceBrowserGrouped.tsx', 'WorkspaceBrowserFlat.tsx',
)
const rows = readRows('Rows.tsx', 'RowsProject.tsx', 'RowsSearchResult.tsx', 'RowsSession.tsx', 'row-text.ts')
const css = readFileSync(join(dir, 'rows', 'WorkspaceBrowser.module.css'), 'utf-8')
const rowsCss = readFileSync(join(dir, 'rows', 'Rows.module.css'), 'utf-8')
const locales = readFileSync(join(dir, 'locales.ts'), 'utf-8')

describe('workspaceRailLabel — 标签条按钮缩写', () => {
  it('两词及以上取各词首字母（大写）', () => {
    expect(workspaceRailLabel('home-serenity')).toBe('HS')
    expect(workspaceRailLabel('delta-echo')).toBe('DE')
    expect(workspaceRailLabel('gamma theta')).toBe('GT')
    expect(workspaceRailLabel('home_school')).toBe('HS')
  })

  it('单词取前两个码点；空名兜底 ?', () => {
    expect(workspaceRailLabel('home')).toBe('HO')
    expect(workspaceRailLabel('宁静号')).toBe('宁静')
    expect(workspaceRailLabel('   ')).toBe('?')
  })

  it('撞名：两词缩写无法再加长时用数字后缀；单词可加长', () => {
    const taken = new Set<string>()
    expect(workspaceRailLabel('home-serenity', taken)).toBe('HS')
    taken.add('HS')
    expect(workspaceRailLabel('home-school', taken)).toBe('HS2')
    taken.add('HS2')
    expect(workspaceRailLabel('home-shop', taken)).toBe('HS3')
  })

  it('单词撞名先加长再后缀', () => {
    const taken = new Set(['HO'])
    expect(workspaceRailLabel('home', taken)).toBe('HOM')
    const all = new Set(['HO', 'HOM', 'HOME'])
    expect(workspaceRailLabel('home', all)).toBe('HO2')
  })
})

describe('scopeSessionList — 单宁静号视图只留该工作区会话', () => {
  const list = {
    phase: 'ready',
    ids: ['s1', 's2', 's3'],
    byId: { s1: { id: 's1' }, s2: { id: 's2' }, s3: { id: 's3' } },
    projectionsBySession: {},
  } as unknown as SessionListState

  it('scope 为 null 时原样返回同一快照（「全部」视图零改动）', () => {
    expect(scopeSessionList(list, null)).toBe(list)
  })

  it('给定成员集合只留该宁静号的会话（ids 与 byId 同步裁剪）', () => {
    const scoped = scopeSessionList(list, new Set(['s1', 's3'] as SessionId[]))
    expect(scoped.ids).toEqual(['s1', 's3'])
    expect(Object.keys(scoped.byId)).toEqual(['s1', 's3'])
  })
})

describe('认知容器（CCC）判定 — 只强调 root 非空的工作区', () => {
  const catalogs = new Map<string, TrajectoryCatalog>([
    ['ccc', { root: '/ccc', trajectories: [] }],
    ['plain', { root: null, trajectories: [] }],
  ])

  it('root 非空 = 认知容器；root:null = 非认知容器；缺清单 = 非认知容器', () => {
    expect(isCognitiveContainer(catalogs, 'ccc')).toBe(true)
    expect(isCognitiveContainer(catalogs, 'plain')).toBe(false)
    expect(isCognitiveContainer(catalogs, 'missing')).toBe(false)
  })

  it('cognitiveContainerWorkspaceIds 只收 CCC 工作区', () => {
    expect([...cognitiveContainerWorkspaceIds(catalogs)]).toEqual(['ccc'])
  })
})

describe('WorkspaceBrowser.tsx — 标题行标签条与 scope 视图', () => {
  it('标题行标签条：全部入口＋per-workspace 按钮；旧活动栏已拆除', () => {
    expect(tsx).toContain('data-sidebar-scope-tabs')
    expect(tsx).toContain('data-scope="all"')
    expect(tsx).toContain('data-scope={item.workspaceId}')
    expect(tsx).toContain('actions.setScope')
    expect(tsx).not.toContain('data-sidebar-activity-bar')
    expect(tsx).not.toContain('function ActivityBar')
  })

  it('单宁静号视图：过滤会话/工作区、隐藏组头、搜索限定、视图选项去分组（不变）', () => {
    expect(tsx).toContain("scopeActive ? 'workspace' : groupBy")
    expect(tsx).toContain('hideGroupHeader={scopeActive}')
    expect(tsx).toContain("t('search.placeholderScope'")
    expect(tsx).toContain('scopeActive={scopeActive}')
    expect(tsx).toContain('scopeStored')
  })

  it('打开具体 CCC 后仍有新建会话按钮：标题行 data-sidebar-new-session + startSession(scopeWorkspaceId)', () => {
    expect(tsx).toContain('data-sidebar-new-session')
    expect(tsx).toContain('actions.newSession.aria')
    expect(tsx).toContain('startSession(scopeWorkspaceId)')
    expect(tsx).toMatch(/scopeActive && \([\s\S]*data-sidebar-new-session/)
  })

  it('认知容器强调：scope 题注 + 标签条 tooltip 文案；CCC 集合传入组头', () => {
    expect(tsx).toContain('data-sidebar-scope-caption')
    expect(tsx).toContain('data-cognitive-container')
    expect(tsx).toContain("t('workspace.cognitiveContainer')")
    expect(tsx).toContain('cccWorkspaceIds={cccWorkspaceIds}')
    expect(tsx).toContain('ccc={group.workspaceId !== undefined && cccWorkspaceIds.has(group.workspaceId)}')
  })
})

describe('module.css — 标签条、题注与认知容器徽标', () => {
  it('标题行标签条样式：.scopeTabs / .scopeTab / 选中指示 / 运行点；旧 .activityBar 已删', () => {
    expect(css).toMatch(/\.scopeTabs\s*\{[^}]*display:\s*flex/s)
    expect(css).toMatch(/\.scopeTab\s*\{[^}]*height:\s*24px/s)
    expect(css).toMatch(/\.scopeTabActive::before\s*\{[^}]*content:\s*''/s)
    expect(css).toMatch(/\.scopeTabDot\s*\{[^}]*border-radius:\s*50%/s)
    expect(css).not.toMatch(/\.activityBar\s*\{/)
  })

  it('题注与认知容器徽标；Rows 组头徽标 side', () => {
    expect(css).toMatch(/\.scopeCaption\s*\{[^}]*display:\s*flex/s)
    expect(css).toMatch(/\.cccBadge\s*\{[^}]*white-space:\s*nowrap/s)
    expect(rows).toContain('css.cccBadge')
    expect(rows).toContain('ccc === true &&')
    expect(rowsCss).toMatch(/\.projectLine\s*\{[^}]*display:\s*flex/s)
    expect(rowsCss).toMatch(/\.cccBadge\s*\{/)
  })
})

describe('locales.ts — 文案 8 语言齐备', () => {
  it('rail.* 四条仍 8 语齐备，placeholderScope 带 {name}', () => {
    const keys = ['rail.aria', 'rail.all', 'rail.running', 'search.placeholderScope']
    for (const key of keys) {
      const re = new RegExp(`'${key.replace('.', '\\.')}':`, 'g')
      expect((locales.match(re) ?? []).length, key).toBe(8)
    }
    const scoped = locales.match(/'search\.placeholderScope':\s*'[^']*'/g) ?? []
    expect(scoped).toHaveLength(8)
    for (const line of scoped) expect(line).toContain('{name}')
  })

  it('认知容器（workspace.cognitiveContainer）8 语齐备，中文 = 认知容器', () => {
    expect((locales.match(/'workspace\.cognitiveContainer':/g) ?? []).length).toBe(8)
    expect(locales).toContain("'workspace.cognitiveContainer': '认知容器'")
  })
})
