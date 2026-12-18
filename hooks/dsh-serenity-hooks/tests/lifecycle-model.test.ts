/**
 * lifecycle-model.test.ts — 「轨迹生命周期」面板保存的纯逻辑（owner 2026-12-19 报「保存不了」）
 *
 * 钉两件：
 * ① 重建阈值**不是必填**：留空（或纯空白）= 回落全局，不写 `rebuildThresholdK`；
 *    🔴 旧实现 `Number('') === 0` 把空草稿当 0 ⇒ 报「必须在 50~4000 之间」= 看起来必填。
 * ② 保存只覆盖当前 CCC 的用户层行，其它用户层条目保留。
 */
import { describe, it, expect } from 'vitest'
import {
  nextLifecycleTable,
  parseThresholdDraft,
  planLifecycleSave,
} from '../src/client/lifecycle-model.js'

describe('parseThresholdDraft：空草稿不是 0', () => {
  it('空串 / 纯空白 ⇒ undefined（不是 Number("") 的 0）', () => {
    expect(parseThresholdDraft('')).toBeUndefined()
    expect(parseThresholdDraft('   ')).toBeUndefined()
  })

  it('数字文本 ⇒ 数值；非数字 ⇒ undefined', () => {
    expect(parseThresholdDraft(' 350 ')).toBe(350)
    expect(parseThresholdDraft('0')).toBe(0)
    expect(parseThresholdDraft('abc')).toBeUndefined()
    expect(parseThresholdDraft('Infinity')).toBeUndefined()
  })
})

describe('planLifecycleSave：重建阈值可留空，quiet 阈值必填', () => {
  it('🔴 重建阈值留空 ⇒ ok 且**不含** rebuildThresholdK（回落全局）', () => {
    const r = planLifecycleSave({ rebuildDraft: '', quietEnabled: false, quietThresholdDraft: '200' })
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.value).toEqual({ quietRebuild: { enabled: false, thresholdK: 200 } })
      expect('rebuildThresholdK' in r.value).toBe(false)
    }
  })

  it('重填重建阈值 ⇒ 带上它，且边界 50/4000 合法', () => {
    for (const v of ['50', '4000', '350']) {
      const r = planLifecycleSave({ rebuildDraft: v, quietEnabled: true, quietThresholdDraft: '250' })
      expect(r.ok).toBe(true)
      if (r.ok) expect(r.value).toEqual({ rebuildThresholdK: Number(v), quietRebuild: { enabled: true, thresholdK: 250 } })
    }
  })

  it('重建阈值非数字 / 越界（49、4001）⇒ 拒绝并给提示文案', () => {
    const bad = planLifecycleSave({ rebuildDraft: 'abc', quietEnabled: false, quietThresholdDraft: '200' })
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.notice).toContain('重建阈值必须是数字')
    for (const v of ['49', '4001']) {
      const r = planLifecycleSave({ rebuildDraft: v, quietEnabled: false, quietThresholdDraft: '200' })
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.notice).toContain('50~4000')
    }
  })

  it('quiet 阈值为空 / 非数字 / 越界 ⇒ 拒绝；边界 10/2000 合法', () => {
    for (const v of ['', 'abc', '9', '2001']) {
      const r = planLifecycleSave({ rebuildDraft: '', quietEnabled: true, quietThresholdDraft: v })
      expect(r.ok, `quiet 阈值 "${v}" 应被拒`).toBe(false)
    }
    for (const v of ['10', '2000']) {
      const r = planLifecycleSave({ rebuildDraft: '', quietEnabled: true, quietThresholdDraft: v })
      expect(r.ok).toBe(true)
    }
  })
})

describe('nextLifecycleTable：用户层只覆盖当前 CCC', () => {
  it('保留其它用户层条目；同 key 覆盖', () => {
    const user = { alpha: { rebuildThresholdK: 300 }, beta: { quietRebuild: { enabled: true, thresholdK: 150 } } }
    const next = nextLifecycleTable(user, 'alpha', { quietRebuild: { enabled: false, thresholdK: 200 } })
    expect(next).toEqual({
      alpha: { quietRebuild: { enabled: false, thresholdK: 200 } },
      beta: { quietRebuild: { enabled: true, thresholdK: 150 } },
    })
    // 输入表不被改（不可变更新）
    expect(user.alpha.rebuildThresholdK).toBe(300)
  })

  it('无用户层表 ⇒ 只新建当前一行', () => {
    expect(nextLifecycleTable(undefined, 'alpha', { rebuildThresholdK: 400 })).toEqual({ alpha: { rebuildThresholdK: 400 } })
  })
})
