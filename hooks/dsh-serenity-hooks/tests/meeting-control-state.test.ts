/**
 * meeting-control-state.test.ts — 会议记录面板的轨迹绑定与停止动作（owner 反馈三问题：
 * 录制态串到别的轨迹 / 停止点了没反应）。
 *
 * 缺陷形态（2027-01-01）：
 *  ① `MeetingControl` 的 active 轮询没带 `x-serenity-ui: 1` ⇒ 路由一律 403 ⇒ `active` 恒空 ⇒
 *     `stop` 两个分支都不进，静默无反应。
 *  ② `localRecording` 来自模块级单例、未按轨迹收窄 ⇒ 切到任何轨迹都显示「录制中」。
 * 判据：纯函数直接用真实输入验；轮询头与兜底分支在源码层钉住。
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  isLocalRecording, isLocalStarting, ownsTrajectory, resolveStopAction,
  type LocalSnapshotLike,
} from '../src/client/meeting/control-state.ts'

const clientDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'client')
const controlTsx = readFileSync(join(clientDir, 'meeting', 'MeetingControl.tsx'), 'utf-8')
const recorderTs = readFileSync(join(clientDir, 'meeting', 'recorder.ts'), 'utf-8')
const rowsTsx = readFileSync(join(clientDir, 'serenity-ui', 'EnvironmentRows.tsx'), 'utf-8')

const ROOT = '/tmp/ccc-root'
const DIR_A = '2026-01-01--S001--trajectory-a'
const DIR_B = '2026-01-01--S002--trajectory-b'

function snap(patch: Partial<LocalSnapshotLike>): LocalSnapshotLike {
  return {
    phase: 'idle', root: null, dirName: null, meetingId: null, ...patch,
  }
}

describe('录制态按轨迹绑定（模块级单例不能串到本轨迹面板）', () => {
  it('快照属于本轨迹时才认：root 与 dirName 都要等', () => {
    const local = snap({ phase: 'recording', root: ROOT, dirName: DIR_A, meetingId: 'm1' })
    expect(ownsTrajectory(local, ROOT, DIR_A)).toBe(true)
    expect(ownsTrajectory(local, ROOT, DIR_B)).toBe(false)
    expect(ownsTrajectory(local, '/other/root', DIR_A)).toBe(false)
  })

  it('录制中只在所属轨迹显形，别的轨迹不因单例正在录而显示录制态', () => {
    const local = snap({ phase: 'recording', root: ROOT, dirName: DIR_A, meetingId: 'm1' })
    expect(isLocalRecording(local, ROOT, DIR_A)).toBe(true)
    expect(isLocalRecording(local, ROOT, DIR_B)).toBe(false)
    expect(isLocalRecording(snap({ phase: 'recording' }), ROOT, DIR_A)).toBe(false)
  })

  it('启动态同样按轨迹收窄（starting 阶段就写入 root/dirName）', () => {
    const starting = snap({ phase: 'starting', root: ROOT, dirName: DIR_A })
    expect(isLocalStarting(starting, ROOT, DIR_A)).toBe(true)
    expect(isLocalStarting(starting, ROOT, DIR_B)).toBe(false)
    expect(recorderTs).toMatch(/set\(\{\s*phase:\s*'starting',\s*root,\s*dirName/)
  })
})

describe('停止动作选路（不再因 active 恒空而静默）', () => {
  it('本页采集 → 走本地 stop（要 flush 尾片）', () => {
    expect(resolveStopAction({ localRecording: true, activeMeetingId: 'm1' })).toBe('local')
  })

  it('非本页采集但有服务端会议 → 走 stopServerMeeting 兜底', () => {
    expect(resolveStopAction({ localRecording: false, activeMeetingId: 'm1' })).toBe('remote')
  })

  it('都没有 → none（由面板给出可见错误，不静默吞掉）', () => {
    expect(resolveStopAction({ localRecording: false, activeMeetingId: null })).toBe('none')
    expect(resolveStopAction({ localRecording: false, activeMeetingId: '' })).toBe('none')
  })

  it('active 轮询带 x-serenity-ui 头（缺它 ⇒ 403 ⇒ active 恒空 ⇒ 停止无反应）', () => {
    const fetchCall = controlTsx.slice(controlTsx.indexOf('/serenity/meeting/active'))
    expect(fetchCall.slice(0, 400)).toMatch(/'x-serenity-ui':\s*'1'/)
  })

  it('面板 stop 用 resolveStopAction 选路并调用 stopServerMeeting 兜底', () => {
    expect(controlTsx).toContain('resolveStopAction(')
    expect(controlTsx).toContain('meetingRecorder.stopServerMeeting(')
  })

  it('切换轨迹时面板状态重置（MeetingControl 带 key）', () => {
    expect(rowsTsx).toMatch(/<MeetingControl key=/)
  })
})
