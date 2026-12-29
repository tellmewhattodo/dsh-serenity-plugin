/**
 * trajectory-http-attribution.test.ts — `/serenity/trajectories` 的归属判定取数层（D14）
 *
 * 🔴 归属是**磁盘事实**（轨迹载体可以不跑），⛔ 不是运行时状态。
 * 旧实现只查 `sessions.get(id)`（进程内对象）⇒ 不在内存的载体全被静默跳过。
 * 实测：25 个 home-serenity 载体一次打端点，**只回答 4 个**（＝ live 集合）。
 *
 * ⚠️ 为什么只能用形态断言：这段是 HTTP handler 内的闭包，取数是宿主服务，
 * 本仓没有装配级 fixture。真机那格由「端点回答数 vs diag live 数」独立复量（见 LOG）。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const httpSrc = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'surface', 'routes', 'trajectories.ts'),
  'utf-8',
)

describe('D14 —— 归属判定不许只认进程内 live 会话', () => {
  it('🔴 必须先读持久化层的会话头（sessionPersistence.list）', () => {
    expect(httpSrc, '持久化层没接上 ⇒ 不在内存的载体又会被跳过').toContain("'sessionPersistence'")
    expect(httpSrc).toMatch(/sessionPersistence[\s\S]{0,400}header\?\.cwd/)
  })

  it('🔴「读不到」必须与「不在 CCC」分成两个返回值（⛔ 都塌成 null）', () => {
    // ⚠️ 不能按 `\n}` 截：函数体里有嵌套块，正则会提前收尾（第一次就这么假红了）。
    //    改取「从函数头到下一个顶层声明」之间那段。
    const start = httpSrc.indexOf('const relOf = (sessionId: string)')
    expect(start, '找不到 relOf —— 判据要跟着实现一起更新').toBeGreaterThan(-1)
    const end = httpSrc.indexOf('const wantedSet', start)
    expect(end, '找不到 relOf 之后的分组段（正控：靶还在）').toBeGreaterThan(start)
    const body = httpSrc.slice(start, end)
    expect(body, '⛔ 读不到不许 return null（那样与"不在 CCC"同形）').toContain('return undefined')
    expect(body, '必须有持久化层优先的那一步').toContain('persistedCwd.get(sessionId)')
  })

  it('🔴 响应里要能把「读不到」报出来（否则界面外无法判读）', () => {
    expect(httpSrc).toContain('unresolved')
    expect(httpSrc, 'unresolved 必须真的进响应体').toMatch(/unresolved, outside/)
  })

  it('🔴 正控：仍保留 live 回落（持久化缺这条时还有第二次机会）', () => {
    const start = httpSrc.indexOf('const relOf = (sessionId: string)')
    const end = httpSrc.indexOf('const wantedSet', start)
    const body = httpSrc.slice(start, end)
    expect(body, '双源比单源好：持久化缺这条时 live 仍应能答').toContain('hostSessions(ctx)')
  })
})
