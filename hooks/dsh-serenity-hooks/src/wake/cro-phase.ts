/**
 * wake/cro-phase.ts — CRO（Continuous Re-Occurrence）阶段：受控并发评估每条轨迹的 cro-rule 并按判定投递。
 */

import { join } from 'node:path'
import { hostname } from 'node:os'
import { sessionsRoot } from '../trajectory/core.js'
import { listBoundSessionIds, carrierState } from '../trajectory/bound.js'
import { hostAliveProbe } from '../trajectory/alive.js'
import { evaluateCro, listCroCognitiveTrajectories, listLegacyCroCognitiveTrajectories, readCroSnapshotInput, renderCroOutcome, resolveCroHostBinding } from '../cro/core.js'
import { markNotified, noticeKindFor, shouldNotify } from '../cro/failure-notice.js'
import type { NoticeKind } from '../cro/failure-notice.js'
import { runningSessionIdsWithHostStatus } from '../cro/turns.js'
import { appendCroWakeLog } from '../cro/log.js'
import { hostAgents } from '../host/access.js'
import { readSimpleSettings } from '../surface/settings.js'
import { toMessage, makeInjection, deliver } from '../kernel/injection.js'
import { acquireWakeAgent } from './agent.js'
import { resolveWakeTarget } from '../trajectory/wake-target.js'
import { createAndBindTarget } from './carrier-workspace.js'
import { buildCroWakeText, buildCroNoticeText } from './wake-texts.js'
import type { WakeDeliveryResult, WakeSchedulerTickInfo } from './types.js'
import type { WakeEntry } from '../trajectory/wake-registry.js'

// ── CRO（Continuous Re-Occurrence · 持续再发生；设计 `docs/04-lifecycle.md`，S142 §7.8）──
//
// 归属（所有者 2026-09-19 定）：**机制属 ACC，程序属 CCC**。本文件持有"调度"那一面：
// 每 tick 对**每条启用了 CRO 的轨迹**跑它自带的 `cro-rule.ts`（旧名 continuous-re-occurrence.ts
// 自 2026-12-09 起**不再执行**，只作为"该改门了"的信号），按它的判定投递。
// **ACC 只 spawn，从不 import** 用户的 TS（设计 §2.3 B 案）。

/**
 * 投递一条 CRO 唤起（**fire-and-forget**，与 `deliverWake` 同层）。
 *
 * · **取用通路复用** {@link acquireWakeAgent}（live 优先 → 冷载入）：这是调度器侧唯一的
 *   "怎么把一句话送到一条轨迹"的知识 ⇒ 不另立第二条（设计 §9-2 的倾向：复用投递面）。
 * · 🔴 **不落唤醒表**（设计 §6.3）：CRO 是"**持续判定**"，不是"**某个未来时刻**"。
 *   落表会给 §0Q（投递即删、表只保在办）**增加一个新的写入源**。
 * · 用 `followup`（不用 `steer`）：CRO 由**调度器**发起，与 `send-later` 同层；
 *   `steer`（当场注入当前轮）是 `send-now` 的语义 —— 那是人类/agent 的**即时动作**。
 * · 🔴 **失败不回滚、不重试**（与条目投递不同）：下一 tick 会**重新判定**——
 *   CRO 的判据是"情况"，不是"这条消息还没送出去" ⇒ 自愈来自**重判**，不来自重投。
 * @param ctx 插件上下文
 * @param root CCC 根
 * @param dirName 目标轨迹目录名（= CRO 只能唤起**自己**，设计 §9-8 的倾向）
 * @param prompt 唤起提示词
 * @param reason 判定理由
 * @returns 投递结果（进 tick 日志；**不写注册表**）
 */
async function deliverCroWake(
  ctx: unknown,
  root: string,
  dirName: string,
  prompt: string,
  reason: string | null,
): Promise<WakeDeliveryResult> {
  const mdPath = join(sessionsRoot(root), dirName, 'SESSION.md')
  let acquired = await acquireWakeAgent(ctx, root, dirName)

  /**
   * 🔴 **载体自举（2026-10-23，guard 实测报障后补）**
   *
   * ## 缺陷（真实代价）
   *
   * 一条「**生来就是为了被自己的 CRO 叫醒**」的轨迹，**第一次自唤醒在物理上不可能**：
   * 它是程序化 `create` 出来的 ⇒ 没有载体 ⇒ `noBinding` ⇒ 投递被拒
   * ⇒ **恰恰在最需要被叫醒的那一刻没有载体可注入**。实测证据：
   * `cro-wake-log.log` 首行 `fail ... 无绑定会话记录`，而**那一轮的 CRO 判定完全正确**。
   *
   * ## 为什么可以自举，以及它与 `send-now` 的分支差在哪
   *
   * `send-now` 的自举理由是「完成一次**人/agent 的**意图」；CRO 是**每 5min 自动重判**，
   * 若照搬会有「**载体爆炸**」风险。故本路径**多一道闸**：
   *
   * - 只认 `carrierState === 'never'`（**从未有过载体**）⇒ 建一次；
   * - `occupied`（有过但那个会话不在了）⇒ **一律不建**，如实报错。
   *
   * ⇒ 自举**至多发生一次**（建完就有 `current.dsh_session_bind`，此后 `carrierState` 不再是 `never`）。
   * 这正是 `carrierState` 那道守卫的语义，与 `send-now` 共用同一条判据（不另立）。
   *
   * ⚠️ 只处理 `noBinding`；`notReady`（启动窗口）与冷载入失败**照原样返回** ——
   * 那些不是"没载体"，建新载体解决不了且可能制造第二条。
   */
  if ('error' in acquired && acquired.noBinding === true) {
    const carrier = carrierState(root, dirName, hostAliveProbe(ctx, root))
    if (carrier.state === 'never') {
      const created = await createAndBindTarget(ctx, root, dirName)
      if (!('error' in created)) {
        acquired = created
        console.log(
          `[serenity-hooks] CRO 载体自举：${dirName} 从未有过载体 ⇒ 已自动创建并绑定（${created.how}）`,
        )
      }
    } else {
      /**
       * 🔴 **拒绝自举时必须指名是哪一半**（D186：守卫可以拒绝，但不许不出声）。
       *
       * 若照原样把 `acquireWakeAgent` 的 `noBinding` 文案透传出去，`cro-wake-log` 里
       * 「`current.dsh_session_bind` 不存在或无有效会话」**两种状态长得一模一样**：
       *   · `never` —— 那条轨迹**生来就没有载体**（本次已自举，不会走到这里）；
       *   · `occupied` —— **有过载体、那个会话现在不在了**（本分支拒绝自建）。
       * ⇒ 读日志的人分不出"该去救那个会话"还是"该去查为什么没建起来"，
       *   而这正是本仓反复付代价的那类缺陷（D131：不靠一句话给状态命名，但**状态不同必须说出来**）。
       */
      acquired = {
        error:
          carrier.state === 'occupied'
            ? `CRO 唤起未投递：${dirName} 曾经由会话 ${carrier.sessionId} 承载，而它此刻不在了` +
              ` ⇒ **拒绝自动新建载体**（一条轨迹至多一个载体，而 CRO 每 5min 重判一次，自建会让载体反复膨胀）。\n` +
              `  · 要恢复：把那个会话救回来，或用 trajectory rebuild 显式换代（takeover）。`
            : `CRO 唤起未投递：${dirName} 的载体声明指向会话 ${carrier.sessionId}，` +
              `它按探针**仍可用**，而选人路径却报"无绑定" ⇒ **两处读数打架，不新建载体**（先查绑定文件与归档集）。`,
      }
    }
  }

  if ('error' in acquired) return { ok: false, detail: acquired.error, notReady: acquired.notReady === true }
  try {
    // 🔴 **DII M2 · 注入点 #5**（2026-11-04）：改走 `deliver()`。
    //    `delivery:'next-turn'` ⇒ 通道由 deliver 选（followup），行为零变更。
    deliver(
      makeInjection({
        origin: 'acc',
        form: 'notice',
        summary: `CRO 唤起（${dirName}）`,
        text: buildCroWakeText(dirName, mdPath, prompt, reason),
        delivery: 'next-turn',
      }),
      acquired.agent,
    )
  } catch (err) {
    return { ok: false, detail: `CRO 投递失败（${acquired.how}）: ${String((err as Error)?.message ?? err)}` }
  }
  return { ok: true, detail: `已投递（${acquired.how}）` }
}

/**
 * CRO 阶段**受控并发**上限（2026-11-02 owner 令「整体节律 60 秒」的准入条件）。
 *
 * 🔴 为什么必须并发：CRO 每条 **spawn 一个子进程**，单条硬超时 60s（`cro/core.ts:68`）。
 *    修前 `for … await` 串行 ⇒ 最坏一拍 = N × 60s。实测 N ≥ 8（本机各 CCC 的并集，
 *    枚举走全机 CCC 并集）⇒ **最坏 480s**。
 *    节拍降到 60s 后，480s 一拍 = 积 8 拍，而拍子**排队不丢只积** ⇒ 调度器**静默永久追不上**。
 *    并发化把墙上时间从 `Σ` 降到 `max`（≈60s）。
 *
 * 🔴 为什么**不设成 8（全并发）**：
 *   · 每条是完整 `bun`/`node` 运行时（实测 `bun` 二进制 92 MB）⇒ 8 条同时起是几百 MB 尖峰；
 *   · 更危险的是**行为挤兑**：网络一恢复，8 条可能**同时**判 `wake` ⇒ 同时唤醒 8 条轨迹
 *     ⇒ 挤兑宿主模型配额。上限 4 把两者压住，仍足以把 480s 压到 2 轮 ≈120s。
 *
 * ⚠️ 调此值的判据：**保持 `ceil(N / 上限) × 单条超时 < 节拍`** 才叫"跑得完"。
 *    60s 节拍、N=8、上限 4 ⇒ 2 × 60 = 120s **仍大于 60s** ⇒ ⛔ 别以为并发调大就不需要跳拍。
 */
const CRO_CONCURRENCY = 4

/**
 * 受控并发跑一组异步任务（极小实现，**不引入依赖**）。
 *
 * 语义对齐 `Promise.allSettled`：**永不抛**，单条失败不影响其余（CRO 旁路容忍铁律）。
 * ⚠️ 结果按**原索引**回填 ⇒ 调用方按 `dirs` 顺序读时不会错配。
 */
async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let cursor = 0
  const width = Math.max(1, Math.min(limit, items.length))
  const runners = Array.from({ length: width }, async () => {
    for (;;) {
      const i = cursor
      cursor += 1
      if (i >= items.length) return
      results[i] = await worker(items[i]!, i)
    }
  })
  await Promise.all(runners)
  return results
}

/**
 * 单条轨迹在 CRO 阶段的结局标记（**并发体内只许返回标记，不许累加计数**）。
 *
 * · `host-skip` — 机器绑定未通过（**与"跳过"分开**：它不是异常，是本机不该跑它）
 * · `wake`      — 判定唤起且已尝试投递（投递成败另记流水，见 `appendCroWakeLog`）
 * · `quiet`     — 判定不唤起（`no-wake`）
 * · `skip`      — `skipped` ／ `disabled` 竞态 ／ 内部异常
 *
 * 🔴 为什么是标记而不是计数：并发体的累加会因交错而丢／重（JS 单线程不保证回调之间不穿插），
 *    事后统一 `filter` 统计才是可复算的。这是本阶段从串行改并发时唯一必须改的语义。
 */
type CroOneOutcome = 'host-skip' | 'wake' | 'quiet' | 'skip'

/**
 * CRO 阶段：本 tick 对**每条启用了 CRO 的轨迹**跑一次它自带的程序，按判定投递。
 *
 * ## 为什么放在既有投递**之后**（R↓）
 * · 既有条目（`send-later`）**有到点承诺** ⇒ 优先级天然更高；
 * · CRO 是"看着情况叫"，**晚一拍无成本**（tick 粒度本就是 5min）；
 * · ⇒ 铁律（设计 §5）：**CRO 的任何失败都不影响既有链路** —— 整段由调用方兜住，
 *   且**每条轨迹各自 try/catch**（一条坏程序不得连累同 tick 的其它轨迹）。
 *
 * ## 日志口径（刻意与既有投递不同）
 * "每 tick × 每条轨迹"都写一行 ⇒ 对"**常态是不唤起**"的 CRO 就是刷屏。
 * ⇒ 逐条只记 **唤起**（`reason` 进日志 —— 设计 §4.2 要求可重建）与 **跳过**（异常，必须看见）；
 *   **不唤起只进汇总行**（`唤起 x，不唤起 y，跳过 z`）。
 * ⚠️ **诚实标注**：因此"某条轨迹当轮**为何没叫**"**不进 tick 日志**（它在程序肚子里）。
 *    要完整的逐次判定审计，须**程序自己**写状态文件（设计 §3.3）——ACC 给不了。
 * @param ctx 插件上下文
 * @param root CCC 根
 * @param registry 本 tick 已载入的唤醒注册表条目（供快照的 `pendingWakes`；读坏时传 `[]`）
 * @param log 本 tick 的人读摘要（就地追加）
 * @param snap 调度器进程态快照（由调度器注入，避免本模块回引调度器）
 */
export async function runCroPhase(
  ctx: unknown,
  root: string,
  registry: WakeEntry[],
  log: string[],
  snap: WakeSchedulerTickInfo,
): Promise<void> {
  // 🔴 CRO 闸（2026-09-21 所有者令新增，缺省**开**）：关掉只影响**本阶段** ——
  //    `send-later` / `send-now` / 唤醒表投递**照常**（`cro/core.ts` 头注的承诺）。
  //    跳过**记一行**（否则"关掉 CRO 后轨迹不再被自编程唤起"这件事在 tick 日志里不可见 —— 同族缺口：
  //    "为什么这轮没唤起"必须可答）。
  if (readSimpleSettings().croEnabled === false) {
    log.push('CRO 阶段：已关闭（croEnabled=false）——既有唤醒投递不受影响')
    return
  }
  let dirs: string[]
  try {
    // 🔴 新旧两批都要扫：
    //    · 有 `cro-rule.ts` 的 ⇒ 正常评估；
    //    · **只有旧名**的 ⇒ 也要被扫到，否则它连"被门挡住"这件事都不会被告知，
    //      而门反馈的全部意义就是**让旧代码有人去改**（owner 2026-12-09）。
    dirs = [...new Set([...listCroCognitiveTrajectories(root), ...listLegacyCroCognitiveTrajectories(root)])].sort()
  } catch {
    return // 扫描失败 ⇒ 静默跳过本 tick 的 CRO（不影响既有链路）
  }
  if (dirs.length === 0) return // 常态（还没有轨迹写判据）：代价 = 一次 readdir
  const nowMs = Date.now()
  const s = snap
  const scheduler = { armed: s.armed, enabled: s.enabled, ticks: s.ticks, lastSkipReason: s.lastSkipReason }
  const agents = hostAgents(ctx)
  // 🔴 机器绑定（所有者令 2026-10-15「**CRO 必须指定绑定机器，否则不运行，唤醒器 检查这个**」）
  //    语义 = **只许这一台（白名单）＋ fail-closed**；键 = **机器名**（owner 裁「用 hostname 吧」）。
  //    取值**一次**（非每轨迹一次）—— 本进程的机器名在本次 tick 内不会变，且 `hostname()` 有系统调用成本。
  //    ⚠️ 判定本身在 `resolveCroHostBinding`；此处只负责取本机名与计数。
  const selfHost = safeHostname()
  // 🔴 2026-11-02（owner 令「整体节律 60 秒」）：**串行 → 受控并发**。
  //    计数器**不在并发体里累加**（那会因交错而丢/重）⇒ 每层返回一个标记，事后统一统计。
  const outcomes = await mapWithConcurrency(dirs, CRO_CONCURRENCY, async (dirName): Promise<CroOneOutcome> => {
    try {
      // 🔴 绑定门**在一切读数之前**：不是本机的轨迹，连快照都不必装配
      //    （既省掉 O(N) 次 stat，也避免"读了一堆再用不上"的浪费）。
      const verdict = resolveCroHostBinding(root, dirName, selfHost)
      if (!verdict.allowed) {
        // 🔴 逐条必须留痕，且**"没绑"与"绑给别人"文案必须分开** ——
        //    2026-10-15 的 `send-now` 事故就是"文案相同、原因不同"害排查指错方向
        //    （S142 §日志 续 129 / D134）。绑定这一层不许再造同一个坑。
        log.push(`· ${root}: ${dirName}: CRO 机器绑定未通过（${verdict.code}）：${verdict.detail}`)
        return 'host-skip'
      }
      // 🔴 2026-10-20（owner 裁决）：CRO 快照同样**必须**带探针 —— 否则已归档会话
      //    会作为候选载体进 `boundSessionIds`，CRO 的"有载体在跑"判断随之失真。
      const bound = listBoundSessionIds(root, dirName, hostAliveProbe(ctx, root))
      // 🔴 `running ≠ live`（设计 §3.2）：running 来自 `cro-turns` 的事件夹取 + TTL 兜底
      // 🔴🔴 2026-12-16（同中断兜底缺陷）：`TURN_TTL_MS` 到期 ≠ 不在跑 —— 长轮（>30 分钟）之后
      //    那张表里就没有它，CRO 于是读到「不在跑」⇒ 可能多排一次唤起。并上宿主自己的
      //    `agent.status`（不会随时间作废的那一路）。
      const running = runningSessionIdsWithHostStatus(bound, nowMs, agents as { get?: (id: string) => unknown } | undefined)
      const live = bound.filter((id) => Boolean(agents?.get?.(id)))
      // 本轨迹在办的唤醒条目 —— **只给摘要**（id/at/createdAt/createdBy），
      // **不给 message 正文**（设计 §9-7 的有界空间倾向：一条轨迹不该能读遍全容器）
      const pendingWakes = registry
        .filter((e) => e.state === 'pending' && resolveWakeTarget(root, e.target)?.dirName === dirName)
        .map((e) => ({ id: e.id, at: e.at, createdAt: e.createdAt, createdBy: e.createdBy }))
      const input = readCroSnapshotInput(root, dirName, nowMs, {
        boundSessionIds: bound,
        liveSessionIds: live,
        runningSessionIds: running,
        pendingWakes,
        scheduler,
      })
      const outcome = await evaluateCro(root, dirName, input)
      if (outcome.status === 'wake') {
        const res = await deliverCroWake(ctx, root, dirName, outcome.prompt, outcome.decision.reason)
        log.push(`· ${root}: ${renderCroOutcome(dirName, outcome)} → ${res.ok ? '已投递' : `投递未成功：${res.detail}`}`)
        // 🔴 ACC 侧流水（所有者令 2026-09-20「ACC 有必要进行 CRO 唤醒的日志记录」「失败成功都记录」）：
        // 落点 = **该轨迹目录**下的固定名文件（`cro/log.ts`），只留两日、写入时按窗裁剪。
        //
        // 🔴🔴 **2026-10-23 改判：`notReady` 从此也落盘**（guard 实测报障，owner 认这是最痛的点）。
        //
        // 旧注释写「`notReady` 不记（记了就是假失败）」，那半句**是对的**——
        // 它确实不是失败，**所以不能记成 `fail`**。但旧实现把"不能记成 fail"执行成了"整条不记"，
        // 于是得到的是**第三种更坏的东西：静默**。实测（guard 轨迹，真机日志）：
        //   · CRO 判定正确、`wake:true` 也发了；
        //   · 投递因 `sessionController` 未就绪而 `notReady`；
        //   · `cro-wake-log.log` **一个字都没有**（累计仍只有 1 行，来自更早的 noBinding）。
        // ⇒ 所有人看到的都是「CRO 没工作」，而真相是「CRO 工作了、投递被挡住」。
        //    **失败不可见比失败本身更坏**（D186：可以拒绝，但不许不出声）。
        //
        // ⇒ 修法 = **三态**：`ok` ／ `fail` ／ `not-ready`（`ok:false` + `notReady:true`）。
        //   不折成 `ok:true`（假成功），也不折成 `fail`（假失败）—— 这正是 `:171` 语义要的。
        // ⚠️ 另一条硬约束不变：**写流水失败绝不影响投递与既有链路**（设计 §5 铁律）。
        {
          const rec = appendCroWakeLog(
            root,
            dirName,
            {
              ok: res.ok,
              ...(res.notReady === true ? { notReady: true as const } : {}),
              detail: res.detail,
              tick: s.ticks,
              reason: outcome.decision.reason ?? null,
              prompt: outcome.prompt,
            },
            nowMs,
          )
          if (!rec.ok) {
            log.push(`· ${root}: ${dirName}: CRO 流水写入失败（已忽略，不影响投递）: ${rec.error}`)
          }
        }
        return 'wake'
      } else if (outcome.status === 'skipped') {
        log.push(`· ${root}: ${renderCroOutcome(dirName, outcome)}`)
        /**
         * 🔴 **判据坏了要通知轨迹本身**（owner 2026-12-09：
         * 「旧脚本也没必要兼容了。可以报错直接触发轨迹去改哦…一个由文件触发的门反馈」＋
         *  「cro运行报错则直接注入告知轨迹报错了 轨迹就会自己改好了」）。
         *
         * 旧行为只 push 一行日志 ⇒ 判据坏掉后**轨迹永远不知道**，而它正是唯一能修的人。
         *
         * 🔴 **走通知通道（`buildCroNoticeText`），⛔ 不走唤起模板**：
         * 唤起模板的第一句是「现在该唤起」，用它来送"你的代码坏了"是**一条假陈述**
         * （实测踩过：门反馈被包装成「本轨迹自带的 CRO 程序判定：现在该唤起」）。
         *
         * ⚠️ **节流**：坏判据每 60s 失败一次 ⇒ 不节流会刷爆。同一轨迹 6h 至多一次，
         * 落在 `cro-failure-notice.json`。写不进去不影响投递（旁路容忍铁律）。
         *
         * 🔴🔴 **两条通知各记各的桶**（2026-12-09 修，真机验收撞出的缺陷）：
         * 这里原先两处都传 `'failure'`，于是「该改门了」（`legacy`）与「你改错了」（`failure`）
         * **共用一个 6h 窗口** —— 而那恰好是会连着发生的两步：先收到门反馈、照提示改成
         * `cro-rule.ts`、但写错了 ⇒ 「你刚按我说的改、但改错了」这句话被门反馈的窗口吞掉。
         * 类型／注释／`cro-failure-notice.test.ts` 三处都声明了"各自记账"，
         * **但测试测的是函数本身，⛔ 不是调用点**（D338：测试的域 ≠ 缺陷的域）。
         */
        const noticeKind: NoticeKind = noticeKindFor(outcome.code)
        if (outcome.failureNotice && shouldNotify(root, dirName, nowMs, noticeKind)) {
          const kind =
            outcome.code === 'cro-legacy-gated' ? '判据是旧形态，已停止执行' : '判据执行失败'
          const text = buildCroNoticeText(kind, outcome.failureNotice)
          const res = await deliverCroWake(ctx, root, dirName, text, kind)
          log.push(
            `· ${root}: ${dirName}: CRO 通知已注入轨迹（${res.ok ? '已投递' : `投递未成功：${res.detail}`}）`,
          )
          if (res.ok) markNotified(root, dirName, nowMs, noticeKind)
        }
        return 'skip'
      } else if (outcome.status === 'no-wake') {
        /**
         * 🔴 **2026-10-23（A102）：`no-wake` 也落盘。**
         *
         * 修前这里**只累加计数**、一个字都不写该轨迹的流水 ⇒ 流水**永久停在上一次真唤起处**。
         * 实测后果（guard 轨迹，真机）：它的 `cro-wake-log.log` 停在 `01:40:55`，
         * owner 据此认为"守卫从那以后就没工作过"——而真相是它**此后每个 tick 都在被评估**，
         * 只是判定为"不打扰"。⇒ **「我判了、只是不叫」与「我根本没被评估」在读数上完全一样。**
         *
         * 判据同 D209：**可以不出声地判"不打扰"，但"判过"本身要留痕**。
         * 四态：`ok` ／ `fail` ／ `not-ready` ／ `no-wake`。
         *
         * ⚠️ 与 `wake` 分支同一条硬约束：**写流水失败绝不影响投递与既有链路**（设计 §5 铁律）。
         */
        {
          const rec = appendCroWakeLog(
            root,
            dirName,
            {
              ok: false,
              noWake: true,
              detail: outcome.detail,
              tick: s.ticks,
              reason: outcome.decision.reason ?? null,
            },
            nowMs,
          )
          if (!rec.ok) {
            log.push(`· ${root}: ${dirName}: CRO 流水写入失败（已忽略，不影响既有链路）: ${rec.error}`)
          }
        }
        return 'quiet'
      }
      // `disabled`：本不该出现（`dirs` 已按"文件在"筛过）⇒ 只可能是扫描后被删的竞态 ⇒ 静默
      return 'skip'
    } catch (err) {
      log.push(`· ${root}: ${dirName}: CRO 内部异常（已忽略，不影响既有链路）: ${String((err as Error)?.message ?? err)}`)
      return 'skip'
    }
  })
  // 🔴 统计在**并发结束之后**做（并发体内累加会因交错而丢/重，见上方注释）
  const hostSkips = outcomes.filter((o) => o === 'host-skip').length
  const wakes = outcomes.filter((o) => o === 'wake').length
  const quiet = outcomes.filter((o) => o === 'quiet').length
  const skips = outcomes.filter((o) => o === 'skip').length
  log.push(
    `· ${root}: CRO 评估 ${dirs.length} 条（唤起 ${wakes}，不唤起 ${quiet}，跳过 ${skips}` +
      `${hostSkips > 0 ? `，非本机绑定 ${hostSkips}` : ''}；并发上限 ${CRO_CONCURRENCY}）`,
  )
}

/**
 * 取本机机器名（**永不抛**）。
 *
 * `os.hostname()` 理论上可能抛（极少数环境）⇒ 这里兜底成空串。
 * ⚠️ **空串的后果是"全部不通过"**（`bound === self` 永不成立）⇒ 即 **fail-closed**，
 * 与所有者裁定同向（宁可都不跑，也不会"名字取不到就随便跑"）。
 * @returns 本机机器名；取不到 ⇒ `''`
 */
function safeHostname(): string {
  try {
    return hostname()
  } catch {
    return ''
  }
}
