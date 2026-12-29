/**
 * wake/interrupted-net.ts — 容器级中断兜底：扫描被重启打断的会话，续跑（含 subagent 树根通路与去重窗）。
 */

import { hostAgents, hostService, hostSessions } from '../host/access.js'
import { listRunningSessionIds } from '../cro/turns.js'
import { sessionsRootDir } from '../trajectory/cleanup.js'
import { sessionEvents } from '../trajectory/core.js'
import {
  buildContinueText,
  buildSubagentContinueText,
  createResumeOne,
  projectDirNameForCwd,
  scanInterruptedSessions,
} from '../trajectory/interrupted.js'
import { isSubagentSession } from '../trajectory/user-quotes.js'
import { resolveSubagentRootId } from '../trajectory/subagent-recovery.js'
import { describeGoalRearm, rearmActiveGoal } from '../trajectory/goal-continuity.js'
import { toMessage, makeInjection } from '../kernel/injection.js'
import type { WakeSchedulerTickInfo } from './types.js'

/** 会话最后一条带 time 的事件的时间（ms）；读不到 ⇒ null */
export function lastEventTimeOf(session: unknown): number | null {
  const events = sessionEvents<{ time?: number }>(session)
  for (let i = events.length - 1; i >= 0; i--) {
    const t = events[i]?.time
    if (typeof t === 'number' && Number.isFinite(t)) return t
  }
  return null
}

/**
 * 🔴🔴 **A104-C′（2026-10-23，owner 点头）：容器级「被重启打断的会话」兜底 —— 每 tick 扫一次并注入。**
 *
 * ## 为什么必须做（不是"多一层保险"，是**已有实测盲窗**）
 *
 * 2026-10-23 实测：`08:02` 一次 `restart-web` 打断了一个会话，此后 **13 分钟无人拉起**。
 * 用真回放（把日志截到争议时刻 ＋ 重压 zstd 帧 ＋ 同一份实现）验证：
 *  - 截到 `08:07:30`／`08:12:40` ⇒ **两次都能判出该会话 `turn/end[interrupted]` 且其后无新 `turn/start`**
 *  - 而那两个 tick **实际都没有叫** ⇒ **判据没错，是"没有被跑起来"**
 *
 * ⇒ 结论：**「守护程序自己修好」≠「一定有人拉起」**。任何单条 CRO 轨迹都可能因为
 *    自身在跑、绑定缺失、阈值保护、程序 bug 而漏掉 —— 而被打断的会话**不会自己恢复**。
 * ⇒ 兜底必须放在**容器自己**身上，且必须**自己完成"发现 + 注入"**（只扫不动没有用）。
 *
 * ## 边界（写在这里免得后人扩大它）
 *
 * - ⚠️ **这会真的起 agent、真烧算力** —— owner 已被告知并点头（2026-10-23）。
 * - 🔴 **必须排除 live 会话**：正在跑的会话不该被再注入一次（否则重复投递）。
 * - 🔴 **与 CRO 并存、不替代**：CRO 是**轨迹自己的策略**（何时该叫由它判），
 *   本兜底只覆盖「**无论谁都没叫**」这一格。两者重复命中时，靠 `live` 排除天然去重。
 * - ⚠️ **本函数任何失败都不得连累既有链路**（设计 §5 铁律）：整体 try/catch 吞掉并留一行日志。
 */
/**
 * 兜底注入的**去重窗**（2026-12-16，同族防护）：同一会话的**同一轮号**注入成功后，窗内不再重复注入。
 *
 * 为什么在有 live 判定之后还要它：live 判定只能回答「这一刻没在跑」，回答不了「上一次注入被吃下了」。
 * 若目标始终不起轮次（或被拒绝），每拍（60s）各注入一条 ⇒ 上下文被同一条消息一路堆高。
 * ⚠️ 窗不是永久封口：过窗仍命中就再试 —— 真正被打断的轮次需要被接走。
 */
const SAFETY_NET_DEDUPE_MS = 10 * 60 * 1000
const safetyNetLastInject = new Map<string, { at: number; turn: number | null }>()

/** 测试：清掉去重窗（进程级状态，用例之间必须复位） */
export function __resetSafetyNetDedupeForTest(): void {
  safetyNetLastInject.clear()
}

type SubagentVerdict = 'subagent' | 'trajectory' | 'unknown'

/** 只有 `.header` 在场才能判；不在场 ⇒ unknown（退回轨迹版并留记号）。 */
function sessionKindOf(value: unknown): SubagentVerdict {
  if (value === null || typeof value !== 'object') return 'unknown'
  const header = (value as { header?: unknown }).header
  if (header === null || typeof header !== 'object') return 'unknown'
  return isSubagentSession(value) ? 'subagent' : 'trajectory'
}

function agentSessionKindOf(agent: unknown): SubagentVerdict {
  if (agent === null || typeof agent !== 'object') return 'unknown'
  const fromSession = sessionKindOf((agent as { session?: unknown }).session)
  return fromSession !== 'unknown' ? fromSession : sessionKindOf(agent)
}

interface HostSessionQueryLike {
  observeSession?: (id: string, options?: { signal?: AbortSignal }) => Promise<unknown>
}

interface HostSubagentsLike {
  sendMessage?: (
    sender: unknown,
    targetId: string,
    content: Array<{ type: 'text'; text: string }>,
    options: { signal: AbortSignal },
  ) => Promise<unknown>
}

interface SessionHeaderLike {
  id?: string
  origin?: string
  parentSession?: string
}

/** 释放 `observeSession` 的 observation lease（Symbol.dispose；取不到符号则跳过）。 */
function disposeObservation(obs: unknown): void {
  if (obs === null || typeof obs !== 'object') return
  const sym = (Symbol as unknown as { dispose?: symbol }).dispose
  if (sym === undefined) return
  const fn = (obs as Record<PropertyKey, unknown>)[sym]
  if (typeof fn === 'function') fn.call(obs)
}

/**
 * 会话头读取（判 subagent 身份与追 `parentSession` 链）：载入的会话直接用内存头，
 * 冷会话走宿主 `sessionQuery.observeSession`（不改载入状态）。
 */
function createSessionHeaderReader(ctx: unknown): (id: string) => Promise<SessionHeaderLike | null> {
  const sq = hostService<HostSessionQueryLike>(ctx, 'sessionQuery')
  return async (id: string) => {
    try {
      const loaded = hostSessions(ctx)?.get?.(id) as { header?: SessionHeaderLike } | undefined
      if (loaded?.header !== undefined && typeof loaded.header === 'object') return loaded.header
    } catch {
      /* 内存头读不到 ⇒ 走冷观察 */
    }
    if (typeof sq?.observeSession !== 'function') return null
    let obs: unknown
    try {
      obs = await sq.observeSession(id)
      const header = (obs as { header?: unknown } | undefined)?.header
      return header !== null && typeof header === 'object' ? (header as SessionHeaderLike) : null
    } catch {
      return null
    } finally {
      try { disposeObservation(obs) } catch { /* 释放失败不阻断 */ }
    }
  }
}

/**
 * subagent 续跑的宿主正路：`sessionController.resolveAgent` 对子会话直接拒绝（归 subagent routing），
 * 必须经所在子智能体树的**活树根**调 `subagents.sendMessage(rootAgent, childId, …)` 冷恢复并唤醒它。
 */
async function deliverSubagentContinuation(
  ctx: unknown,
  agents: { get?: (id: string) => unknown } | undefined,
  sc: { resolveAgent?: (id: string) => Promise<{ agent?: unknown; error?: string }> } | undefined,
  hit: { sessionId: string; turn: number | null; pendingTools: string[] },
  rootId: string,
): Promise<{ ok: boolean; how?: string; error?: string }> {
  const subagents = hostService<HostSubagentsLike>(ctx, 'subagents')
  if (typeof subagents?.sendMessage !== 'function') {
    return { ok: false, error: '宿主 subagents 服务不可用（无 sendMessage）' }
  }
  let rootAgent = agents?.get?.(rootId)
  if (rootAgent === undefined) {
    if (typeof sc?.resolveAgent !== 'function') {
      return { ok: false, error: `树根 ${rootId} 未载入且无 sessionController` }
    }
    try {
      const out = await sc.resolveAgent(rootId)
      if (!out?.agent) {
        return { ok: false, error: `树根 ${rootId} 冷载入未返回 agent: ${String(out?.error ?? '未知原因')}` }
      }
      rootAgent = out.agent
    } catch (err) {
      return { ok: false, error: `树根 ${rootId} 冷载入失败: ${err instanceof Error ? err.message : String(err)}` }
    }
  }
  const text = buildSubagentContinueText(hit.sessionId, hit.turn, hit.pendingTools)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 30_000)
  try {
    await subagents.sendMessage(rootAgent, hit.sessionId, [{ type: 'text', text }], { signal: controller.signal })
    return { ok: true, how: `subagent-delivery(root=${rootId})` }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  } finally {
    clearTimeout(timer)
  }
}

export async function runInterruptedSafetyNet(
  ctx: unknown,
  root: string,
  log: string[],
  s0: WakeSchedulerTickInfo,
): Promise<Set<string>> {
  const injected = new Set<string>()
  // 🔴 **A106：本拍编号 —— 必须先取，且要分清是哪一种拍**
  //
  // `wakeSchedulerState().ticks` = **已完成**拍数（工厂在 body 之后记账）⇒ 此刻是第 `ticks+1` 拍。
  // ⚠️ 这与 guard 程序自己记的 `tick`（当前拍，1-based）**是同一个口径**，别混：
  //    ACC 的 `cro-wake-log.log` 里 `tick=` 记的是 `ticks`（0-based 已完成数），
  //    于是**同一事件在两处差 1** —— 这是历史事实（见 D226 的配套），本次不改格式，
  //    只在兜底的日志里**把两者都写出来**（`tick=N(当前第 N+1 拍)`），让读的人不必自己换算。
  const tickNow = s0.ticks + 1
  // "刚启动窗口"= 第 2~3 拍（与 CRO 触发器同口径）；用来标注这行日志属于哪一种拍。
  const phase = tickNow <= 1 ? '启动首拍' : tickNow <= 3 ? '刚启动窗口' : '常规 tick'
  const tickTag = `tick=${s0.ticks}(当前第${tickNow}拍·${phase})`

  try {
    const agents = hostAgents(ctx) as { get?: (id: string) => unknown } | undefined
    const sc = hostService<{
      resolveAgent?: (id: string) => Promise<{ agent?: unknown; error?: string }>
    }>(ctx, 'sessionController')

    /**
     * 🔴 **A105：live 排除的粒度 =「此刻有没有在跑」，不是「宿主认不认识它」。**
     *
     * 修前：`collectLiveSessionIdsForSafetyNet` 取的是 `hostSessions(ctx).list()`
     * ⇒ 那是**载入状态**（会话对象在本进程里），**不是**轮次状态 ⇒
     * 一条「已载入、但上一轮被重启打断」的会话会被**误排除**，
     * 而那恰恰是**最该被接走**的一类（2026-10-23 实测：这正是那次 13 分钟盲窗的形状）。
     *
     * ⇒ 现在与权威 `interrupted` 动作**用同一个取数口**（`listRunningSessionIds`），
     *   两处对"在跑"的认知**不可能再不一致**（A105 的全部目的就是这一条）。
     */
    const liveIds = new Set<string>(listRunningSessionIds(Date.now()))
    /**
     * 🔴🔴 **2026-12-16（owner 报障：「中断续跑在没事时也反复注入」）**：
     * 上面那张表只由 `agent/status=running` **一次性置位**，且 `TURN_TTL_MS`（30 分钟）到期即删
     * —— 而 `agent/status` **只在状态跃迁时发**（D244 已写死这条宿主义）。于是**一轮连着跑超过
     * 30 分钟**（实测 turn 7：19:28 起、已 51 分钟 / 295 步）之后，表里就没有它了 ⇒ 扫描把这
     * 条**正在跑的轮**读成「开了没收」（形态 B）⇒ 每拍注入一次 continue，把正在干的活反复打断。
     *
     * ⇒ 补一路**不会被时间作废**的权威：宿主自己的 `agent.status`（D243 已认它是唯一权威：
     * `phase.kind === idle|maintenance` 才是空闲，其余皆 running）。
     * ⚠️ 只能对**已载入**的会话查到（`sessions.list()`）；未载入的会话本来就不可能在跑。
     */
    for (const s of hostSessions(ctx)?.list?.() ?? []) {
      const id = s.id ?? s.header?.id
      if (typeof id !== 'string' || id === '') continue
      const a = (agents?.get?.(id) ?? undefined) as { status?: unknown } | undefined
      if (a?.status === 'running') liveIds.add(id)
    }

    const projectDir = `${sessionsRootDir()}/${projectDirNameForCwd(root)}`
    const scan = await scanInterruptedSessions(projectDir, { liveIds })

    /**
     * 🔴 **A106：无命中也要出声**（`ok`/`fail`/`not-ready`/`no-wake` 之后缺的第五格）。
     *
     * 修前这里 `return`，**一行都不写** ⇒ 宿主日志里没有任何「中断兜底」字样 ⇒
     * **「我扫了、没东西」与「我没被跑」在读数上完全一样**（D216 同族第四次）。
     * ⇒ 判据同 A102：**可以不出声地判"没事"，但"判过"本身要留痕**。
     * ⚠️ 密度很低（每 tick 一行，5min 一次），且**必须带拍号与扫描读数**，
     *   否则又是一堆分不清是哪一拍的日志行（guard 明确要求）。
     */
    if (scan.sessions.length === 0) {
      log.push(
        `· ${root}: 中断兜底 ${tickTag} → 扫 ${scan.scanned} 个 · 命中 0` +
          ` · 排除在跑 ${liveIds.size} 个 · 跳过 ${scan.skipped} ⇒ 无需注入`,
      )
      return injected
    }

    /** textFor 在 resolveAgent 之后才被调用；用 Map 把判定带回日志行（失败路径缺省 unknown）。 */
    const kindByHit = new Map<string, SubagentVerdict>()
    const resumeOne = createResumeOne({
      agents,
      sessionController: sc,
      textFor: (agent, hit) => {
        const fromHost = sessionKindOf(hostSessions(ctx)?.get?.(hit.sessionId))
        const kind = fromHost !== 'unknown' ? fromHost : agentSessionKindOf(agent)
        kindByHit.set(hit.sessionId, kind)
        return kind === 'subagent'
          ? buildSubagentContinueText(hit.sessionId, hit.turn, hit.pendingTools)
          : buildContinueText(hit.sessionId, hit.turn, hit.pendingTools)
      },
      // 🔴 **DII M2 · 注入点 #14**（2026-11-04）：工厂里改走 `toMessage(makeInjection(...))`。
      //    ⚠️ **通道不在这里选** —— 本工厂只负责"造消息"，真正选 steer/followup 的是
      //    `createResumeOne` 内部（它有"steer 优先、失败退回 followup"的逻辑）。
      //    ⇒ 这正是 I3 的实例：同一个 `delivery` 意图在不同分支落不同通道。
      makeMessage: (text) =>
        toMessage(
          makeInjection({
            origin: 'acc',
            form: 'notice',
            summary: '中断兜底继续',
            text,
            delivery: 'wake-now',
          }),
        ),
    })

    log.push(
      `· ${root}: 中断兜底 ${tickTag} → 扫 ${scan.scanned} 个 · 命中 ${scan.sessions.length}` +
        ` · 排除在跑 ${liveIds.size} 个`,
    )
    const readHeader = createSessionHeaderReader(ctx)
    for (const hit of scan.sessions) {
      try {
        // 同轮去重：窗内已成功注入过同一轮 ⇒ 不再重复塞一条进上下文（见 SAFETY_NET_DEDUPE_MS）
        const prev = safetyNetLastInject.get(hit.sessionId)
        if (prev !== undefined && prev.turn === hit.turn && Date.now() - prev.at < SAFETY_NET_DEDUPE_MS) {
          log.push(
            `· ${root}: 中断兜底 ${hit.sessionId}（turn ${hit.turn ?? '?'}）→ 跳过（${SAFETY_NET_DEDUPE_MS / 60000} 分钟内已注入过同一轮）`,
          )
          continue
        }
        let subagentRootId: string | null = null
        try {
          subagentRootId = await resolveSubagentRootId(hit.sessionId, readHeader)
        } catch {
          subagentRootId = null
        }
        const out = subagentRootId !== null
          ? await deliverSubagentContinuation(ctx, agents, sc, hit, subagentRootId)
          : await resumeOne(hit)
        if (out.ok) {
          safetyNetLastInject.set(hit.sessionId, { at: Date.now(), turn: hit.turn })
          injected.add(hit.sessionId)
        }
        /**
         * owner 2026-12-22：「轨迹异常自动恢复遇到 goal 要自动续」。
         * 续跑注入成功后，若这条会话的宿主 goal 是 active 且 disarmed（重启后 agent 新建
         * 即 disarmed）⇒ 调解决服务 `goals.resume` 重新武装，让 goal-round-driver 接着跑。
         * 只对非 subagent 的续跑路径（goal 只挂在顶层会话上）；rearm 失败不反噬注入结果。
         */
        if (out.ok && subagentRootId === null) {
          try {
            const goalNote = describeGoalRearm(
              rearmActiveGoal(ctx, (out as { agent?: unknown }).agent),
            )
            if (goalNote !== null) {
              log.push(`· ${root}: 中断兜底 ${hit.sessionId} goal → ${goalNote}`)
            }
          } catch (err) {
            log.push(
              `· ${root}: 中断兜底 ${hit.sessionId} goal 处置抛错（已忽略）：${String((err as Error)?.message ?? err)}`,
            )
          }
        }
        const kind: SubagentVerdict = subagentRootId !== null ? 'subagent' : (kindByHit.get(hit.sessionId) ?? 'unknown')
        const kindNote =
          kind === 'subagent'
            ? `（subagent 会话${subagentRootId === null ? '' : ` · 树根 ${subagentRootId}`}）`
            : kind === 'unknown' ? '（subagent 判定不可得）' : ''
        log.push(
          `· ${root}: 中断兜底 ${hit.sessionId}（turn ${hit.turn ?? '?'}）${kindNote}→ ` +
            (out.ok ? `已注入（${out.how ?? '?'}）` : `未注入：${(out as { error?: string }).error ?? '未知'}`),
        )
      } catch (err) {
        log.push(`· ${root}: 中断兜底 ${hit.sessionId} 注入抛错（已忽略）：${String((err as Error)?.message ?? err)}`)
      }
    }
  } catch (err) {
    log.push(`· ${root}: 中断兜底 ${tickTag} 整体失败（已忽略，不影响既有链路）：${String((err as Error)?.message ?? err)}`)
  }
  return injected
}

/**
 * ⚠️ **2026-10-23 A105 已删除 `collectLiveSessionIdsForSafetyNet`。**
 *
 * 它取的是 `hostSessions(ctx).list()` =「宿主认不认识」，而 A105 的结论是
 * 判据必须是「**此刻有没有在跑**」。现在两处（本兜底与权威 `interrupted` 动作）
 * 都走 `listRunningSessionIds()` —— **同一张表、同一个口径**，不可能再打架。
 *
 * 🔴 后人若要"把 live 表也加回来做双保险"：**不要** ——
 *    `live ∧ ¬running` 恰是「已载入、但上一轮被打断」那一类，**它最该被接走**；
 *    加回来就是把最该救的那一格重新排除掉。
 */
