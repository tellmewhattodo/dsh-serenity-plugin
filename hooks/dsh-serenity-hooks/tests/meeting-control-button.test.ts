/**
 * meeting-control-button.test.ts — 语音记录按钮必须是「按钮形」，不能被环境区通用列表行规则压成满宽一条
 * （owner 2026-12-31 截图反馈「它是个按钮，做成按钮的样子」）。
 *
 * 缺陷形态：`serenity-ui/styles.css` 的 `.sui-env button`（特异度 0,1,1）给 `.sui-env` 内**所有** button
 * 上了列表行形态（width:100%／height:32px／background:transparent／text-align:start），
 * 压过了 `meeting.css` 原先的 `.sui-meetingStart`（0,1,0）⇒ 边框与底色被抹、按钮被拉成整行。
 *
 * 判据（不渲染 DOM，按层叠规则读源样式）：
 *  ① 从 styles.css 实测 `.sui-env button` 的特异度（前提锚，不写死数字）；
 *  ② meeting.css 里管 .sui-meetingStart 的那条规则特异度 **严格大于** ①；
 *  ③ 那条规则自己写回按钮形态：width:auto、height:auto、可见边框、可见底色。
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const clientDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'client')
const meetingCss = readFileSync(join(clientDir, 'meeting', 'meeting.css'), 'utf-8')
const envCss = readFileSync(join(clientDir, 'serenity-ui', 'styles.css'), 'utf-8')

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

function parseBlocks(css: string): { selector: string; body: string }[] {
  const src = stripComments(css)
  const out: { selector: string; body: string }[] = []
  const re = /([^{}]+)\{([^{}]*)\}/g
  let m: RegExpExecArray | null
  while ((m = re.exec(src)) !== null) {
    const selector = m[1].trim()
    if (!selector || selector.startsWith('@')) continue
    out.push({ selector, body: m[2] })
  }
  return out
}

/** 单个复杂选择器（已写成一份、不含逗号）的 (类/属性/伪类, 类型) 计数；本文件只需要比对大小。
 *  必须数**整串**（祖先复合也在内）——第一版只数最后一个复合，把 `.sui-env button` 算成 (0,1)，
 *  于是变异检验（把选择器降回单类）照样绿，判据没有判别力。 */
function specificity(selector: string): [number, number] {
  let classes = 0
  let types = 0
  const tokens = selector.trim().replace(/:not\([^)]*\)/g, '')
    .match(/(\.[\w-]+|\[[^\]]+\]|:[\w-]+(?:\([^)]*\))?)|[a-zA-Z][\w-]*/g) ?? []
  for (const t of tokens) {
    if (t.startsWith('.') || t.startsWith('[') || t.startsWith(':')) classes += 1
    else types += 1
  }
  return [classes, types]
}

function greater(a: [number, number], b: [number, number]): boolean {
  return a[0] > b[0] || (a[0] === b[0] && a[1] > b[1])
}

function selectorList(s: string): string[] {
  return s.split(',').map((x) => x.trim()).filter(Boolean)
}

describe('语音记录按钮形态（不被 .sui-env button 列表行规则吞掉）', () => {
  const envRule = parseBlocks(envCss).find(
    (b) => selectorList(b.selector).includes('.sui-env button') && /width:\s*100%/.test(b.body),
  )

  it('① 前提锚：styles.css 仍有「.sui-env button 满宽列表行」＋透明底这两条通用规则（否则本判据该重新校准）', () => {
    expect(envRule, '未在 serenity-ui/styles.css 找到带 width:100% 的 .sui-env button 规则').toBeDefined()
    expect(envRule!.body).toMatch(/height:\s*32px/)
    const reset = parseBlocks(envCss).find(
      (b) => selectorList(b.selector).includes('.sui-env button') && /background:\s*transparent/.test(b.body),
    )
    expect(reset, '未找到 .sui-env button 的透明底重置规则').toBeDefined()
  })

  it('② meeting.css 的会议按钮规则特异度严格大于 .sui-env button', () => {
    const generic = specificity('.sui-env button')
    const blocks = parseBlocks(meetingCss).filter((b) =>
      selectorList(b.selector).some((s) => /\.sui-meetingStart$/.test(s)),
    )
    expect(blocks.length, 'meeting.css 应有管 .sui-meetingStart 的规则').toBeGreaterThan(0)
    const all = blocks.flatMap((b) => selectorList(b.selector).filter((s) => /\.sui-meetingStart$/.test(s)))
    for (const sel of all) {
      expect(greater(specificity(sel), generic), `选择器 ${sel} 特异度不够，会被 .sui-env button 压掉`).toBe(true)
    }
  })

  it('③ 那条规则自己写回按钮形态：宽高自适应 + 可见边框 + 可见底色', () => {
    const rule = parseBlocks(meetingCss).find((b) =>
      selectorList(b.selector).some((s) => /\.sui-meetingStart$/.test(s)),
    )
    expect(rule).toBeDefined()
    const body = rule!.body
    expect(body).toMatch(/width:\s*auto/)
    expect(body).toMatch(/height:\s*auto/)
    expect(body).toMatch(/border:\s*1px solid var\(--dsw-alias-border-/)
    expect(body).toMatch(/background:\s*var\(--dsw-alias-bg-/)
    expect(body).toMatch(/display:\s*inline-flex/)
  })
})

const meetingTsx = readFileSync(join(clientDir, 'meeting', 'MeetingControl.tsx'), 'utf-8')

function enclosing(text: string, startNeedle: string, endNeedle: string): string {
  const i = text.indexOf(startNeedle)
  expect(i, `未找到 ${startNeedle}`).toBeGreaterThan(-1)
  const j = text.indexOf(endNeedle, i)
  return text.slice(i, j > -1 ? j : text.length)
}

describe('语音记录按钮：播放/停止图标与交互态', () => {
  it('① 开始按钮带播放图标，停止按钮带停止图标（图标是 svg 子节点，不是文字）', () => {
    const startBtn = enclosing(meetingTsx, 'className="sui-meetingStart"', '</button>')
    expect(startBtn).toContain('<PlayIcon />')
    const stopBtn = enclosing(meetingTsx, 'className="sui-meetingStop"', '</button>')
    expect(stopBtn).toContain('<StopIcon />')
    expect(meetingTsx).toContain('function PlayIcon(')
    expect(meetingTsx).toContain('function StopIcon(')
  })

  it('② 图标样式特异度高于 .sui-env svg（否则被通用 16px 线性图标吞掉 fill/stroke）', () => {
    const iconRule = parseBlocks(meetingCss).find((b) =>
      selectorList(b.selector).some((s) => s.includes('.sui-meetingIcon')),
    )
    expect(iconRule).toBeDefined()
    const sel = selectorList(iconRule!.selector).find((s) => s.includes('.sui-meetingIcon'))!
    expect(greater(specificity(sel), specificity('.sui-env svg'))).toBe(true)
    expect(iconRule!.body).toMatch(/fill:\s*currentColor/)
    expect(iconRule!.body).toMatch(/stroke:\s*none/)
  })

  it('③ 交互态齐：hover / active / focus-visible / disabled 都有规则', () => {
    const sels = parseBlocks(meetingCss).flatMap((b) => selectorList(b.selector))
    for (const suffix of [':hover', ':active', ':focus-visible', ':disabled']) {
      expect(sels.some((s) => s.includes('.sui-meetingStart') && s.includes(suffix)), `缺 ${suffix}`).toBe(true)
    }
    expect(sels.some((s) => s.includes('.sui-meetingStop') && s.includes(':hover'))).toBe(true)
    expect(meetingCss).toMatch(/transition:/)
  })
})
