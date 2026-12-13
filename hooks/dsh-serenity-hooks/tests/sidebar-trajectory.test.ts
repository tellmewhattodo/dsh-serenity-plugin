/**
 * tests/sidebar-trajectory.test.ts — 侧边栏双层行 / 右键详情（2026-12-13，owner 定档 A）
 *
 * ⚠️ **本文件跑在 node 环境**（本仓 client 侧没有 DOM 测试环境，见下）。`refreshTrajectories`
 * 的 DOM 写点已抽成可注入的 `setDecoratorSink` ⇒ 这里注入替身，⛔ 不引 jsdom 新依赖。
 * 🔴 但**仍然断言副作用**（标记开/关、清空次数），⛔ 不退回"断言调用了谁"那种弱断言（D144）。
 *
 * 判据分三层（每层都能独立失败，⛔ 不互相顶替）：
 *  ① **三态映射**：`carrierAlive` → `run|idle|unknown`。🔴 关键格是 **`null` 必须落 `unknown`**，
 *     ⛔ 不许落 `idle` —— 那是本轨迹**已登记未修**的塌陷缺陷（`isBindUsable` 的 catch 把
 *     「探针判死」与「探针抛错」一起返回 stale，`bind-file.ts:262-265`）。若这里落错，
 *     一次 IO 抖动会在界面上伪装成"这条轨迹没有载体"。
 *  ② **名称解析**：`YYYY-MM-DD--<code>[--<desc>]` → desc；无 desc 退回 code；⛔ 永不空串。
 *  ③ **CCC 闸门（服务端）**：`/serenity/trajectories` 在非 CCC 下必须返回 `{root:null, sessions:[]}`
 *     —— 这是「所有功能只对 CCC 工作空间生效」的机械落点。
 */

import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { carrierStateOf, CARRIER_LABEL, toSidebarTrajectories, refreshTrajectories, setDecoratorSink } from '../src/client/trajectory-sidebar.js'
import { trajectoryNameOf } from '../src/trajectory/core.js'

describe('carrierStateOf —— 三态映射（⛔ 不许塌成 boolean）', () => {
  it('true ⇒ run', () => {
    expect(carrierStateOf(true)).toBe('run')
  })

  it('false ⇒ idle', () => {
    expect(carrierStateOf(false)).toBe('idle')
  })

  it('🔴 null ⇒ unknown（⛔ 不是 idle —— 这是塌陷缺陷的防线）', () => {
    expect(carrierStateOf(null)).toBe('unknown')
  })

  it('🔴 undefined ⇒ unknown（缺字段也是"读不到"，不是"死"）', () => {
    expect(carrierStateOf(undefined)).toBe('unknown')
  })

  it('三态互不相同（若 unknown 与 idle 同值，上面两条会假绿）', () => {
    const states = [carrierStateOf(true), carrierStateOf(false), carrierStateOf(null)]
    expect(new Set(states).size).toBe(3)
  })

  it('每个状态都有可读标签且互异', () => {
    expect(CARRIER_LABEL.run).not.toBe('')
    expect(new Set(Object.values(CARRIER_LABEL)).size).toBe(3)
  })
})

describe('trajectoryNameOf —— 目录名 → 名称', () => {
  it('标准形态取 desc 段', () => {
    expect(trajectoryNameOf('2026-08-24--S142--dsh-serenity-plugin 长期维护')).toBe('dsh-serenity-plugin 长期维护')
  })

  it('descs 里含 -- 时整段保留（⛔ 不截断到第一个 --）', () => {
    expect(trajectoryNameOf('2026-08-24--S142--A--B')).toBe('A--B')
  })

  it('🔴 无 desc ⇒ 退回 code（⛔ 不返回空串）', () => {
    expect(trajectoryNameOf('2026-08-24--S142')).toBe('S142')
  })

  it('🔴 空 desc 段 ⇒ 也退回 code（`a--b--` 这种）', () => {
    expect(trajectoryNameOf('2026-08-24--butler--')).toBe('butler')
  })

  it('永不返回空串（哪怕输入是空 / 只有分隔符）', () => {
    for (const input of ['', '--', '----', 'x']) {
      expect(trajectoryNameOf(input)).not.toBe('')
    }
  })
})

describe('refreshTrajectories —— CCC 闸门（真机缺陷回归）', () => {
  /**
   * 🔴 这组测试防的是一个**真机才咬人**的缺陷（2026-12-13）：
   * 我原实现要求客户端传 `workspace`，而**客户端结构上拿不到工作区路径**
   * （`SessionListState` 只有 `ids/byId/phase`，行 DOM 只有 `data-row-key`）
   * ⇒ 传 `undefined` 时直接跳过 fetch ⇒ `root` 恒 null ⇒ **装饰数恒 0**，而单测全绿
   * （那批测试只测纯函数，没测这条取数路径）。
   *
   * 判据：`workspace === undefined` 时**仍然要发请求**（不带 query），
   * 由服务端的「唯一 CCC」兜底解析 —— ⛔ 不是"没 workspace 就什么都不做"。
   *
   * ⚠️ **为什么用注入的 sink 而不用 jsdom**：本仓 client 侧没有 DOM 测试环境
   * （`/package.json` 无 jsdom，与 `voyage-workspace-wiring.test.ts` 同一边界）。
   * 而这条取数路径又必须被测到 ⇒ `setDecoratorSink` 让 DOM 写点可替换。
   * 🔴 判据仍然是**副作用级**（D144）：断言的是「标记被打开/撤掉了」，
   * ⛔ 不是「我调了 setCcc」—— 后者换个实现就假绿。
   */
  const calls: string[] = []
  const origFetch = globalThis.fetch
  /** 注入的替身落点：记录每一次 CCC 标记变化 ＋ 清空次数 */
  let cccOn = false
  let clears = 0

  beforeEach(() => {
    calls.length = 0
    cccOn = false
    clears = 0
    setDecoratorSink({
      setCcc: (on: boolean) => { cccOn = on },
      clearAll: () => { clears += 1 },
    })
  })

  afterEach(() => {
    globalThis.fetch = origFetch
    setDecoratorSink(null) // 复位到真 DOM 实现，⛔ 不把替身漏给别的测试文件
  })

  function stubFetch(payload: unknown): void {
    globalThis.fetch = (async (input: string | URL) => {
      calls.push(String(input))
      return {
        ok: true,
        json: async () => payload,
      }
    }) as unknown as typeof fetch
  }

  it('🔴 workspace=undefined 时仍然发请求（⛔ 不是直接放弃）', async () => {
    stubFetch({ root: '/ccc', sessions: [] })
    await refreshTrajectories(undefined)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toBe('/serenity/trajectories') // 无 query
  })

  it('空串 workspace 与 undefined 同路（⛔ 不发 `?workspace=` 空值）', async () => {
    stubFetch({ root: '/ccc', sessions: [] })
    await refreshTrajectories('')
    expect(calls).toHaveLength(1)
    expect(calls[0]).toBe('/serenity/trajectories')
  })

  it('给了 workspace ⇒ 带 workspace query', async () => {
    stubFetch({ root: '/ccc', sessions: [] })
    await refreshTrajectories('/some/path')
    expect(calls[0]).toBe(`/serenity/trajectories?workspace=${encodeURIComponent('/some/path')}`)
  })

  it('root:null ⇒ 撤掉 CCC 标记并清空装饰（切到非 CCC 要能干净退回）', async () => {
    cccOn = true // 先造出"已经在 CCC 里装饰过了"的前态
    stubFetch({ root: null, sessions: [] })
    await refreshTrajectories(undefined)
    expect(cccOn).toBe(false)
    expect(clears).toBe(1)
  })

  it('root 非空 ⇒ 打上 CCC 标记，且**不**清空装饰（正控：证明上一条不是恒撤）', async () => {
    stubFetch({ root: '/ccc', sessions: [{ sessionId: 's1', code: 'S1', name: 'n', dirName: 'd', carrierAlive: true, ageDays: 1, hasSessionMd: true }] })
    await refreshTrajectories(undefined)
    expect(cccOn).toBe(true)
    expect(clears).toBe(0)
  })

  it('网络失败 ⇒ 视为不在 CCC（保守：不装饰），且不抛', async () => {
    globalThis.fetch = (async () => { throw new Error('boom') }) as unknown as typeof fetch
    await expect(refreshTrajectories(undefined)).resolves.toBeUndefined()
    expect(cccOn).toBe(false)
  })

  it('非 2xx ⇒ 同样保守退回，⛔ 不把上一轮的装饰留在界面上', async () => {
    cccOn = true
    globalThis.fetch = (async () => ({ ok: false, json: async () => ({}) })) as unknown as typeof fetch
    await refreshTrajectories(undefined)
    expect(cccOn).toBe(false)
    expect(clears).toBe(1)
  })
})

describe('toSidebarTrajectories —— 服务端线形归一', () => {
  const base = {
    sessionId: 'session-1',
    code: 'S142',
    name: '长期维护',
    dirName: '2026-08-24--S142--长期维护',
    carrierAlive: true,
    ageDays: 112,
    hasSessionMd: true,
  }

  it('正常条目原样通过', () => {
    const out = toSidebarTrajectories([base])
    expect(out).toHaveLength(1)
    expect(out[0]?.carrierSessionId).toBe('session-1')
    expect(out[0]?.code).toBe('S142')
  })

  it('🔴 空 sessionId 的条目被丢弃（没有载体的轨迹在侧边栏没有对应行）', () => {
    expect(toSidebarTrajectories([{ ...base, sessionId: '' }])).toHaveLength(0)
  })

  it('🔴 carrierAlive 非布尔 ⇒ null（⛔ 不默认成 false）', () => {
    const out = toSidebarTrajectories([{ ...base, carrierAlive: 'yes' as unknown as boolean }])
    expect(out[0]?.carrierAlive).toBeNull()
    expect(carrierStateOf(out[0]?.carrierAlive)).toBe('unknown')
  })

  it('缺 code/name ⇒ 退回 dirName（⛔ 不留空标签）', () => {
    const out = toSidebarTrajectories([{ ...base, code: '', name: '' }])
    expect(out[0]?.code).toBe(base.dirName)
    expect(out[0]?.name).toBe(base.dirName)
  })

  it('空输入 / undefined 都不抛', () => {
    expect(toSidebarTrajectories(undefined)).toEqual([])
    expect(toSidebarTrajectories([])).toEqual([])
  })
})
