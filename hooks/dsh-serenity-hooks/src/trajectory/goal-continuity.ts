/**
 * trajectory/goal-continuity.ts — 宿主同会话 goal 的续跑与换代重提
 *
 * 两条 owner 令（2026-12-22）：
 *  ① 轨迹异常自动恢复（中断兜底）遇到 goal 要自动续；
 *  ② rebuild 到 1000m 走 reconstruct 换新会话时，旧会话的 goal 原文抄进新会话锚点，
 *    由新会话自行建立。
 *
 * ## 为什么续跑走宿主 `ctx.goals.resume` 服务，而不是让模型调 `update_goal`
 *
 * tool-goal 的 `create` / `edit` / `pause` / `resume` 都要求**当前轮含
 * `source.kind === 'user'` 的直接人消息**（`tool-goal/src/authority.ts`）。ACC 的续跑注入
 * 是 `plugin:dsh-serenity-hooks` ⇒ 模型调 `update_goal resume` 必被拒。
 * 服务层的 `resume(agent, ref)` 没有这条工具授权检查，ACC 作为轨迹生命周期拥有者
 * 可以调它（GoalService 只要求 exact live agent + ref 匹配）。
 *
 * ## 为什么换代重提只给提示词、不直接 `goals.create`
 *
 * owner 令：「可以提示词，如果有 goal，则原文抄过去让新的会话自行建立」。
 * 新会话首轮同时收到载体开场白（`source.kind === 'user'`，见 `user-carrier.ts`）
 * ⇒ 模型在自己首轮调 `create_goal` 能过 tool-goal 的直人类授权门。
 *
 * ## 只续 `active`（⛔ 不碰 paused / blocked / complete）
 *
 * paused 是人的暂停、blocked 是策略判定的阻塞、complete 是已完成 —— 把任何一态
 * 重新武装都会推翻当时的决定。轮次已用尽（roundsStarted ≥ maxGoalRounds）也不武装
 * （服务层会抛 exhausted，提前跳过并留下可读原因）。
 */

import { hostAgents, hostService } from '../host/access.js'

/** 宿主 goal 视图的最小形状（`GoalService.get(agent)` 的返回；只取本模块用到的字段） */
export interface HostGoalView {
  readonly id: string
  readonly revision: number
  readonly objective: string
  readonly phase: string
  readonly maxGoalRounds: number
  readonly roundsStarted: number
  /** 进程内激活态（`armed` / `disarmed`）；宿主旧版可能缺省 */
  readonly activation?: string
}

interface HostGoalsService {
  get?: (agent: unknown) => unknown
  resume?: (agent: unknown, ref: { readonly id: string; readonly revision: number }) => unknown
}

/** 读宿主 `goals` 服务；缺失/异常 ⇒ undefined（调用方按不可用处理，不抛） */
function goalsService(ctx: unknown): HostGoalsService | undefined {
  const svc = hostService<HostGoalsService>(ctx, 'goals')
  return svc !== null && typeof svc === 'object' ? svc : undefined
}

function normalizeGoalView(raw: unknown): HostGoalView | null {
  if (raw === null || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || r.id === '') return null
  if (typeof r.revision !== 'number' || typeof r.objective !== 'string') return null
  if (typeof r.phase !== 'string') return null
  return {
    id: r.id,
    revision: r.revision,
    objective: r.objective,
    phase: r.phase,
    maxGoalRounds: typeof r.maxGoalRounds === 'number' ? r.maxGoalRounds : 0,
    roundsStarted: typeof r.roundsStarted === 'number' ? r.roundsStarted : 0,
    ...(typeof r.activation === 'string' ? { activation: r.activation } : {}),
  }
}

/** 读一个活 agent 的当前 goal 三态（有 / 无 / 不可用——⛔ 后两者不混） */
export type GoalRead =
  | { readonly kind: 'view'; readonly goal: HostGoalView }
  | { readonly kind: 'none' }
  | { readonly kind: 'unavailable' }

export function readAgentGoal(ctx: unknown, agent: unknown): GoalRead {
  const svc = goalsService(ctx)
  if (typeof svc?.get !== 'function') return { kind: 'unavailable' }
  try {
    const raw = svc.get(agent)
    if (raw === undefined || raw === null) return { kind: 'none' }
    const goal = normalizeGoalView(raw)
    return goal === null ? { kind: 'unavailable' } : { kind: 'view', goal }
  } catch {
    return { kind: 'unavailable' }
  }
}

/** 按 dsh 会话 id 找活 agent 再读它的 goal；拿不到 agent / 服务不可用 / 无 goal ⇒ null */
export function readSessionGoalViaAgents(ctx: unknown, dshSessionId: string): HostGoalView | null {
  let agent: unknown
  try {
    agent = hostAgents(ctx)?.get?.(dshSessionId)
  } catch {
    agent = undefined
  }
  if (agent === undefined || agent === null) return null
  const read = readAgentGoal(ctx, agent)
  return read.kind === 'view' ? read.goal : null
}

/** 重新武装一次的结果（每种结局可区分，供日志与测试） */
export type GoalRearmOutcome =
  | { readonly kind: 'rearmed'; readonly id: string; readonly revision: number }
  | { readonly kind: 'no-goal' }
  | { readonly kind: 'not-active'; readonly phase: string }
  | { readonly kind: 'already-armed' }
  | { readonly kind: 'exhausted'; readonly roundsStarted: number; readonly maxGoalRounds: number }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'error'; readonly message: string }

/**
 * 把一条 active 且 disarmed 的 goal 重新武装（`goals.resume(agent, ref)`）。
 *
 * 只对 `phase === 'active'` 生效；`activation` 已是 armed 时不重复调（宿主服务会抛
 * "already active and armed"）。`agent` 必须来自宿主 `agents` 注册表（GoalService 的
 * assertLive 要求 exact live instance）。
 */
export function rearmActiveGoal(ctx: unknown, agent: unknown): GoalRearmOutcome {
  if (agent === undefined || agent === null) return { kind: 'unavailable' }
  const read = readAgentGoal(ctx, agent)
  if (read.kind === 'unavailable') return { kind: 'unavailable' }
  if (read.kind === 'none') return { kind: 'no-goal' }
  const goal = read.goal
  if (goal.phase !== 'active') return { kind: 'not-active', phase: goal.phase }
  if (goal.activation === 'armed') return { kind: 'already-armed' }
  if (goal.roundsStarted >= goal.maxGoalRounds) {
    return { kind: 'exhausted', roundsStarted: goal.roundsStarted, maxGoalRounds: goal.maxGoalRounds }
  }
  const svc = goalsService(ctx)
  if (typeof svc?.resume !== 'function') return { kind: 'unavailable' }
  try {
    const out = svc.resume(agent, { id: goal.id, revision: goal.revision })
    const rev = (out as { revision?: unknown } | null | undefined)?.revision
    return { kind: 'rearmed', id: goal.id, revision: typeof rev === 'number' ? rev : goal.revision + 1 }
  } catch (err) {
    return { kind: 'error', message: err instanceof Error ? err.message : String(err) }
  }
}

/** 日志一行（`no-goal` / `already-armed` 返回 null = 无事可说，不制造噪音） */
export function describeGoalRearm(outcome: GoalRearmOutcome): string | null {
  switch (outcome.kind) {
    case 'rearmed':
      return `已重新武装 ${outcome.id}@r${outcome.revision}`
    case 'not-active':
      return `未重新武装（phase=${outcome.phase}，只续 active）`
    case 'exhausted':
      return `未重新武装（轮次已用尽 ${outcome.roundsStarted}/${outcome.maxGoalRounds}）`
    case 'unavailable':
      return '未重新武装（宿主 goal 服务不可用/读不到）'
    case 'error':
      return `重新武装失败：${outcome.message}`
    case 'no-goal':
    case 'already-armed':
      return null
  }
}

/**
 * reconstruct 锚点里的「重提 goal」一行；不是 active goal ⇒ null（不写空话）。
 *
 * objective 用 `JSON.stringify` 包起来：原文字节一个不少（含引号/换行也能原样读出），
 * 同时不会与锚点其余行的 Markdown 结构打架。轮次预算说明：新会话的 goal 从 0 计起，
 * 旧载体的已用轮次不携带（如实写出，避免新会话按旧的剩余轮次误判）。
 */
export function buildGoalRecreateLine(goal: HostGoalView | null | undefined): string | null {
  if (goal === null || goal === undefined || goal.phase !== 'active') return null
  const cap = goal.maxGoalRounds > 0 ? `, max_goal_rounds=${goal.maxGoalRounds}` : ''
  return (
    '- Host goal to re-create in this session: the previous carrier had an active goal — '
    + `in this first turn call create_goal(objective=${JSON.stringify(goal.objective)}${cap}) `
    + '(the carrier opening in this turn satisfies the direct-human authority check). '
    + 'Copy the objective verbatim; admitted goal rounds from the previous carrier do not carry over.'
  )
}
