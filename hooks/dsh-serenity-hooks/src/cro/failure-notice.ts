/**
 * cro/failure-notice.ts — CRO 失败注入的**节流闸**（owner 2026-12-08）。
 *
 * ## 为什么必须有节流
 *
 * 判据一旦写坏，它**每个 tick（60s）都会失败一次**。若每次失败都往轨迹里注入一条说明，
 * 一小时内就是 60 条同样的话 —— 那会把轨迹刷爆，而且**它本来只需要看一次**。
 *
 * ## 判据
 *
 * **同一轨迹每 6 小时至多注入一次**。选择 6h 而不是"只注一次"的理由：
 * 只注一次的话，如果那条消息因载体不在（`noBinding` / `notReady`）没投递出去，
 * 就再也没机会了 —— 那正是"失败不可见"要防的形态。6h 给重试留了余地，又不至于骚扰。
 *
 * ## 三条纪律
 *
 * ① **读失败 ⇒ 当没节流过**（fail-open）：宁可多提示一次，也不要把"坏了"永远咽下去；
 * ② **写失败不影响投递**：节流状态是优化，不是前置条件；
 * ③ **文件坏掉不抛**：与 CRO 全线同一铁律（旁路容忍）。
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { sessionsRoot } from '../trajectory/core.js'

/** 节流窗口：同一轨迹 6 小时内至多一次失败注入 */
export const CRO_FAILURE_NOTICE_INTERVAL_MS = 6 * 60 * 60 * 1000

/** 节流状态文件名（落在该轨迹目录，与其他 CRO 状态并列） */
export const CRO_FAILURE_NOTICE_FILENAME = 'cro-failure-notice.json'

interface NoticeState {
  /** 各 kind 各自记账：`failure` / `legacy` 互不影响节流 */
  kinds?: Record<string, { lastNotifiedMs?: number; count?: number }>
}

/** 通知类别：失败注入与旧形态重写提示各自独立节流 */
export type NoticeKind = 'failure' | 'legacy'

/**
 * 由 CRO 结果码判出**节流桶**（不是文案标签 —— 两者曾是同一个变量，正是缺陷根源）。
 *
 * 🔴 为什么要单独一个函数：原来调用点直接把文案写成 `kind` 并同时拿它当桶键，
 * 结果两处都恒传 `'failure'`，`legacy` 桶**永远不会被写**（真机实测 12 份状态文件零命中）。
 * ⇒ 判据：**可测的判定集中在这里**，调用点只搬运它的返回值，别再就地拼。
 */
export function noticeKindFor(code: string | undefined): NoticeKind {
  return code === 'cro-legacy-gated' ? 'legacy' : 'failure'
}

/** 该轨迹的节流状态文件路径（路径非法 ⇒ 空串） */
function stateFile(root: string, dirName: string): string {
  try {
    return join(sessionsRoot(root), dirName, CRO_FAILURE_NOTICE_FILENAME)
  } catch {
    return ''
  }
}

function readNoticeState(root: string, dirName: string): NoticeState {
  const p = stateFile(root, dirName)
  if (p === '') return {}
  try {
    if (!existsSync(p)) return {}
    const raw = JSON.parse(readFileSync(p, 'utf-8')) as unknown
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return {}
    return raw as NoticeState
  } catch {
    // 读不出来 ⇒ 当作"没节流过"（fail-open：宁可多提示，不把坏消息咽掉）
    return {}
  }
}

/**
 * 这次通知**该不该**发。
 * @param nowMs 当前时刻（调用方传入，⛔ 不在本函数里取挂钟 —— 单测要能复现）
 */
export function shouldNotify(
  root: string,
  dirName: string,
  nowMs: number,
  kind: NoticeKind,
): boolean {
  const st = readNoticeState(root, dirName)
  const last = st.kinds?.[kind]?.lastNotifiedMs
  if (typeof last !== 'number' || !Number.isFinite(last)) return true
  // 时钟回拨（nowMs < last）⇒ 当没记录过，避免"永远不提示"
  if (nowMs < last) return true
  return nowMs - last >= CRO_FAILURE_NOTICE_INTERVAL_MS
}

/**
 * 记一次"已发出"。写不进去只返回 false，⛔ 不影响调用方（节流是优化不是前置条件）。
 */
export function markNotified(
  root: string,
  dirName: string,
  nowMs: number,
  kind: NoticeKind,
): boolean {
  const p = stateFile(root, dirName)
  if (p === '') return false
  const prev = readNoticeState(root, dirName)
  const kinds = { ...(prev.kinds ?? {}) }
  const before = kinds[kind] ?? {}
  kinds[kind] = {
    lastNotifiedMs: nowMs,
    count: (typeof before.count === 'number' ? before.count : 0) + 1,
  }
  try {
    writeFileSync(p, JSON.stringify({ kinds }, null, 2), 'utf-8')
    return true
  } catch {
    return false
  }
}

/** 旧名保留（失败注入是首个消费者）—— 语义等同 `shouldNotify(..., 'failure')` */
export function shouldNotifyCroFailure(root: string, dirName: string, nowMs: number): boolean {
  return shouldNotify(root, dirName, nowMs, 'failure')
}

/** 旧名保留 —— 语义等同 `markNotified(..., 'failure')` */
export function markCroFailureNotified(root: string, dirName: string, nowMs: number): boolean {
  return markNotified(root, dirName, nowMs, 'failure')
}
