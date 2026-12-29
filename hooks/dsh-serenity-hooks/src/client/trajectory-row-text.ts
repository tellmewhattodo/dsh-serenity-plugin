/**
 * client/trajectory-row-text.ts — 轨迹行的第二行文字（从旧 DOM 装饰搬来的唯一判据点）
 *
 * 规则（⛔ 别在别处再推一遍）：
 *  1. 有在办唤醒 ⇒ 显示「下一次唤醒 <相对时刻>」（宿主没有这一格）；
 *  2. 否则，若宿主标题与名称/目录名/代号**真的不同** ⇒ 显示宿主标题；
 *  3. 否则不显示；另：`code !== name` 时给出编号（owner 2026-12-29 选 C 后它画在首行右
 *     的档号章里，不再是第二行行首）。
 */
import type { TrajectoryRowView } from './workspace/trajectory-catalog.js'

/** 宿主给尚未命名会话的占位标题 —— 不是信息，第二行不显示。 */
const PLACEHOLDER_TITLES = new Set(['未命名', '未命名会话', 'Untitled', 'Untitled chat', 'Unnamed', 'New chat', '新会话'])

/**
 * 把一个 ISO 时刻转成「还有多久」的人读形态（粗粒度：分钟/小时/天）。
 * @param iso - 唤醒时刻（ISO 字符串）。
 * @param nowMs - 当前时刻（epoch ms）。
 * @returns 人读文字；`null` = 这个时刻解析不了（⛔ 不冒充成「没有唤醒」）。
 */
export function relativeWakeOf(iso: string, nowMs: number): string | null {
  const at = Date.parse(iso)
  if (!Number.isFinite(at)) return null
  const diffMin = Math.round((at - nowMs) / 60_000)
  if (diffMin <= 0) return '已到点'
  if (diffMin < 60) return `${diffMin} 分钟`
  const h = Math.round(diffMin / 60)
  if (h < 48) return `${h} 小时`
  return `${Math.round(h / 24)} 天`
}

/**
 * 第二行文字（不含编号段）：唤醒优先；宿主标题真不同才显示；否则 `null`。
 * @param t - 轨迹行身份（至少含 name/dirName/code/nextWakeAt）。
 * @param sessionTitle - 宿主会话标题。
 * @param nowMs - 当前时刻（相对唤醒用）。
 * @returns 第二行文字；`null` ⇒ 这一行没有第二行文字信息。
 */
export function secondLineOf(
  t: Pick<TrajectoryRowView, 'code' | 'name' | 'dirName' | 'nextWakeAt'>,
  sessionTitle: string,
  nowMs: number,
): string | null {
  const wake = t.nextWakeAt
  if (typeof wake === 'string' && wake !== '') {
    const rel = relativeWakeOf(wake, nowMs)
    if (rel !== null) return `下一次唤醒 ${rel}`
  }
  const title = sessionTitle.trim()
  if (PLACEHOLDER_TITLES.has(title)) return null
  if (title !== '' && title !== t.name && title !== t.dirName && title !== t.code) return title
  return null
}

/** 档号章的编号：name 与 code 相同时不重复画。 */
export function codeBadgeOf(t: Pick<TrajectoryRowView, 'code' | 'name'>): string | null {
  return t.code !== t.name ? t.code : null
}

export interface TrajectorySubtitle {
  readonly code: string | null
  readonly text: string | null
}

/**
 * 轨迹行的两段副信息（编号段 + 文字段）；两段都没有 ⇒ `null`（整行退回单行高度）。
 * 编号段由行渲染在首行右的档号章，文字段渲染在第二行左；时间在第二行右。
 * @param t - 轨迹行身份。
 * @param sessionTitle - 宿主会话标题。
 * @param nowMs - 当前时刻。
 * @returns 两段内容或 `null`。
 */
export function trajectorySubtitleOf(
  t: Pick<TrajectoryRowView, 'code' | 'name' | 'dirName' | 'nextWakeAt'>,
  sessionTitle: string,
  nowMs: number,
): TrajectorySubtitle | null {
  const code = codeBadgeOf(t)
  const text = secondLineOf(t, sessionTitle, nowMs)
  return code === null && text === null ? null : { code, text }
}
