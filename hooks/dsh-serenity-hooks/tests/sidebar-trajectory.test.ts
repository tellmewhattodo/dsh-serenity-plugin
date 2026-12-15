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
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { carrierStateOf, CARRIER_LABEL, toSidebarTrajectories, refreshTrajectories, setDecoratorSink, trajectoryOfSession, relativeWakeOf, secondLineOf, l1SegmentsOf, codeOnSecondLine } from '../src/client/trajectory-sidebar.js'
import { trajectoryNameOf } from '../src/trajectory/core.js'

describe('secondLineOf —— 第二行该显示什么（"行高是信息的函数"的唯一判据点）', () => {
  const now = Date.now()
  const in2h = new Date(now + 2 * 3600_000).toISOString()
  const t = {
    code: 'S142',
    name: '长期维护',
    dirName: '2026-08-24--S142--长期维护',
    carrierSessionId: 'session-a',
    carrierAlive: true as boolean | null,
    ageDays: 111,
    hasSessionMd: true,
  }

  it('① 有在办唤醒 ⇒ 唤醒优先（B 级，宿主没有这一格）', () => {
    expect(secondLineOf({ ...t, nextWakeAt: in2h }, '2026-08-24--S142--长期维护')).toBe('下一次唤醒 2 小时')
  })

  it('🔴 ② 宿主标题 == 名称 + == 目录名 ⇒ ⛔ 不画第二行（真机实测的重复形态）', () => {
    // 真机读数：l2 曾是 `2026-10-26--crypto-research--虚拟货币研究`，
    // 而 l1 的 name 正是从同一个 dirName 解析出来的 desc 段 ⇒ 两行同一份数据
    expect(secondLineOf(t, t.dirName)).toBeNull()
    expect(secondLineOf(t, t.name)).toBeNull()
  })

  it('✅ ③ 标题与名称确实不同 ⇒ 显示它（这才是真的有第二行信息）', () => {
    expect(secondLineOf(t, '别的什么标题')).toBe('别的什么标题')
  })

  it('④ 标题为空 ⇒ null（⛔ 留白，不假装有第二行）', () => {
    expect(secondLineOf(t, '')).toBeNull()
    expect(secondLineOf(t, '   ')).toBeNull()
  })

  it('🔴 ⑤ 唤醒字段存在但解析不了 ⇒ 回落标题判据（⛔ 不许因此判"没有第二行"而丢信息）', () => {
    expect(secondLineOf({ ...t, nextWakeAt: '不是时间' }, '别的标题')).toBe('别的标题')
  })

  it('⑥ nextWakeAt 为 null（确定没有唤醒）⇒ 走标题判据', () => {
    expect(secondLineOf({ ...t, nextWakeAt: null }, '别的标题')).toBe('别的标题')
    expect(secondLineOf({ ...t, nextWakeAt: null }, t.dirName)).toBeNull()
  })

  it('🔴 ⑦ 宿主标题只是 code 的副本 ⇒ 不画第二行（name.md 起名后旧标题停在编号上）', () => {
    expect(secondLineOf(t, t.code)).toBeNull()
  })

  it('🔴 ⑧ 宿主占位标题（未命名 / Untitled）⇒ 不画第二行（那不是信息）', () => {
    expect(secondLineOf(t, '未命名')).toBeNull()
    expect(secondLineOf(t, 'Untitled')).toBeNull()
    expect(secondLineOf(t, ' 未命名 ')).toBeNull()
    // 正控：真实的宿主标题仍然显示
    expect(secondLineOf(t, '真实的会话标题')).toBe('真实的会话标题')
  })
})

describe('l1SegmentsOf / codeOnSecondLine —— 编号放第二行（名字可能很长）', () => {
  const t = {
    code: 'platform-9231',
    name: 'platform-9231',
    dirName: '2026-12-14--platform-9231',
    carrierSessionId: 'session-a',
    carrierAlive: true as boolean | null,
    ageDays: 1,
    hasSessionMd: true,
  }

  it('第一行只出 name 一段（即使有名字也 ⛔ 不把 code 挤在同行）', () => {
    expect(l1SegmentsOf(t)).toEqual([{ kind: 'name', text: 'platform-9231' }])
    expect(l1SegmentsOf({ ...t, name: '平台 9231 需求' })).toEqual([
      { kind: 'name', text: '平台 9231 需求' },
    ])
  })

  it('name != code ⇒ code 放第二行；name == code ⇒ 不重复画', () => {
    expect(codeOnSecondLine({ ...t, name: '平台 9231 需求' })).toBe('platform-9231')
    expect(codeOnSecondLine(t)).toBeNull()
  })
})

describe('relativeWakeOf —— 待唤醒的相对时刻（B 级信号，宿主没有这一格）', () => {
  const now = Date.parse('2026-12-13T20:00:00+08:00')

  it('分钟 / 小时 / 天 三档，粗粒度', () => {
    expect(relativeWakeOf('2026-12-13T20:15:00+08:00', now)).toBe('15 分钟')
    expect(relativeWakeOf('2026-12-13T22:00:00+08:00', now)).toBe('2 小时')
    expect(relativeWakeOf('2026-12-16T20:00:00+08:00', now)).toBe('3 天')
  })

  it('🔴 到点/过期 ⇒ "已到点"，⛔ 不显示负数', () => {
    expect(relativeWakeOf('2026-12-13T19:59:00+08:00', now)).toBe('已到点')
    expect(relativeWakeOf('2026-12-13T20:00:00+08:00', now)).toBe('已到点')
  })

  it('🔴 解析不了 ⇒ null（⛔ 不冒充成"没有唤醒"）', () => {
    expect(relativeWakeOf('不是时间', now)).toBeNull()
    expect(relativeWakeOf('', now)).toBeNull()
  })

  it('同名正控：同一个时刻在更晚的 now 下读数更小（证明它真的用了 nowMs）', () => {
    const iso = '2026-12-13T22:00:00+08:00'
    expect(relativeWakeOf(iso, now)).toBe('2 小时')
    expect(relativeWakeOf(iso, Date.parse('2026-12-13T21:00:00+08:00'))).toBe('1 小时')
  })
})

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

  /**
   * 🔴🔴 v1.142.6 架构重做（owner「客户端不应当只是个渲染层吗」）：
   * 客户端**不再传任何工作区信息**，只报"侧栏现存哪些会话行"。
   * 归属由服务端按每条会话自己的 `header.cwd` 上溯 CCC 根判定。
   * ⇒ 这一组钉的是"请求里出现的是 sessionIds，⛔ 不是 workspaceId"。
   */
  it('🔴 只报 sessionIds（⛔ 请求里不许再出现 workspace / workspaceId）', async () => {
    stubFetch({ root: '/ccc', sessions: [] })
    await refreshTrajectories(['s1', 's2'])
    expect(calls).toHaveLength(1)
    expect(calls[0]).toContain('sessionIds=s1%2Cs2')
    expect(calls[0], '⛔ 客户端不许再传工作区 —— 那是它不该承担的判定').not.toContain('workspaceId')
    expect(calls[0]).not.toContain('workspace=')
  })

  it('🔴 没有行 ⇒ 空请求，且这只是"没行可装饰"，⛔ 不是"不在 CCC"', async () => {
    stubFetch({ root: null, sessions: [] })
    await refreshTrajectories([])
    expect(calls).toHaveLength(1)
    expect(calls[0]).toBe('/serenity/trajectories')
  })

  it('root:null ⇒ 撤掉 CCC 标记并清空装饰（切到非 CCC 要能干净退回）', async () => {
    cccOn = true // 先造出"已经在 CCC 里装饰过了"的前态
    stubFetch({ root: null, sessions: [] })
    await refreshTrajectories(['s1'])
    expect(cccOn).toBe(false)
    expect(clears).toBe(1)
  })

  it('root 非空 ⇒ 打上 CCC 标记，且**不**清空装饰（正控：证明上一条不是恒撤）', async () => {
    stubFetch({ root: '/ccc', sessions: [{ sessionId: 's1', code: 'S1', name: 'n', dirName: 'd', carrierAlive: true, ageDays: 1, hasSessionMd: true }] })
    await refreshTrajectories(['s1'])
    expect(cccOn).toBe(true)
    expect(clears).toBe(0)
  })

  /**
   * 🔴🔴 这一组钉的是 **2026-12-13 owner 报「实现不稳定」的机制级成因**。
   *
   * 原实现把「**读不到**」与「**服务端说不在 CCC**」压成同一个 `null` ⇒
   * 一次瞬时网络失败就走「不在 CCC」分支 ⇒ `clearAll()` ⇒ 装饰全撤。
   * 真机实测：只让一次 fetch reject，`decorated` **15 秒内 8 → 0 且一直不回来**
   * （下一次轮询还要 30 秒）⇒ 用户看到的就是"时有时无"。
   *
   * ⚠️ 旧断言正好**把这个缺陷钉成了期望行为**（`expect(cccOn).toBe(false)` / `clears===1`）
   * —— 所以它绿了整整四版。这正是「判据在钉一个错的现实」的形态。
   */
  it('🔴 网络失败 ⇒ **保留上一轮状态**（读不到 ≠ 不在 CCC），返回 false 且不抛', async () => {
    cccOn = true // 前态：已经装饰好了
    globalThis.fetch = (async () => { throw new Error('boom') }) as unknown as typeof fetch
    await expect(refreshTrajectories(['s1'])).resolves.toBe(false)
    expect(cccOn, '⛔ 一次瞬时失败就撤装饰 = 「时有时无」的真因').toBe(true)
    expect(clears, '⛔ 读失败不许 clearAll').toBe(0)
  })

  it('🔴 非 2xx ⇒ 同样保留上一轮状态，⛔ 不撤（正控：与上面那条不同路径、同一结论）', async () => {
    cccOn = true
    globalThis.fetch = (async () => ({ ok: false, json: async () => ({}) })) as unknown as typeof fetch
    await expect(refreshTrajectories(['s1'])).resolves.toBe(false)
    expect(cccOn).toBe(true)
    expect(clears).toBe(0)
  })

  it('🔴 正控：服务端**明确**说 root:null 时仍然要撤（证明上面两条不是"恒不撤"）', async () => {
    cccOn = true
    stubFetch({ root: null, sessions: [] })
    await expect(refreshTrajectories(['s1'])).resolves.toBe(true)
    expect(cccOn).toBe(false)
    expect(clears).toBe(1)
  })

  /**
   * 🔴🔴 D11 —— **多 CCC 同时展开时，每一家的行都要各自装饰**（2026-12-13 owner 原话：
   * 「别的 CCC 我不激活就没效果」）。
   *
   * 旧实现在一次请求里发现两个不同 CCC 根就答 `reason:'multi-root'` ⇒ 整屏失去装饰。
   * 错在**形状**：归属被当成「请求级」的一个值，而它本来就该是「行级」的。
   * ⇒ 现在服务端按会话逐条判根、分组返回 `groups`，客户端把各组合并查表。
   *
   * ⚠️ 原先这里有一条 `reason:'multi-root' ⇒ 不撤` 的断言 —— 它钉的是**旧形状**，
   * 新形状下那个字段不再出现，故改为直接钉「多组都能装饰」。
   */
  it('🔴 两组（两个 CCC）⇒ 两组的会话都被装饰，⛔ 不因多根整屏放弃', async () => {
    stubFetch({
      root: null,
      sessions: [],
      groups: [
        { root: '/ccc-a', sessions: [{ sessionId: 'a1', code: 'A1', name: 'na', dirName: 'd', carrierAlive: true, ageDays: 1, hasSessionMd: true }] },
        { root: '/ccc-b', sessions: [{ sessionId: 'b1', code: 'B1', name: 'nb', dirName: 'd', carrierAlive: true, ageDays: 2, hasSessionMd: true }] },
      ],
    })
    await expect(refreshTrajectories(['a1', 'b1'])).resolves.toBe(true)
    expect(cccOn, '多组必须照样打上 CCC 标记').toBe(true)
    expect(clears, '⛔ 多组不许 clearAll').toBe(0)
    expect(trajectoryOfSession('a1')?.code).toBe('A1')
    expect(trajectoryOfSession('b1')?.code, '第二个 CCC 的行也必须被装饰').toBe('B1')
  })

  it('🔴 正控：没有 reason 字段的 root:null 仍要撤（证明上一条不是恒不撤）', async () => {
    cccOn = true
    stubFetch({ root: null, sessions: [] })
    await expect(refreshTrajectories(['s1'])).resolves.toBe(true)
    expect(cccOn).toBe(false)
  })

  /**
   * 🔴🔴 **D12 —— 「读不到」⛔ 不许被当成「不在 CCC」**（2026-12-13 16:1x 真机，
   * owner 截图上标注的「部分有部分没」）。
   *
   * 服务端缺陷（同一版已修）：归属判定原本只查**进程内 live 会话**的 `header.cwd`，
   * 于是「有 bind ＋ 磁盘日志、但此刻不在内存」的载体被判成「不在任何 CCC」并静默跳过。
   * 客户端这一侧同样要能区分：响应带 `unresolved`（服务端读不到 cwd 的那些行）时，
   * ⛔ 不能把它们当确定否定。
   *
   * 这三条是**同一族的第六条**：v1.142.5 我修了网络层（`fetch` 失败 ≠ 不在 CCC），
   * 漏了对象层（`relOf` 的 null 同时代表两件事）。
   */
  it('🔴 全部 unresolved ⇒ 完全无操作（保留上一轮装饰，⛔ 不清空）', async () => {
    // 先建立一轮正常状态
    stubFetch({
      root: '/ccc',
      sessions: [{ sessionId: 's1', code: 'A1', name: 'na', dirName: 'd', carrierAlive: true, ageDays: 1, hasSessionMd: true }],
    })
    await expect(refreshTrajectories(['s1'])).resolves.toBe(true)
    expect(trajectoryOfSession('s1')?.code).toBe('A1')
    clears = 0

    // 再来一轮：服务端说这一行**读不到**（不是"不在 CCC"）
    stubFetch({ root: null, sessions: [], groups: [], unresolved: ['s1'], outside: 0 })
    await expect(refreshTrajectories(['s1'])).resolves.toBe(true)
    expect(clears, '读不到 ⇒ ⛔ 不许撤装饰').toBe(0)
    expect(cccOn, '读不到 ⇒ ⛔ 不许撤 CCC 标记').toBe(true)
    expect(trajectoryOfSession('s1')?.code, '读不到 ⇒ 保留上一轮那条轨迹').toBe('A1')
  })

  it('🔴 部分 unresolved ＋ 部分确定否 ⇒ 只撤确定的，⛔ 不整表清空', async () => {
    stubFetch({
      root: '/ccc',
      groups: [{ root: '/ccc', sessions: [
        { sessionId: 'keep', code: 'KEEP', name: 'nk', dirName: 'd', carrierAlive: true, ageDays: 1, hasSessionMd: true },
        { sessionId: 'gone', code: 'GONE', name: 'ng', dirName: 'd', carrierAlive: true, ageDays: 1, hasSessionMd: true },
      ] }],
      sessions: [],
    })
    await expect(refreshTrajectories(['keep', 'gone'])).resolves.toBe(true)
    expect(trajectoryOfSession('keep')?.code).toBe('KEEP')
    expect(trajectoryOfSession('gone')?.code).toBe('GONE')

    // keep 读不到；gone 被确定判为不在 CCC
    stubFetch({ root: null, sessions: [], groups: [], unresolved: ['keep'], outside: 1 })
    await expect(refreshTrajectories(['keep', 'gone'])).resolves.toBe(true)
    expect(trajectoryOfSession('keep')?.code, '读不到的那条必须留着').toBe('KEEP')
    expect(trajectoryOfSession('gone'), '确定否的那条要被去掉').toBeNull()
  })

  it('🔴 正控：没有 unresolved 字段 ⇒ 空结果照旧要撤（证明上面两条不是"恒不撤"）', async () => {
    stubFetch({
      root: '/ccc',
      sessions: [{ sessionId: 's1', code: 'A1', name: 'na', dirName: 'd', carrierAlive: true, ageDays: 1, hasSessionMd: true }],
    })
    await expect(refreshTrajectories(['s1'])).resolves.toBe(true)
    clears = 0
    stubFetch({ root: null, sessions: [] })
    await expect(refreshTrajectories(['s1'])).resolves.toBe(true)
    expect(clears, '确定否定时仍要清空').toBe(1)
    expect(cccOn).toBe(false)
  })

  /**
   * 🔴 **D15 —— 分支互斥的正控**（2026-12-13）。
   *
   * ⚠️ **本节要如实登记一次判据失误**：我曾试图在这里钉「`hasDefiniteAnswer` 用
   * `outside > 0` 而不是 `unresolved.length < ids.length`」，写了三条测试、做了两次
   * 变异，**每次都照样全绿**。核对后确认：**在 `all.length === 0` 这个分支里，
   * `ids` 的每一行要么进 `unresolved` 要么进 `outside`**（进了 groups 的就不会到这儿）
   * ⇒ 两个写法在此分支内**恒等价**，写不出会分歧的样本。
   * ⇒ 那是"改了个等价写法"，不是修缺陷；我当时把它记成"第二处缺陷"是错的。
   *
   * 保留下来的价值：这两条钉住**分支互斥**（进了 groups 的行不再被 unresolved 判死），
   * 这是真实且会回归的语义。⛔ 不要把它们说成"钉住了分母缺陷"。
   */
  it('🔴 有组可装饰时，同批里读不到的行不影响别 CCC 的行照常装饰', async () => {
    stubFetch({
      root: '/ccc',
      groups: [{ root: '/ccc', sessions: [
        { sessionId: 'a', code: 'A', name: 'na', dirName: 'd', carrierAlive: true, ageDays: 1, hasSessionMd: true },
        { sessionId: 'b', code: 'B', name: 'nb', dirName: 'd', carrierAlive: true, ageDays: 1, hasSessionMd: true },
      ] }],
      sessions: [],
    })
    await expect(refreshTrajectories(['a', 'b'])).resolves.toBe(true)
    clears = 0

    // 此轮：`a` 读不到（进 unresolved）；`b` 属于别 CCC（进 groups）⇒ 走正常装饰路径
    stubFetch({
      root: null,
      sessions: [],
      groups: [{ root: '/other-ccc', sessions: [
        { sessionId: 'b', code: 'B', name: 'nb', dirName: 'd', carrierAlive: true, ageDays: 1, hasSessionMd: true },
      ] }],
      unresolved: ['a'],
      outside: 0,
    })
    await expect(refreshTrajectories(['a', 'b'])).resolves.toBe(true)
    expect(trajectoryOfSession('b')?.code, '别 CCC 的行照常装饰（正控：这条路径没被误伤）').toBe('B')
  })

  it('🔴 正控：outside>0 时才走「只撤确定的」，且读不到的那条仍留着', async () => {
    stubFetch({
      root: '/ccc',
      groups: [{ root: '/ccc', sessions: [
        { sessionId: 'a', code: 'A', name: 'na', dirName: 'd', carrierAlive: true, ageDays: 1, hasSessionMd: true },
      ] }],
      sessions: [],
    })
    await expect(refreshTrajectories(['a'])).resolves.toBe(true)
    // a 读不到；另有一行被确定判为不在 CCC
    stubFetch({ root: null, sessions: [], groups: [], unresolved: ['a'], outside: 1 })
    await expect(refreshTrajectories(['a', 'z'])).resolves.toBe(true)
    expect(trajectoryOfSession('a')?.code, '读不到的那条留着').toBe('A')
  })

  it('🔴 正控（旧的确定否定路径）：没有 unresolved 且无 outside ⇒ 撤', async () => {
    stubFetch({
      root: '/ccc',
      sessions: [{ sessionId: 's1', code: 'A1', name: 'na', dirName: 'd', carrierAlive: true, ageDays: 1, hasSessionMd: true }],
    })
    await expect(refreshTrajectories(['s1'])).resolves.toBe(true)
    clears = 0
    stubFetch({ root: null, sessions: [] })
    await expect(refreshTrajectories(['s1'])).resolves.toBe(true)
    expect(clears, '确定否定时仍要清空').toBe(1)
    expect(cccOn).toBe(false)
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

describe('行高覆盖选择器 —— 形态判据（真机缺陷回归）', () => {
  /**
   * 🔴 这条防的是 2026-12-13 真机抓到的缺陷：装饰**全部生效**（`decorated:5`），
   * 而行高一直是 **32px**、5 行全走装订线降级。
   *
   * 根因：`MARK`（`data-serenity-nested`）写在**行元素自身**上，而 CSS 用的是
   * `[class*="sessionRow"]:has([data-serenity-nested])` —— `:has(后代)` 找的是**后代**，
   * 行上并没有这样的后代（真机实测 `descendantsWithAttr = 0`）⇒ 那条规则**恒不匹配**。
   *
   * ⚠️ 为什么只能用形态断言：本仓 client 侧无 DOM 环境，**没有计算样式可读**
   * （`voyage-workspace-wiring.test.ts` 同一道边界）。真机那格由装订线自己报
   * （降级会写 `data-serenity-degraded`，可被读出）—— 那是第二道防线，不是本条。
   */
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'client', 'trajectory-sidebar.ts'), 'utf-8')

  /** CSS 模板常量里含某段文字的那些行 */
  function cssLines(needle: string): string[] {
    const css = /const CSS = `([\s\S]*?)`\n/.exec(src)?.[1]
    expect(css, 'CSS 模板常量不见了 —— 判据要跟着实现一起更新').toBeDefined()
    return (css as string).split('\n').filter(l => l.includes(needle))
  }

  it('🔴 行高规则用属性选择器（属性在行自身），⛔ 不用 `:has([MARK])`', () => {
    const rules = cssLines('height: 44px')
    expect(rules, '找不到 height:44px 那条规则 —— 判据要跟着实现一起更新').toHaveLength(1)
    expect(rules[0]).toContain('${MARK}')
    expect(rules[0], ':has() 找的是后代，而 MARK 在行自身 ⇒ 恒不匹配（真机已栽一次）').not.toContain(':has(')
  })
})

/**
 * 🔴🔴 v1.142.6 —— **这一整套被删掉了**，「当前工作区」不再是客户端的概念。
 *
 * 原来的 `currentWorkspaceId` / `rememberedWorkspaceId` 从侧栏 DOM 的 `aria-expanded`
 * 反推"用户此刻在哪个工作区"，再传给服务端做归属判定。三个问题全在真机上咬过人：
 *  ① 宿主每重渲染一次会话列表（时间戳「5 分钟」→「刚刚」）都会重写 `aria-expanded`，
 *     中间存在 0/2 个展开的**瞬时窗口** ⇒ 一次坏采样 ⇒ `root:null` ⇒ **整屏装饰被撤**；
 *  ② `root:null` 同时代表「不是 CCC」与「没采到」，客户端分不开；
 *  ③ 它把**判定**职责放进了浏览器，而归属本来只有服务端知道。
 *
 * 新设计：客户端只报"侧栏现存哪些会话行 id"，服务端逐条按**该会话自己的 cwd** 判归属。
 * ⇒ 与展开/折叠状态彻底无关，`aria-expanded` 一个字节都不读。
 *
 * ⚠️ 这里**故意不保留旧断言**：它们钉的是一个已被判为错误的设计。
 * 要防"有人把 DOM 反推又加回来"，下面这条形态判据比保留一整套测试更直接。
 */
describe('D10 —— 客户端不得再反推「当前工作区」（v1.142.6 架构重做）', () => {
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'client', 'trajectory-sidebar.ts'), 'utf-8')

  /**
   * ⚠️ 判据必须**先剥注释再断言**：解释"为什么删掉"的注释里当然会提到 `aria-expanded`，
   * 把它算作违规就是在惩罚留证据的人（本轨迹反复栽过这一形态）。剥完再判才有意义。
   */
  const codeOnly = src
    .replace(/\/\*[\s\S]*?\*\//g, '')  // 块注释
    .replace(/(^|[^:])\/\/.*$/gm, '$1') // 行注释（`[^:]` 保护 https:// 之类）

  it('🔴 源码（剥掉注释后）不许再出现 aria-expanded / 从工作区行反推', () => {
    expect(src, '正控：注释里应当仍在解释这件事，否则说明整段说明被删了').toContain('aria-expanded')
    expect(codeOnly, '⛔ aria-expanded 反推已被判为错误设计（瞬时窗口会撤掉整屏装饰）')
      .not.toContain('aria-expanded')
    expect(codeOnly, '⛔ 不许再读 workspace: 行').not.toContain('workspaceIdOfRow')
    expect(codeOnly, '⛔ 不许再有"当前工作区"的粘性缓存').not.toContain('lastWorkspaceId')
  })

  it('🔴 取数只报 sessionIds（形态判据：请求里没有 workspace 字样）', () => {
    const body = /export async function refreshTrajectories[\s\S]*?\n\}/.exec(src)?.[0]
    expect(body, '找不到 refreshTrajectories —— 判据要跟着实现一起更新').toBeDefined()
    expect(body as string).toContain('sessionIds=')
    expect(body as string, '⛔ 客户端不许再传工作区').not.toContain('workspaceId=')
  })
})

describe('D10 —— v1.143.0：宿主已有的信号，⛔ 不复刻', () => {
  /**
   * 🔴🔴 **owner 2026-12-13 20:5x 令**：「我感觉 小时计数和状态好像用 dsh 原生的比较好」。
   *
   * 这条令否掉的是**两件复刻**（真机读数见 `docs/trajectory-sidebar-signal-design.md` §六）：
   *  · 状态：宿主 `slot` 里本来就有指示器（`spinner[data-state=ongoing]` ／
   *    `dot[data-state=done]`＋「未读」／ 无），而我们那个 glyph 真机 **5/5 全亮**
   *    （实际只有 1 条在跑）⇒ 恒为真 ⇒ 熵为零；
   *  · 时间：`sr-time` 的文本就是从宿主 `rowResting` 读出来的 ⇒ 同一值屏幕出现两次。
   *
   * ⚠️ **本 describe 曾钉的是"形状语言（▸ ◦ ？）三态互不相同"** —— 那是
   *    在宿主信号之外**再造一套**，属同一个错的下一步。设计变了，判据必须跟着变，
   *    但**判据的档次不许降**：仍然断言"我们没画"，而不是"函数被调过"。
   */
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'client', 'trajectory-sidebar.ts'), 'utf-8')

  it('🔴 decorate 里不再有「往 slot 追加状态标记」的写法', () => {
    // 取 decorate 函数体（到下一个顶层 function 之前）
    const body = /function decorate\([\s\S]*?\n}\n/.exec(src)?.[0]
    expect(body, '找不到 decorate —— 判据要跟着实现一起更新').toBeDefined()
    // ⚠️ 判据必须够窄：`slot.insertAdjacentElement('afterend', stack)` 是**合法且必需**的
    //    （把我们的双层块挂到 slot 之后），它不改变槽内的东西。
    //    要禁的是**往槽内新增子节点** —— `slot.appendChild(…)` / `slot.append(…)`。
    expect(body as string, '⛔ 不许再往宿主 slot 里 append 我们自己的状态标记（真机已栽一次）')
      .not.toMatch(/slot\.appendChild\(|slot\.append\(/)
    // 正控：这条判据的靶还在（否则"没匹配"可能只是函数体没抓到）
    expect(body as string).toContain('insertAdjacentElement')
  })

  it('🔴 行里不再画状态标记（glyph 常量已删，⛔ 也不许复活成别的名字）', () => {
    // 剥注释再判 —— 本轨迹「源码不许含某字符串」的判据栽过三次（注释里写了就假红/假绿）
    const codeOnly = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
    expect(codeOnly, '⛔ 行内状态标记已删（宿主已有状态指示器，复刻 = 恒为真）')
      .not.toContain('MARK_GLYPH')
    // 正控：宿主那个信号确实存在（否则"我们没画"可能只是两边都没有）
    expect(src, '正控：注释里仍在记录宿主哪些状态信号可用').toContain('data-state=ongoing')
  })

  it('🔴 行里不再画时间副本（宿主 `rowResting` 原位显示，⛔ 不复制一份）', () => {
    const body = /function decorate\([\s\S]*?\n}\n/.exec(src)?.[0]
    expect(body, '找不到 decorate —— 判据要跟着实现一起更新').toBeDefined()
    // 时间仍要**读**（进指纹），但 ⛔ 不许再 append 成节点
    expect(body as string, '⛔ 不许再把宿主时间复制成一个节点').not.toMatch(/CLS\.time/)
    // 正控：读它这件事还在（指纹要靠它感知"宿主改了这一行"）
    expect(body as string, '正控：仍要从 rowResting 读时间进指纹').toContain('rowResting')
  })

  it('🔴 行高是信息的函数：没有第二行 ⇒ 打 COMPACT ⇒ CSS 走 32px', () => {
    const body = /function decorate\([\s\S]*?\n}\n/.exec(src)?.[0]
    expect(body, '找不到 decorate —— 判据要跟着实现一起更新').toBeDefined()
    // 行为层：没有 l2 时必须打上 COMPACT（否则宿主的 44px 规则仍然生效）
    expect(body as string, '⛔ 没有第二行信息就必须退回单行高度')
      .toMatch(/l2 === null.*setAttribute\(COMPACT/)
    // 样式层：COMPACT 必须真的把高度压回 32px
    const cssBlock = /\$\{MARK\}\]\[\$\{COMPACT\}\]\s*\{\s*height:\s*32px/.test(src)
    expect(cssBlock, 'COMPACT 必须有 height:32px 的规则，否则属性是个死开关').toBe(true)
    // 正控：双层那一条仍在（证明 44px 规则没有被顺手删掉）
    expect(src).toMatch(/\$\{MARK\}\]\s*\{\s*height:\s*44px/)
  })

  it('🔴 装订线必须区分「设计如此的单行」与「覆盖失败」', () => {
    const body = /function verifyAndMaybeDegrade\([\s\S]*?\n}\n/.exec(src)?.[0]
    expect(body, '找不到 verifyAndMaybeDegrade —— 判据要跟着实现一起更新').toBeDefined()
    // 单行的预期是 32，否则"设计生效"会被读成"实现翻车"
    expect(body as string, '⛔ COMPACT 行不许按 44px 判降级').toContain('hasAttribute(COMPACT)')
    expect(body as string).toContain('FALLBACK_ROW_H')
  })
})

describe('D11 —— 详情面板少废话（owner「轨迹详情少点废话」）', () => {
  /**
   * 🔴 判据不是"面板要短"，而是**留下的每一行都要回答一个别处答不了的问题**。
   * 与 v1.143.0 那条「宿主已经在画的不复刻」同族：**重复 = 零信息**。
   *
   * 删掉的两样各有具体理由（⛔ 不是审美）：
   *  · 口号「认知轨迹 · 无生命周期 · 只换存放位置」—— 打开的每一行都叫这个，不区分任何两条轨迹；
   *  · 「目录」行 —— 与标题重复（标题已是 `S142 <name>`），唯一多出的创建日已由「存续 N 天」表达。
   */
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'client', 'trajectory-sidebar.ts'), 'utf-8')
  const panelRaw = /export function createTrajectoryPanel[\s\S]*?\n}\n/.exec(src)?.[0] ?? ''
  /**
   * 🔴 **必须先剥注释再判**（本轨迹一天内栽过三次的形态，本轮第四次）：
   * 第一版判据拿原文判 `not.toContain('无生命周期')`，而我刚在那段加了一条**解释为什么删它**的注释
   * ⇒ 判据惩罚了留证据的人，当场红。判据要钉**代码**，⛔ 不是钉"这句话有没有被提过"。
   */
  const panelSrc = panelRaw
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')

  it('面板源码抓到了（否则下面两条是空断言）', () => {
    expect(panelRaw, '找不到 createTrajectoryPanel —— 判据要跟着实现一起更新').not.toBe('')
    // 正控：抓到的确实含面板该有的东西
    expect(panelSrc).toContain('sr-body')
    // 正控：剥注释真的生效（注释里的那条口号在原文有、剥后无）
    expect(panelRaw).toContain('无生命周期')
    expect(panelSrc).not.toContain('无生命周期')
  })

  it('⛔ 不再有口号行，也不再渲染「目录」一行', () => {
    expect(panelSrc, '⛔ 口号行零信息，已删（不要复活）').not.toContain('无生命周期')
    expect(panelSrc, '⛔ 「目录」行与标题重复，已删').not.toMatch(/kv\(\s*'目录'/)
  })

  it('✅ 留下的三项各答一个别处答不了的问题', () => {
    expect(panelSrc, '状态 = 面板独有').toContain("'状态'")
    expect(panelSrc, '载体 id = 列表里读不出来，排查要能复制').toContain("'载体'")
    expect(panelSrc, '存续天数 = 面板独有').toContain("'存续'")
  })

  /**
   * 🔴 owner 2026-12-13 21:0x 三条连在一起 = 面板要回答**「这条轨迹此刻什么状态 + 装了什么」**：
   * 「装配了 cro 的轨迹要显示已经有 cro」／「有自定提示词也要显示」／「让用户容易理解观察轨迹的状态」。
   *
   * 判据两层，缺一不可：
   *  ① **该项被显示**（否则等于没做）；
   *  ② **用的是人话**（⛔ 不是内部名词）—— 「CRO」「PROMPT.md」「resident」对人都是零信息缩写，
   *     必须写出**它意味着什么**。这一层是本条需求最容易做漏的地方。
   */
  it('🔴 装配节：CRO／自定章程／常驻／指定模型 四项都能显示', () => {
    expect(panelSrc, '⛔ 装配了 CRO 必须显示（owner 点名）').toContain('CRO 会自动复核')
    expect(panelSrc, '⛔ 有自定提示词必须显示（owner 点名）').toContain('有自定章程')
    expect(panelSrc, '常驻声明要显示').toContain('声明常驻')
    expect(panelSrc, '指定模型要显示').toContain('指定模型')
  })

  it('🔴 装配节的用词是"意味着什么"，⛔ 不是内部名词', () => {
    // 正控：内部名词确实出现在**数据字段**上（证明我没把字段名删掉，只是不拿它当文案）
    expect(panelSrc).toContain('t.cro')
    // 反侧：文案里不许只剩裸缩写
    const labelLines = panelSrc.split('\n').filter((l) => l.includes('settings.push'))
    expect(labelLines.length, '找不到装配节的文案行 —— 判据要跟着实现一起更新').toBeGreaterThanOrEqual(4)
    const joined = labelLines.join('\n')
    expect(joined, '⛔ 文案必须写清"意味着什么"（CRO 对人不是信息）').toContain('会自动复核')
    expect(joined, '⛔ 文案必须写清"意味着什么"（PROMPT.md 是文件名）').toContain('自定章程')
  })

  it('🔴 没有的设定不留空行（否则每条普通轨迹长出一片"无"）', () => {
    expect(panelSrc, '⛔ 必须有 `settings.length > 0` 这道闸').toMatch(/settings\.length\s*>\s*0/)
  })
})
+describe('待唤醒字段的三值语义（⛔ 缺席 ≠ null）', () => {
  /**
   * 🔴 本轨迹栽过三次的同一形态：**「读不到」被塌成「不存在」**。
   *  · `nextWakeAt: null` ⇒ 服务端**确定**没有在办唤醒；
   *  · 字段缺席 ⇒ 这一维没给（旧产物／读不到注册表）⇒ 客户端**什么都不许说**。
   */
  const base = {
    sessionId: 'session-x',
    code: 'S1',
    name: '演示',
    dirName: '2026-01-01--S1--演示',
    carrierAlive: true as boolean | null,
    ageDays: 3,
    hasSessionMd: true,
  }

  it('有值 ⇒ 透传', () => {
    const out = toSidebarTrajectories([{ ...base, nextWakeAt: '2026-12-13T22:00:00+08:00', pendingWakes: 2 }])
    expect(out[0]?.nextWakeAt).toBe('2026-12-13T22:00:00+08:00')
    expect(out[0]?.pendingWakes).toBe(2)
  })

  it('🔴 显式 null ⇒ 保持 null（"确定没有"是有语义的回答）', () => {
    const out = toSidebarTrajectories([{ ...base, nextWakeAt: null, pendingWakes: 0 }])
    expect(out[0]?.nextWakeAt).toBeNull()
    expect(out[0]?.pendingWakes).toBe(0)
  })

  it('🔴 字段缺席 ⇒ 仍然是缺席（⛔ 不补成 null）', () => {
    const out = toSidebarTrajectories([{ ...base }])
    expect('nextWakeAt' in (out[0] ?? {})).toBe(false)
  })
})

describe('D6 —— 详情面板窄屏不盖满整屏', () => {
  /**
   * 面板定位原为「贴桌面侧栏右侧」，靠一个以 296 为上限的夹位常量 —— 按**桌面侧栏宽度**推的。
   * 移动端 430px 宽的面板会盖满整屏，看起来像一张没关掉的遮罩。
   */
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'client', 'trajectory-sidebar.ts'), 'utf-8')

  it('🔴 面板 CSS 有窄屏 @media，且断点与 PANEL_NARROW_PX 同值', () => {
    const m = /@media \(max-width: (\d+)px\)/.exec(src)
    expect(m, '找不到面板窄屏 @media —— 判据要跟着实现一起更新').not.toBeNull()
    const px = Number(m![1])
    expect(src, `断点必须与 PANEL_NARROW_PX 同值（源码写的是 ${px}）`).toContain(`PANEL_NARROW_PX = ${px}`)
  })

  it('🔴 窄屏下面板贴底满宽（⛔ 不再是左浮动 430px）', () => {
    const block = /@media \(max-width: \d+px\) \{[\s\S]*?\n\}/.exec(src)?.[0] ?? ''
    expect(block).toContain('bottom: 0')
    expect(block).toContain('100vw')
  })
})

describe('D9 —— 自触发环：observer ⛔ 不许被我们自己的写入叫醒（2026-12-13 真机取证）', () => {
  /**
   * 🔴🔴 这条钉的是 owner 报「CPU 占用高」的头号机制。
   *
   * 真机读数（38 秒**静置**、无任何用户操作）：
   *  - 4 680 条 mutation，其中 **4 688 / 6 696 ≈ 99.9% 是我方写入**（宿主只占 8 条）；
   *  - `scanSidebar` 实际 **15.4 次/秒**（= `scheduleScan` 的 60ms 防抖节拍）；
   *  - `getBoundingClientRect` 20 秒里 **2 482 次**、共 **1 314 ms = 6.64% 主线程**、单次均值 **0.53 ms**
   *    （强制同步布局的签名），且**静置时永久燃烧**。
   *
   * 三处止血点各有一条判据（形态断言 —— 本仓 client 侧无 DOM 环境，抓不到运行时行为）：
   *  ① observer 回调里有 `rt.writing > 0` 早退；
   *  ② `decorate` 有内容指纹（同一份数据 ⇒ 一个字都不写）；
   *  ③ 行高测量走 `scheduleVerify`（每行一次 ＋ 攒一帧），⛔ 不再每轮每行直接量。
   */
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'client', 'trajectory-sidebar.ts'), 'utf-8')

  it('🔴 observer 回调必须按归属过滤（全是我方才早退），且仍会对宿主变化重扫', () => {
    const cb = /new MutationObserver\(\(records\) => \{[\s\S]*?\n  \}\)/.exec(src)?.[0]
    expect(cb, '找不到 MutationObserver 回调 —— 判据要跟着实现一起更新').toBeDefined()
    expect(cb as string, '⛔ 不过滤我方写入 ⇒ 自触发环（真机 99.9% 的 mutation 是我方）')
      .toContain('isOurMutation')
    // 🔴 必须是 `every`（逐条判归属）而⛔ 不是一刀切：我方与宿主的 mutation 会同批到达，
    //    一刀切会把「宿主真的变了」一起吞掉。
    expect(cb as string, '必须逐条判：`every` 才等价于"这一批全是我方"').toContain('every')
    expect(cb as string, '⛔ 不要退回 `rt.writing > 0` 一票否决').not.toMatch(/if \(rt\.writing > 0\) return/)
    // 正控：确认它**仍然**会对宿主变化重扫（不是干脆不扫了）
    expect(cb as string).toContain('scheduleScan()')
  })

  it('🔴 取数决策先于「在不在 CCC」判据（否则首轮发不出请求 —— 鸡生蛋死锁）', () => {
    const body = /export function scanSidebar\(\): void \{[\s\S]*?\n\}/.exec(src)?.[0]
    expect(body, '找不到 scanSidebar —— 判据要跟着实现一起更新').toBeDefined()
    // ⚠️ 必须先剥注释：函数头注里**必然**会提到 `sidebarActive()` 与 `refreshTrajectories`
    //    来解释这条死锁，不剥就会把"解释"当成"实现顺序"（同 D10 那条的形态）。
    const code = (body as string)
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/.*$/gm, '$1')
    const gateAt = code.indexOf('sidebarActive()')
    const fetchAt = code.indexOf('refreshTrajectories(')
    expect(gateAt, 'scanSidebar 里找不到 sidebarActive 判据（正控：靶还在）').toBeGreaterThan(-1)
    expect(fetchAt, 'scanSidebar 里找不到取数调用（正控：靶还在）').toBeGreaterThan(-1)
    // 🔴 真机死锁的形态：`if (!sidebarActive()) return` 在最前 ⇒ rt.root 恒 null ⇒ 永远不取数
    expect(
      fetchAt,
      '取数必须排在 sidebarActive 判据之前：rt.root 只有刷新成功才有值，先判它 = 首轮永远不取数',
    ).toBeLessThan(gateAt)
  })

  it('🔴 `isOurMutation` 有两道判据：写入窗口 ＋ 目标必须是我们填的那棵子树', () => {
    const body = /function isOurMutation[\s\S]*?\n\}/.exec(src)?.[0]
    expect(body, '找不到 isOurMutation —— 判据要跟着实现一起更新').toBeDefined()
    // ⚠️ 这条判据原先只断言「含 `rt.writing <= 0` / `CLS.stack`」—— **变异检验当场证伪**：
    //    把函数体改成 `if (writing<=0) return false; ... return false`（子树判据整段变成死代码）
    //    时它**照样绿**，因为那两个字面量还在。⇒ 改成钉**控制流顺序**：
    //    子树判据必须真的**在**返回路径上，而 `return false` 只能有一次（最前那道负控）。
    //    这是「绿，是因为它只读了字面量」的同族（判据 ⑮）。
    const returns = (body as string).match(/return\s+\w+|return\s*$/g) ?? []
    // 4 个返回点 = ①写入窗口负控 ②非 Element 负控 ③body 正控 ④子树正控（末尾那条 hasAttribute 表达式另算）
    expect(returns.length, '`isOurMutation` 的返回点数量突变 —— 多半是某段判据变成了死代码').toBe(4)
    expect(body as string, '末尾的行属性判据必须真的 return（⛔ 不能变成死代码）')
      .toMatch(/return \(t as Element\)\.hasAttribute\?\.\(MARK\)/)
    expect(body as string).toMatch(/if \(rt\.writing <= 0\) return false/)
    // 正向判据必须出现在负控之后、且真的 return true
    const clsAt = (body as string).indexOf('CLS.stack')
    const firstFalse = (body as string).indexOf('return false')
    expect(clsAt, 'CLS.stack 判据不见了').toBeGreaterThan(-1)
    expect(clsAt, '子树判据落在负控之前 ⇒ 顺序错了').toBeGreaterThan(firstFalse)
    expect(body as string, '子树命中必须 return true').toMatch(/\)\s*return true/)
    // 行自身被我们改属性那一档也要在返回路径上
    expect(body as string).toMatch(/hasAttribute\?\.\(MARK\)/)
  })

  it('🔴 `withWrite` 用微任务复位计数（MutationObserver 回调同为微任务 ⇒ 一定读到 >0）', () => {
    const body = /function withWrite<T>\(fn: \(\) => T\): T \{[\s\S]*?\n\}/.exec(src)?.[0]
    expect(body, '找不到 withWrite —— 判据要跟着实现一起更新').toBeDefined()
    expect(body as string).toContain('rt.writing++')
    expect(body as string, '必须 queueMicrotask 复位：同步复位会让 observer 读不到 >0').toContain('queueMicrotask')
    expect(body as string).toContain('rt.writing--')
  })

  it('🔴 decorate 有内容指纹：内容没变时直接 return，⛔ 不 replaceChildren', () => {
    const body = /function decorate\([\s\S]*?\n\}/.exec(src)?.[0]
    expect(body, '找不到 decorate —— 判据要跟着实现一起更新').toBeDefined()
    const b = body as string
    // 指纹比对必须在 replaceChildren **之前**
    const sigAt = b.indexOf('SIG')
    const replaceAt = b.indexOf('replaceChildren')
    expect(sigAt, 'decorate 里找不到指纹属性 —— 自触发环的止血点丢了').toBeGreaterThan(-1)
    expect(replaceAt, 'decorate 里找不到 replaceChildren（正控：靶还在）').toBeGreaterThan(-1)
    expect(sigAt, '指纹比对必须在写 DOM 之前').toBeLessThan(replaceAt)
    expect(b, '内容没变 ⇒ 必须早退').toMatch(/return true/)
  })

  it('🔴 scanSidebar ⛔ 不再每轮每行直接量行高（走 scheduleVerify）', () => {
    const body = /export function scanSidebar\(\): void \{[\s\S]*?\n\}/.exec(src)?.[0]
    expect(body, '找不到 scanSidebar —— 判据要跟着实现一起更新').toBeDefined()
    expect(body as string, '⛔ 直接量 = 每行一次强制 layout（真机 6.64% 主线程）')
      .not.toContain('verifyAndMaybeDegrade(')
    expect(body as string).toContain('scheduleVerify(')
  })

  it('🔴 scheduleVerify 用 WeakSet 去重 ＋ 攒到一帧（n 次强制 layout 收成 1 次）', () => {
    const body = /function scheduleVerify\([\s\S]*?\n\}/.exec(src)?.[0]
    expect(body, '找不到 scheduleVerify —— 判据要跟着实现一起更新').toBeDefined()
    expect(body as string).toContain('rt.verified.has(row)')
    expect(body as string).toMatch(/requestAnimationFrame|setTimeout/)
  })
})

/**
 * 🔴🔴 **D13 —— 观察域⛔ 不许是 `document.body`**（2026-12-13 owner 原话「实现方式 很奇怪啊」）。
 *
 * 一个**行级**关切只该被「侧栏那棵树」的变化叫醒。挂在 `body` 上就是按**全应用**的
 * mutation 次数计费 —— 单条成本再小，观察域宽度也是独立的一维。
 *
 * ⚠️ 为什么是形态断言：本仓 client 侧无 DOM 环境，拿不到真实的 MutationObserver 回调。
 * 真机那格由「静置窗口 mutation 条数」独立复量（见 LOG）。
 */
describe('D13 —— observer 观察域收窄（2026-12-13 owner 点名）', () => {
  const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'client', 'trajectory-sidebar.ts'), 'utf-8')

  it('🔴 ⛔ 不许再 observe(document.body)', () => {
    expect(src, '观察域退回 body ⇒ 全应用 mutation 都会叫醒我们').not.toMatch(
      /observer\.observe\(\s*document\.body/,
    )
  })

  it('🔴 必须有「按结构定位容器」的那一步（⛔ 不靠带哈希的类名）', () => {
    const body = /function sidebarObservationRoot\(\): Element \| null \{[\s\S]*?\n\}/.exec(src)?.[0]
    expect(body, '找不到 sidebarObservationRoot —— 判据要跟着实现一起更新').toBeDefined()
    expect(body as string, '容器判据必须基于「是否包住全部行」，⛔ 不是类名').toContain('contains(')
    expect(body as string).toContain('data-row-key^="session:"')
  })

  it('🔴 首屏容器还没出现时必须有 boot 等待器（否则 observer 永不装上）', () => {
    expect(src, '缺 boot 等待器 ⇒ 首屏无容器时 observer 装不上，之后再也不会有 DOM 驱动')
      .toContain('bootObserver')
  })

  it('🔴 scanSidebar 一轮只做一次全场查询（⛔ 两次）', () => {
    const body = /export function scanSidebar\(\): void \{[\s\S]*?\n\}/.exec(src)?.[0]
    expect(body, '找不到 scanSidebar —— 判据要跟着实现一起更新').toBeDefined()
    const scans = (body as string).match(/document\.querySelectorAll<HTMLElement>\('\[data-row-key/g) ?? []
    expect(scans.length, '这条路每轮都会跑，重复的全场查询是白付').toBeLessThanOrEqual(1)
  })
})

/**
 * 🔴🔴 **D14 —— 归属判定的取数层**（2026-12-13 16:1x 真机，「部分有部分没」的真因）。
 *
 * 归属是**磁盘事实**（轨迹 carrier 可以不跑），⛔ 不是运行时状态。
 * 旧实现只查 `sessions.get(id)`（进程内对象）⇒ 不在内存的载体全被静默跳过。
 * 实测：25 个 home-serenity 载体一次打端点，**只回答 4 个**（＝ live 集合）。
 *
 * ⚠️ 为什么只能用形态断言：这段是 HTTP handler 内的闭包，取数是宿主服务，
 * 本仓没有装配级 fixture。真机那格由「端点回答数 vs diag live 数」独立复量（见 LOG）。
 */
describe('D14 —— 归属判定不许只认进程内 live 会话', () => {
  const httpSrc = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'surface', 'http.ts'), 'utf-8')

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
