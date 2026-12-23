/**
 * client-popover-clip-guard.test.ts — 自绘 popover 定位形态守卫（S142，2026-09-17）
 *
 * 形态现由 Serenity-UI 的 SerenityPanel 承载（SafeModePanel 作为数据容器），
 * 本文件仍钉住三条不变量：fixed 定位、portal 到 body、外点关闭同时认触发器与卡片。
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const clientDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'client')
const css = readFileSync(join(clientDir, 'serenity-ui', 'styles.css'), 'utf-8')
const panelTsx = readFileSync(join(clientDir, 'serenity-ui', 'SerenityPanel.tsx'), 'utf-8')
const wrapperTsx = readFileSync(join(clientDir, 'SafeModePanel.tsx'), 'utf-8')

function ruleBody(source: string, selector: string): string {
  const re = new RegExp(`(?:^|\\n)\\${selector}\\s*\\{([^}]*)\\}`)
  const m = re.exec(source)
  if (!m) throw new Error(`rule not found: ${selector}`)
  // The leading newline shares the capture group's preceding char; return the body only.
  return m[1]
}

const pop = ruleBody(css, '.sui-pop')

describe('自绘 popover 定位形态（防"祖先 overflow 裁切"回归）', () => {
  it('.sui-pop 用 position: fixed（不受祖先 overflow 裁切）', () => {
    expect(pop).toMatch(/position:\s*fixed/)
    expect(pop).not.toMatch(/position:\s*absolute/)
  })

  it('宽度保留视口兜底（窄视口不溢出）', () => {
    expect(pop).toMatch(/width:\s*min\(\s*420px\s*,\s*calc\(100vw\s*-\s*24px\)\s*\)/)
  })

  it('坐标由组件计算：useLayoutEffect + getBoundingClientRect + 视口夹取', () => {
    expect(panelTsx).toMatch(/useLayoutEffect\(/)
    expect(panelTsx).toMatch(/getBoundingClientRect\(\)/)
    expect(panelTsx).toMatch(/window\.innerWidth/)
    expect(panelTsx).toMatch(/Math\.max\(8,/)
  })
})

describe('popover 必须 portal 出 titleCluster（宿主 0.2.2 加了 mask-image）', () => {
  it('① 卡片真的走 createPortal，且挂到 document.body', () => {
    expect(wrapperTsx, 'popover 必须用 createPortal 渲染').toMatch(/createPortal\s*\(/)
    expect(wrapperTsx, 'portal 挂载点必须是 document.body').toMatch(/document\.body/)
  })

  it('② 关闭态不渲染卡片（无常驻 iframe）', () => {
    expect(panelTsx).toMatch(/const content = open && \(/)
    expect(panelTsx).toMatch(/\{content &&/)
  })

  it('③ 外点关闭判据同时认 trigger 与 panel（portal 后 root.contains 对卡片恒 false）', () => {
    expect(panelTsx, 'trigger 侧判据必须在').toMatch(/trigger\.current\?\.contains/)
    expect(panelTsx, 'panel 侧判据必须在（否则一开就关）').toMatch(/panel\.current\?\.contains/)
  })

  it('④ fixed 保留（body 下仍是视口坐标）', () => {
    expect(pop).toMatch(/position:\s*fixed/)
  })
})

describe('CCC 状态面板：tab 布局（活跃轨迹／技能／订阅互斥显示）', () => {
  const tabs = ruleBody(css, '.sui-tabs')
  const records = ruleBody(css, '.sui-records')

  it('用 tab（role=tablist/tab / aria-selected）而不是并排 panel', () => {
    expect(panelTsx).toMatch(/sui-tabs/)
    expect(panelTsx).toMatch(/role="tablist"/)
    expect(panelTsx).toMatch(/role="tab"/)
    expect(panelTsx).toMatch(/aria-selected=/)
    expect(panelTsx).not.toMatch(/sui-panels/)
  })

  it('tab 状态驱动条件渲染（同一时刻只渲染一个列表）', () => {
    expect(panelTsx).toMatch(/tab === 0/)
    expect(panelTsx).toMatch(/tab === 1/)
    expect(panelTsx).toMatch(/tab === 2 && subscriptionsDetail !== undefined/)
    expect(panelTsx).toMatch(/tabIds.*trajectories.*skills.*subscriptions/)
    expect(wrapperTsx).toContain('<SubscriptionsView')
  })

  it('tab 容器与记录区可滚动但不外溢', () => {
    expect(tabs).toMatch(/overflow:\s*hidden/)
    expect(tabs).toMatch(/min-height:\s*0/)
    expect(records).toMatch(/overflow-y:\s*auto/)
  })
})
