/**
 * cro-failure-notice.test.ts — CRO 失败注入的节流闸。
 *
 * ## 为什么单独测它
 *
 * owner 2026-12-08：「cro运行报错则直接注入告知轨迹报错了 轨迹就会自己改好了」。
 * 这条功能的**风险不在"没注入"，在"注入太多次"** —— 坏判据每 60s 失败一次，
 * 不节流就是一小时 60 条同样的话，把轨迹刷爆，而它只需要看一次。
 *
 * ⇒ 判据：**同一轨迹 6h 内至多一次**；但读不到状态时 **fail-open**（宁可多提示，不把坏消息咽掉）。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import {
  CRO_FAILURE_NOTICE_FILENAME,
  CRO_FAILURE_NOTICE_INTERVAL_MS,
  markCroFailureNotified,
  markNotified,
  noticeKindFor,
  shouldNotify,
  shouldNotifyCroFailure,
} from '../src/cro/failure-notice.js'

const DIR = '2026-01-01--S999--example'
let root = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cro-fail-'))
  mkdirSync(join(root, 'AGENT_SESSIONS', DIR), { recursive: true })
})

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true })
})

describe('节流判定', () => {
  test('从未注入过 ⇒ 该注入', () => {
    expect(shouldNotifyCroFailure(root, DIR, Date.now())).toBe(true)
  })

  test('刚注入过 ⇒ 不再注入（防每 60s 刷一次）', () => {
    const now = 1_800_000_000_000
    expect(markCroFailureNotified(root, DIR, now)).toBe(true)
    expect(shouldNotifyCroFailure(root, DIR, now + 60_000)).toBe(false)
  })

  test('满 6 小时 ⇒ 又可注入（给"上次没投递成功"留重试余地）', () => {
    const now = 1_800_000_000_000
    markCroFailureNotified(root, DIR, now)
    expect(shouldNotifyCroFailure(root, DIR, now + CRO_FAILURE_NOTICE_INTERVAL_MS)).toBe(true)
    expect(shouldNotifyCroFailure(root, DIR, now + CRO_FAILURE_NOTICE_INTERVAL_MS - 1)).toBe(false)
  })

  test('🔴 状态文件坏了 ⇒ fail-open（宁可多提示一次，也不把坏消息咽掉）', () => {
    writeFileSync(join(root, 'AGENT_SESSIONS', DIR, CRO_FAILURE_NOTICE_FILENAME), '{ 坏 json', 'utf-8')
    expect(shouldNotifyCroFailure(root, DIR, Date.now())).toBe(true)
  })

  test('🔴 时钟回拨（now < last）⇒ 该注入（否则"永远不提示"）', () => {
    const now = 1_800_000_000_000
    markCroFailureNotified(root, DIR, now)
    expect(shouldNotifyCroFailure(root, DIR, now - 10_000)).toBe(true)
  })

  test('计数会累加（仅供排查，不参与判定）', () => {
    const now = 1_800_000_000_000
    markCroFailureNotified(root, DIR, now)
    markCroFailureNotified(root, DIR, now + CRO_FAILURE_NOTICE_INTERVAL_MS)
    const st = JSON.parse(
      readFileSyncSafe(join(root, 'AGENT_SESSIONS', DIR, CRO_FAILURE_NOTICE_FILENAME)),
    ) as { kinds?: Record<string, { count?: number }> }
    expect(st.kinds?.failure?.count).toBe(2)
  })

  test('🔴 两类通知各自节流（失败注入 ≠ 形态迁移提示，互不影响）', () => {
    const now = 1_800_000_000_000
    markNotified(root, DIR, now, 'failure')
    // 失败刚提示过 ⇒ 不再提示
    expect(shouldNotify(root, DIR, now + 60_000, 'failure')).toBe(false)
    // 但"迁移提示"这一类还没发过 ⇒ 该发
    expect(shouldNotify(root, DIR, now + 60_000, 'legacy')).toBe(true)
  })

  test('路径非法 ⇒ 不抛（写失败只返回 false）', () => {
    expect(() => shouldNotifyCroFailure('/nonexistent-root-xyz', DIR, Date.now())).not.toThrow()
    expect(markCroFailureNotified('/nonexistent-root-xyz', DIR, Date.now())).toBe(false)
  })
})

/**
 * 🔴🔴 调用点测试 —— 2026-12-09 真机验收撞出的缺陷就住在这里。
 *
 * 上面那组测的是**函数本身**：只要传对 kind，分桶就是对的，所以它一直绿。
 * 而真机上的缺陷是**调用点恒传 `'failure'`** ⇒ `legacy` 桶永远写不进去
 * （实测 12 份 `cro-failure-notice.json` 零命中 `legacy`）。
 *
 * ⇒ 教训（D338 同族）：**测试的域必须覆盖缺陷的域**。
 *    "函数对"推不出"调用点传对了"，所以映射表要单独钉死。
 *
 * ## 缺陷的真实方向（⛔ 别写反）
 *
 * 不是"failure 被吞在 legacy 之后"，而是**门反馈占住了 failure 桶**：
 *   ① 旧形态 ⇒ 发门反馈 ⇒ 写入 `failure` 桶（因为恒传 'failure'）
 *   ② 轨迹照提示改成 `cro-rule.ts`，但**写错了** ⇒ 命中 failure 通知
 *   ③ `shouldNotify('failure')` 刚被 ① 写过 ⇒ **false** ⇒ 这句话被吞最多 6h
 * 而那正是这功能存在的理由（"坏了没信号"）。
 */
describe('调用点：结果码 → 节流桶（缺陷域）', () => {
  test('🔴 旧形态门反馈落 legacy 桶，⛔ 不落 failure 桶', () => {
    expect(noticeKindFor('cro-legacy-gated')).toBe('legacy')
  })

  test('其余一切结果码落 failure 桶', () => {
    for (const code of [
      'cro-timeout',
      'cro-no-runner',
      'cro-rule-no-default',
      'cro-bad-json',
      'cro-missing-prompt',
      'cro-exit',
      'SPAWN_ERR',
      undefined,
    ]) {
      expect(noticeKindFor(code)).toBe('failure')
    }
  })

  test('🔴 端到端复现：门反馈发过之后，紧接着的"你改错了"必须还能发', () => {
    const now = 1_800_000_000_000
    // ① 旧形态 ⇒ 门反馈，写入它自己的桶
    markNotified(root, DIR, now, noticeKindFor('cro-legacy-gated'))
    // ② 轨迹照提示改写，但写错 ⇒ failure 通知
    //    修复前：两者共用 'failure' 桶 ⇒ 这里是 false（被吞）
    expect(shouldNotify(root, DIR, now + 60_000, noticeKindFor('cro-rule-no-default'))).toBe(true)
    // ③ 反向也要成立：failure 刚发过，不影响下一次门反馈
    markNotified(root, DIR, now + 60_000, noticeKindFor('cro-exit'))
    expect(shouldNotify(root, DIR, now + 120_000, noticeKindFor('cro-legacy-gated'))).toBe(false)
  })
})

function readFileSyncSafe(p: string): string {
  // 局部包一层，避免顶部再 import 一个只用一次的名字
  return require('node:fs').readFileSync(p, 'utf-8') as string
}
