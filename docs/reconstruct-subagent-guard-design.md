# 交接（reconstruct）遇未完成 subagent 的守卫（reconstruct-subagent-guard）

- 发起：owner 2026-12-23（群聊截图：轨迹执行过程中到了 1000m，但还有 subagent 未完成，这种情况要考虑到）＋ 裁定「如果 subagent 未完成不硬性重建就行了」。
- 状态：**已实现**（v1.166.2-dev.2；`src/trajectory/reconstruct-guard.ts`、`tools/cognitive-trajectory.ts` 改道分流、`trajectory/reconstruct.ts` `performReconstruct` 执行前再判；诊断 `deferred-subagents` / `guard-unknown` / `aborted-subagents` / `aborted-guard-unknown`；`host/contract.ts` `subagents` 登记 `listDescendants`）。
- **2026-12-26 修订（v1.166.7-dev.4）**：判据来源改为**先走进程内快路径**——`ctx.sessions.list()`（活会话）＋ `header.parentSession` 沿 `origin === 'subagent'` 的链判血缘，零磁盘；`sessions` 服务不可用／形状不符才回退 `subagents.listDescendants` 慢路径（保留 3s 超时）。
  - 触发：owner 截图（`2026-11-25--apaas-26930` 轨迹，89 个后代子代理全 `inactive`）——`trajectory rebuild` 走到 1000m 分流，守卫因 `listDescendants` 遍历 89 个后代目录（逐个 stat／读盘投影）超 3000ms 判 `unknown`，退回原地清空（`list_agents` 实测 `running=0`）。超时是判据来源的 I/O 形态，不是会话状态。
  - 等价性：宿主 `listDescendants` 的 `activity` 即 `sessions.get(id) !== undefined`（live 会话）；快路径用同一张表按 header 血缘筛本会话后代，判据同义。血缘链断（父会话不在 live 表）仍归 `unknown`（不误判 `none`）。
  - 反向取舍：`ctx.agents.list()` ＋ `agent.status === 'running'` 只覆盖「正在跑」，漏掉 idle 但仍驻留的后代会话（归档仍会经 `agent/pre-step` 拒绝其后继步骤）；`headers` 链把「驻留会话」也计入，与旧判据一致。
- 相关代码：`src/trajectory/reconstruct.ts` · `src/tools/cognitive-trajectory.ts` · `src/seams/cognitive-trajectory-lifecycle.ts`。
- 宿主依据：`@deepseek-ai/dsh-subagent/lib/types/archive-admission.js` · `.../types/list-children.d.ts` · `.../types/index.d.ts`（`listDescendants`）。

## 1 现象与根因（都已核过）

- `trajectory rebuild` 被调用（模型按 handover 提醒调用 / quiet rebuild 调度器注入后调用）时，`tools/cognitive-trajectory.ts` 的 `case 'rebuild'` 读 `tokenUsage` 四桶（`readTokenTotals`），累计 ≥ `RECONSTRUCT_TOKEN_THRESHOLD`（`1e9` = 1000m）⇒ `queueReconstruct`（`trajectory/reconstruct.ts`），否则 `queueRebuild`（原地清空）。
- 换代真正执行在 `agent/turn-stopping` 的 `performReconstruct`：建新会话并绑定（`createAndBindTarget` takeover）→ 锚点注入 → `scheduleArchiveOldSession`（2 s 后 `workspaceRegistry.archiveSession(old, {stopActivity:true})`，3 次有界重试）。
- 宿主行为（`dsh-subagent/archive-admission.js`）：`workspace/session-stop` 监听器对**仍在跑**的后代子会话逐个 `child.cancel({kind:'parent'})`；`agent/pre-step` 对祖先已归档的成员返回 `{kind:'reject'}`。
- ⇒ 归档旧会话＝**取消并封死**仍在跑的 subagent，其工作丢失。1000m 只是触发改道的门槛；问题在「换载体时没有看子会话」。

## 2 「未完成」的判据

- 唯一判据：该载体会话（`dshSessionId`）的后代里存在 `activity === 'running'` 的子会话。
- 材料来源（宿主公开服务，均为 lazy/optional）：
  - `subagents.listDescendants(rootSessionId, signal)` → `SubagentDescendantListEntry[]`：每行 `kind:'child'`（`activity: 'running' | 'inactive'`）或 `kind:'diagnostic'`（`corrupt | unsupported | unavailable`）。
  - 备选：`ctx.agents.list()`（`agent.status === 'running'`）＋ `parentSession` 链判定血缘（本仓已有 `resolveSubagentRootId` 的读头法）。
- 三态输出（**纯判定函数**，可单测）：`none`（无 running 后代）｜`running`（存在）｜`unknown`（服务缺失 / 读失败 / 诊断项 / 超时）。

## 3 方案（最小改动、只改一条分支）

1. 新模块 `src/trajectory/reconstruct-guard.ts`：`hasRunningSubagentDescendants(ctx, sessionId) → 'none' | 'running' | 'unknown'`。`listDescendants` 带短超时（≤3 s）；任何异常归 `unknown`；不抛。
2. **落点一：改道分流处**（`tools/cognitive-trajectory.ts` `case 'rebuild'`，`totals ≥ threshold` 的分支）：
   - `none` ⇒ 与现状逐字一致：`queueReconstruct`。
   - `running` ⇒ **不硬性重建**：改为 `queueRebuild`（原地清空：不新建载体、不归档旧会话、不 cancel 子会话）；返回的 instruction 明说「仍有 N 个 subagent 在跑（列 id） ⇒ 本次只做原地清空；累计仍超阈值，下次 rebuild 时若 subagent 已结束仍会改道 reconstruct」。
   - `unknown` ⇒ 同样走原地 rebuild（fail-safe：不知道有没有在跑的子会话时，两个方向只有「原地」不杀东西）；写诊断 `guard-unknown`。原地清空不改变累计量 ⇒ 下一次 rebuild 会重新判，不会「永远错过 reconstruct」。
   - 诊断：`.reconstruct-diag.json` 记 `deferred-subagents` / `guard-unknown`（含 cumulative 与在跑列表）。
3. **落点二：执行处再判一次**（`performReconstruct` 开头，`await` 可承受）：排队到 turn 结束之间可能新起子会话。此时 `running` ⇒ 丢弃 pending、登记 `aborted-subagents`、**不建新会话、不归档**，旧会话继续承载。
4. 契约：`host/contract.ts` 的 `subagents`（lazy/optional）成员表加 `listDescendants`，`callSites` 加 `trajectory/reconstruct-guard`；服务缺失 ⇒ `unknown` 路径（不是启动失败）。

## 4 为什么不是别的写法（被否）

- **干等 pending 直到 subagent 完成**：pending 有 10 分钟 TTL；父会话若不再有 turn-stopping，就没有重试点；且期间上下文压力未解。原地 rebuild 当场解除上下文压力，下一轮 rebuild 自然重判 reconstruct。
- **照旧 reconstruct，靠 subagent 的恢复机制**：宿主的归档已经 cancel 子会话、`agent/pre-step` 也拒绝已归档祖先下的步骤 ⇒ 恢复不可行。
- **交给模型自己看 subagent 状态再决定**：状态是机械事实，模型读到的是快照；且 1000m 分流本来就是 ACC 侧机械账（模型不必再多一个动作名）。
- **把阈值调高/取消 reconstruct**：不改根因；累计量对长会话必然触线。

## 5 验收判据（草案）

- 单测 `tests/trajectory/reconstruct-guard.test.ts`：`none` / `running` / `unknown` 三态；诊断行归 `unknown`；`listDescendants` 抛错或超时归 `unknown`。
- 分流判据：累计 ≥ 1e9 ＋ `running` ⇒ 走 `queueRebuild` 且 instruction 含 subagent 字样、`.reconstruct-diag.json` 有 `deferred-subagents`；≥ 1e9 ＋ `none` ⇒ 走 `queueReconstruct`（与现状一致）。
- 执行判据：`performReconstruct` 前 `running` ⇒ `archiveSession` 零调用、不新建会话。
- 变异靶：去掉 `running` 检查 ⇒ 红；把 `unknown` 当 `none` ⇒ 红；去掉执行处二次判 ⇒ 红。
- 回归：无 subagent 的轨迹、`none` 路径、goal 重提锚点（`docs/host-goal-continuity.md`）行为逐字不变。
