/**
 * wake/scheduler.ts — 认知轨迹唤醒调度器（D58/D59/D60；S142 2026-09-13）
 *
 * 一个**中心调度器**（60s tick，2026-11-02 owner 令「整体都是 60 秒」），处理 CCC 唤醒注册表里
 * 到期的条目：把「未来时刻 + 一条 message」投递给目标认知轨迹，**fire-and-forget**
 * （无阻塞、无等待、无回执——发起方不 await，调度器不替模型结果负责）。
 *
 * 与 autopilot 的关系（D59）：**两个 tick 各自独立**。autopilot 是每 CCC 单例的
 * 周期自唤醒，逻辑一行不碰；本模块只处理注册表的一次性唤醒条目。
 *
 * 投递路径（P-1 证据链见 SESSION.md §30.6）：
 *  1. target（S### / 目录名）→ 目录名 + SESSION.md
 *  2. 目标 dsh 会话 id：`.bindings.json` 里绑定该目录名的会话（按绑定时间倒序，权威）
 *     → 回退：live 会话标题匹配
 *  3. agent：**live 优先**（`ctx.agents.get`）→ 冷会话走 `ctx.sessionController.resolveAgent`
 *     （宿主实现：live 优先 + resume 去重 + 由会话元数据恢复 preset）
 *     → `sessionController` 缺席 ⇒ 仅投递 live 目标，**不静默**（v1.39.3：**归为"环境未就绪"**
 *       而非"投递失败"，见 `WakeDeliveryResult.notReady` —— 启动那一拍早于懒服务就绪是常态）
 *  4. 投递：`agent.followup(...)`（"Queue an ordinary follow-up turn and wake the driver"）
 *
 * 守卫（2026-09-21 起**本钟无闸**）：🔴 **恒武装**——原 `wakeSchedulerEnabled` 已砍，
 * 本钟不再有「可被误关的开关」；旧配置残留该键**静默忽略**，且**不**回退 `autopilotEnabled`｜
 * CRO 阶段另有**独立**总闸 `croEnabled`（只停 CRO，**不影响**本注册表投递）｜
 * 补跑窗口 2h（超窗置 missed 留痕）｜同 tick 串行｜唤起后维持 live（人类可介入）。
 */

import type { UserMessage } from '@deepseek-ai/dsh-session'
import { hostAliveProbe } from '../trajectory/alive.js'
import { carrierState } from '../trajectory/bound.js'
import { registerDisposer } from '../host/effect.js'
import { listCccs } from '../kernel/ccc-roots.js'
import { toMessage, makeInjection, deliver } from '../kernel/injection.js'
import { createClock, type ClockOptions, type ClockRuntime } from './clock.js'
import {
  finalizeWake,
  loadWakeRegistry,
  purgeFinalizedWakes,
  splitDueWakes,
  updateWake,
  WAKE_CATCH_UP_MS,
  type WakeEntry,
} from '../trajectory/wake-registry.js'
import { acquireWakeAgent } from './agent.js'
import { createAndBindTarget, repairCarrierWorkspaceAttach } from './carrier-workspace.js'
import { resolveWakeTarget } from '../trajectory/wake-target.js'
import { buildWakeText, buildSendText } from './wake-texts.js'
import { runCroPhase } from './cro-phase.js'
import { runSidecarPhase } from './sidecar-phase.js'
import { runInterruptedSafetyNet } from './interrupted-net.js'
import { runQuietRebuildPhase } from './quiet-rebuild.js'
import { runLegacySweepPhase } from './legacy-phase.js'
import type { WakeDeliveryResult } from './types.js'

/**
 * ── 🔴 2026-09-25 I2 收敛（约束文档 §2.7 违反清单，L1 违反之一）────────────────
 * **`Context`（cordis）import 已清除**，本文件全部 `ctx` 参数类型 → `unknown`。
 *
 * 🔴 **本处是本清单上第三次「按文件整档」判错的实例**（前两次见 `kernel/ccc-roots.ts`
 * 与 `cro/turns.ts`）。本文件原被并进"**真依赖档**"，理由是"它用了 `Agent` 的
 * `followup`/`steer`"—— 但那证明的是 **`Agent` 是真依赖**，**不能顺带证明
 * `Context` 也是**。逐符号查证后：
 *   · `Agent` ⇒ ✅ **真依赖**（`followup`/`steer` **真被调用**；参与返回类型）⇒ **保留**。
 *   · `Context` ⇒ ❌ **纯透传档** —— 本文件 `ctx` 的**全部**去向是交给 L0 取数口
 *     （`hostAgents(ctx)` ／ `hostService(ctx,…)` ／ `listCccs(ctx)` ／
 *     `registerDisposer(ctx,…)`）或**转发给同文件内的其它函数**；
 *     🔵 **证据（可重跑）**：`ctx.` 在本文件**代码中 0 命中**（唯一命中在 :15 的注释里）。
 *     而上述四个被调方的签名**本就写作 `ctx: unknown`**（`host/access.ts` ／
 *     `host/effect.ts` ／ `kernel/ccc-roots.ts`）⇒ 该 import **未参与任何类型检查**。
 *   · 顺带化简 :145 的 `clockOpts.ctx as Context`（`ClockOptions.ctx` 本就声明 `unknown`）
 *     与 :322 的签名 —— 那两处 cast 都是**为了迁就一个没人需要的类型**。
 * ⇒ 🆕 **判据（第三次印证）**：**分档必须逐符号做**；"用了某个宿主类型"**不能**推出
 *   "这个文件的所有宿主 import 都是真依赖"。
 */

/**
 * 调度器**进程态**（诊断用，模块级 = 进程级，正是诊断对象）。
 *
 * 为什么需要它（R↓，2026-09-14 F 段缺陷）：调度器此前**没有任何可观测面**——
 * "条目为何一直是 pending" 只能靠反推。有了这几个字段，`acc-diag` 一次调用即可回答
 * "时钟是否武装 / 上次 tick 何时 / 为何跳过"。
 *
 * C6b（P2）：字段由 {@link ClockRuntime} 提供（**工厂那份**，字段名与语义一个字未改）；
 * 此处只把 `lastTickLog` 收为**必需**（本钟独有，autopilot 没有它——现状稿 §2.4）。
 */
type WakeSchedulerRuntime = ClockRuntime & { lastTickLog: string[] }

/**
 * 🔴 **本钟的全局闸已于 2026-09-21 砍掉**（所有者令逐字：「**send-later 的开关不再重要了，砍掉**」）。
 *
 * **为什么砍**（R↓）：唤醒已从"可选实验能力"长成**全容器的续接绳**（🔵 **术语说明，2026-09-23 补**：
 * **"绳" = 我们对自己用 `send-later` 给自己排的"定时叫醒"条目的俗称** —— 一条链每轮给自己排下一根，
 * 链才不断。本仓注释与 SESSION.md 沿用此说法，**它不是产品名、也不是宿主概念**）——S142/S151/S185 的链、
 * 跨轨迹投递、`send-now`/`send-later` 都走它。留一个"能被误关的开关"的**代价**是
 * "整条链静默停摆且无人告警"（本仓已实测过同族事故：闸关 6.6h 零 tick、断链 1 天 14 小时）；
 * 而**收益**只剩"关掉一个 5min unref 空检查"。⇒ **收益 < 代价，故删闸**（不是改为缺省开——是**没有这个键了**）。
 *
 * ⚠️ **兼容**：旧配置文件里残留的 `wakeSchedulerEnabled` **静默忽略**（无回退键、无告警噪声；
 * 与旧 `bootstrap` 段的处置先例一致）。**机制本身一行未动**（所有者："我说的只是开关"）。
 *
 * 历史（勿误读）：v1.34 S-1 曾把两闸解耦（周期自唤醒 `autopilotWakeEnabled` / 本钟 `wakeSchedulerEnabled`），
 * 理由是"关 auto-trajectory 不得连带关一次性唤醒"；随 ACC 侧 autopilot 于 v1.35.0 整段退场，
 * 两闸只剩本钟一座 ⇒ 现已整座移除。详见 `docs/04-lifecycle.md` §S-1 与 v1.44 CHANGELOG。
 */

/**
 * 🔴 **本钟的串行域**（C6b 硬约束）：`clock.chain` 是**本实例私有**的——
 * 与 autopilot 的串行链**零共享**。autopilot 每轮跑 CCC 偏见脚本可能阻塞数十秒，
 * 共用链会把一次性唤醒一起卡住（这正是 P1 被否、取 P2 的理由，见 SESSION §12.8②）。
 *
 * **为什么这里是模块级常量**（而不是 `registerWakeScheduler` 的局部量）：本钟的进程态是
 * **进程级可观测面**（`acc-diag` ①b / `containerClocks` 在读），且 `wakeSchedulerState()` /
 * `__resetWakeSchedulerStateForTest()` 是**公开导出**、可在未装配时被调用 ⇒ 实例必须**恒在**
 * （旧实现的 `schedulerRuntime` 也正是模块级常量）。装配只做 `clock.start()`。
 */
/** 本钟的装配项（`ctx` 由 {@link registerWakeScheduler} 在装配点填入） */
const clockOpts: ClockOptions<string[]> = {
  label: '认知轨迹唤醒调度器',
  ctx: undefined,
  events: ['session/created', 'serenity/settings-changed'],
  // 🔴 无闸（2026-09-21 砍掉 `wakeSchedulerEnabled`）：**恒武装**；
  //    `lastSkipReason` 只由 tick 内的真实原因写，如"无 CCC 可扫"。
  body: () => runWakeTick(clockOpts.ctx),
  logFrom: { prefix: '[serenity-hooks] 认知轨迹唤醒 ', lines: (lines) => lines },
  startLog: () => '[serenity-hooks] ✓ 认知轨迹唤醒调度器启动（60s tick）',
}
const clock = createClock(clockOpts)

/** 调度器进程态快照（只读）。
 *  ⚠️ `enabled` 对**本钟已无意义**（2026-09-21 起无闸 ⇒ 恒 `true`）；保留字段只为沿用工厂快照形状。
 *  "这轮为什么没被唤起"现在看 `armed` / `lastSkipReason`（tick 内真实原因）+ **CRO 闸**（见 `croEnabled`）。 */
export function wakeSchedulerState(): WakeSchedulerRuntime & { enabled: boolean } {
  return clock.snapshot() as WakeSchedulerRuntime & { enabled: boolean }
}

/** 测试用：复位进程态（避免用例间串味） */
export function __resetWakeSchedulerStateForTest(): void {
  clock.reset()
}

/**
 * 投递一条唤醒（fire-and-forget：`followup` 入队即返回，不等模型结果）。
 * @param ctx 插件上下文
 * @param root CCC 根
 * @param entry 唤醒条目
 * @returns 投递结果（写回 lastResult）
 */
export async function deliverWake(ctx: unknown, root: string, entry: WakeEntry): Promise<WakeDeliveryResult> {
  const target = resolveWakeTarget(root, entry.target)
  if (!target) return { ok: false, detail: `目标认知轨迹未命中（${entry.target}）` }
  const acquired = await acquireWakeAgent(ctx, root, target.dirName)
  if ('error' in acquired) return { ok: false, detail: acquired.error, notReady: acquired.notReady === true }
  try {
    // 🔴 **DII M2 · 注入点 #3**（2026-11-04）：改走 `deliver()`。
    //    `delivery:'next-turn'` ⇒ 通道由 deliver 选（followup），行为零变更。
    deliver(
      makeInjection({
        origin: 'acc',
        form: 'notice',
        summary: `到点唤醒（来自 ${entry.target}）`,
        text: buildWakeText(entry, target),
        delivery: 'next-turn',
      }),
      acquired.agent,
    )
  } catch (err) {
    return { ok: false, detail: `投递失败（${acquired.how}）: ${String((err as Error)?.message ?? err)}` }
  }
  return { ok: true, detail: `已投递 ${target.dirName}（${acquired.how}）` }
}

/**
 * 即时投递（`cognitive_trajectory send-now`）——与 `send-later`（预约）**共用取用通路**（`acquireWakeAgent`），
 * 区别只在**时刻**（现在 vs 未来）与**回执**（有 vs 无）：
 *   · `send-later`（原 `wake-later`）：未来时刻 + 一条 message → 落注册表 → 本文件的调度器到点投递（**fire-and-forget，无回执**）
 *   · `send-now`（原 `send-message`）：**此刻**把一条 message 递给目标 → **同步回执** → **不落注册表**
 *
 * **为什么冷路径落在这里（R↓，2026-09-16 所有者裁决）**：`addWake` 显式拒绝 `at ≤ now`
 * （"时刻必须在未来"——那是"**预约**"语义的地基，不许放宽）⇒ 即时投递**不能**靠一条
 * `at=now` 的注册表条目实现（那还会让调度器把一次性即时投递当 `pending` **每 tick 重试**）。
 * 必须直接走 {@link acquireWakeAgent}（live 优先 → `sessionController.resolveAgent` 冷载入）。
 * 这正对应所有者要的「**会话不活跃则等效于直接 wake**」：**同一条冷载入通路**，只是**不等 tick**。
 *
 * ⚠️ **承诺边界（不许含糊）**：回执只到「**已注入 / 已起轮**」（宿主调用未抛错），
 * **到不了**"目标已执行/已答复" —— 与 `deliverWake` 同一层。
 * 判"目标真的动了"必须用**文件级判据**（它自己的 SESSION.md），
 * **不得凭回执结案**（§12.B 的 `delivered ≠ 跑了一轮`）。
 *
 * 🔴 **v1.39.2 语义变更（S142 §0r，所有者 2026-09-17 令：「希望 send message 时不排队，
 * 可以直接作为提示词即时注入进去」）**：
 * 旧实现一律 `followup`（宿主注释：*Queue an ordinary follow-up turn*）⇒ 目标**正在跑轮次**时
 * 消息**排在轮次边界**（即旧文案的"不打断当前轮"）。现按宿主 `agent.status` 分流：
 *   · `status === 'idle'` ⇒ `followup`（宿主**同步**把 status 置 running ⇒ **立即起轮**，本就不排队）
 *   · 否则（在跑）      ⇒ **`steer`** —— **当场注入当前轮**，这才是"不排队"的关键路径
 * ⚠️ **fail-safe**：`steer` 抛错 ⇒ **退回 `followup`**：**宁可排队，不可静默丢消息**。
 * ⚠️ **只改 `send-now`**：`send-later`（{@link deliverWake}）**保持 `followup`** ——
 * 预约的本职是"到点唤起"，且在跑时排队不打断是它被实证验收过的行为，不顺手动它。
 *
 * **归属**：本函数放在调度器侧而非工具侧 —— "怎么把一句话送到一条轨迹"是**调度器的知识**，
 * 工具只该知道"有这个动作"。这样 `cognitive-trajectory.ts` 完全不碰调度器内部（v1.35.0 硬约束①：
 * `send-later` 链路**一行为不动**，本次改动 = **纯新增**）。
 *
 * @param ctx 插件上下文
 * @param root CCC 根
 * @param target `S###` 或 AGENT_SESSIONS 目录名
 * @param message 递送正文
 * @param sender 发起者轨迹标识
 * @returns 投递结果（**同步**返回给调用方）
 */
export async function sendToCognitiveTrajectory(
  ctx: unknown,
  root: string,
  target: string,
  message: string,
  sender: string,
  /** 🔴 2026-11-29：这条消息是否需要对方回话（owner 令「按 A 做成可选参数」，默认 false） */
  replyRequested = false,
): Promise<WakeDeliveryResult> {
  const t = resolveWakeTarget(root, target)
  if (!t) return { ok: false, detail: `目标认知轨迹未命中（${target}）` }
  let acquired = await acquireWakeAgent(ctx, root, t.dirName)
  let createdNote = ''
  if ('error' in acquired) {
    // 🆕 2026-10-16（owner 令，S142）：「目标没有活跃 dsh 会话 ⇒ 直接创建并注入」。
    //
    // 🔴 **为什么只给 `send-now` 开这条路（`send-later` 不开）**：
    //   两者的**语义不同**，因而对"目标不存在"的正当反应也不同 ——
    //   · `send-now` 是**主动递话**：发起者此刻就想让这条轨迹动起来。若目标从未被 `use` 过
    //     （`.bindings.json` 里一条记录都没有），**没有载体**正是它的常态，而不是错误。
    //     此时"建一条再投"是**完成用户意图**；报错等于把"你得先手动 use"的负担丢回发起者。
    //   · `send-later` 是**预约**：预约的语义前提是"那条轨迹**已经**存在且会被唤醒"。
    //     给一条**从未存在过**的轨迹预约定时消息，通常意味着**写错了名字** ——
    //     此时创建载体反而**掩盖**这个错误（用户以为排上了，其实指向一条空轨迹）。
    //     ⇒ ⛔ **本路径刻意不接进 `deliverWake`**（那是 `send-later` 的通路）。
    //
    // ⚠️ **本路径只在"无绑定记录"这一种情形下启用**：其余 error（含 `notReady` 环境未就绪、
    //    冷载入失败）**一律照原样返回** —— 那些不是"没载体"，而是"载体此刻取不到"，
    //    建新载体既解决不了问题、还会**制造第二条**（与"只留一条"冲突）。
    if (!acquired.notReady && acquired.noBinding === true) {
      // 🔴 **第 2 条守卫（owner 2026-10-20）**：**这条轨迹曾经有过载体 ⇒ 禁止再建新的**。
      //
      // 为什么不能只看 `noBinding`：它的判据是"绑定表里有没有**未退**条目"，
      // 而"条目被退掉"与"从未有过会话"在读数上完全一样 ⇒ 于是一条轨迹的载体退役后
      // 又长出一个新的（实测：S196 在同一分钟内出现第二个载体）。
      //
      // 新判据 = **轨迹目录里有没有交代**（`carrierState`）：
      //  · `never`    ⇒ 从未有过 ⇒ 允许自建（owner 认这是正当用例）
      //  · `occupied` ⇒ 有过，但那个会话现在不在 ⇒ **禁止自建**，如实报错
      //  · `live`     ⇒ 此刻有效（`acqired.noBinding` 与它矛盾 = 读数打架，同样不建）
      const carrier = carrierState(root, t.dirName, hostAliveProbe(ctx, root))
      if (carrier.state !== 'never') {
        const why =
          carrier.state === 'occupied'
            ? `该轨迹曾经由会话 ${carrier.sessionId} 承载，而它此刻不在了`
            : `该轨迹当前由会话 ${carrier.sessionId} 承载`
        return {
          ok: false,
          detail:
            `${t.dirName}：${why} ⇒ **拒绝自动新建载体**（一条轨迹至多一个载体）。\n` +
            `  · 要让它重新跑起来：把那个会话恢复，或用 trajectory rebuild 换代（显式 takeover）。\n` +
            `  · 不明所以就先 trajectory show ${t.dirName} 看它的交代文件。`,
        }
      }
      acquired = await createAndBindTarget(ctx, root, t.dirName)
      if ('error' in acquired) return { ok: false, detail: acquired.error }
      createdNote = `；目标原本无活跃 dsh 会话 ⇒ **已自动创建并绑定**一条（${acquired.how}）`
    } else {
      return { ok: false, detail: acquired.error }
    }
  }
  const agent = acquired.agent
  // 🔴 **DII M2 · 注入点 #4**（2026-11-04）：改走声明层。
  //    ⚠️⚠️ **本处是 I3 最真实的形态**：同一个 `delivery:'wake-now'` 意图，
  //    在**不同上下文**落不同通道（idle ⇒ followup，在跑 ⇒ steer，steer 失败退回 followup）。
  //    这正是「delivery 是意图、通道是实现」的教科书实例 —— 通道选择在下面逐分支进行，
  //    而**声明（六条轴）只有一份**。
  //    ⛔ 不要把它改成一个 `deliver()` 调用：`deliver` 只认单一通道，而本处**必须**逐分支试。
  const make = (): UserMessage =>
    toMessage(
      makeInjection({
        origin: 'acc',
        form: 'notice',
        summary: `即时消息（来自 ${sender ?? '未知'}）`,
        text: buildSendText(t, message, sender, replyRequested),
        delivery: 'wake-now',
      }),
    )
  // 🔴 v1.39.2（S142 §0r，所有者令「不排队、直接即时注入」）：见函数头部的语义变更说明。
  // 判据 = 宿主 agent 的 `status`（`trajectory/carrier.ts` 同款读法：`followup`/`steer` 会**同步**置 running）。
  //
  // 🔴🔴 **2026-10-21（owner 报「first-anchor 注入顺序倒了」，A96）：判据必须用「载体交到手上时」的状态，
  //    而不是「我们投完开场白之后」的状态。**
  //
  // 缺陷事实（两个独立会话实测一致）：真任务在 **turn 1** 就跑完了，而第二条 anchor 在 turn 2、
  // 开场白在 turn 3 才到 ⇒ 模型"先干活、后收到协作声明、再被要求重新锚定从头做"。
  //
  // 根因（确定性，不是竞态）：
  //   · `followup` 落 `next-turn`，**每个 turn 只认领 1 条**；
  //   · `steer` 落 `next-step`，**每个 step 边界整队认领**，而宿主 `claim()` **先取 next-step**；
  //   · 而本函数在自动建载体那条路上，**③b 已经投过开场白（followup ⇒ 同步置 running）**，
  //     ④ 才读 `agent.status` ⇒ 必然读到 running ⇒ 任务走 `steer` ⇒ 插到 anchor **前面**。
  //
  // ⇒ 修法：`createdNote !== ''` 就说明这条载体是**本次刚建出来的**（它是自动建分支唯一的赋值点）。
  //   对一条刚建出来的载体，`steer` 的语义前提（"目标在跑，把话插进当前轮"）**根本不成立** ——
  //   那个 running 只是开场白刚排队造成的假象。⇒ 一律走 `followup`，让 anchor 排在任务之前。
  //
  // ⚠️ **代价（明示，不隐瞒）**：任务从 turn 1 推到 turn 4（假① 短路 → 假② 短路 → 开场白 → 任务）。
  //   两个 turn 是短路（零 token），一个是开场白那次轻量调用。**这是"锚定先于干活"的对价。**
  const freshCarrier = createdNote !== ''
  const idle = freshCarrier || (agent as { status?: string }).status === 'idle'
  if (idle) {
    try {
      agent.followup(make())
    } catch (err) {
      return { ok: false, detail: `投递失败（${acquired.how}）: ${String((err as Error)?.message ?? err)}` }
    }
    return {
      ok: true,
      detail: `已即时投递 ${t.dirName}（${acquired.how}；${freshCarrier ? '刚建的载体 ⇒ followup 排队，锚定先于任务' : '目标空闲 ⇒ followup 立即起轮'}）${createdNote}`,
    }
  }
  try {
    agent.steer(make())
    return { ok: true, detail: `已即时注入 ${t.dirName}（${acquired.how}；目标在跑 ⇒ steer 当场注入当前轮）${createdNote}` }
  } catch (err) {
    // fail-safe：宁可排队，不可静默丢消息
    try {
      agent.followup(make())
    } catch (err2) {
      return {
        ok: false,
        detail: `投递失败（${acquired.how}）: steer 与 followup 均失败: ${String((err as Error)?.message ?? err)} / ${String((err2 as Error)?.message ?? err2)}`,
      }
    }
    return {
      ok: true,
      detail: `已投递 ${t.dirName}（${acquired.how}；steer 不可用 ⇒ 退回 followup）: ${String((err as Error)?.message ?? err)}${createdNote}`,
    }
  }
}

/**
 * 本 tick 要扫的 CCC 根集合（**并集**）。
 *
 * C2（S142 2026-09-15 Q5）：原实现是 `collectLiveCccs`——**只认 live 会话** ⇒
 * "完全冷掉的 CCC 不能自唤醒自己"（已知边界）。现改为 `ccc-roots.listCccs` 的并集枚举
 * （工作区注册表 ∪ 持久化会话 ∪ live 会话）：**没有 live 会话的 CCC 也会被扫到**。
 *
 * ⚠️ 边界（本步**只**改"枚举哪些 CCC"，**不改**"怎么找到要交付的 agent"）：
 * 把 message 交给某条认知轨迹仍必须靠 **live 会话**解析（见本文件
 * `acquireWakeAgent`）；无 live 会话时该 CCC 只是**被扫到、
 * 无交付对象** ⇒ `deliverWake` 返回 `无绑定会话记录…`，条目回 `pending` 并留痕。
 * 因此本函数**不得**让 tick 抛错（异常一律由调用方 tick 兜住，见 `runWakeTick` 的 try）。
 * @param ctx 插件上下文
 * @returns CCC 根列表（无任何来源 → `[]`）
 */
async function collectWakeCccs(ctx: unknown): Promise<string[]> {
  return (await listCccs(ctx)).map((e) => e.root)
}

/** 一次调度 tick：遍历已知 CCC → 到期项串行投递 / 超窗项置 missed；返回人读摘要 */
async function runWakeTick(ctx: unknown): Promise<string[]> {
  const log: string[] = []
  // 无 CCC 可扫：廉价空转（**不**改变"全局闸开即武装"的语义：武装在 startTimer，
  // 与有无 CCC 无关；此处只是本 tick 无事可做）
  const roots = await collectWakeCccs(ctx).catch((): string[] => [])
  if (roots.length === 0) {
    clock.noteSkipReason('无已知 CCC 可扫（等某个会话/工作区出现）')
    return log
  }
  clock.noteSkipReason(null)
  for (const root of roots) {
    // 🔴 存量清理（owner 2026-09-19 裁「直接删」，S142 §0Q 甲案）：
    //   本版上线前表里积压了 143+ 条**终态**记录（308 KB）。只改行为不清存量 ⇒ 文件不再涨但仍臃肿。
    //   **幂等**（无终态时空转不写盘）⇒ 放在每 tick 开头，天然自愈；不依赖"跑一次迁移"。
    const purged = purgeFinalizedWakes(root)
    if (purged.ok && purged.purged > 0) {
      log.push(`· ${root}: 清除 ${purged.purged} 条已结案记录（存量首清）`)
    }
    // 续 769 存量修复：未挂工作区的轨迹载体补挂（幂等，每 tick 顺手扫；无命中时零写）
    for (const line of await repairCarrierWorkspaceAttach(ctx, root)) log.push(line)
    // 遗留物扫除（方案稿 §3）：幂等、无命中时零写盘零日志；放在注册表读坏分支之前，坏 JSON 也照跑
    runLegacySweepPhase(root, log)
    const { registry, error } = loadWakeRegistry(root)
    if (error) {
      log.push(`✗ ${root}: ${error}`)
      // 🔴 注册表读坏**不连带停掉 CRO**（两者是**并列**的唤起来源，设计 §6.2）：
      //   以空表（= "无在办条目"）继续 CRO 阶段，否则一个坏 JSON 会让 CRO 也一起静默。
      await runCroPhase(ctx, root, [], log, wakeSchedulerState())
      await runSidecarPhase(ctx, root, log)
      await runQuietRebuildPhase(ctx, root, log, new Set())
      continue
    }
    const { due, expired } = splitDueWakes(registry, Date.now(), WAKE_CATCH_UP_MS)
    for (const e of expired) {
      // 🔴 owner 2026-09-19 裁「直接删」（S142 §0Q 甲案）：超窗 = 已结案 ⇒ **写终态后同一笔事务删掉**
      //    （原实现只置 `missed` 而**永不删** ⇒ 本表只增到 308 KB）。
      finalizeWake(root, e.id, 'missed', `超过补跑窗口（${WAKE_CATCH_UP_MS / 3_600_000}h）未投递`)
      log.push(`· ${root}: ${e.id} → missed（超补跑窗口，已清除）`)
    }
    // 串行投递：同 tick 多目标依次进行（防模型并发挤兑）——fire-and-forget 指不等结果，不是并行
    for (const e of due) {
      const res = await deliverWake(ctx, root, e)
      // 🔴 环境未就绪（`notReady`）**不计入条目**（2026-09-17 实测缺陷修复，S142 §0t）：
      //   不改 state、不动 attempts、**不写 lastResult**——因为这条"结果"不是投递的结果，
      //   而是"这次没轮到投递"。典型场景：`dsh web` 刚重启，启动那一拍跑在懒服务
      //   `sessionController` 就绪**之前** ⇒ 旧实现每次重启都给"到点条目"盖一条假失败，
      //   制造假告警（消息其实一个都没丢，下个 tick 就投成功了）。
      //   代价 = 该条目在本 tick 无痕迹；但**不丢信息**：真正超窗的条目仍由上面的
      //   `expired` 分支落 `missed` 留痕（那是**时间**判据，与「试过几次」无关）。
      if (res.notReady) {
        log.push(`· ${root}: ${e.id} → 跳过（宿主服务未就绪，下个 tick 再试；不计失败）`)
        continue
      }
      if (res.ok) {
        // 🔴 owner 2026-09-19 裁「直接删」：投递成功 = 结案 ⇒ 同一笔事务写终态 + 移除。
        //    审计由 SESSION.md / 工具输出承担（`wake/registry.ts` 既有注释承诺，本次做实）。
        finalizeWake(root, e.id, 'delivered', res.detail)
        log.push(`· ${root}: ${e.id} → delivered（已清除）`)
      } else {
        // 失败 ⇒ **仍在办**：保留行、记 attempts 与原因（不能删——否则等于静默丢唤醒）
        updateWake(root, e.id, { state: 'pending', attempts: e.attempts + 1, lastResult: res.detail })
        log.push(`· ${root}: ${e.id} → 重试（${res.detail}）`)
      }
    }
    // CRO 阶段（设计 §6.1：执行者 = 本调度器）：既有投递**之后**（见 `runCroPhase` 的排序理由）
    await runCroPhase(ctx, root, registry.entries, log, wakeSchedulerState())
    // Sidecar 阶段（docs/04-lifecycle.md）：常驻子进程的机械对账（启动 / 停止 / 变化重启）
    await runSidecarPhase(ctx, root, log)
    // 🔴 A104-C′：容器级中断兜底（**在所有轨迹级唤起来源之后**跑）
    //    —— 这样"某条轨迹已经叫过并恢复了"的会话，在扫描时已带 `turn/start` ⇒ 天然不重复。
    const safetyInjected = await runInterruptedSafetyNet(ctx, root, log, wakeSchedulerState())
    // quiet rebuild 阶段（owner 2026-12-19，实验性）：空闲经济重建 —— 放最后，避开刚被叫醒的会话
    await runQuietRebuildPhase(ctx, root, log, safetyInjected)
  }
  return log
}

/**
 * 装配调度器（index.ts apply 调用）：5min tick + 生命周期 disposer +
 * 会话出现/settings 变化时热启动（与 autopilot 同款触发面，互不干扰）。
 * @param ctx 插件上下文
 */
export function registerWakeScheduler(ctx: unknown): void {
  // ⚠️ 此处**不得**再判"有无 live CCC"（F 段缺陷修复，2026-09-14）：
  //   CCC 根当时**只能从 live 会话的 cwd 反推**（collectLiveCccs），而宿主刚重启时 live 会话
  //   必然为空（浏览器尚未重连）；更关键的是——**"恢复旧会话"不触发 `session/created`**
  //   （只有**新建**会话才触发），所以启动瞬间的这一次判定一旦落空，时钟就**永久不武装**，
  //   要等人类**新建**一个会话才恢复。
  //   实测证据（2026-09-14）：16:30Z 重启 → 次日 23:13Z 查得注册表条目超窗 6.6h 仍为
  //   `pending` / `attempts=0`（真跑过 tick 的条目必为 delivered 或 missed）⇒ 6.6h 零 tick。
  //   现改为「**全局闸开即武装**」：定时器恒在，每 tick 自行判定（无可扫 CCC 时廉价跳过）。
  //   代价 = 一个 unref 的 5min 空检查，远小于"时钟静默"的代价。
  //   🔒 C2（2026-09-15）**不许回退**这一条：源侧的"无 live 会话"已由并集枚举（ccc-roots）
  //   消掉一部分，但**武装门本身必须继续只判全局闸**——否则"恢复旧会话不触发事件"那条
  //   路径会再次让时钟永不武装。武装与"本次有无目标"是两件事，不得耦合。
  //   🔒 C6b（2026-09-15）该门已收进 `clock-runtime.createClock` 的 `start()`（硬约束二）。
  //   🔴 2026-09-21 更新：本钟**已不传 `gate`** —— `wakeSchedulerEnabled` 被砍 ⇒ **无闸恒武装**；
  //      上面那条"武装门只判全局闸"的原则因此**自动满足**（没有闸可判），但**理由不变**：
  //      武装**不得**与"本次有无目标"耦合。⚠️ CRO 的 `croEnabled` 是**另一层**（在 `runCroPhase`
  //      入口，不在时钟武装门）——**不得**混进本门。
  //   ⚠️ 同一条链上的另一条约束：tick **不预判"有无 CCC"**（C2 起 CCC 枚举为**并集**），
  //      "无 CCC 可扫"的廉价跳过下沉到 runWakeTick 内部并写 lastSkipReason 供 acc-diag 判读。
  clockOpts.ctx = ctx
  clock.start()
  registerDisposer(ctx, '认知轨迹唤醒调度器', () => clock.dispose())
}

// ── 入口兼容：各功能块拆到同目录模块，这里继续导出原先对外公开的符号 ──────────────
export { resolveWakeTarget } from '../trajectory/wake-target.js'
export {
  buildWakeText,
  buildSendText,
  buildCroWakeText,
  buildCroNoticeText,
  buildSidecarInjectText,
  buildQuietRebuildPrompt,
} from './wake-texts.js'
export {
  createAndBindTarget,
  repairCarrierWorkspaceAttach,
  __resetCarrierWorkspaceRepairForTest,
} from './carrier-workspace.js'
export { deliverSidecarInjection } from './sidecar-phase.js'
export { __resetSafetyNetDedupeForTest } from './interrupted-net.js'
export { __resetQuietRebuildLatchForTest, QUIET_REBUILD_MAX_PER_TICK } from './quiet-rebuild.js'
