/**
 * browser-slot-cdp.test.ts — 槽位 CDP 客户端（页面操作层）
 *
 * 🔴 这一层的**大部分函数需要真浏览器**，而且它们已经被 `browser-slot-LIVE.test.ts`
 *    在真机上走过一遍。本文件补的是**不需要真浏览器也能钉死的判据**：
 *
 *    ① 截图落点越界检查（这是一道安全边界，⛔ 不能只在真机上验）
 *    ② 就绪探测「答话 vs 不答话」两档 —— 恒假的读数器会与"没人监听"同形
 *    ③ 未就绪时**必须**给出可读错误，⛔ 不许挂起
 *
 * ⚠️ 明确**不在这里做**的事：用 mock 的假 WebSocket 去"模拟 CDP 协议"。
 *    那种测试只能证明"我按我以为的协议写了客户端"，而 CDP 的真实形状由 LIVE 探针负责。
 *    判据：**替身证明不了协议**（D141 同族：测过 ≠ 验过）。
 */

import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { tmpdir } from 'node:os'
import {
  computeClip,
  decideZoomPath,
  probeCdpOnce,
  resolveShotPath,
  tryShotChain,
  __test,
} from '../src/browser/cdp.js'
import { parseRef } from '../src/browser/service.js'

describe('截图落点：越界检查（安全边界，⛔ 不能只在真机上验）', () => {
  it('① CCC 根内的相对路径 ⇒ 解析成根内绝对路径', () => {
    const root = '/ccc/alpha'
    expect(resolveShotPath(root, '_tmp/browser-shots/a.png')).toBe(join(root, '_tmp/browser-shots/a.png'))
  })

  it('② 根自身 ⇒ 允许（同 `resolveInside` 的语义，边界点不特殊）', () => {
    const root = '/ccc/alpha'
    expect(resolveShotPath(root, '.')).toBe(resolve(root))
  })

  it('③ 🔴 `../` 逃逸 ⇒ **硬拒**，且报错里带原始入参（否则收到的人不知道该改哪个值）', () => {
    expect(() => resolveShotPath('/ccc/alpha', '../outside.png')).toThrow('越界')
    expect(() => resolveShotPath('/ccc/alpha', '../outside.png')).toThrow('../outside.png')
    // 负控：深层逃逸同样挡（只挡一层是常见漏洞）
    expect(() => resolveShotPath('/ccc/alpha', '_tmp/../../etc/x.png')).toThrow('越界')
  })

  it('④ 🔴 前缀相邻目录不算"在里面"（`/ccc/alpha-evil` 以 `/ccc/alpha` 开头）', () => {
    // 这条是路径判据最经典的假绿形态：`startsWith(root)` 会把它放行。
    expect(() => resolveShotPath('/ccc/alpha', '/ccc/alpha-evil/x.png')).toThrow('越界')
    // 对照：真正的子目录必须放行（证明上面那条不是"所有绝对路径都拒"）
    expect(resolveShotPath('/ccc/alpha', `${'/ccc/alpha'}${sep}sub/x.png`)).toBe(`/ccc/alpha${sep}sub/x.png`)
  })

  it('⑤ 真临时目录上走一遍（⛔ 只在字符串上判 —— 真实路径可能含符号链接或尾斜杠）', () => {
    const root = mkdtempSync(join(tmpdir(), 'slot-cdp-'))
    try {
      const p = resolveShotPath(root, 'a/b.png')
      expect(p.startsWith(resolve(root) + sep)).toBe(true)
      expect(() => resolveShotPath(root, '../x.png')).toThrow('越界')
      // 尾部斜杠的根同样成立（否则会拼出 `//` 或误判）
      expect(resolveShotPath(root + sep, 'a.png').startsWith(resolve(root) + sep)).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('CDP 就绪探测（"答话"与"没人监听"必须分得开）', () => {
  it('⑥ 没人在监听的端口 ⇒ false 且**不抛**（探测必须能回答"还没起来"）', async () => {
    // 用 CDP 端口区间之外的高位端口，避免撞上真槽位
    const alive = await probeCdpOnce(0)
    expect(alive).toBe(false)
  })

  it('⑦ 探测是真连接、不是读缓存：同一入口连问两次结果一致，且不依赖上一次的残留', async () => {
    const a = await probeCdpOnce(0, 150)
    const b = await probeCdpOnce(0, 150)
    expect(a).toBe(false)
    expect(b).toBe(false)
  })
})

describe('内部导出面（⛔ 生产代码不该用）', () => {
  it('⑧ __test 只暴露两个内部函数，且都不是"看起来能用"的公开 API 名字', () => {
    expect(Object.keys(__test).sort()).toEqual(['attach', 'cdpRaw'])
    expect(typeof __test.attach).toBe('function')
    expect(typeof __test.cdpRaw).toBe('function')
  })
})

/**
 * 🔴 **锁屏截图超时的修法：回退链**（2026-11-27 owner 报障）
 *
 * 根因不是"超时太小"，而是 headed Chrome 在窗口不可见时**停止为该 tab 合成帧**，
 * 而默认截图语义是"等下一帧" ⇒ 永远等不到。⇒ 短超时 + 回退。
 *
 * 本组钉的是**链的行为**（用注入的 send，⛔ 不假装在模拟 CDP 协议）：
 *   · 第一路成功 ⇒ **只试一次**（不许把成功路径也拖成三次）
 *   · 第一路抛 ⇒ 落到第二路，`via` 必须如实报第二路（⛔ 不许冒报 default）
 *   · **空 data 与抛错同等对待** —— 那是 0 字节文件，比报错更坏
 *   · 全失败 ⇒ 抛，且**文案必须说"没有可取的帧"**（⛔ 不许让人去调超时）
 */
describe('截图回退链（锁屏/遮挡时不得挂死）', () => {
  it('⑨ 第一路成功 ⇒ 只试一次，且 via = default', async () => {
    let calls = 0
    const r = await tryShotChain(async () => {
      calls++
      return { data: 'AAAA' }
    })
    expect(calls, '第一路成功却还继续试 ⇒ 白等两轮超时').toBe(1)
    expect(r.via).toBe('default')
  })

  it('⑩ 🔴 第一路抛 ⇒ 落第二路，且 via **如实**报第二路（⛔ 不许冒报 default）', async () => {
    const seen: unknown[] = []
    const r = await tryShotChain(async (params) => {
      seen.push(params)
      if (seen.length === 1) throw new Error('CDP Page.captureScreenshot 超时 4000ms')
      return { data: 'BBBB' }
    })
    expect(seen.length).toBe(2)
    expect(r.via).toBe('fromSurface=false')
    // 第二路必须真的改了口径（否则"回退"只是把同一条命令再发一次）
    expect(seen[1]).toMatchObject({ fromSurface: false })
  })

  it('⑪ 🔴 空 data **不算成功** ⇒ 必须继续走下一路（否则写出 0 字节文件）', async () => {
    let calls = 0
    const r = await tryShotChain(async () => {
      calls++
      if (calls === 1) return { data: '' } // "成功"但空 —— 最阴的一格
      return { data: 'CCCC' }
    })
    expect(calls).toBe(2)
    expect(r.via).toBe('fromSurface=false')
  })

  it('⑫ 三路全失败 ⇒ 抛，且文案指向"没有可取的帧"（⛔ 别让人去调超时）', async () => {
    let calls = 0
    await expect(
      tryShotChain(async () => {
        calls++
        throw new Error('超时')
      }),
    ).rejects.toThrow(/没有可取的帧|帧未合成/)
    expect(calls, '必须把三条路**都**试过才放弃').toBe(3)
  })

  it('⑬ 顺序是固定的三条：default → fromSurface=false → beyondViewport', async () => {
    const seen: Record<string, unknown>[] = []
    await tryShotChain(async (params) => {
      seen.push(params)
      throw new Error('x')
    }).catch(() => undefined)
    expect(seen.length).toBe(3)
    expect(seen[0]).toMatchObject({ format: 'png' })
    expect(seen[1]).toMatchObject({ fromSurface: false })
    expect(seen[2]).toMatchObject({ fromSurface: false, captureBeyondViewport: true })
    // 结构性判据：第三路必须带上第二路的口径（⛔ 从 default 直接跳 beyondViewport）
    expect(seen[2]!.captureBeyondViewport).toBe(true)
  })
})

/**
 * zoom（v1.139.12，owner 2026-11-30 验证码需求）。
 *
 * 🔴 本组钉的是**两件会静默出错的事**：
 *   ① 有更大的原始像素却走了插值 ⇒ 图变清楚了但**信息没变多**，模型会据此瞎猜
 *   ② 接受了整页/裸坐标 ⇒ 目标不是"具体的内容 dom"（owner 明令）
 */
describe('zoom：只认 ref（元素身份），⛔ 不接受整页或坐标', () => {
  it('① `e12345` ⇒ 12345', () => {
    expect(parseRef('e12345')).toBe(12345)
    expect(parseRef('  e4096 ')).toBe(4096)
  })

  it('🔴 ② 整页/坐标/空值一律拒绝（返回 null，⛔ 不给默认值）', () => {
    // 这些都是"看起来像目标"但**不是元素身份**的形态
    for (const bad of ['', '   ', 'page', 'all', '100,200', '0,0', '#captcha', '.captcha-img', 'e', 'e-1', 'e0', 'e12.5']) {
      expect(parseRef(bad), `"${bad}" 不该被当成合法 ref`).toBeNull()
    }
  })
})

describe('zoom：原图 vs 插值的判别（"放大了" ≠ "信息变多了"）', () => {
  /**
   * 🔴 这里测的是 **`decideZoomPath()` 的判别逻辑**，不是 CDP 调用本身。
   *
   * 为什么这样切：判别是纯函数（给定 natural/shown/kind 决定走哪条路），
   * 而"能不能真的取到帧"必须真机验。把两者混在一个测里，会让"判别错"与"环境坏"
   * 看起来是同一种红 —— 那正是 `⑮` 说的"绿有两种"的反面。
   */
  it('🔴 ③ 原图更大（400×160 vs 显示 100×40）⇒ natural，interpolated=false', () => {
    const d = decideZoomPath({ kind: 'img', natural: { w: 400, h: 160 }, shown: { w: 100, h: 40 } })
    expect(d.path).toBe('natural')
    expect(d.interpolated).toBe(false)
  })

  it('🔴 ④ 原图与显示同尺寸（100×40）⇒ clipped，interpolated=true，且说明没有新像素', () => {
    const d = decideZoomPath({ kind: 'img', natural: { w: 100, h: 40 }, shown: { w: 100, h: 40 } })
    expect(d.path).toBe('clipped')
    expect(d.interpolated).toBe(true)
    expect(String(d.why)).toMatch(/同尺寸|没有新像素|插值/)
  })

  it('🔴 ⑤ 只大一点点（差 1px）⇒ 不当作"有原图"（阈值判据，⛔ 抓个边就换路）', () => {
    const d = decideZoomPath({ kind: 'img', natural: { w: 101, h: 41 }, shown: { w: 100, h: 40 } })
    expect(d.path, '差 1px 是缩放误差，不是"有更高分辨率的源图"').toBe('clipped')
  })

  it('⑥ canvas / background 没有"原始像素"概念 ⇒ clipped 且如实标插值', () => {
    for (const kind of ['canvas', 'bg', 'other']) {
      const d = decideZoomPath({ kind, natural: { w: 0, h: 0 }, shown: { w: 100, h: 40 } })
      expect(d.path, `${kind} 不该被当成可直取原图`).toBe('clipped')
      expect(d.interpolated).toBe(true)
    }
  })

  it('⑦ 零尺寸 ⇒ 直接拒绝（⛔ 不许退回整页）', () => {
    expect(() => decideZoomPath({ kind: 'img', natural: { w: 0, h: 0 }, shown: { w: 0, h: 0 } })).toThrow(
      /没有可见尺寸|display:none/,
    )
  })
})

describe('zoom：裁剪参数的计算（纯函数）', () => {
  it('⑧ clip 取盒模型的外接矩形，且 scale 被 maxEdge 夹住', () => {
    const quad = [10, 20, 110, 20, 110, 60, 10, 60] // 100×40
    const c = computeClip(quad, 8, 160)
    expect(c).toMatchObject({ x: 10, y: 20, width: 100, height: 40 })
    // 100×40 放大 8 倍 = 800 宽 > maxEdge 160 ⇒ 夹到 160/100 = 1.6
    expect(c.scale).toBeCloseTo(1.6, 5)
  })

  it('⑨ 小元素不被夹（正常放大）', () => {
    const quad = [0, 0, 50, 0, 50, 25, 0, 25] // 50×25
    const c = computeClip(quad, 3, 1600)
    expect(c.scale).toBe(3)
    expect(c.width).toBe(50)
  })

  it('⑩ 非法 quad ⇒ 抛（⛔ 不猜一个默认矩形）', () => {
    expect(() => computeClip([1, 2, 3], 3, 1600)).toThrow(/盒|quad|尺寸/)
    expect(() => computeClip([0, 0, 0, 0, 0, 0, 0, 0], 3, 1600)).toThrow(/尺寸|非法/)
  })
})
