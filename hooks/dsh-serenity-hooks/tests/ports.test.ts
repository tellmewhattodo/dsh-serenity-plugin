import { describe, it, expect } from 'vitest'
import {
  FACE_PORTS,
  MAIN_WEB_PORT,
  GATEWAY_PORT,
  WEIXIN_SEND_PORT,
  RELAY_PORT,
  RETIRED_SK_DEBUG_PORT,
  type FaceId,
} from '../src/kernel/ports.js'

/**
 * ports.test.ts — 集中端口表（C4 块 B，S142 2026-09-15）
 *
 * 起因（现状取证 §③ 3.2-8）：端口此前散在 4 处默认值，而 output-guard 另抄了一份
 * **机制端口词表**——那份词表**漏了 3082**（微信发送面，**默认开**）⇒ 守卫拦不住
 * agent 在用户可见输出里提及 3082。本文件钉住"表是唯一真相源 + 各面齐全"。
 *
 * 🔴 **面数变更（2026-10-15）**：**旧面 E（3100 自造 ACP/问答）已整体退役**（owner 裁「砍掉外部问答」）
 * ⇒ 五面 → **四面**。本文件由「五面」改为「四面」，并**保留** 3082 那条缺陷回归钉。
 * ⚠️ 注意：退役后词表**又变回 4 项**，但**那不是旧缺陷形态**（旧缺陷 = 4 项里**缺 3082 却含 3100**）
 * —— 故下面的回归钉改为**逐项判据**而非"项数不等于 4"，否则会红一个语义完全正确的状态。
 *
 * 🔴🔴 **面数变更（2026-10-19）**：**新面 E（3200 官方 ACP）整面删除**（owner 裁「完整删除整个
 * ACP 的实现」）⇒ 五面 → **四面**（3100 那套自造面已于 10-15 退场，3200 这套两版之后也退场）。
 * 理由实测：`dsh-acp` 无 `session/load`，且 `session/resume` 不回放历史 ⇒ 客户端每次连上只能
 * 新建会话、看不到既有对话 ⇒ 对长期轨迹系统不可接受。
 * ⚠️ **三条同时成立且都必须钉**：① 表中**不含 3200**（新面真的删了）② 表中**不含 3100**
 * （旧面没被"改个号复活"）③ 词表**仍含 3082**（那条真缺陷的回归钉不能随面数变化而失效）。
 *
 * 🔴🔴 **面数变更（2026-10-19 同日后半）：轨迹约束调试面（3099，面 D）整条退役**
 * （owner 令「面板里 轨迹约束的内容不要了，下掉吧，功能也检查下，应该下掉了」）⇒ 四面 → **三面**。
 * ⇒ 插件**自起 listener 只剩 2 个**（B 网关 / C 微信发送；A 由宿主监听）。
 * ⚠️ **本条与 3082 那条回归钉的关系**：3082 是**在役**面，判据不变；
 *    3099 退役后必须**从词表消失**（否则守卫仍会打回"提及 3099"——那是无对象的拦截）。
 *    🔴 注意区分：退役的是**端口面**，不是 `trajectory-constraint.json` 轨迹约束面机制（那个仍在用）。
 */

/** §① 表 A：各对外面的端口（取证文件 acc-c4c5-current-state.md；三个面均已退役） */
const EXPECTED: Record<FaceId, number> = {
  main: 3080,
  gateway: 3081,
  weixinSend: 3082,
  relay: 3083,
}

describe('ports: 集中端口表（三面语义）', () => {
  it('三个面齐全，端口号与取证表一致', () => {
    expect(Object.keys(FACE_PORTS).sort()).toEqual(Object.keys(EXPECTED).sort())
    for (const [id, port] of Object.entries(EXPECTED) as Array<[FaceId, number]>) {
      expect(FACE_PORTS[id].port, `${id} 端口`).toBe(port)
      expect(FACE_PORTS[id].meaning.length, `${id} 语义非空`).toBeGreaterThan(0)
    }
  })

  it('监听地址按现状钉住（不变量：C loopback、B 外部可达、A 由宿主决定）', () => {
    expect(FACE_PORTS.main.host).toBeNull() // 面 A 插件**不监听**（只挂路由）
    expect(FACE_PORTS.gateway.host).toBe('0.0.0.0') // 面 B 需外部可达
    expect(FACE_PORTS.weixinSend.host).toBe('127.0.0.1')
    expect(FACE_PORTS.relay.host).toBe('127.0.0.1')
  })

  it('默认开关状态按现状钉住（不变量：A/C 默认开；B 默认关）', () => {
    expect(FACE_PORTS.main.defaultEnabled).toBe(true) // 随 DSH 常开
    expect(FACE_PORTS.gateway.defaultEnabled).toBe(false)
    expect(FACE_PORTS.weixinSend.defaultEnabled).toBe(true)
    expect(FACE_PORTS.relay.defaultEnabled).toBe(false)
  })

  it('派生常量与表一致（默认值不再散写：config / settings / index 都取这里）', () => {
    expect(MAIN_WEB_PORT).toBe(FACE_PORTS.main.port)
    expect(GATEWAY_PORT).toBe(FACE_PORTS.gateway.port)
    expect(WEIXIN_SEND_PORT).toBe(FACE_PORTS.weixinSend.port)
    expect(RELAY_PORT).toBe(FACE_PORTS.relay.port)
  })

  it('🔴 三个已退役的面都不得回来：3100（旧自造面）／3200（官方 ACP）／3099（轨迹约束调试）', () => {
    const ports = (Object.values(FACE_PORTS) as Array<{ port: number }>).map((s) => s.port)
    expect(ports, '3100 仍留在端口表里').not.toContain(3100)
    expect(ports, '3200 仍留在端口表里 —— ACP 整面删除只做了一半').not.toContain(3200)
    expect(ports, '3099 仍留在端口表里 —— 轨迹约束调试面退役只做了一半').not.toContain(3099)
    // FaceId 联合类型也要同步：留一个 `轨迹约束Debug` 成员会让下一个人以为面还在（类型层看不见的谎）
    expect(Object.keys(FACE_PORTS)).not.toContain('轨迹约束Debug')
  })
})

// 🔴 v1.139.11（owner 2026-11-30 令下掉输出守卫）：`MECHANISM_PORTS` **已随 guard/ 整目录删除**。
//    它原本是"机制端口词表"，唯一消费者是 `guard/filter.ts`（判 agent 是否在用户可见输出里提及内部端口）。
//    ⇒ 本块原三条判据（等值派生 / 含 3082 / 旧四元组不得回来）测的都是那个**已不存在的常量**。
//    ⛔ 不保留"空壳断言"（`expect(undefined).toBe(undefined)` 那种）—— 那是 `#16` 恒真断言。
//    ✅ 换成**反向钉**：钉住它不会被悄悄复活，同时钉住它原防的那个缺陷**仍有别的守**。
describe('ports: MECHANISM_PORTS 退役钉（v1.139.11）', () => {
  it('🔴 反向钉：`MECHANISM_PORTS` 不再从 ports.ts 导出（复活即红）', async () => {
    const mod = (await import('../src/kernel/ports.js')) as Record<string, unknown>
    expect(Object.keys(mod), 'MECHANISM_PORTS 被复活了 —— 它的消费者（输出守卫）已下线').not.toContain(
      'MECHANISM_PORTS',
    )
  })

  it('🔴 原缺陷（3082 漏在词表外）的守卫仍在：端口表本身必须含 3082', () => {
    // 词表没了，但"端口清单必须完整"这条判据**没理由跟着消失** —— 它防的是端口表漏项，
    // 与输出守卫无关。⇒ 在端口表上保留同一个判别点。
    const ports = (Object.values(FACE_PORTS) as Array<{ port: number }>).map((s) => String(s.port))
    expect(ports, '3082（微信发送面，默认开）不在端口表里').toContain('3082')
  })
})
