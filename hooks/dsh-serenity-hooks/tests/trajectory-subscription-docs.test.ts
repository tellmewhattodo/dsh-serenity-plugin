/**
 * trajectory-subscription-docs.test.ts — 轨迹消息订阅的使用指南必须「可发现、可找到、与代码同形」
 *
 * 背景：机制 2026-11-01 起就在（v1.107.0），但 2026-12-27 之前没有任何说明面 ——
 * 一个 agent 查遍 help / trajectory 子命令 / 手册目录，只能得出「没有订阅机制」。
 * 本组用例钉三件：
 * ① 手册章已登记且目录可见（发现面）；
 * ② 配置章与诊断面都指向该章（从读者真正打开的入口发出指针，D178）；
 * ③ 指南里引用的通知正文与代码一致（防指南漂成第二真相源）。
 */
import { describe, it, expect } from 'vitest'
import { MANUALS, findManual, renderManual, renderManualsIndex } from '../src/tools/manuals.js'
import { TRAJECTORY_SUBSCRIPTION_GUIDE } from '../src/tools/trajectory-subscription-docs.js'
import { CCC_CONFIG_REFERENCE, ACC_CATALOG } from '../src/tools/msm/service.js'
import { buildSubscriptionText } from '../src/trajectory/subscriptions.js'

describe('轨迹消息订阅：指南可发现', () => {
  it('手册章 trajectory-subscription 已登记，目录列出它，正文含关键判据', () => {
    expect(MANUALS.some((m) => m.id === 'trajectory-subscription')).toBe(true)
    const m = findManual('trajectory-subscription')
    expect(m).not.toBeNull()
    expect(m!.carrier.kind).toBe('local')
    const index = renderManualsIndex()
    expect(index).toContain('trajectory-subscription')
    expect(index).toContain(m!.when)
    // 目录不触发正文
    expect(index.includes(TRAJECTORY_SUBSCRIPTION_GUIDE.slice(0, 40))).toBe(false)

    const text = renderManual(m!)
    // 没有专用命令这一事实必须显式写出（读者查 help 找不到时才不会误判"机制不存在"）
    expect(text).toContain('没有专用命令')
    expect(text).toContain('.opencode/serenity.json')
    expect(text).toContain('trajectorySubscriptions')
    expect(text).toContain('watcher')
    expect(text).toContain('members')
    // 方向与判据
    expect(text).toContain('watcher')
    expect(text).toContain('running')
    expect(text).toContain('idle')
    // 不是控制、不带内容
    expect(text).toContain('通知，不是控制')
    expect(text).toContain('不带它做了什么')
    // 边界与读数
    expect(text).toContain('同一 CCC')
    expect(text).toContain('dashboard diag')
  })

  it('config 章 §13 覆盖 trajectorySubscriptions 并指向指南章（唯一正文入口）', () => {
    expect(CCC_CONFIG_REFERENCE).toContain('trajectorySubscriptions')
    expect(CCC_CONFIG_REFERENCE).toContain('admin config docs trajectory-subscription')
    expect(CCC_CONFIG_REFERENCE).toContain('── 13.')
  })

  it('能力目录 ⑤ 与 ⑥ 都能找到订阅机制（不是只有深潜 config 才发现）', () => {
    expect(ACC_CATALOG).toContain('轨迹消息订阅')
    expect(ACC_CATALOG).toContain('admin config docs trajectory-subscription')
    expect(ACC_CATALOG).toContain('trajectorySubscriptions')
  })
})

describe('轨迹消息订阅：指南与代码同形（防漂移）', () => {
  it('指南引用的通知正文核心句与 buildSubscriptionText 输出一致', () => {
    const text = buildSubscriptionText(
      '2026-11-19--netops--网络专员',
      { watcher: 'W', members: ['2026-11-19--netops--网络专员'] },
      0,
      () => '2026-12-27 12:00',
    )
    expect(text).toContain('〔轨迹订阅〕')
    expect(text).toContain('刚完成一轮工作')
    expect(text).toContain('这只是通知，不是给你的指令')
    // 指南里逐字引用的两个锚句必须仍在实现输出里
    expect(TRAJECTORY_SUBSCRIPTION_GUIDE).toContain('〔轨迹订阅〕')
    expect(TRAJECTORY_SUBSCRIPTION_GUIDE).toContain('这只是通知，不是给你的指令')
  })
})
