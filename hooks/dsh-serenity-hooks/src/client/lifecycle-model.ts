/**
 * lifecycle-model.ts — 「轨迹生命周期」面板编辑器的纯逻辑（无 React，可单测）。
 *
 * 两件曾经翻车的语义在这里钉死：
 * ① 重建阈值**不是必填**：留空 = 回落全局重建阈值；`Number('')` 是 0，不能把空草稿当 0。
 * ② 保存只把**当前选中的 CCC** 写进用户层表（其余用户层条目原样保留，继承层不动）。
 */

/** host Config `cccLifecycle` 的一行（= 一个 CCC；与 SettingsSection wire 同形） */
export interface CccLifecycleWire {
  rebuildThresholdK?: number
  quietRebuild?: { enabled?: boolean; thresholdK?: number }
}

/** 草稿 → 数字：空/纯空白/非法均返回 undefined（空 = 未设，不是 0） */
export function parseThresholdDraft(raw: string): number | undefined {
  const trimmed = raw.trim()
  if (trimmed === '') return undefined
  const n = Number(trimmed)
  return Number.isFinite(n) ? n : undefined
}

export interface LifecycleDraft {
  rebuildDraft: string
  quietEnabled: boolean
  quietThresholdDraft: string
}

export type LifecycleSavePlan =
  | { ok: true; value: CccLifecycleWire }
  | { ok: false; notice: string }

/** 校验并组装一个 CCC 的配置项；不合法返还提示文案（不写盘） */
export function planLifecycleSave(draft: LifecycleDraft): LifecycleSavePlan {
  const rebuild = parseThresholdDraft(draft.rebuildDraft)
  if (draft.rebuildDraft.trim() !== '' && rebuild === undefined) {
    return { ok: false, notice: '重建阈值必须是数字（K token，50~4000）' }
  }
  if (rebuild !== undefined && (rebuild < 50 || rebuild > 4000)) {
    return { ok: false, notice: '重建阈值必须在 50~4000 之间' }
  }
  const quietThreshold = parseThresholdDraft(draft.quietThresholdDraft)
  if (quietThreshold === undefined || quietThreshold < 10 || quietThreshold > 2000) {
    return { ok: false, notice: 'quiet rebuild 阈值必须是数字（K token，10~2000）' }
  }
  return {
    ok: true,
    value: {
      ...(rebuild !== undefined ? { rebuildThresholdK: rebuild } : {}),
      quietRebuild: { enabled: draft.quietEnabled, thresholdK: quietThreshold },
    },
  }
}

/** 在用户层表上只覆盖 key 这一行（其余条目原样保留；继承层由宿主合并） */
export function nextLifecycleTable(
  userTable: Record<string, CccLifecycleWire> | undefined,
  key: string,
  entry: CccLifecycleWire,
): Record<string, CccLifecycleWire> {
  return { ...(userTable ?? {}), [key]: entry }
}
