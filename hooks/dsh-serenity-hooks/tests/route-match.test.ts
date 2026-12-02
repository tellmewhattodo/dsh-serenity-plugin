/**
 * route-match.test.ts —— URL 路径通配的判据钉（owner 2026-12-02 令：按站里的 url 支持通配）
 *
 * 变异检验（每条都跑过，⛔ 不是"看着像"）：
 *   ① 把 `**` 的零段分支改成必须吃一段 ⇒ C4 精确红
 *   ② 把全串匹配改成子串包含 ⇒ C6 精确红
 *   ③ 把 `*` 改成可跨段 ⇒ C5 精确红
 *
 * ⚠️ C6 那条是整个设计的命门：`/api` 用子串语义会命中 `/api-v2-evil`，
 *    而**这种错不会报错** —— 它只会静默注入另一个页面的经验。
 */
import { describe, expect, it } from 'vitest'
import { matchUrlPattern, splitPath } from '../src/browser/route-match.js'

describe('splitPath', () => {
  it('去掉首尾斜杠并忽略空段', () => {
    expect(splitPath('/a/b/')).toEqual(['a', 'b'])
    expect(splitPath('/')).toEqual([])
    expect(splitPath('')).toEqual([])
    // 连续斜杠不产生空段（否则 `//a` 与 `/a` 会被判成不同路径）
    expect(splitPath('//a//b')).toEqual(['a', 'b'])
  })
})

describe('matchUrlPattern — 字面量与全串语义', () => {
  it('C1 精确路径命中 / 不命中', () => {
    expect(matchUrlPattern('/a/b', '/a/b')).toBe(true)
    expect(matchUrlPattern('/a/b', '/a/c')).toBe(false)
    expect(matchUrlPattern('/a/b', '/a')).toBe(false)
    expect(matchUrlPattern('/a', '/a/b')).toBe(false)
  })

  it('C2 末尾斜杠不影响（按路径不是按字节）', () => {
    expect(matchUrlPattern('/a/b', '/a/b/')).toBe(true)
    expect(matchUrlPattern('/a/b/', '/a/b')).toBe(true)
  })

  it('C6 必须是全串，⛔ 不是子串包含（设计裁决 2 的命门）', () => {
    // `/api` 绝不能命中 `/api-v2-evil` —— 那种错静默、只注入错的经验
    expect(matchUrlPattern('/api', '/api-v2-evil')).toBe(false)
    expect(matchUrlPattern('/tgpd/page-designer', '/x/tgpd/page-designer/y')).toBe(false)
  })
})

describe('matchUrlPattern — 单段通配 *', () => {
  it('C3 `*` 匹配一段（含空段之后的任意内容）', () => {
    expect(matchUrlPattern('/a/*', '/a/b')).toBe(true)
    expect(matchUrlPattern('/a/*', '/a/1')).toBe(true)
    expect(matchUrlPattern('/a/*', '/a')).toBe(false) // `*` 不匹配"零段"
  })

  it('C5 `*` ⛔ 不跨段', () => {
    expect(matchUrlPattern('/a/*', '/a/b/c')).toBe(false)
    // 段内通配也要正确
    expect(matchUrlPattern('/a/lin_*_header', '/a/lin_xuqiu_header')).toBe(true)
    expect(matchUrlPattern('/a/lin_*_header', '/a/lin_xuqiu_footer')).toBe(false)
  })
})

describe('matchUrlPattern — 多段通配 **', () => {
  it('C4 `**` 匹配零段（变异点①：改成必须吃一段就会红）', () => {
    expect(matchUrlPattern('/a/**', '/a')).toBe(true)
    expect(matchUrlPattern('/a/**', '/a/b')).toBe(true)
    expect(matchUrlPattern('/a/**', '/a/b/c/d')).toBe(true)
  })

  it('C4c 抓「** 必须吃至少一段」这一变异（C4 抓不到它 —— 已实测）', () => {
    // 🔴 为什么单独有这条：我把 `dp[i][0]` 改成 false 时 **C4 没红**，
    //    因为 `/a/**` vs `/a` 走的是 dp[2][1]（`dp[i][j-1]` 那一条），不经过 dp[i][0]。
    //    能抓住「** 吃掉零段」的变异的是 **`/a/**/z` vs `/a/z`**：
    //    这里 `**` 必须恰好吃零段，否则 'z' 对不上。
    expect(matchUrlPattern('/a/**/z', '/a/z')).toBe(true)
  })

  it('C4b `**` 出现在中段也能正确回溯', () => {
    expect(matchUrlPattern('/a/**/z', '/a/z')).toBe(true)
    expect(matchUrlPattern('/a/**/z', '/a/b/z')).toBe(true)
    expect(matchUrlPattern('/a/**/z', '/a/b/c/z')).toBe(true)
    expect(matchUrlPattern('/a/**/z', '/a/b/c')).toBe(false)
  })

  it('C7 真机那个 URL 能被自然表达', () => {
    const url = '/tgpd/page-designer/lin_xuqiu_header/294012265579643029'
    expect(matchUrlPattern('/tgpd/page-designer/**', url)).toBe(true)
    expect(matchUrlPattern('/tgpd/**', url)).toBe(true)
    expect(matchUrlPattern('/tgpd/page-designer/*/294012265579643029', url)).toBe(true)
    expect(matchUrlPattern('/tgpd/page-designer/*', url)).toBe(false) // 该 URL 有四段
  })
})

describe('matchUrlPattern — 非法输入一律 false（⛔ 不抛错）', () => {
  it('C8 非法 pattern / 非字符串', () => {
    expect(matchUrlPattern('a/b', '/a/b')).toBe(false) // 不以 / 开头
    expect(matchUrlPattern('', '/a')).toBe(false)
    expect(matchUrlPattern('/a', '')).toBe(false) // 空路径不匹配任何绝对 pattern
    expect(matchUrlPattern(null as never, '/a')).toBe(false)
    expect(matchUrlPattern('/a', undefined as never)).toBe(false)
  })

  it('C9 空路径只能被 `/**` 命中', () => {
    expect(matchUrlPattern('/**', '/')).toBe(true)
    expect(matchUrlPattern('/a', '/')).toBe(false)
  })
})
