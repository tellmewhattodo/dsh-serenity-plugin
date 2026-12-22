# 宿主 goal 的自动续跑与重建重提（host-goal-continuity）

- 发起：owner 2026-12-22（两条令：①「轨迹异常自动恢复，如果发现有 goal，要能自动继续掉」②「轨迹 rebuild 进行到 1000m 会话丢弃重建时，要能在新的会话把 goal 再重新建立（可以提示词，如果有 goal，则原文抄过去让新的会话自行建立）」）。
- 状态：**已实现**（dev `1.166.1-dev.10`，`trajectory/goal-continuity.ts`）。
- 代码：`src/trajectory/goal-continuity.ts` · `src/wake/scheduler.ts` · `src/trajectory/reconstruct.ts` · `src/trajectory/interrupted.ts`（`ResumeOutcome.agent`）· `src/host/contract.ts`（`goals` lazy 契约）。
- 验收判据：`tests/trajectory/goal-continuity.test.ts`（21 条）＋ `tests/wake-registry.test.ts` 的新增集成/反向用例。

## 1 宿主 goal 是什么（先说清才动手）

- `@deepseek-ai/dsh-goal` 的 `GoalService`（`ctx.goals`）：**一条会话至多一个当前 goal**，靠会话日志里的 `goal/change` 事件持久化；`ctx.goals.get(agent)` 返回 `GoalView`（`id/revision/objective/phase/roundsStarted/maxGoalRounds/activation`）。
- `phase` 是持久态（`active | paused | blocked | complete`）；`activation`（`armed | disarmed`）是**进程内**的继续资格 —— 进程重启/会话载入时 `agent/created` 一律置 `disarmed`。
- `tool-goal` 的模型工具 `create_goal` / `update_goal(edit|pause|resume|complete|blocked)` 有**执行期授权门**：`resume` 等要求**当前轮含 `source.kind === 'user'` 的直接人消息**（`tool-goal/src/authority.ts` 的 `hasDirectHumanInput`）。ACC 注入的消息是 `plugin:dsh-serenity-hooks` ⇒ 模型调 `update_goal resume` 必被拒。
- `goal-round-driver`：agent 空闲且 goal `active` + `armed` + 有剩余轮次时，自动排队下一轮 `goal_round`；**重载/恢复后从不自己武装**（宿主 README 逐字）。

## 2 1000m 是什么

`src/trajectory/reconstruct.ts` 的 `RECONSTRUCT_TOKEN_THRESHOLD = 1_000_000_000`（**累计输入 token 四桶全加**，owner 2026-11-06 裁）；`trajectory rebuild` 被模型调用时 ACC 机械检查：累计 ≥ 1e9 ⇒ 改道 **reconstruct**（`queueReconstruct`：turn 结束时新建 dsh 会话、绑同一轨迹、投继续锚点、归档旧会话）。Goal 按会话存储 ⇒ **新会话没有旧 goal**。

## 3 令 ①：中断兜底遇 goal 自动续

- 落点：`wake/scheduler.ts` 的 `runInterruptedSafetyNet`。续跑注入成功（`out.ok`）且非 subagent 路径后，用**刚投递的 agent**（`ResumeOutcome.agent`，新增字段）调 `rearmActiveGoal(ctx, agent)`。
- 判据（`rearmActiveGoal`）：
  - 读 `hostService(ctx, 'goals').get(agent)`；服务缺失/抛错 ⇒ `unavailable`（不阻断注入，只留日志）。
  - `phase !== 'active'` ⇒ `not-active`，**不调 resume**（paused 是人的暂停、blocked 是策略阻塞、complete 是已完成 —— 不推翻）。
  - `activation === 'armed'` ⇒ `already-armed`，不重复调（服务层会抛 already active and armed）。
  - `roundsStarted >= maxGoalRounds` ⇒ `exhausted`，不调（服务层会抛 exhausted）。
  - 其余 ⇒ 调 `goals.resume(agent, { id, revision })` 重新武装（服务层只要求 exact live agent + ref）。
- **为什么走 `ctx.goals.resume` 服务而不是让模型调工具**：见 §1 —— ACC 注入不是人消息，模型无授权。ACC 是轨迹生命周期拥有者，服务层没有工具授权门。
- 日志：`· <root>: 中断兜底 <sessionId> goal → <结果>`（`已重新武装 id@rN` / `未重新武装（phase=…）` / `未重新武装（轮次已用尽 …）` / `未重新武装（宿主 goal 服务不可用/读不到）` / `重新武装失败：…`；`no-goal` / `already-armed` 不印，不制造噪音）。
- 被否方案：**改 `update_goal` 工具授权**（改宿主 = 零改 DSH 破坏）；**自己注入「请调用 update_goal resume」**（会被工具授权拒）；**不武装只靠续跑消息**（不满足「遇到 goal 要自动续」）。

## 4 令 ②：reconstruct 新会话重提 goal

- 落点：`reconstruct.ts` 的 `queueReconstruct`（工具执行时、turn 结束前构建锚点）。查旧会话活 agent 的 goal（`readSessionGoalViaAgents(ctx, dshSessionId)` → `agents.get` → `goals.get`）。
- 若 `phase === 'active'` ⇒ `buildGoalRecreateLine(goal)` 生成一行插入继续锚点（在末尾「上一代归档」行之前）：
  `- Host goal to re-create in this session: the previous carrier had an active goal — in this first turn call create_goal(objective=<JSON 原文>, max_goal_rounds=<N>) (the carrier opening in this turn satisfies the direct-human authority check). Copy the objective verbatim; admitted goal rounds from the previous carrier do not carry over.`
- **为什么可行**：新会话第 1 轮同时收到继续锚点（`plugin` 注入）与**载体开场白**（`user-carrier.ts` 的 `kind:'user'` 模拟用户消息，`createAndBindTarget` 保证锚点在前、开场白在后、同一轮被 claim）⇒ 模型在首轮调 `create_goal` 能过 `hasDirectHumanInput`。
- `objective` 用 `JSON.stringify` 包：原文字节一个不少（引号/换行可原样读出），不与锚点 Markdown 结构打架；`maxGoalRounds=0`（旧宿主缺字段）则不输出 `max_goal_rounds`。
- 非 active（paused / blocked / complete）⇒ 不生成行（不把停滞 goal 复活）；没有 goal ⇒ 不生成行（不凭空造 goal）。
- 轮次预算：新 goal 从 `roundsStarted=0` 计，旧载体已用轮次不携带 —— 行里如实写明。
- 被否方案：**不提示**（goal 因按会话存储而丢失）；**ACC 直接 `goals.create(agent, …)`**（owner 令「让新的会话自行建立」；且提示词方案让新会话自己写首轮 goal 上下文）；**只带 objective 不带 max_goal_rounds**（改变用户设定的轮次上限）。

## 5 契约与降级

- `ctx.goals` 不进 dsp 的 `inject` 列表（可选能力）⇒ `host/contract.ts` 登记为 `access:'lazy'`、`required:false`，成员 `get` / `resume`，`callSites: ['trajectory/goal-continuity']`。
- 服务缺失 ⇒ 自动续不做动作（日志一行 `不可用`）、重建锚点不带 goal 行（`readSessionGoalViaAgents` 返回 null）。不阻断续跑注入、不阻断 reconstruct、不炸启动。
