/**
 * ccc-panel.test.ts — 工作区右键「查看 CCC 详情」面板（`src/client/ccc-panel.ts`）
 *
 * 判据两层：
 *  ① 计数纯函数 summarizeCccTrajectories 的边界（载体/在跑/常驻/待唤醒）；
 *  ② registerCccDetailMenu 挂在 workspace 目标族上、只在 CCC 上贡献、run 把 target 交回；
 *  ③ 面板数据源 fetchCccDetail 走 `/serenity/ccc-detail?workspace=`（客户端不拼 CCC 根）。
 */
import { describe, it, expect } from 'vitest'
import {
  summarizeCccTrajectories, registerCccDetailMenu, type CccTrajectoryRow,
} from '../src/client/ccc-panel.js'

function row(over: Partial<CccTrajectoryRow> = {}): CccTrajectoryRow {
  return {
    dirName: '2026-12-31--S1--演示',
    code: 'S1',
    name: '演示',
    carrierSessionId: null,
    carrierAlive: null,
    ageDays: 1,
    hasSessionMd: true,
    cro: false,
    hasPrompt: false,
    resident: false,
    pinned: false,
    ...over,
  }
}

describe('summarizeCccTrajectories —— 计数边界', () => {
  it('空清单 ⇒ 全 0', () => {
    expect(summarizeCccTrajectories([])).toEqual({ active: 0, withCarrier: 0, running: 0, resident: 0, pendingWake: 0 })
  })

  it('载体/在跑/常驻/待唤醒各按对应字段计数（unknown 不算 running）', () => {
    const s = summarizeCccTrajectories([
      row({ carrierSessionId: 'sess-1', carrierAlive: true, resident: true, pendingWakes: 2 }),
      row({ carrierSessionId: 'sess-2', carrierAlive: false }),
      row({ carrierSessionId: 'sess-3', carrierAlive: null }),
      row({ pendingWakes: 0 }),
    ])
    expect(s).toEqual({ active: 4, withCarrier: 3, running: 1, resident: 1, pendingWake: 1 })
  })
})

interface Contribution {
  id: string
  target: string
  order: number
  resolve: (target: unknown) => Array<Record<string, unknown>>
}

describe('registerCccDetailMenu —— 工作区右键「查看 CCC 详情」', () => {
  function fakeCtx(): { contextMenus: unknown; contributions: Contribution[] } {
    const contributions: Contribution[] = []
    const contextMenus = { register: (c: Contribution) => { contributions.push(c); return () => {} } }
    return { contextMenus, contributions }
  }

  it('挂在 workspace 族、order 50，只在 CCC 上贡献', () => {
    const { contextMenus, contributions } = fakeCtx()
    const opened: unknown[] = []
    const stop = registerCccDetailMenu(contextMenus as never, id => id === 'ccc', '查看 CCC 详情', t => opened.push(t))
    expect(contributions).toHaveLength(1)
    expect(contributions[0]).toMatchObject({ id: 'serenity-ccc-detail', target: 'workspace', order: 50 })

    const target = { workspaceId: 'plain', path: '/x', displayTitle: '普通工作区' }
    expect(contributions[0]!.resolve(target)).toEqual([])

    const cccTarget = { workspaceId: 'ccc', path: '/ccc', displayTitle: '认知容器' }
    const actions = contributions[0]!.resolve(cccTarget)
    expect(actions).toHaveLength(1)
    expect(actions[0]).toMatchObject({
      id: 'cccDetail', label: '查看 CCC 详情', icon: { key: 'workspace.info' },
    })
    ;(actions[0]!.run as () => void)()
    expect(opened).toEqual([cccTarget])
    stop()
  })
})
