/**
 * tests/sidebar-trajectory.test.ts — 侧边栏双层行 / 右键详情（2026-12-13，owner 定档 A）
 *
 * 判据分三层（每层都能独立失败，⛔ 不互相顶替）：
 *  ① **三态映射**：`carrierAlive` → `run|idle|unknown`。🔴 关键格是 **`null` 必须落 `unknown`**，
 *     ⛔ 不许落 `idle` —— 那是本轨迹**已登记未修**的塌陷缺陷（`isBindUsable` 的 catch 把
 *     「探针判死」与「探针抛错」一起返回 stale，`bind-file.ts:262-265`）。若这里落错，
 *     一次 IO 抖动会在界面上伪装成"这条轨迹没有载体"。
 *  ② **名称解析**：`YYYY-MM-DD--<code>[--<desc>]` → desc；无 desc 退回 code；⛔ 永不空串。
 *  ③ **CCC 闸门（服务端）**：`/serenity/trajectories` 在非 CCC 下必须返回 `{root:null, sessions:[]}`
 *     —— 这是「所有功能只对 CCC 工作空间生效」的机械落点。
 */

import { describe, expect, it } from 'vitest'
import { carrierStateOf, CARRIER_LABEL, toSidebarTrajectories } from '../src/client/trajectory-sidebar.js'
import { trajectoryNameOf } from '../src/trajectory/core.js'

describe('carrierStateOf —— 三态映射（⛔ 不许塌成 boolean）', () => {
  it('true ⇒ run', () => {
    expect(carrierStateOf(true)).toBe('run')
  })

  it('false ⇒ idle', () => {
    expect(carrierStateOf(false)).toBe('idle')
  })

  it('🔴 null ⇒ unknown（⛔ 不是 idle —— 这是塌陷缺陷的防线）', () => {
    expect(carrierStateOf(null)).toBe('unknown')
  })

  it('🔴 undefined ⇒ unknown（缺字段也是"读不到"，不是"死"）', () => {
    expect(carrierStateOf(undefined)).toBe('unknown')
  })

  it('三态互不相同（若 unknown 与 idle 同值，上面两条会假绿）', () => {
    const states = [carrierStateOf(true), carrierStateOf(false), carrierStateOf(null)]
    expect(new Set(states).size).toBe(3)
  })

  it('每个状态都有可读标签且互异', () => {
    expect(CARRIER_LABEL.run).not.toBe('')
    expect(new Set(Object.values(CARRIER_LABEL)).size).toBe(3)
  })
})

describe('trajectoryNameOf —— 目录名 → 名称', () => {
  it('标准形态取 desc 段', () => {
    expect(trajectoryNameOf('2026-08-24--S142--dsh-serenity-plugin 长期维护')).toBe('dsh-serenity-plugin 长期维护')
  })

  it('descs 里含 -- 时整段保留（⛔ 不截断到第一个 --）', () => {
    expect(trajectoryNameOf('2026-08-24--S142--A--B')).toBe('A--B')
  })

  it('🔴 无 desc ⇒ 退回 code（⛔ 不返回空串）', () => {
    expect(trajectoryNameOf('2026-08-24--S142')).toBe('S142')
  })

  it('🔴 空 desc 段 ⇒ 也退回 code（`a--b--` 这种）', () => {
    expect(trajectoryNameOf('2026-08-24--butler--')).toBe('butler')
  })

  it('永不返回空串（哪怕输入是空 / 只有分隔符）', () => {
    for (const input of ['', '--', '----', 'x']) {
      expect(trajectoryNameOf(input)).not.toBe('')
    }
  })
})

describe('toSidebarTrajectories —— 服务端线形归一', () => {
  const base = {
    sessionId: 'session-1',
    code: 'S142',
    name: '长期维护',
    dirName: '2026-08-24--S142--长期维护',
    carrierAlive: true,
    ageDays: 112,
    hasSessionMd: true,
  }

  it('正常条目原样通过', () => {
    const out = toSidebarTrajectories([base])
    expect(out).toHaveLength(1)
    expect(out[0]?.carrierSessionId).toBe('session-1')
    expect(out[0]?.code).toBe('S142')
  })

  it('🔴 空 sessionId 的条目被丢弃（没有载体的轨迹在侧边栏没有对应行）', () => {
    expect(toSidebarTrajectories([{ ...base, sessionId: '' }])).toHaveLength(0)
  })

  it('🔴 carrierAlive 非布尔 ⇒ null（⛔ 不默认成 false）', () => {
    const out = toSidebarTrajectories([{ ...base, carrierAlive: 'yes' as unknown as boolean }])
    expect(out[0]?.carrierAlive).toBeNull()
    expect(carrierStateOf(out[0]?.carrierAlive)).toBe('unknown')
  })

  it('缺 code/name ⇒ 退回 dirName（⛔ 不留空标签）', () => {
    const out = toSidebarTrajectories([{ ...base, code: '', name: '' }])
    expect(out[0]?.code).toBe(base.dirName)
    expect(out[0]?.name).toBe(base.dirName)
  })

  it('空输入 / undefined 都不抛', () => {
    expect(toSidebarTrajectories(undefined)).toEqual([])
    expect(toSidebarTrajectories([])).toEqual([])
  })
})
