/*
 * browser-slot-navigate-dialog.test.ts — 导航类动作必须挂 autoDialog（2026-11-29 owner 报障）
 *
 * ## 背景（owner 现场截图，某个真实站点的「重新加载此网站？」确认框）
 *
 * 现象：`reload` 之后**整个 tab 报废** —— 实测 `readyState=?`，
 *      随后 `text` 30s 超时、`shot` 连当前地址都读不到。
 *
 * 真因：`navigate()` 与 `reloadPage()` 当时**各自 attach ＋ close**，
 *      而自动弹窗处理器（`attachAutoDialog`）只装在 `withPage()` 里
 *      ⇒ 凡是这两条路径触发的 `beforeunload`，**没有任何人在场处理**
 *      ⇒ 渲染器被阻塞在弹窗上，之后所有 `Runtime.evaluate` 全超时。
 *
 * 🔴 这正是 D322「原生弹窗必须持续在场」的**缺口形态**：
 *    当时只补了 `click` 一类（点按钮会弹 confirm），而**导航类**
 *    （reload / goto / 离开页面）同样会弹 `beforeunload`，却被漏掉了 ——
 *    修完 click 之后 8 个月没人发现，因为**没有测试断言这两条路径**。
 *
 * ## 本文件守什么
 *   N1 正控：源头读到了内容（否则下面几条会假绿）
 *   N2 `navigate` 必须经 `withPage`（⛔ 不许自己 attach）
 *   N3 `reloadPage` 必须经 `withPage`
 *   N4 整个 `cdp.ts` 里**不许再出现**「attach ＋ Page.navigate/Page.reload」这种绕过
 *      —— 这条是**集合型**断言，防止将来又新写一个绕过 withPage 的导航函数
 *      ⚠️ 配数量哨兵（判据 ⑮）：`withPage` 的调用点数必须 > N，否则"零命中"是假绿
 */

import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const SRC = join(import.meta.dirname, '..', 'src')
const cdp = readFileSync(join(SRC, 'browser', 'cdp.ts'), 'utf8')

/** 截出一个 `export async function <name>` 的函数体（到下一个顶层 `\n}` 为止） */
function fnBody(name: string): string {
  const i = cdp.indexOf(name)
  expect(i, `找不到 ${name} —— 取数域失效，本文件全部判据会假绿`).toBeGreaterThan(-1)
  const j = cdp.indexOf('\n}\n', i)
  return cdp.slice(i, j > 0 ? j + 3 : undefined)
}

describe('导航类动作的自动弹窗处理（N1~N4）', () => {
  it('N1 正控：源头读到了内容（⛔ 否则下面全是空集上的绿）', () => {
    expect(cdp.length).toBeGreaterThan(1000)
    expect(cdp).toContain('function attachAutoDialog(')
  })

  it('N2 🔴 `navigate` 必须经 withPage（⛔ 不许自己 attach）', () => {
    const body = fnBody('export async function navigate(')
    expect(body, 'navigate 没走 withPage ⇒ beforeunload 无人处理 ⇒ tab 会卡死').toContain('withPage(')
    // 反向：不许出现裸连接
    expect(body, 'navigate 里还有自己开的连接').not.toContain('wsConnect(')
    expect(body, 'navigate 里还有自己 attach 的连接').not.toMatch(/\battach\(/)
    // 承重动作仍在（防止"改走 withPage 了但把导航删了"这种假修）
    expect(body).toContain("'Page.navigate'")
  })

  it('N3 🔴 `reloadPage` 必须经 withPage（reload 最容易撞 beforeunload）', () => {
    const body = fnBody('export async function reloadPage(')
    expect(body, 'reloadPage 没走 withPage ⇒ 「重新加载此网站？」会把 tab 卡死').toContain('withPage(')
    expect(body).not.toContain('wsConnect(')
    expect(body).not.toMatch(/\battach\(/)
    expect(body).toContain("'Page.reload'")
    // 轮询 readyState 的行为必须保住（否则 reload 变成"发完就走"，调用方以为加载完了）
    expect(body).toContain('document.readyState')
    expect(body).toContain('complete')
  })

  it('N4 🔴 全文件不许有「自己 attach 后直接发 Page.navigate/reload」的绕过路径', () => {
    // 取数域 = 所有 export async function 的函数体
    const fns = [...cdp.matchAll(/export async function (\w+)/g)].map((m) => m[1]!)
    // 哨兵（判据 ⑮）：解析出的函数数必须够多，否则下面的"零命中"是假绿
    expect(fns.length, '没解析到足够的 export 函数 —— 取数域死了').toBeGreaterThan(15)

    const offenders: string[] = []
    for (const name of fns) {
      const body = fnBody(`export async function ${name}`)
      const opensOwnConn = /wsConnect\(/.test(body) || /\battach\(/.test(body)
      const navigates = /'Page\.(navigate|reload)'/.test(body)
      if (opensOwnConn && navigates) offenders.push(name)
    }
    expect(
      offenders,
      `这些函数自己开连接又做导航 ⇒ 不经过 withPage ⇒ beforeunload 无人处理：${offenders.join(', ')}`,
    ).toEqual([])

    // 正控：确实有函数在做导航（证明上面的"零违规"不是因为没扫到导航）
    const navigators = fns.filter((n) => /'Page\.(navigate|reload)'/.test(fnBody(`export async function ${n}`)))
    expect(navigators.length, '没找到任何导航函数 —— 判据扫空了').toBeGreaterThan(0)
  })
})
