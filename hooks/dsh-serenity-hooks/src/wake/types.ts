/**
 * wake/types.ts — 唤醒域共享的最小类型面（agent / carrier / cro / sidecar / scheduler 共用，不依赖任何业务模块）。
 */

export type { HostSessionController } from '../host/session-controller.js'

/** 投递结果（写回条目的 lastResult；人读） */
export interface WakeDeliveryResult {
  ok: boolean
  detail: string
  /**
   * 🔴 **环境未就绪**（不是投递失败）——只有一种情形：目标需要**冷载入**，而宿主此刻**还没把
   * 懒服务 `sessionController` 供上来**（典型 = `dsh web` 刚重启：时钟武装时**立刻跑一次 tick**，
   * 那一拍早于懒服务就绪、也早于会话恢复）。
   *
   * 为什么要把它和"真失败"分开（2026-09-17 实测，S142 §0t）：
   * 旧实现把这一情形当成投递失败写进条目 ⇒ ① `attempts` 无端 +1 ② `lastResult` 留下一条
   * **误导性错误**（原文猜"headless profile？"，而真因是**重启窗口**，属**假陈述**）
   * ③ 注册表/面板里出现"失败的投递"，**每次 restart 都必然复现**——一个**假告警发生器**
   * （所有者 2026-09-17 就是被它引来的）。而消息**从未丢失**：下一个 tick 就投成功了。
   * ⇒ 判据：**"宿主服务还没起来"不是投递结果**，不得计入条目。
   */
  notReady?: boolean
}

export type { WakeTarget } from '../trajectory/wake-target.js'

/**
 * 调度器进程态里 tick 需要的最小快照（由 `scheduler.ts` 的 `wakeSchedulerState()` 提供，注入给下游阶段）。
 * 阶段自身不 import 调度器 ⇒ 无循环依赖。
 */
export interface WakeSchedulerTickInfo {
  armed: boolean
  enabled: boolean
  ticks: number
  lastSkipReason: string | null
}
