import type { Trajectory } from './types'

export function dayGroup(at: number, now: number): number {
  if (!Number.isFinite(at)) return 3
  const day = new Date(now)
  const today = day.setHours(0, 0, 0, 0)
  const yesterday = day.setDate(day.getDate() - 1)
  return at >= today ? 0 : at >= yesterday ? 1 : 2
}

export function createdGroup(item: Trajectory, now: number): number {
  const date = item.dirName?.match(/^(\d{4}-\d{2}-\d{2})--/)?.[1]
  if (date) return dayGroup(Date.parse(date + 'T00:00:00'), now)
  const age = item.ageDays
  return age != null && age >= 0 ? Math.min(Math.floor(age), 2) : 3
}

export function elapsed(at: number, now: number): string {
  if (!Number.isFinite(at) || !Number.isFinite(now)) return ''
  const minutes = Math.floor((now - at) / 60_000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return minutes + ' 分钟'
  if (minutes < 1440) return Math.floor(minutes / 60) + ' 小时'
  return Math.floor(minutes / 1440) + ' 天'
}

function clock(at: number): string {
  const time = new Date(at)
  if (!Number.isFinite(time.getTime())) return ''
  return [time.getHours(), time.getMinutes()].map(n => String(n).padStart(2, '0')).join(':')
}

export function subtitle(item: Trajectory, original?: string): string {
  const wake = item.nextWakeAt && clock(Date.parse(item.nextWakeAt))
  if (wake) return '下一次唤醒 ' + wake
  const text = (original || item.sessionTitle || '').trim()
  return [item.code, item.name, item.dirName].includes(text) ? '' : text
}

export const versionText = (value: string) => /^v/i.test(value) ? value : 'v' + value
