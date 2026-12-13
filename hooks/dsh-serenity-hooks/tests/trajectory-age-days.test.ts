/**
 * tests/trajectory-age-days.test.ts — 「存续天数」的取数判据（2026-12-13 真机缺陷回归）
 *
 * ## 这条判据守的是什么
 *
 * 真机读数：S142 建于 **2026-08-24**，侧边栏与详情面板都显示 **「0 天」**；
 * `daily-report`（2026-11-24）同样是 0。而界面上那个字段写着**「存续」**。
 *
 * 根因：`ageDays` 取的是**目录 mtime**（`statSync(dir).mtime`），而目录 mtime 会被
 * `LOG/LOG.md` 追加、轮转不断刷新 ⇒ **只要轨迹还在被写，显示的存续就恒为 0**。
 * ⇒ 三种语义（最近写入／创建至今天数／活跃天数）被同一个字段扛着，必须挑一个。
 *
 * 判据分两层，⛔ 不互相顶替：
 *  ① **取的是目录名日期，⛔ 不是 mtime** —— 把 mtime 造成"刚刚"而目录名是 100 天前，
 *     必须返回 100 而不是 0。这是缺陷原形态的机械复现。
 *  ② **无日期前缀的旧目录退回 mtime** —— ⛔ 不许返回 0 假装"刚建"（那是最坏的一种静默）。
 *
 * ⚠️ 为什么用真目录而不是打桩：`listActiveTrajectories` 的输入就是文件系统，
 * 造一株真的 `AGENT_SESSIONS/` 比替身更接近真机（夹具走 `helpers/temp-dir.ts`）。
 */
import { describe, it, expect } from 'vitest'
import { utimesSync } from 'node:fs'
import { makeTempCcc, withTempCcc } from './helpers/temp-dir.js'
import { listActiveTrajectories } from '../src/trajectory/core.js'

/** 造一个轨迹目录：目录名 = `<date>--<code>--<desc>`，并写 SESSION.md */
function seed(t: ReturnType<typeof makeTempCcc>, dirName: string): string {
  const p = t.mkdir(`AGENT_SESSIONS/${dirName}`)
  t.write(`AGENT_SESSIONS/${dirName}/SESSION.md`, '# x\n')
  return p
}

/** 把目录 mtime 设成 `daysAgo` 天前 */
function setMtimeDaysAgo(dir: string, daysAgo: number): void {
  const when = (Date.now() - daysAgo * 86_400_000) / 1000
  utimesSync(dir, when, when)
}

describe('ageDays —— 「存续」取目录名日期（⛔ 不是目录 mtime）', () => {
  it('🔴 mtime 是刚刚、目录名是 100 天前 ⇒ 报 ~100 天（缺陷原形态：会报 0）', async () => {
    await withTempCcc(async (t) => {
      const d = new Date(Date.now() - 100 * 86_400_000)
      const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      const dir = seed(t, `${stamp}--old-code--很老的轨迹`)
      setMtimeDaysAgo(dir, 0) // 刚刚被写过 —— 正是 LOG 追加造成的真实形态

      const list = listActiveTrajectories(t.path)
      expect(list).toHaveLength(1)
      // 100 天前建的目录，本地零点口径 ⇒ 99 或 100 都算对（时区/取整边界）
      expect([99, 100]).toContain(list[0]!.ageDays)
    })
  })

  it('🔴 同一天建的两条轨迹，mtime 差 30 天 ⇒ 存续**相同**（mtime 不许影响它）', async () => {
    await withTempCcc(async (t) => {
      const d = new Date(Date.now() - 10 * 86_400_000)
      const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      const a = seed(t, `${stamp}--aa--甲`)
      const b = seed(t, `${stamp}--bb--乙`)
      setMtimeDaysAgo(a, 0)
      setMtimeDaysAgo(b, 30)

      const byCode = new Map(listActiveTrajectories(t.path).map((x) => [x.sessionId, x.ageDays]))
      expect(byCode.get('aa')).toBe(byCode.get('bb'))
    })
  })

  it('正控：没有日期前缀的旧目录 ⇒ 退回 mtime（⛔ 不返回 0）', async () => {
    await withTempCcc(async (t) => {
      const dir = seed(t, 'legacy-no-date')
      setMtimeDaysAgo(dir, 40)

      const list = listActiveTrajectories(t.path)
      expect(list).toHaveLength(1)
      expect(list[0]!.ageDays).toBe(40)
    })
  })
})
