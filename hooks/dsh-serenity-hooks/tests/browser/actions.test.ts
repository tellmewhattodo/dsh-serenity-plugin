/**
 * actions.test.ts — 浏览器动作清单（`browser/actions.ts`）的判据。
 *
 * 这份清单是 `browser <action>` 规划器、`help browser` 参数表与 `--slot` 必填判定的共同真相源；
 * 这里只钉结构不变量（总数、去重、`ACTIONS_NEED_SLOT ⊆ SLOT_ACTIONS`、两组分层）。
 */
import { describe, expect, it } from 'vitest'
import { SLOT_ACTIONS, ACTIONS_NEED_SLOT } from '../../src/browser/actions.js'

describe('browser actions: 动作清单与 --slot 判据', () => {
  it('清单 30 个互不重复的动作，ACTIONS_NEED_SLOT 是其子集', () => {
    expect(SLOT_ACTIONS.length).toBe(30)
    expect(new Set(SLOT_ACTIONS).size).toBe(SLOT_ACTIONS.length)
    for (const a of ACTIONS_NEED_SLOT) expect(SLOT_ACTIONS).toContain(a)
  })

  it('槽位层不要 --slot；页面层与扩展层要', () => {
    for (const a of ['acquire', 'release', 'list', 'status', 'reap', 'hold', 'doctor'] as const) {
      expect(ACTIONS_NEED_SLOT.has(a), `${a} 不该要 --slot`).toBe(false)
    }
    for (const a of ['targets', 'open', 'goto', 'shot', 'click', 'zoom', 'ext'] as const) {
      expect(ACTIONS_NEED_SLOT.has(a), `${a} 必须点名 --slot`).toBe(true)
    }
  })
})
