/**
 * trajectory-panel.test.ts — 轨迹详情面板（`src/client/trajectory-panel.ts`）
 *
 * 判据三层：
 *  ① **三态映射**：`carrierAlive` → `run|idle|unknown`。🔴 关键格是 **`null` 必须落 `unknown`**，
 *     ⛔ 不许落 `idle` —— 「探针判死」与「探针抛错」塌成同一形态时，一次 IO 抖动会在界面上
 *     伪装成「这条轨迹没有载体」。
 *  ② **面板少废话**（owner「轨迹详情少点废话」）：留下的每一行都要回答一个别处答不了的问题；
 *     装配节用「它意味着什么」而不是内部名词。
 *  ③ **D6 窄屏**：断点与 `PANEL_NARROW_PX` 同值，窄屏贴底满宽（⛔ 不再是左浮动的 430px 遮罩）。
 *
 * ⚠️ ②③ 是**源码形态判据**（client 侧无 DOM 测试环境，见 `voyage-workspace-wiring.test.ts` 同一边界）；
 *    断言前先剥注释 —— 解释「为什么删掉」的注释不许被当成违规。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CARRIER_LABEL, carrierStateOf } from '../src/client/trajectory-panel.js'

const src = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'client', 'trajectory-panel.ts'),
  'utf-8',
)

describe('carrierStateOf —— 三态映射（⛔ 不许塌成 boolean）', () => {
  it('true ⇒ run', () => {
    expect(carrierStateOf(true)).toBe('run')
  })

  it('false ⇒ idle', () => {
    expect(carrierStateOf(false)).toBe('idle')
  })

  it('🔴 null ⇒ unknown（⛔ 不是 idle —— 这是塌陷缺陷的防线）', () => {
    expect(carrierStateOf(null)).toBe('unknown')
  })

  it('🔴 undefined ⇒ unknown（缺字段也是"读不到"，不是"死"）', () => {
    expect(carrierStateOf(undefined)).toBe('unknown')
  })

  it('三态互不相同（若 unknown 与 idle 同值，上面两条会假绿）', () => {
    const states = [carrierStateOf(true), carrierStateOf(false), carrierStateOf(null)]
    expect(new Set(states).size).toBe(3)
  })

  it('每个状态都有可读标签且互异', () => {
    expect(CARRIER_LABEL.run).not.toBe('')
    expect(new Set(Object.values(CARRIER_LABEL)).size).toBe(3)
  })
})

describe('D11 —— 详情面板少废话（owner「轨迹详情少点废话」）', () => {
  const panelRaw = /export function createTrajectoryPanel[\s\S]*$/.exec(src)?.[0] ?? ''
  const panelSrc = panelRaw
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')

  it('面板源码抓到了（否则下面几条是空断言）', () => {
    expect(panelRaw, '找不到 createTrajectoryPanel —— 判据要跟着实现一起更新').not.toBe('')
    // 正控：抓到的确实含面板该有的东西
    expect(panelSrc).toContain('sr-body')
    // 正控：剥注释真的生效（注释里的「口号行」在原文有、剥后无）
    expect(panelRaw).toContain('口号行')
    expect(panelSrc).not.toContain('口号行')
  })

  it('⛔ 不再有口号行，也不再渲染「目录」一行', () => {
    expect(panelSrc, '⛔ 口号行零信息，已删（不要复活）').not.toContain('口号行')
    expect(panelSrc, '⛔ 「目录」行与标题重复，已删').not.toMatch(/kv\(\s*'目录'/)
  })

  it('✅ 留下的三项各答一个别处答不了的问题', () => {
    expect(panelSrc, '状态 = 面板独有').toContain("'状态'")
    expect(panelSrc, '载体 id = 列表里读不出来，排查要能复制').toContain("'载体'")
    expect(panelSrc, '存续天数 = 面板独有').toContain("'存续'")
  })

  it('🔴 装配节：CRO／自定章程／常驻／指定模型 四项都能显示', () => {
    expect(panelSrc, '⛔ 装配了 CRO 必须显示（owner 点名）').toContain('CRO 会自动复核')
    expect(panelSrc, '⛔ 有自定提示词必须显示（owner 点名）').toContain('有自定章程')
    expect(panelSrc, '常驻声明要显示').toContain('声明常驻')
    expect(panelSrc, '指定模型要显示').toContain('指定模型')
  })

  it('🔴 装配节的用词是"意味着什么"，⛔ 不是内部名词', () => {
    // 正控：内部名词确实出现在**数据字段**上（证明我没把字段名删掉，只是不拿它当文案）
    expect(panelSrc).toContain('t.cro')
    const labelLines = panelSrc.split('\n').filter((l) => l.includes('settings.push'))
    expect(labelLines.length, '找不到装配节的文案行 —— 判据要跟着实现一起更新').toBeGreaterThanOrEqual(4)
    const joined = labelLines.join('\n')
    expect(joined, '⛔ 文案必须写清"意味着什么"（CRO 对人不是信息）').toContain('会自动复核')
    expect(joined, '⛔ 文案必须写清"意味着什么"（PROMPT.md 是文件名）').toContain('自定章程')
  })

  it('🔴 没有的设定不留空行（否则每条普通轨迹长出一片"无"）', () => {
    expect(panelSrc, '⛔ 必须有 `settings.length > 0` 这道闸').toMatch(/settings\.length\s*>\s*0/)
  })

  it('🔴 未知不许并入空闲：说清它不是什么', () => {
    expect(panelSrc, '⛔ unknown 必须有一行独立提示').toContain('不等于没有载体')
  })
})

describe('D6 —— 详情面板窄屏不盖满整屏', () => {
  it('🔴 面板 CSS 有窄屏 @media，且断点与 PANEL_NARROW_PX 同值', () => {
    const m = /@media \(max-width: (\d+)px\)/.exec(src)
    expect(m, '找不到面板窄屏 @media —— 判据要跟着实现一起更新').not.toBeNull()
    const px = Number(m![1])
    expect(src, `断点必须与 PANEL_NARROW_PX 同值（源码写的是 ${px}）`).toContain(`PANEL_NARROW_PX = ${px}`)
  })

  it('🔴 窄屏下面板贴底满宽（⛔ 不再是左浮动 430px）', () => {
    const block = /@media \(max-width: \d+px\) \{[\s\S]*?\n\}/.exec(src)?.[0] ?? ''
    expect(block).toContain('bottom: 0')
    expect(block).toContain('100vw')
  })
})
