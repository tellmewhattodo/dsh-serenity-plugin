/**
 * trajectory-row-text.test.ts — 轨迹行第二行文字（从旧 DOM 装饰搬进行渲染的唯一判据）
 *
 * 🔴 每条判据都有具体来源（2026-12-13 真机实测）：
 *  - 宿主标题 == 名称/目录名/代号 ⇒ 第二行是同一份数据的复读 ⇒ 不画；
 *  - 宿主占位标题（未命名 / Untitled）不是信息 ⇒ 不画；
 *  - 唤醒字段存在但解析不了 ⇒ 回落标题判据（⛔ 不因此丢信息）；
 *  - 解析不了 ⇒ `null`（⛔ 不冒充成「没有唤醒」）。
 */
import { describe, expect, it } from 'vitest'
import {
  codeOnSecondLine, relativeWakeOf, secondLineOf, trajectorySubtitleOf,
} from '../src/client/trajectory-row-text.js'

describe('secondLineOf —— 第二行该显示什么', () => {
  const now = Date.parse('2026-12-13T20:00:00+08:00')
  const in2h = '2026-12-13T22:00:00+08:00'
  const t = {
    code: 'S142',
    name: '长期维护',
    dirName: '2026-08-24--S142--长期维护',
  }

  it('① 有在办唤醒 ⇒ 唤醒优先（B 级，宿主没有这一格）', () => {
    expect(secondLineOf({ ...t, nextWakeAt: in2h }, t.dirName, now)).toBe('下一次唤醒 2 小时')
  })

  it('🔴 ② 宿主标题 == 名称 + == 目录名 ⇒ ⛔ 不画第二行（真机实测的重复形态）', () => {
    expect(secondLineOf(t, t.dirName, now)).toBeNull()
    expect(secondLineOf(t, t.name, now)).toBeNull()
  })

  it('✅ ③ 标题与名称确实不同 ⇒ 显示它（这才是真的有第二行信息）', () => {
    expect(secondLineOf(t, '别的什么标题', now)).toBe('别的什么标题')
  })

  it('④ 标题为空 ⇒ null（⛔ 留白，不假装有第二行）', () => {
    expect(secondLineOf(t, '', now)).toBeNull()
    expect(secondLineOf(t, '   ', now)).toBeNull()
  })

  it('🔴 ⑤ 唤醒字段存在但解析不了 ⇒ 回落标题判据（⛔ 不许因此判"没有第二行"而丢信息）', () => {
    expect(secondLineOf({ ...t, nextWakeAt: '不是时间' }, '别的标题', now)).toBe('别的标题')
  })

  it('⑥ nextWakeAt 为 null（确定没有唤醒）⇒ 走标题判据', () => {
    expect(secondLineOf({ ...t, nextWakeAt: null }, '别的标题', now)).toBe('别的标题')
    expect(secondLineOf({ ...t, nextWakeAt: null }, t.dirName, now)).toBeNull()
  })

  it('🔴 ⑦ 宿主标题只是 code 的副本 ⇒ 不画第二行（name.md 起名后旧标题停在编号上）', () => {
    expect(secondLineOf(t, t.code, now)).toBeNull()
  })

  it('🔴 ⑧ 宿主占位标题（未命名 / Untitled）⇒ 不画第二行（那不是信息）', () => {
    expect(secondLineOf(t, '未命名', now)).toBeNull()
    expect(secondLineOf(t, 'Untitled', now)).toBeNull()
    expect(secondLineOf(t, ' 未命名 ', now)).toBeNull()
    // 正控：真实的宿主标题仍然显示
    expect(secondLineOf(t, '真实的会话标题', now)).toBe('真实的会话标题')
  })
})

describe('codeOnSecondLine / trajectorySubtitleOf —— 编号放第二行', () => {
  const now = Date.parse('2026-12-13T20:00:00+08:00')
  const t = {
    code: 'platform-9231',
    name: 'platform-9231',
    dirName: '2026-12-14--platform-9231',
  }

  it('name != code ⇒ code 放第二行；name == code ⇒ 不重复画', () => {
    expect(codeOnSecondLine({ ...t, name: '平台 9231 需求' })).toBe('platform-9231')
    expect(codeOnSecondLine(t)).toBeNull()
  })

  it('两段都没有 ⇒ 整行退回单行高度（null，⛔ 不是空对象）', () => {
    expect(trajectorySubtitleOf(t, t.name, now)).toBeNull()
  })

  it('只有编号段 ⇒ 有第二行（code 非空、text 为 null）', () => {
    expect(trajectorySubtitleOf({ ...t, name: '平台 9231 需求' }, '平台 9231 需求', now)).toEqual({
      code: 'platform-9231',
      text: null,
    })
  })

  it('只有文字段 ⇒ 有第二行（code 为 null、text 非空）', () => {
    expect(trajectorySubtitleOf(t, '另一个标题', now)).toEqual({ code: null, text: '另一个标题' })
  })

  it('两段都有 ⇒ 都给出', () => {
    expect(trajectorySubtitleOf({ ...t, name: '平台 9231 需求' }, '另一个标题', now)).toEqual({
      code: 'platform-9231',
      text: '另一个标题',
    })
  })
})

describe('relativeWakeOf —— 待唤醒的相对时刻（B 级信号，宿主没有这一格）', () => {
  const now = Date.parse('2026-12-13T20:00:00+08:00')

  it('分钟 / 小时 / 天 三档，粗粒度', () => {
    expect(relativeWakeOf('2026-12-13T20:15:00+08:00', now)).toBe('15 分钟')
    expect(relativeWakeOf('2026-12-13T22:00:00+08:00', now)).toBe('2 小时')
    expect(relativeWakeOf('2026-12-16T20:00:00+08:00', now)).toBe('3 天')
  })

  it('🔴 到点/过期 ⇒ "已到点"，⛔ 不显示负数', () => {
    expect(relativeWakeOf('2026-12-13T19:59:00+08:00', now)).toBe('已到点')
    expect(relativeWakeOf('2026-12-13T20:00:00+08:00', now)).toBe('已到点')
  })

  it('🔴 解析不了 ⇒ null（⛔ 不冒充成"没有唤醒"）', () => {
    expect(relativeWakeOf('不是时间', now)).toBeNull()
    expect(relativeWakeOf('', now)).toBeNull()
  })

  it('同名正控：同一个时刻在更晚的 now 下读数更小（证明它真的用了 nowMs）', () => {
    const iso = '2026-12-13T22:00:00+08:00'
    expect(relativeWakeOf(iso, now)).toBe('2 小时')
    expect(relativeWakeOf(iso, Date.parse('2026-12-13T21:00:00+08:00'))).toBe('1 小时')
  })
})
