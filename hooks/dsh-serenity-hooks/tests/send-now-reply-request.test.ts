/*
 * send-now-reply-request.test.ts — `send-now --replyRequested`（2026-11-29 owner 令「按 A 做成可选参数」）
 *
 * ## owner 原话与它约束出的两条硬判据
 *
 * > 「通信上也不是所有消息都需要回复。」⇒ **默认必须是不要求回复**。
 *
 * ⇒ ① **默认路径逐字不变**：不带参时，投递正文与回执**一个字都不许多**。
 *      这条是"可选参数"的全部价值 —— 若默认路径悄悄多了一行，那不是加了开关，是加了噪音。
 *   ② **要求必须落进「对方真会读的那一面」**：目标读到的只有正文 ⇒
 *      要求写在正文之外（元数据/回执里）等于没要求（D310「读而没说 = 半个功能」同族）。
 *
 * ⚠️ 也钉住"不许过度承诺"：要求回话 **≠** 会回话。回执里⛔ 不许出现"会回"的暗示。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { buildSendText } from '../src/wake/scheduler.js'

const SRC = join(import.meta.dirname, '..', 'src')
const tool = readFileSync(join(SRC, 'tools', 'cognitive-trajectory.ts'), 'utf8')
const scheduler = readFileSync(join(SRC, 'wake', 'scheduler.ts'), 'utf8')

const FAKE_TARGET = { dirName: '2026-01-01--S999--fake', sessionMd: '/x/SESSION.md' } as never

describe('R1 默认不带 ⇒ 正文与回执一字不多', () => {
  it('R1a 🔴 不带参数时，正文里**不得**出现"需要回话"任何字样', () => {
    const text = buildSendText(FAKE_TARGET, '普通通知，不需要回复', 'S142')
    expect(text).toContain('[即时消息]')
    expect(text).toContain('普通通知，不需要回复')
    // 关键：默认路径不许被这条新功能污染
    expect(text, '默认路径混进了回话要求 ⇒ 把"可选"做成了"默认"').not.toContain('需要回话')
    expect(text).not.toContain('send-now')
  })

  it('R1b 显式传 false 与不传，**逐字相同**（⛔ 不许有"传了 false 反而多一行"这种分支）', () => {
    const a = buildSendText(FAKE_TARGET, 'x', 'S142')
    const b = buildSendText(FAKE_TARGET, 'x', 'S142', false)
    expect(b).toBe(a)
  })

  it('R1c 默认正文仍保留三件必备：[即时消息] 标记 ／ 发起者 ／ 时间', () => {
    const text = buildSendText(FAKE_TARGET, 'm', 'S142')
    expect(text).toContain('[即时消息]')
    expect(text).toContain('S142')
    expect(text).toMatch(/当前时间/)
  })
})

describe('R2 带要求 ⇒ 必须写进正文（对方只会读正文）', () => {
  it('R2a 🔴 正文出现"需要回话"，且**点名回给谁**（不点名等于让目标去猜）', () => {
    const text = buildSendText(FAKE_TARGET, '这个要你回', 'S142', true)
    expect(text).toContain('需要回话')
    expect(text, '没点名回给谁 ⇒ 目标不知道回哪儿').toContain('send-now')
    expect(text).toContain('S142')
  })

  it('R2b 原消息正文**仍然完整保留**（⛔ 不许被要求行挤掉或截断）', () => {
    const msg = '很长的正文'.repeat(20)
    const text = buildSendText(FAKE_TARGET, msg, 'S142', true)
    expect(text).toContain(msg)
  })

  it('R2c 要求行必须在**原文之前**（目标先读到要求，再读任务；反过来容易被当成正文一部分）', () => {
    const text = buildSendText(FAKE_TARGET, '任务正文', 'S142', true)
    const iReq = text.indexOf('需要回话')
    const iMsg = text.indexOf('任务正文')
    expect(iReq).toBeGreaterThan(-1)
    expect(iMsg).toBeGreaterThan(-1)
    expect(iReq, '要求行跑到了正文后面').toBeLessThan(iMsg)
  })
})

describe('R3 工具层：默认值方向 + 不过度承诺', () => {
  it('R3a 正控：两个源文件都读到了内容（⛔ 否则下面全是空集上的绿）', () => {
    expect(tool.length).toBeGreaterThan(5000)
    expect(scheduler.length).toBeGreaterThan(5000)
  })

  it('R3b 🔴 判据必须是 `=== true`，⛔ 不许写成 `!== false`（后者会让"没传"变成"要回"）', () => {
    expect(tool).toContain('args.replyRequested === true')
    // ⚠️ 只扫**代码行**，⛔ 不扫注释：我在注释里正解释"为什么不用 `!== false`"，
    //    整文件 contains 会把那段解释当成违规（本判据第一版就是这样红掉的）。
    const codeLines = tool
      .split('\n')
      .filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*') && !l.trim().startsWith('/*'))
      .join('\n')
    expect(
      codeLines,
      '写成了 !== false ⇒ 默认就要求回复，直接违背 owner 那句「不是所有消息都需要回复」',
    ).not.toContain('args.replyRequested !== false')
  })

  it('R3c 🔴 回执必须同时说出「我做了什么」与「我不能保证什么」', () => {
    const i = tool.indexOf('已即时投递')
    expect(i).toBeGreaterThan(-1)
    const seg = tool.slice(i, i + 2000)
    expect(seg, '没说清"要求已写进对方载体"').toContain('需要回话')
    expect(seg, '⛔ 不许让人以为要求了就一定回').toMatch(/不保证|仍看它/)
  })

  it('R3d 参数面：存在且默认语义写清（可选、仅 send-now）', () => {
    expect(tool).toContain('replyRequested')
    expect(tool).toMatch(/send-now ONLY/)
    expect(tool).toMatch(/default false/)
  })
})
