import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

vi.mock('@deepseek-ai/dsh-tools', () => ({
  defineTool: (opts: unknown) => opts,
}))

vi.mock('@deepseek-ai/dsh-llm', () => ({
  createUserMessage: (o: unknown) => o,
}))

vi.mock('schemastery', () => {
  const chain = (val: unknown) => Object.assign(() => val, { default: () => val })
  return {
    default: {
      object: (spec: unknown) => ({ ...(spec as object), volatile: () => spec }),
      array: () => chain([]),
      dict: () => chain({}),
      string: () => chain(''),
      boolean: () => chain(true),
      number: () => chain(0),
    },
  }
})

// 公开版：schemastery 由 @deepseek-ai/schemastery 提供（index.ts 直接导入；v1.21 Config 含 .min/.max 链）
vi.mock('@deepseek-ai/schemastery', () => {
  // 链式 mock：任何属性访问/函数调用返回链自身（.min().max().default() 无限链）
  const chain: unknown = new Proxy(function () {}, {
    get: (_t, prop) => {
      if (prop === Symbol.toPrimitive) return () => ''
      if (prop === 'valueOf') return () => 0
      if (prop === 'toString') return () => ''
      return chain
    },
    apply: () => chain,
  })
  return {
    default: {
      object: (spec: unknown) => ({ ...(spec as object), volatile: () => spec }),
      array: () => chain,
      dict: () => chain,
      string: () => chain,
      boolean: () => chain,
      number: () => chain,
    },
  }
})

// v1.21 settings-section：index.ts 经 registerSettingsSection 引入 dsh-settings
vi.mock('@deepseek-ai/dsh-settings', () => ({
  installSettingsSection: () => {},
  settingsNamespace: (v: string) => v,
}))

// v1.23.5 trajectory/rebuild.ts 运行时引入 dsh-session（shadow-price 定价）
vi.mock('@deepseek-ai/dsh-session', () => ({
  deriveEventMessage: (event: unknown) => (event as { data?: { message?: unknown } })?.data?.message ?? null,
}))

import { name, inject, apply, type Config } from '../src/index.ts'
import { REGISTERED_TOOLS } from '../src/kernel/invariant.js'

/**
 * 宿主替身。
 * 🔴 `disposers` 必须逐次收好：宿主 `tools.register` **返回注销器**，而"关开关 ⇒ 注销"这条
 *    需求的**唯一可观察效果**就是这个返回的函数被调用（`register` 的调用次数只会增加）。
 */
function mockCtx() {
  const disposers: Array<ReturnType<typeof vi.fn>> = []
  const register = vi.fn(() => {
    const d = vi.fn()
    disposers.push(d)
    return d
  })
  const guard = vi.fn()
  const on = vi.fn()
  // v1.30.8（review F-08）：宿主 Context 有 ctx.effect（rc.1 全量使用，如 core/tools/src/index.ts:943）
  // ——替身必须保真，否则 lifecycle 装配在测试里被误判为"缺失"（E-01 同族：替身不镜像宿主）。
  const effect = vi.fn(() => () => {})
  const ctx = { tools: { register, guard }, on, effect } as any
  return { ctx, register, guard, on, effect, disposers }
}

/** 该替身上被注册过的工具名（按注册顺序） */
function registeredNames(register: ReturnType<typeof mockCtx>['register']): string[] {
  return register.mock.calls.map((c) => (c[0] as { name: string }).name)
}

const FULL_CONFIG: Config = {
  tools: true,
  guards: true,
  serenityConfigPaths: [],
}

/**
 * 测试卫生（C4 块 A 顺带修复）：`apply` 会装配微信主动发送面，其 sync 读 **plugin 全局配置**
 * （`SERENITY_HOOKS_CONFIG` → 缺省 `~/.dsh/serenity-hooks.json`）。此前本文件没有隔离 ⇒
 * 每个用例都去**真绑生产端口 3082**：本机真插件在跑时是被占用（触发一次"启动失败"日志），
 * 不在跑时**测试会抢走生产端口**。现注入临时配置（面关闭）→ 不绑端口、无日志噪音。
 */
const prevCfgEnv = process.env.SERENITY_HOOKS_CONFIG
let cfgDir: string

beforeEach(() => {
  cfgDir = mkdtempSync(join(tmpdir(), 'hooks-register-'))
  const cfgPath = join(cfgDir, 'serenity-hooks.json')
  // 面关（enabled:false）+ 端口 0：两份判据任一都足以关闭本面
  writeFileSync(cfgPath, JSON.stringify({ weixinApi: { enabled: false, port: 0 } }))
  process.env.SERENITY_HOOKS_CONFIG = cfgPath
})

afterEach(() => {
  if (prevCfgEnv === undefined) delete process.env.SERENITY_HOOKS_CONFIG
  else process.env.SERENITY_HOOKS_CONFIG = prevCfgEnv
  rmSync(cfgDir, { recursive: true, force: true })
})

describe('dsh-serenity-hooks: 插件契约（native cordis 规范）', () => {
  it('导出 name/inject/apply，无 default export', () => {
    expect(typeof name).toBe('string')
    expect(name).toBe('dsh-serenity-hooks')
    expect(inject).toContain('tools')
    expect(typeof apply).toBe('function')
  })

  it('apply 注册全部「具备的工具面」＝ REGISTERED_TOOLS（⛔ 不手写数字）', () => {
    const { ctx, register } = mockCtx()
    apply(ctx, FULL_CONFIG)
    // 🔴 **数字从 `REGISTERED_TOOLS` 推**（2026-11-06 修）：此前写死 11，
    //    加 `reconstruct` 后它红得对，但红的原因是"夹具过期"而不是"实现错了"——
    //    手写数字会随每次工具面变更变成噪音，而噪音会训练人"这条红了大概是夹具问题"。
    //    ⚠️ 判据强度不变：仍然是"注册数**恰好**等于该注册的那个集合"，多一个少一个都红。
    const expected = REGISTERED_TOOLS
    expect(register).toHaveBeenCalledTimes(expected.length)
    const names = register.mock.calls.map((c) => (c[0] as { name: string }).name)
    // 逐名对账（比数字更强：数字对而名字换了照样红）
    expect([...names].sort()).toEqual([...expected].sort())
    // v1.158.0（owner 19:28 令）：ACC 的能力全是 serenity_bash 的原生命令 ⇒ 那 10 个旧工具**不再注册**
    expect(names).toContain('serenity_bash')
    expect(names).not.toContain('cheap-worker')
    // 2026-12-21：im-bridge 也并入 serenity_bash 原生命令 ⇒ 不再独立注册
    expect(names).not.toContain('im-bridge')
    // 🔴 2026-12-17 owner 裁「browser_slot 搬进去」：它成了 serenity_bash 的 `browser` 原生命令，工具名不再注册
    expect(names).not.toContain('browser_slot')
    // 🔒 v1.106.0 回归钉：acc-diag 已并入 dashboard diag ⇒ **不得**再有独立工具
    expect(names).not.toContain('acc-diag')
    for (const retired of [
      'container_fs',
      'cognitive_trajectory',
      'dashboard',
      'container_git',
      'msm',
      'praxis',
      'ontology',
      'serenity-skill-creator',
      'localstore',
      'container_admin',
    ]) {
      expect(names, `${retired} 是旧工具，v1.158.0 起不应再注册`).not.toContain(retired)
    }
    // 🔴 v1.137.12（2026-11-20）：`reconstruct` **工具面已删除**（owner 令「工具面删掉即可」）。
    //    判据已由 `REGISTERED_TOOLS` 派生（上面那条逐名对账已经覆盖"它不在里面"），
    //    这里额外钉一条**反向**断言：防将来有人"顺手把工具加回来"却忘了改清单/文档。
    expect(names).not.toContain('reconstruct')
  })

  it('apply 订阅拦截缝：tools/pre-execute + guard', () => {
    const { ctx, on, guard } = mockCtx()
    apply(ctx, FULL_CONFIG)
    const events = on.mock.calls.map((c) => c[0] as string)
    expect(events).toContain('tools/pre-execute')
    expect(guard).toHaveBeenCalledTimes(1)
  })

  it('v1.30.8 F-08：apply 装配生命周期（agent/session disposed 订阅 + 各资源 ctx.effect 拆卸）', () => {
    const { ctx, on, effect } = mockCtx()
    apply(ctx, FULL_CONFIG)
    const events = on.mock.calls.map((c) => c[0] as string)
    expect(events).toContain('agent/disposed')
    expect(events).toContain('session/disposed')
    // 自起资源各自登记拆卸：lifecycle 聚合资源（**含四个自起 HTTP 面**）/
    // opencode 路由自动配置的重试定时器（v1.31.7——命名空间竞态退避）/
    // cognitive trajectory 唤醒调度器（D58，v1.32.0——中心 tick + 冷唤醒投递）。
    // ⚠️ v1.35（C2 块 C3）：**轨迹约束 root 退避重试定时器已退场**（原 v1.30.13/D1 的第 7 项），故 7 → 6。
    // ⚠️ C4 块 A（2026-09-15）：**gateway 第二监听器**与**weixin send api** 两处自带 disposer 已删
    //    ——listener 生命周期归 `face-host`，拆卸路径归一到 lifecycle 的聚合入口（`stopAllFaces`）。
    //    故 6 → 4，且这两个标签从此**不应再现**（回归钉：删了就别让它悄悄回来）。
    // ⚠️ 2026-09-15（ACC 侧 autopilot 退场）：**autopilot 时钟 disposer 已删**，故 4 → 3；
    //    该标签从此**不应再现**（回归钉：整段删除的机制不得借拆卸登记悄悄复活）。
    // ⚠️ 2026-09-19（§26 §0x-9 DeepSeek 多模态临时补丁）：新增
    //    `deepseek vision patch retry timer`（与 opencode 路由自动配置同款"命名空间竞态退避"）
    //    ⇒ 3 → 4。**这是有意的登记**（F-08 纪律：自起资源必须各带拆卸），不是悄悄复活旧机制。
    // ⚠️ 2026-09-19（CRO，§7.8 `docs/04-lifecycle.md`）：新增 `cro turn tracking`
    //    ——「是否正在跑轮次」是**进程级内存表**，载体销毁必须清项（该模块的头号风险
    //    就是本容器栽过 5 次的"只增不清"）⇒ **必须在拆卸时清表**，故计入本清单。
    //    ⇒ 4 → 5。
    // ⚠️ 2026-09-23（无人值守代理回复，S142 D77）：原新增 `unattended proxy` ⇒ 5 → 6。
    // 🔴 2026-10-18（v1.63.3，owner 裁「砍掉无人值守功能，整个砍掉」）：该缝整条退役
    //    ⇒ 拆卸清单少一项 ⇒ **6 → 5**。它的"进程级内存表"（代理段 + 用户轮次 + 出站账本）
    //    随模块一起消失 ⇒ 不再是拆卸对象。
    // ⚠️ 2026-11-01（v1.107.0，轨迹消息订阅）：新增 `trajectory subscriptions`
    //    ——它持有一张进程级内存表（会话 → 上一次观察到的 agent 状态，用于判 running→idle）
    //    ＋ 投递计数表 ⇒ **必须在拆卸时清**，否则同属"只增不清"病族。⇒ **5 → 6**。
    // ⚠️ 2026-12-23（Sidecar，docs/04-lifecycle.md）：新增 `Sidecar 常驻进程`
    //    —— 进程级 Map（dirName → 子进程），dispose 必须 kill 全部子进程并清表。⇒ **6 → 7**。
    // ⚠️ 2026-12-27（Relay，docs/03-tools-and-commands.md）：新增 `Relay 通道（监听 + 流式面）`
    //    —— 自起 listener 与进程级 WS 会话表，dispose 必须关在途流并停监听。⇒ **7 → 8**。
    const labels = effect.mock.calls.map((c) => String(c[1]))
    expect(labels).toHaveLength(8)
    expect(labels.join('|')).not.toContain('autopilot')
    expect(labels.join('|')).toContain('认知轨迹唤醒调度器')
    expect(labels.join('|')).toContain('self-started resources')
    expect(labels.join('|')).toContain('opencode provider auto-config retry timer')
    expect(labels.join('|')).toContain('deepseek vision patch retry timer')
    expect(labels.join('|')).toContain('cro turn tracking')
    expect(labels.join('|')).toContain('trajectory subscriptions')
    expect(labels.join('|')).toContain('Sidecar 常驻进程')
    expect(labels.join('|')).toContain('Relay 通道')
    // 退役回归钉：无人值守代理缝不得再被装配（删了就不要再悄悄回来）
    expect(labels.join('|')).not.toContain('unattended proxy')
    // 退避重试定时器不得再出现（回归钉：删了就不要再悄悄回来）
    expect(labels.join('|')).not.toContain('轨迹约束 root retry timer')
    // C4 块 A 回归钉：两处自带 listener disposer 已被单点取代
    expect(labels.join('|')).not.toContain('gateway 第二监听器')
    expect(labels.join('|')).not.toContain('weixin send api')
  })

  it('v1.30.8 F-08：ctx.effect 缺失 → 响亮降级不抛错（apply 不可成为启动单点）', () => {
    const { ctx, register } = mockCtx()
    delete (ctx as { effect?: unknown }).effect
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(() => apply(ctx, FULL_CONFIG)).not.toThrow()
    expect(warn.mock.calls.some((c) => String(c[0]).includes('ctx.effect 不可用'))).toBe(true)
    warn.mockRestore()
    expect(register).toHaveBeenCalledTimes(REGISTERED_TOOLS.length) // 其余装配不受影响
  })

  it('config 开关控制注册项', () => {
    const { ctx, register, on, guard } = mockCtx()
    apply(ctx, { ...FULL_CONFIG, tools: false, guards: false })
    expect(register).not.toHaveBeenCalled()
    expect(guard).not.toHaveBeenCalled()
    // bootstrap seam 无条件注册（直接默认开启，用户明确"不能关"）——全关时 on 仅含 bootstrap 事件
    const events = on.mock.calls.map((c) => c[0] as string)
    expect(events).not.toContain('tools/pre-execute')
    expect(events).toContain('session/event')
  })
})
