/**
 * trajectory-row-menu.test.ts — 轨迹中心动作菜单（2026-12-16，owner「功能应当按照轨迹为中心进行设定」）
 *
 * 判据两组：
 * ① 行为：`registerTrajectoryMenus` 在 target 族 `trajectory` 上注册四条轨迹生命周期动作
 *    （置顶轨迹/重命名轨迹/复制轨迹标识/归档轨迹），标签/图标随 pinned 切换、写动作带 failureLabel；
 *    「查看轨迹详情」改挂 trajectory 族并按 carrierSessionId 查缓存。
 * ② 形态（client 侧无 DOM 测试环境，⛔ 不是"测不到就跳过"——源码断言钉住切 target 的那两处）：
 *    `SessionNodeItem` 轨迹行用 trajectory 目标、不渲染会话 hover 槽、不开放双击会话改名。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { registerTrajectoryMenus } from '../src/client/workspace/session-actions/trajectory-menus.js'
import { registerTrajectoryMenu } from '../src/client/trajectory-panel.js'

interface Contribution {
  id: string
  target: string
  order: number
  resolve: (target: unknown) => Array<Record<string, unknown>>
}

function fakeCtx(): { ctx: unknown; contributions: Contribution[]; notices: string[] } {
  const contributions: Contribution[] = []
  const notices: string[] = []
  const ctx = {
    locale: { bind: () => (key: string) => key },
    contextMenus: {
      register: (c: Contribution) => { contributions.push(c); return () => {} },
      notify: (text: string) => { notices.push(text) },
    },
    effect: (fn: () => unknown) => fn(),
  }
  return { ctx, contributions, notices }
}

const target = {
  root: '/ccc',
  dirName: '2026-12-16--S1--甲',
  code: 'S1',
  name: '甲',
  pinned: false,
  carrierSessionId: 's1',
}

describe('registerTrajectoryMenus —— 轨迹行右键菜单全是轨迹动作', () => {
  it('注册四条动作，全部 target=trajectory（不碰 session 族）', () => {
    const { ctx, contributions } = fakeCtx()
    registerTrajectoryMenus(ctx as never)
    expect(contributions.map(c => [c.id, c.target, c.order])).toEqual([
      ['trajectory.pin', 'trajectory', 100],
      ['trajectory.rename', 'trajectory', 200],
      ['trajectory.copy', 'trajectory', 450],
      ['trajectory.archive', 'trajectory', 600],
    ])
  })

  it('置顶按 pinned 切换标签与图标；归档带分隔并放 footer；三个写动作都有 failureLabel', () => {
    const { ctx, contributions } = fakeCtx()
    registerTrajectoryMenus(ctx as never)
    const byId = (id: string): Contribution => contributions.find(c => c.id === id)!
    expect(byId('trajectory.pin').resolve(target)[0]).toMatchObject({
      id: 'pin', label: 'menu.pinTrajectory', icon: { key: 'workspace.pin' }, failureLabel: 'toast.trajectoryActionFailed',
    })
    expect(byId('trajectory.pin').resolve({ ...target, pinned: true })[0]).toMatchObject({
      label: 'menu.unpinTrajectory', icon: { key: 'workspace.unpin' },
    })
    expect(byId('trajectory.rename').resolve(target)[0]).toMatchObject({
      id: 'rename', label: 'menu.renameTrajectory', icon: { key: 'workspace.rename' }, failureLabel: 'toast.trajectoryActionFailed',
    })
    expect(byId('trajectory.copy').resolve(target)[0]).toMatchObject({
      id: 'copy', label: 'menu.copyTrajectoryId', icon: { key: 'workspace.copy' },
    })
    const archive = byId('trajectory.archive').resolve(target)[0]
    expect(archive).toMatchObject({
      id: 'archive', label: 'menu.archiveTrajectory', icon: { key: 'workspace.archive' },
      separatorBefore: true, afterContent: true, failureLabel: 'toast.trajectoryActionFailed',
    })
  })

  it('查看轨迹详情改挂 trajectory 族：按 carrierSessionId 查缓存，查不到不贡献死项', () => {
    let captured: { id: string; target: string; order: number; resolve: (t: { carrierSessionId: string }) => unknown[] } | null = null
    const opened: unknown[] = []
    const stop = registerTrajectoryMenu(
      { register: (c: never) => { captured = c as never; return () => {} } } as never,
      carrierSessionId => carrierSessionId === 's1'
        ? { code: 'S1', name: '甲', dirName: '2026-12-16--S1--甲', carrierSessionId, carrierAlive: true, ageDays: 1, hasSessionMd: true }
        : null,
      (trajectory) => { opened.push(trajectory) },
    )
    expect(captured).not.toBeNull()
    expect(captured!.target).toBe('trajectory')
    expect(captured!.resolve({ carrierSessionId: 'nope' })).toEqual([])
    const actions = captured!.resolve({ carrierSessionId: 's1' }) as Array<{ label: string; run: () => void }>
    expect(actions).toHaveLength(1)
    expect(actions[0]?.label).toContain('S1')
    actions[0]?.run()
    expect(opened).toHaveLength(1)
    stop()
  })
})

describe('Rows.tsx 形态断言 —— 轨迹行切 target / 让位会话动作', () => {
  const src = ['Rows.tsx', 'RowsProject.tsx', 'RowsSearchResult.tsx', 'RowsSession.tsx', 'row-text.ts']
    .map(file => readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'client', 'workspace', 'rows', file),
      'utf-8',
    )).join('\n')

  it('轨迹行菜单目标切到 trajectory 族，按钮与右键手势共用同一目标', () => {
    expect(src).toContain("kind: 'trajectory'")
    expect(src).toContain('target: menuTarget')
    expect(src).toMatch(/getTriggerProps\(row\.blank \? undefined : menuTarget/)
  })

  it('轨迹行不渲染会话 hover 槽，不开放双击重命名（会话改名 ≠ 轨迹改名）', () => {
    expect(src).toMatch(/trajectory === undefined && \(\s*<span className=\{css\.rowQuickActions\}>/)
    expect(src).toContain('onDoubleClick={row.blank || !renamable || trajectory !== undefined ? undefined : requestRename}')
  })

  it('置顶指示按轨迹级 pinned 画（与会话行区分）', () => {
    expect(src).toContain('(trajectory !== undefined ? trajectory.pinned : row.pinned)')
  })
})
