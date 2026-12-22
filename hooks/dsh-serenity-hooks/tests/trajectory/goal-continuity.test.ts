/**
 * trajectory/goal-continuity.test.ts — 宿主 goal 续跑（自愈重武装）与换代重提的判据
 *
 * 两条 owner 令（2026-12-22）：
 *  ① 中断兜底遇 goal 自动续：active 且 disarmed 的 goal ⇒ `goals.resume(agent, ref)`；
 *  ② reconstruct 新会话锚点里带「原文重提 goal」一行（只对 active）。
 *
 * 变异检验（已在本文件上做过）：把 `activation === 'armed'` 判断去掉 ⇒ 已武装仍续判据红；
 * 把 `phase !== 'active'` 判断去掉 ⇒ paused 判据红；把 goal 行从锚点删掉 ⇒ reconstruct 集成判据红。
 */

import { describe, it, expect } from 'vitest'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  buildGoalRecreateLine,
  describeGoalRearm,
  readAgentGoal,
  readSessionGoalViaAgents,
  rearmActiveGoal,
  type HostGoalView,
} from '../../src/trajectory/goal-continuity.js'
import { queueReconstruct, pendingReconstructSnapshot, __resetPendingReconstructForTest, __resetReconstructDiagForTest } from '../../src/trajectory/reconstruct.js'
import { resetActiveSessionStore, setActiveSessionInfo } from '../../src/trajectory/core.js'
import { makeTempCcc } from '../helpers/temp-dir.js'

const ACTIVE_DISARMED: HostGoalView = {
  id: 'goal-1',
  revision: 3,
  objective: '把「轨迹栏 A 铭牌」实现并真机验收',
  phase: 'active',
  maxGoalRounds: 8,
  roundsStarted: 2,
  activation: 'disarmed',
}

/** 造一个带 goals 服务的最小 ctx；resume 的调用被记录 */
function goalCtx(view: unknown, opts: { resumeThrows?: string } = {}) {
  const calls: Array<{ agent: unknown; ref: unknown }> = []
  const ctx = {
    get: (name: string) => name === 'goals'
      ? {
          get: () => view,
          resume: (agent: unknown, ref: unknown) => {
            calls.push({ agent, ref })
            if (opts.resumeThrows !== undefined) throw new Error(opts.resumeThrows)
            return { id: 'goal-1', revision: 4, objective: 'x', phase: 'active', roundsStarted: 2, maxGoalRounds: 8, createdAt: 1, updatedAt: 2, activation: 'armed' }
          },
        }
      : undefined,
  }
  return { ctx, calls }
}

describe('readAgentGoal：三态（view / none / unavailable）', () => {
  it('服务在且有 goal ⇒ view', () => {
    const { ctx } = goalCtx(ACTIVE_DISARMED)
    const read = readAgentGoal(ctx, { id: 'agent-1' })
    expect(read.kind).toBe('view')
    if (read.kind === 'view') expect(read.goal.objective).toBe(ACTIVE_DISARMED.objective)
  })

  it('服务在但 get 返回 undefined ⇒ none（⛔ 不是 unavailable）', () => {
    const { ctx } = goalCtx(undefined)
    expect(readAgentGoal(ctx, { id: 'agent-1' })).toEqual({ kind: 'none' })
  })

  it('服务缺失 ⇒ unavailable（⛔ 不塌成 none）', () => {
    expect(readAgentGoal({ get: () => undefined }, { id: 'agent-1' })).toEqual({ kind: 'unavailable' })
  })

  it('get 抛错 ⇒ unavailable（不炸调用方）', () => {
    const ctx = { get: () => ({ get: () => { throw new Error('GOAL_AGENT_NOT_LIVE') } }) }
    expect(readAgentGoal(ctx, { id: 'agent-1' })).toEqual({ kind: 'unavailable' })
  })

  it('形状缺必填字段 ⇒ unavailable（不构造半想象 view）', () => {
    const ctx = { get: () => ({ get: () => ({ id: 'g', revision: 1 }) }) }
    expect(readAgentGoal(ctx, { id: 'agent-1' })).toEqual({ kind: 'unavailable' })
  })
})

describe('rearmActiveGoal：只续 active 且 disarmed', () => {
  it('active+disarmed ⇒ 调 resume(agent, {id, revision}) 并返回新 revision', () => {
    const { ctx, calls } = goalCtx(ACTIVE_DISARMED)
    const agent = { id: 'agent-1' }
    const out = rearmActiveGoal(ctx, agent)
    expect(out).toEqual({ kind: 'rearmed', id: 'goal-1', revision: 4 })
    expect(calls).toEqual([{ agent, ref: { id: 'goal-1', revision: 3 } }])
  })

  it('🔴 已 armed ⇒ already-armed 且**不调用** resume（宿主服务会抛 already active and armed）', () => {
    const { ctx, calls } = goalCtx({ ...ACTIVE_DISARMED, activation: 'armed' })
    expect(rearmActiveGoal(ctx, { id: 'a' })).toEqual({ kind: 'already-armed' })
    expect(calls).toHaveLength(0)
  })

  it('🔴 paused / blocked / complete ⇒ not-active 且不调用 resume（人的暂停/阻塞/完成不得被推翻）', () => {
    for (const phase of ['paused', 'blocked', 'complete'] as const) {
      const { ctx, calls } = goalCtx({ ...ACTIVE_DISARMED, phase })
      const out = rearmActiveGoal(ctx, { id: 'a' })
      expect(out, phase).toEqual({ kind: 'not-active', phase })
      expect(calls, phase).toHaveLength(0)
    }
  })

  it('🔴 轮次已用尽 ⇒ exhausted 且不调用 resume（服务层会抛；提前给出可读原因）', () => {
    const { ctx, calls } = goalCtx({ ...ACTIVE_DISARMED, roundsStarted: 8, maxGoalRounds: 8 })
    expect(rearmActiveGoal(ctx, { id: 'a' })).toEqual({ kind: 'exhausted', roundsStarted: 8, maxGoalRounds: 8 })
    expect(calls).toHaveLength(0)
  })

  it('无 goal ⇒ no-goal', () => {
    const { ctx } = goalCtx(undefined)
    expect(rearmActiveGoal(ctx, { id: 'a' })).toEqual({ kind: 'no-goal' })
  })

  it('agent 缺失 / 服务缺失 ⇒ unavailable', () => {
    expect(rearmActiveGoal(goalCtx(ACTIVE_DISARMED).ctx, undefined)).toEqual({ kind: 'unavailable' })
    expect(rearmActiveGoal({ get: () => undefined }, { id: 'a' })).toEqual({ kind: 'unavailable' })
  })

  it('resume 抛错 ⇒ error 带上原因（不静默）', () => {
    const { ctx } = goalCtx(ACTIVE_DISARMED, { resumeThrows: 'GOAL_STALE_REVISION' })
    expect(rearmActiveGoal(ctx, { id: 'a' })).toEqual({ kind: 'error', message: 'GOAL_STALE_REVISION' })
  })
})

describe('describeGoalRearm：日志文案', () => {
  it('rearmed / exhausted / error / unavailable 各自可读；no-goal 与 already-armed 返回 null（不制造噪音）', () => {
    expect(describeGoalRearm({ kind: 'rearmed', id: 'g', revision: 4 })).toContain('已重新武装')
    expect(describeGoalRearm({ kind: 'exhausted', roundsStarted: 8, maxGoalRounds: 8 })).toContain('轮次已用尽')
    expect(describeGoalRearm({ kind: 'error', message: 'boom' })).toContain('boom')
    expect(describeGoalRearm({ kind: 'unavailable' })).toContain('不可用')
    expect(describeGoalRearm({ kind: 'no-goal' })).toBeNull()
    expect(describeGoalRearm({ kind: 'already-armed' })).toBeNull()
  })
})

describe('readSessionGoalViaAgents：按 dsh 会话 id 找活 agent', () => {
  it('agents.get 返回 agent 且有 goal ⇒ 读得到', () => {
    const agent = { id: 's1' }
    const ctx = {
      agents: { get: (id: string) => id === 's1' ? agent : undefined },
      get: (name: string) => name === 'goals' ? { get: () => ACTIVE_DISARMED } : undefined,
    }
    expect(readSessionGoalViaAgents(ctx, 's1')?.id).toBe('goal-1')
  })

  it('agents.get 拿不到（冷会话/无 agent）⇒ null', () => {
    const ctx = { agents: { get: () => undefined }, get: () => ({ get: () => ACTIVE_DISARMED }) }
    expect(readSessionGoalViaAgents(ctx, 's1')).toBeNull()
  })
})

describe('buildGoalRecreateLine：重建锚点的重提行', () => {
  it('active goal ⇒ 含 create_goal、(JSON 原文) objective、max_goal_rounds；首轮授权字眼在场', () => {
    const line = buildGoalRecreateLine(ACTIVE_DISARMED)!
    expect(line).toContain('create_goal(')
    expect(line).toContain(`objective=${JSON.stringify(ACTIVE_DISARMED.objective)}`)
    expect(line).toContain('max_goal_rounds=8')
    expect(line).toContain('first turn')
  })

  it('objective 含引号/换行 ⇒ JSON 字符串逐字保留（原文字节不丢）', () => {
    const objective = '第一行 "引号"\n第二行 \\ 反斜杠'
    const line = buildGoalRecreateLine({ ...ACTIVE_DISARMED, objective })!
    expect(line).toContain(`objective=${JSON.stringify(objective)}`)
  })

  it('maxGoalRounds=0（旧宿主缺字段）⇒ 不输出 max_goal_rounds（避免非法参数）', () => {
    const line = buildGoalRecreateLine({ ...ACTIVE_DISARMED, maxGoalRounds: 0 })!
    expect(line).not.toContain('max_goal_rounds')
  })

  it('🔴 非 active（paused/blocked/complete）或 null ⇒ null（被否案：不把停滞的 goal 复活）', () => {
    for (const phase of ['paused', 'blocked', 'complete']) {
      expect(buildGoalRecreateLine({ ...ACTIVE_DISARMED, phase }), phase).toBeNull()
    }
    expect(buildGoalRecreateLine(null)).toBeNull()
    expect(buildGoalRecreateLine(undefined)).toBeNull()
  })
})

describe('queueReconstruct 锚点：goal 原文重提已接线', () => {
  function fixture(goal: HostGoalView | null) {
    const t = makeTempCcc('goal-recon-')
    const root = t.path
    const dirName = '2026-12-22--S999--goal-continue'
    const mdPath = join(root, 'AGENT_SESSIONS', dirName, 'SESSION.md')
    mkdirSync(dirname(mdPath), { recursive: true })
    writeFileSync(mdPath, '# SESSION\n')
    resetActiveSessionStore()
    setActiveSessionInfo('session-goal-1', { sessionId: 'S999', dirName, mdPath })
    const agent = { id: 'session-goal-1' }
    const session = { id: 'session-goal-1', header: { id: 'session-goal-1', cwd: root }, surface: { nodes: [] }, snapshotEvents: () => [] }
    const ctx = {
      sessions: { get: (id: string) => id === 'session-goal-1' ? session : undefined },
      agents: { get: (id: string) => id === 'session-goal-1' ? agent : undefined },
      get: (name: string) => name === 'goals' ? { get: () => goal ?? undefined } : undefined,
    }
    return { root, ctx, cleanup: t.cleanup }
  }

  it('有 active goal ⇒ 锚点含重提行（objective + max_goal_rounds），且在「上一代归档」行之前', () => {
    const { root, ctx, cleanup } = fixture(ACTIVE_DISARMED)
    try {
      __resetPendingReconstructForTest()
      __resetReconstructDiagForTest()
      queueReconstruct(ctx as never, { root, dshSessionId: 'session-goal-1' })
      const pending = pendingReconstructSnapshot().get('session-goal-1')
      expect(pending).toBeTruthy()
      const anchor = pending!.anchor
      expect(anchor).toContain('create_goal(')
      expect(anchor).toContain(JSON.stringify(ACTIVE_DISARMED.objective))
      expect(anchor).toContain('max_goal_rounds=8')
      expect(anchor.indexOf('Host goal to re-create')).toBeGreaterThan(0)
      expect(anchor.indexOf('Host goal to re-create'))
        .toBeLessThan(anchor.indexOf('is being archived: this conversation is its successor'))
    } finally {
      resetActiveSessionStore()
      cleanup()
    }
  })

  it('无 goal ⇒ 锚点**不含**重提行（⛔ 不凭空造 goal）', () => {
    const { root, ctx, cleanup } = fixture(null)
    try {
      __resetPendingReconstructForTest()
      __resetReconstructDiagForTest()
      queueReconstruct(ctx as never, { root, dshSessionId: 'session-goal-1' })
      const anchor = pendingReconstructSnapshot().get('session-goal-1')!.anchor
      expect(anchor).not.toContain('create_goal')
      expect(anchor).toContain('is being archived: this conversation is its successor')
    } finally {
      resetActiveSessionStore()
      cleanup()
    }
  })
})
