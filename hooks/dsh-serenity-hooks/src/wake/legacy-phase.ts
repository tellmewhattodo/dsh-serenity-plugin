/**
 * wake/legacy-phase.ts — 调度器每 tick 的遗留物扫除阶段
 *
 * 只做一件事：调 `sweepLegacyTrajectories(root)`，把删除/失败写进 tick 日志。
 * 常态（无命中）零日志——60s 一拍，不能刷噪声；notice 类（TRAJECTORY-UID）不进 tick 日志，
 * 只由 `trajectory sweep` 命令报告。
 */

import { sweepLegacyTrajectories } from '../trajectory/legacy.js'

export function runLegacySweepPhase(root: string, log: string[]): void {
  let res
  try {
    res = sweepLegacyTrajectories(root)
  } catch (err) {
    log.push(`✗ ${root}: 遗留物扫除内部异常（已忽略）: ${String((err as Error)?.message ?? err)}`)
    return
  }
  if (res.deleted.length > 0) {
    const rules = [...new Set(res.deleted.map((d) => d.ruleId))].join(',')
    log.push(`· ${root}: 遗留物扫除 删除 ${res.deleted.length} 个（${rules}）`)
  }
  for (const f of res.failed) {
    log.push(`✗ ${root}: 遗留物扫除失败 ${f.dir}${f.file ? `/${f.file}` : ''}（${f.ruleId}）: ${f.error}`)
  }
}
