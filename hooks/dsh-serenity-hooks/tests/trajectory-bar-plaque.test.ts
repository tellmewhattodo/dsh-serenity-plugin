/**
 * trajectory-bar-plaque.test.ts — 左侧轨迹栏「铭牌 Plaque」形态判据（owner 2026-12-22 裁 A）
 *
 * 判据（不渲染 DOM，读源码/样式）：
 *  ① Rows.tsx 给带 trajectory 的行加显式类 `.trajectoryRow`，且**只**对轨迹行加（不是所有会话行）。
 *  ② `.sessionRow.trajectoryRow` 是圆角细框＋浅底（圆角 radius-md=12px，有框 vs 无框）。
 *  ③ 档号章 `.trajectoryRow .rowSubtitleCode` 是 1px 方框小印（等宽 10px）。
 *  ④ hover 只改边框色，不浮起/不变圆/不改底色。
 *  ⑤ 选中态整行反白：background=label-primary / color=bg-base，子文字同步反白。
 *  ⑥ archived 态保留铭牌形态但换细边界（描边 l2、透明底）。
 *  ⑦ 普通会话行无铭牌，但选中态与轨迹一致整行反白。
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const rowsDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'client', 'workspace', 'rows')
const tsx = readFileSync(join(rowsDir, 'Rows.tsx'), 'utf-8')
const css = readFileSync(join(rowsDir, 'Rows.module.css'), 'utf-8')

function block(selectorRe: RegExp): string {
  const m = selectorRe.exec(css)
  expect(m, `CSS 未找到规则: ${selectorRe}`).not.toBeNull()
  return m![0]
}

describe('轨迹行铭牌：Rows.tsx 类名判据', () => {
  it('① 轨迹行加显式 css.trajectoryRow（只对 trajectory 定义的行）', () => {
    expect(tsx).toContain('trajectory !== undefined && css.trajectoryRow')
    // 反向：不得对所有 sessionRow 无条件挂上（那会让普通会话行也变铭牌）
    expect(tsx).not.toMatch(/css\.sessionRow,\s*css\.trajectoryRow/)
  })
})

describe('轨迹行铭牌：Rows.module.css 形态判据', () => {
  it('② 铭牌基础：圆角 radius-md（12px）+ 1px 细框（inset shadow 不占盒模型）+ 浅底 token', () => {
    const b = block(/\.sessionRow\.trajectoryRow\s*\{[^}]*\}/)
    expect(b).toContain('border-radius: var(--dsw-radius-md)')
    expect(b).toContain('var(--dsw-alias-bg-layer-1)')
    expect(b).toContain('inset 0 0 0 1px var(--dsw-alias-border-l1)')
  })

  it('③ 档号章：rowSubtitleCode 方框小印（1px 边框、2px 圆角、10px 等宽字号）', () => {
    const b = block(/\.trajectoryRow \.rowSubtitleCode\s*\{[^}]*\}/)
    expect(b).toContain('border: 1px solid var(--dsw-alias-border-l2)')
    expect(b).toContain('border-radius: 2px')
    expect(b).toContain('font-size: 10px')
    expect(b).toContain('line-height: 14px')
    expect(b).toContain('color: var(--dsw-alias-state-business-primary)')
  })

  it('④ hover 只提亮边框：不改底色（保持 layer-1）、不浮起（无 transform）、不变圆', () => {
    const b = block(/\.sessionRow\.trajectoryRow:hover\s*\{[^}]*\}/)
    expect(b).toContain('var(--dsw-alias-bg-layer-1)')
    expect(b).toContain('inset 0 0 0 1px var(--dsw-alias-border-l3)')
    expect(b).not.toMatch(/transform\s*:/)
    expect(b).not.toMatch(/border-radius\s*:/)
  })

  it('⑤ 选中态反白：背景 label-primary / 文字 bg-base，且子文字（标题/副行/档号/时间）同步反白', () => {
    const b = block(/\.sessionRow\.trajectoryRow\.selected,[^{]*\{[^}]*\}/)
    expect(b).toContain('background-color: var(--dsw-alias-label-primary)')
    expect(b).toContain('color: var(--dsw-alias-bg-base)')
    // 覆盖 hover/menuOpen 的填充（选中态不被 hover 改回浅底）
    expect(b).toContain('.selected:hover')
    expect(b).toContain('.selected.menuOpen')
    for (const sub of ['.title', '.rowSubtitle', '.rowSubtitleCode', '.rowResting', '.time']) {
      expect(css).toContain(`.sessionRow.trajectoryRow.selected ${sub}`)
    }
  })

  it('⑥ archived 态保留铭牌（radius-md 角）但描边降一档、透明底', () => {
    const b = block(/\.sessionRow\.trajectoryRow\.archived\s*\{[^}]*\}/)
    expect(b).toContain('border-radius: var(--dsw-radius-md)')
    expect(b).toContain('background-color: transparent')
    expect(b).toContain('var(--dsw-alias-border-l2)')
  })

  it('⑦ 普通会话行无铭牌，但选中态同样整行反白（与轨迹一致）', () => {
    expect(css).toMatch(/\.sessionRow\s*\{[^}]*border-radius:\s*var\(--dsw-radius-md\)/)
    const b = block(/\.sessionRow\.selected,[^{]*\{[^}]*\}/)
    expect(b).toContain('background-color: var(--dsw-alias-label-primary)')
    expect(b).toContain('color: var(--dsw-alias-bg-base)')
    expect(b).toContain('.selected:hover')
    expect(b).toContain('.selected.menuOpen')
    for (const sub of ['.title', '.rowResting', '.time']) {
      expect(css).toContain(`.sessionRow.selected ${sub}`)
    }
    expect(css).toContain('.searchResultRow.selected .searchResultTitle')
  })

  it('拖拽插入线仍在（dropBefore/dropAfter 规则未被本次改动删除）', () => {
    expect(css).toContain('.sessionRow.dropBefore::before,')
    expect(css).toContain('.sessionRow.dropAfter::after')
  })
})
