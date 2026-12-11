/**
 * cro/rule-run.test.ts — 入口**执行体**的逐条判据（2026-12-11 注入化之后才可测）
 *
 * ## 为什么这组判据以前不存在
 *
 * 这些都是 `rule-entry.ts` 里的 `die()` 分支。它在子进程里跑，import 就执行 `main()`
 * ⇒ 覆盖率看不到、单测也钉不住。而它们恰恰是**「判据写错时，轨迹会看到什么」的全部内容**。
 * 抽成注入式之后，四条错误路径各有一条断言。
 *
 * ## 🔴 钉的是「错误文案本身」，因为轨迹和人只看得到这一行
 *
 * 一条只说 "error" 的 stderr 对排查毫无帮助；文案必须点名**缺什么、错在哪一层**。
 * 与 D262「报错要指路」同族。
 */
import { describe, expect, it } from 'vitest'
import { runRule, type RuleRunDeps } from '../../src/cro/rule-run.js'
import * as lib from '../../src/cro/lib.js'

const GOOD_SNAP = JSON.stringify({ identity: { cccRoot: '/ccc', dirName: '2026-01-01--S1--x' } })

interface Captured { out: string[]; err: string[] }

function deps(over: Partial<RuleRunDeps> = {}, cap: Captured = { out: [], err: [] }): { d: RuleRunDeps; cap: Captured } {
  const d: RuleRunDeps = {
    argv: ['node', 'cro-runner.js', '/rules/cro-rule.ts'],
    readStdin: async () => GOOD_SNAP,
    exists: () => true,
    loadModule: async () => ({ default: () => ({ wake: false }) }),
    lib,
    write: (t) => cap.out.push(t),
    fail: (m) => cap.err.push(m),
    ...over,
  }
  return { d, cap }
}

describe('runRule：四条错误分支各有判据', () => {
  it('① 缺参数 ⇒ 点名"缺少判据文件路径参数"', async () => {
    const { d, cap } = deps({ argv: ['node', 'cro-runner.js'] })
    expect(await runRule(d)).toBe(false)
    expect(cap.err).toHaveLength(1)
    expect(cap.err[0]).toContain('缺少判据文件路径参数')
    expect(cap.out).toHaveLength(0)
  })

  it('② 文件不存在 ⇒ 点名"判据文件不存在"且**带出那个路径**', async () => {
    const { d, cap } = deps({ exists: () => false, argv: ['n', 'e', '/rules/nope.ts'] })
    expect(await runRule(d)).toBe(false)
    expect(cap.err[0]).toContain('判据文件不存在')
    expect(cap.err[0]).toContain('/rules/nope.ts') // 🔴 路径必须出现，否则人不知道它找的是哪
  })

  it('③ 快照非法 ⇒ 透传 parseSnapshot 的原因（不是笼统一句"快照不合法"）', async () => {
    const { d, cap } = deps({ readStdin: async () => '{bad' })
    expect(await runRule(d)).toBe(false)
    expect(cap.err[0]).toContain('不是合法 JSON')
  })

  it('④ 判据模块加载失败 ⇒ 带上原始原因', async () => {
    const { d, cap } = deps({
      loadModule: async () => {
        throw new Error('Cannot find module')
      },
    })
    expect(await runRule(d)).toBe(false)
    expect(cap.err[0]).toContain('判据模块加载失败')
    expect(cap.err[0]).toContain('Cannot find module')
  })

  it('⑤ 没有 default 导出 ⇒ 走旧形态提示（点名 continuous-re-occurrence.ts）', async () => {
    const { d, cap } = deps({ loadModule: async () => ({}) })
    expect(await runRule(d)).toBe(false)
    expect(cap.err[0]).toContain('export default')
    expect(cap.err[0]).toContain('continuous-re-occurrence.ts')
  })

  it('⑥ 判据函数抛错 ⇒ 文案是"判据函数抛错"（与"模块加载失败"必须区分开）', async () => {
    const { d, cap } = deps({
      loadModule: async () => ({
        default: () => {
          throw new Error('判据里炸了')
        },
      }),
    })
    expect(await runRule(d)).toBe(false)
    expect(cap.err[0]).toContain('判据函数抛错')
    expect(cap.err[0]).toContain('判据里炸了')
    expect(cap.err[0]).not.toContain('模块加载失败') // 🔴 两个阶段不能混
  })
})

describe('runRule：成功路径', () => {
  it('判据返回 wake=true ⇒ stdout 一行、可解析、含 prompt', async () => {
    const { d, cap } = deps({
      loadModule: async () => ({ default: () => ({ wake: true, prompt: '该醒了', reason: '到点' }) }),
    })
    expect(await runRule(d)).toBe(true)
    expect(cap.err).toHaveLength(0)
    expect(cap.out).toHaveLength(1)
    const parsed = JSON.parse(cap.out[0]!)
    expect(parsed.wake).toBe(true)
    expect(parsed.prompt).toBe('该醒了')
  })

  it('判据返回 undefined ⇒ 不唤起、仍写一行（⛔ 不静默什么都不输出）', async () => {
    const { d, cap } = deps({ loadModule: async () => ({ default: () => undefined }) })
    expect(await runRule(d)).toBe(true)
    expect(cap.out).toHaveLength(1)
    expect(JSON.parse(cap.out[0]!).wake).toBe(false)
  })

  it('🔴 判据拿到的是**注入的 lib 与 state**（契约三件套齐备）', async () => {
    let seen: { snap?: unknown; state?: unknown; lib?: unknown } = {}
    const { d } = deps({
      loadModule: async () => ({
        default: (ctx: { snap?: unknown; state?: unknown; lib?: unknown }) => {
          seen = ctx
          return { wake: false }
        },
      }),
    })
    await runRule(d)
    expect(seen.snap).toBeDefined()
    expect(seen.state).toBeDefined()
    // lib 必须是**同一个对象**（判据用它读 state / 算间隔，换了实例就串了）
    expect(seen.lib).toBe(lib)
  })

  it('snap 带 identity 两字段才放行（缺一个就走 ③ 那条分支）', async () => {
    const { d, cap } = deps({ readStdin: async () => JSON.stringify({ identity: { cccRoot: '/x' } }) })
    expect(await runRule(d)).toBe(false)
    expect(cap.err[0]).toContain('identity.cccRoot')
  })
})
