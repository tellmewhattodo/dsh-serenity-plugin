# 轨迹的 subagent 能力 — 定义 v1（草案，待 owner 审阅）

- 日期：2026-12-16
- 状态：**定义 v1 已获批（2026-12-16 22:23），按它实现中**——已定结论见 §14
- 需求来源：owner 2026-12-16 22:12 口述（逐字要点见 §0）；owner 22:23 五条批复见 §14

---

## 0. 需求来源（owner 原话要点）

> 「我对宿主的 subagent 设计不认同……宁静号的轨迹是强大的具有超长生命周期的，这使得编排式的
> subagent 互相通信变得并不必要。同时 subagent 并不是轨迹运行的一部分，只能是承担具体任务的简易
> 智能体……第一，subagent 自身的系统提示词要专门制作；其次 subagent 应当和轨迹本身有相同的 tool，
> 运行时共享身份；但不能代主 agent（也就是轨迹）与其它轨迹通信。主 agent 本身只能启动 subagent
> 和等待。宁静号的自动恢复机制应当能恢复 subagent；rebuild 机制对于 subagent 不应当起作用；
> subagent 应当使用原生上下文压缩。」

（本节是需求锚点；下文 §1~§12 把它展开成可验收的定义。）

---

## 1. 一句话定义

> **subagent = 轨迹为一件具体的事，临时派出的一个简易任务代理。**
> 它在轨迹的运行环境里干活（同一 CCC、同一套工具、同一条安全边界），干完把结果交回主 agent，
> 随即结束；它没有自己的身份、记忆与生命周期，**不是轨迹的一部分**，也不能代表轨迹对外说话。

---

## 2. 边界：是什么 ／ 不是什么

| # | 是 | 不是 |
|---|---|---|
| 1 | **一次性任务代理**：为一个边界清楚的任务被派出（目标、边界、验收判据、要带回的证据） | 不是「小号轨迹」、不是第二人格 |
| 2 | 跑在轨迹的运行时里（同 CCC、同工具、同守卫） | **不是轨迹的一环**：不是载体、没有 SESSION.md ／ name.md ／ trajectory.json ／ uid，不经轨迹清单，不进 `AGENT_SESSIONS/` |
| 3 | 可以把产出写进 CCC 文件（与主 agent 共享文件系统） | **不是记忆主体**：不写 SESSION.md ／ LOG ／ 决策表 |
| 4 | 主 agent 派它干活、收它结果 | **不是编队成员**：不能启动 subagent（无多级委派）、不能给任何人发消息；主 agent 也不能中途指挥它 |
| 5 | 以**自己的最终回复**作为交付物 | **不是对外发言人**：不能代表轨迹与其它轨迹通信（`trajectory send-now` ／ `send-later` 被拒）；不能做轨迹生命周期动作 |
| 6 | 用完即走 | **不参与轨迹生命周期**：rebuild ／ 归档 ／ 命名 ／ 置顶 ／ CRO ／ 唤醒注册表一律无关 |
| 7 | 独立上下文、宿主原生压缩 | **不是长期驻留者**：交回结果即结束；不提供「继续对话 / 可继续的子会话」 |

---

## 3. 为什么不用宿主默认设计（被否的形态）

宿主 `@deepseek-ai/dsh-subagent` 是**通用编排面**：具名子 agent（`lead`／`agent-N`）、子 agent 树与目录
（`list_agents`）、可继续的子会话、树内互发消息（`send_message`）、多级委派（`maxDepth`）、容量槽、
模型／预设选择（`list_subagent_models`）、多 provider（ACP / Codex / Claude Code / SDK）。

宁静号的实际与它冲突：

1. **协作单位是轨迹，不是会话。** 轨迹有长期身份、跨会话记忆、`send-now`／`send-later` 的投递通道与
   回执、CRO 与唤醒调度。让 subagent 互相通信 = 在轨迹之外再造一套「谁在等谁、谁该叫谁」的协调账簿
   ⇒ 与「单真相源」冲突。
2. **可继续的子会话 = 第二个会累积记忆的身份苗头。** 它没有 SESSION.md 承接连续性，看起来连续的
   记忆只会变成幻觉式连续。
3. **多级委派与编队是组织形态的复杂度**，其成本不由任务支付。

被否的两条轻做法：
- **A 什么都不改**（宿主默认）：代价就是上面三条，另加 §5 的错位提示词。
- **B 只写提示词约定**：无机械信号（模型可绕、无法验收）——与「判据要能证伪自己」冲突。
- **取 C**：提示词专属化 ＋ 工具面分流 ＋ 恢复／压缩／rebuild 三处对齐 ＋ §11 的可验收不变量。

---

## 4. 身份与运行环境（运行时共享身份）

1. **同一 CCC root**：subagent 的 cwd 继承主 agent（实测 = 该会话的 CCC 根）；
   路径守卫、写白名单、凭据硬名单、治理文件保护、黑名单、symlink 逃逸——与主 agent 走**同一咽喉**。
2. **同一安全模式与容器状态**：安全模式是容器级开关；它看到的工具面与主 agent 一致（除 §6.2 的专属禁令）。
3. **同一容器身份**：系统提示词里仍是同一个 `=== Serenity ACC ===`（ACC 版本 ／ CCC 名 ／ 根路径）
   ⇒ 它是「这条轨迹的运行时执行体」，不是另一个容器或另一个人。
4. **不共享**：轨迹章程（PROMPT.md ／ trajectory.json 约束）与 SESSION.md 身份——它不是载体，
   不读不写（现状即如此：未绑定 ⇒ `=== Serenity Session ===` 块为空）。
5. **既有守卫**：subagent 会话绝不能成为轨迹载体（`trajectory/bound.ts` 的 `origin === 'subagent'` 守卫，v1.103.0）。

---

## 5. 系统提示词（专门制作）

### 5.1 现状（实测，2026-12-16 22:2x，探测子代理回报）

- 它拿到的块标题：`Soul` ／ `ACC` ／ `Metaphor` ／ `Principles` ／ `EAP` ／ `CCE` ／ `Work Register` ／
  `Safe Mode` ／ `Localstore`（＋ system-reminder 带 skills 目录）。**没有 `Serenity Session` 块，也没有
  任何 subagent 专属块** ⇒ 今天 subagent 吃的是主 agent 的整份容器栈，只是绑定位自然为空。
- 还含对 subagent 错位的指令，逐字：「`SESSION.md is that trajectory's persistent body — the conversation
  is a temporary work copy.`」「`Before starting multi-step work, propose an existing or new AGENT_SESSIONS entry`」。
- 根因：`seams/system-prompt.ts` 的 `serenity-entry` 是**全局** section，装配时不区分会话身份
  （grep 无 `origin === 'subagent'` 判据）。

### 5.2 定义：subagent 的提示词 = 共享纪律的精简集 ＋ 专用块

**不是**把主 agent 提示词裁剪后给它；是单独装配。建议的块表（待确认点 Q1）：

| 块 | subagent | 依据 |
|---|---|---|
| Soul | ✓ | 同一艘船的第一句 |
| ACC 身份块（CCC 名、根；msm 指引） | ✓ | 共享身份 |
| Metaphor | ✗ | 讲容器隐喻，与一件具体任务无关 |
| Principles | ✓ | 质量与工作方式（含「交付前自问」） |
| EAP | ✓ | 输出质量判据 |
| CCE | ✗ | 连续性工程——subagent 没有连续性 |
| Work Register | ✓ | 表达／工作语域 |
| Safe Mode ／ Localstore | ✓ | 事实：工具面与环境边界 |
| home-serenity 入口 skill | ✗ | 导航／路由用 |
| 轨迹章程 PROMPT.md | ✗ | 轨迹是谁、按什么章程工作——主 agent 的事 |
| 会话锚点（SESSION.md / rebuild / ACK） | ✗（现状即空） | 轨迹运行体制 |
| 轨迹命名提示 ／ 重建提示 ／ 装饰块 | ✗ | 轨迹运行体制 ／ 装饰 |

### 5.3 专用块（`=== Serenity subagent ===`，文案草案）

```text
=== Serenity subagent ===

You are a one-shot task agent: a trajectory (through its carrier session) launched you to
get one concrete piece of work done. Put the result in your final reply — the parent sees
only that reply, never your process, tool output, or reasoning.

- The task is in your first message. Finish it, and state what you did with evidence
  (paths, line numbers, readings). If blocked, say what blocked it and what you tried.
- Your runtime is the trajectory's: the same CCC root (cwd), the same tools minus the
  subagent family and the trajectory-lifecycle commands, the same guards, safe mode and
  credential boundaries as the parent.
- You are not the trajectory: do not write SESSION.md or LOG files; do not create, bind,
  archive or rebuild trajectories; do not send messages to other trajectories.
- Never delegate again: you cannot start subagents and cannot message anyone.
- Your context is managed by the host's native compaction (it folds on its own); keep
  durable intermediate results in files under the CCC and give their paths.
```

---

## 6. 工具面

### 6.1 与主 agent 相同的那一层（不另做"简化版"）

`serenity_bash`（25 条命令）＋ `browser_slot` ＋ 宿主平台工具（read/write/edit/grep/glob/web_fetch/
web_search/skill/…）。实测 subagent 现有 23 个工具 = 主 agent 28 个 − 宿主只给 root 的 `timeline_*` 5 个；
这 23 个里包括 `serenity_bash`、`browser_slot`、文件与网络工具——与「相同的 tool」一致。

### 6.2 subagent 的专属禁令（隐藏 ＋ 执行口再拒）

| 对象 | 处置 | 为什么 |
|---|---|---|
| `subagent` ／ `subagent_fork` ／ `send_message` ／ `list_agents` ／ `list_subagent_models` ／ `wait_agent`（工具层） | **隐藏** | 无多级委派、无编队、无通信（实测这些它现在全都有 ⇒ 本次要切掉） |
| `trajectory` 写动词：`create` ／ `use` ／ `rebuild` ／ `archive` ／ `send-now` ／ `send-later` | **拒绝**（`COMMAND_DENIED`，126） | 不代轨迹对外通信；不碰轨迹生命周期 |
| `trajectory` 读动词（`list`／`show`／`resident`／`cro-guide`） | 默认**整条禁**（见 Q4） | 它用不上；少一条口径少一处漂 |

### 6.3 主 agent 侧：「只能启动和等待」

| 工具 | 处置 |
|---|---|
| `subagent`（启动一只任务代理） | 留 |
| `wait_agent`（等待／收结果） | 留（见 Q3） |
| `list_agents`（代理清单） | 留（owner 2026-12-16 22:5x 令；只读目录，不是通信通道） |
| `send_message`（中途指挥／继续对话） | **隐** |
| `list_subagent_models`（模型选择面） | **隐** |
| `subagent_fork`（带主上下文启动） | 默认砍（见 Q2）——fork 会把轨迹上下文复制进子会话，更像「轨迹运行的一部分」 |

**含义**：主 agent 与 subagent 的交互只有一次「启动 → 等 → 读结果」；没有第二次对话、没有中途 steer。

### 6.4 落点（现有机制）

- 工具可见性：`seams/guards.ts` 的 visibility sources（按 agent scope 的 deny/restrict）。现状「subagent
  一族不入任何表、常开」（owner 2026-11-06 令）⇒ 本次改成**按会话身份分流**的两个源：
  子会话隐 subagent 家族（7 个）；主会话隐 `subagent_fork`／`send_message`／`list_subagent_models`／
  `interrupt_agent`（4 个；`list_agents` 按 owner 22:5x 令保留）。
- 命令级禁令：`serenity-bash/service.ts` `preflight` 里对 subagent 会话加一份禁名列（与
  `trajectoryConstraintForSession` 的 `commands` 白名单并列，动作 = 命令名）。

---

## 7. 交互协议：一次委派 = 启动 → 等待 → 收结果

1. **任务书**（`subagent` 的 `prompt`）是它唯一任务来源：目标 · 边界 · 验收判据 · 要带回的证据
   （路径／行号／读数）· 必要的输入上下文。
2. **启动立即返回**（回执是它的名字）；它在独立上下文里跑。
3. **结果回传 = 完成通知 ＋ 它的最终回复**（宿主 settlement notice；主 agent 看不到过程）。
4. **不提供**：中途 steer、进度查询、看中间步骤、继续对话、撤回／中断（人可在宿主 UI 中断该会话，
   不是模型能力）。
5. **并发**：允许多只互相独立的 subagent 同时跑（它们之间不能通信，结果各自回）；容量沿用宿主默认
   `maxActiveSubagents = 8`。
6. **失败**：ACC 不做自动重试；主 agent 收到失败通知后自己判断（重试／换法／上报）。

---

## 8. 自动恢复（中断兜底要能恢复 subagent）

### 8.1 现状

- `wake/scheduler.ts` `runInterruptedSafetyNet`（每 tick）→ `trajectory/interrupted.ts`
  `scanInterruptedSessions(projectDir)` **按目录扫全部会话，不按 origin 排除** ⇒ **会扫到 subagent 会话**；
- 但它注入的是**轨迹版续跑正文**（`buildContinueText`，含 SESSION.md 记账指令
  「note progress in SESSION.md」）⇒ 对 subagent 是错位指令；
- 另：重启后宿主是否还认「父在等子」的子会话（冷恢复子会话受 subagent routing 管）——**待真机实测**。

### 8.2 定义

1. **扫描面**：subagent 会话在中断兜底扫描面内（不排除）。被中断的子任务轮必须被推回工作状态。
2. **正文**：subagent 用**专用续跑正文**：说明「系统自动续跑 · 继续你的任务 · 先核对副作用 · 把结果写进
   最终回复」；**不**提 SESSION.md ／ 轨迹 ／ rebuild。
3. **恢复语义**：只续跑既有子会话，不新建；父也断了时父子各自被续（各回自己的轮）。
4. **幂等**：沿用同轮 10 分钟去重窗（`SAFETY_NET_DEDUPE_MS`）与回看窗口。
5. **宿主边界（风险）**：如果实测「重启后冷恢复 subagent 会话」被宿主拒（子会话归 subagent routing），
   退路 = 向父会话注入「你的 subagent 被打断了，需要你重新派」的通知——**仍然不静默丢失**。

---

## 9. rebuild 与轨迹生命周期：对 subagent 不生效

1. `trajectory rebuild`（原地清空重建）只对原轨迹载体生效；从 subagent 会话调用 ⇒ **明确拒绝**
   （不是静默无效）。
2. 任何 rebuild 提示／触发（上下文压力提示、重建 ACK 指令）不注入 subagent（§5 的裁剪已保证）。
3. 其它轨迹机制同样不作用：命名提示（`trajectory-name-hint`）、CRO、唤醒注册表、轨迹归档／置顶。
4. **反过来**：主轨迹 rebuild 不影响已派出的 subagent —— 它继续跑，完成通知仍送到该会话
   （rebuild 是原地清空，session id 不变）。

---

## 10. 上下文压缩：subagent 用宿主原生

1. **现状**：`seams/no-compaction.ts` 的判据是「这个 agent 是否某条轨迹的绑定载体」
   （`findTrajectoryOfSession(root, sessionId)`）⇒ subagent 会话天然不是绑定载体 ⇒ **已被放行**，
   走宿主 `compaction-basic` 的原生自动压缩（pressure ／ context-overflow ／ model-switch）。
   **保留这个行为**，并加显式测试钉住（防将来变化）。
2. 主 agent（绑定轨迹的会话）仍禁用自动压缩（v1.145.0；rebuild 接管）。
3. subagent 不需要手动 `/compact`；压掉历史不心疼（它没有要留存的东西）。
4. `seams/compact.ts` 在 `compaction/end` 后对 CCC 内会话重注入一段 ACC 身份锚点——对 subagent 也会发生；
   保留或去掉见 Q5。

---

## 11. 不变量（可机械验收的判据）

| # | 判据 |
|---|---|
| I1 | subagent 的 `serenity-entry` 装配含 `=== Serenity subagent ===`；**不含** `=== Serenity Session ===`、`SESSION.md is that trajectory's persistent body`、`propose an existing or new AGENT_SESSIONS entry` |
| I2 | subagent 会话里 `subagent`／`subagent_fork`／`send_message`／`list_agents`／`list_subagent_models`／`interrupt_agent`／`wait_agent` 全部不可见；主 agent 会话里 `subagent_fork`／`send_message`／`list_subagent_models`／`interrupt_agent` 不可见，`subagent`（＋`wait_agent`／`list_agents`）可见 |
| I3 | subagent 上 `trajectory send-now …`、`trajectory rebuild` 等 ⇒ 126 `COMMAND_DENIED`（带可据以改写的文案） |
| I4 | 打断一条 subagent 会话 ⇒ 兜底注入正文含 subagent 标识、**不含** SESSION.md 字样；同场景的轨迹会话仍收轨迹版正文（正反对读） |
| I5 | subagent 的压缩引擎不被 `no-compaction` 包装拦截（判据 = `isBoundToTrajectory(agent) === false` 等价式）；绑定轨迹会话仍被拦 |
| I6 | 绑定守卫仍生效：subagent 会话不能成为任何轨迹的载体（既有测试） |

---

## 12. 明确不做（非目标）

- 不做 subagent 间通信、编队、多级委派、目录（`list_agents`）
- 不做 subagent 的记忆（不写 SESSION ／ 不做身份）与命名／归档／置顶
- 不做 subagent 的模型／预设选择面
- 不修改宿主 DSH 代码（**全部在 ACC 插件里做**；能隐就隐、能在 ACC 的执行口拒就在那儿拒）

---

## 13. 待 owner 确认（5 条，各有默认）——已于 2026-12-16 22:23 全部批复，见 §14

## 14. owner 批复与落地（2026-12-16 22:23）

owner 逐条批复：

| # | 批复 | 落地 |
|---|---|---|
| 1 | 同意 §5 块裁剪表 | subagent 装配按 §5 表：保留 Soul／ACC 身份／Principles（去轨迹句）／EAP／Work Register／Safe Mode／Localstore ＋ `=== Serenity subagent ===`；去 Metaphor／CCE／entry skill／轨迹章程／会话锚点／装饰 |
| 2 | **砍 `subagent_fork`** | 主 agent 可见：`subagent`、`wait_agent`；`subagent_fork` 及 `send_message`／`list_agents`／`list_subagent_models`／`interrupt_agent` 在 CCC 内一律隐＋执行口拒（**22:5x owner 追加：`list_agents` 保留**，见下） |
| 2b | 2026-12-16 22:5x owner：「list agents应当保留」 | `MAIN_AGENT_HIDDEN_SUBAGENT_TOOLS` 收敛为 4 个（`subagent_fork`／`send_message`／`list_subagent_models`／`interrupt_agent`）；`list_agents` 对主 agent 可见且可调，对子会话仍隐＋拒 |
| 2c | 2026-12-16 22:4x owner：「subagent identity 的动态注入是一种浪费，CCC 范围内关掉」 | 宿主 `dsh-tool-subagent-control` 的 `subagent:identity` 动态上下文是 `required: true`（`suppressRuntimeContext()` 压不掉）⇒ `seams/system-prompt.ts` `suppressAgentRuntimeContext` 在 agent 自身 scope 注册同名**空文本**条目遮掉它（`ScopedLayers.merge` 近层胜、空文本不产生注入）；CCC 会话不再收这条 runtime-context |
| 3 | 保留 `wait_agent` | 同 #2 |
| 4 | **`trajectory` 整条禁**（含读动词） | `serenity-bash/service.ts` preflight：subagent 会话的 `trajectory` 命令 ⇒ `COMMAND_DENIED` 126 |
| 5 | owner 质疑：「身份在系统提示词里，应该不需要重新注入（主与 subagent 都不需要）」⇒ **采纳：删掉整个 compact 保留缝** | `src/seams/compact.ts` 删除；`config.compactRetention` 删除；对应测试删除；`host/contract.ts` 与 `host/type-contract.ts` 的指针同批改 |

**第 5 条的判据（为什么删而不留）**：

- 身份来自**系统提示词**（`systemPrompt.section`，每请求重算；宿主的 `dsh-compaction` 文档逐字：
  「The agent loop rebuilds current system instructions before the next model attempt」）。
  压缩只折叠**对话历史**（``surfaceOp:replace``），不碰系统提示词 ⇒ 身份不可能因压缩丢失。
- 旧 `seams/compact.ts` 是 S134 之前「ACC 身份=对话历史里的一条消息」时代的遗留，被缩水成
  `compaction/end` 后补一条 4 行 `[ACC] …` 横幅。它自己的注释已写明「压缩无需恢复完整身份」，
  剩下唯一名义作用是「对话流里留可追溯标记」——**没有任何消费方**：`hasAccBanner` 读的是原始
  日志（原始横幅阴影后仍在日志里，`snapshotEvents()` 照读）。
- ⇒ 留着是纯噪声（每次压缩多一条注入消息、多一份要维护的宿主事件契约）。**删**。

实现落点（文件级）：

- 提示词：`src/seams/system-prompt.ts`（`subagentBlock`／`subagentSystemPrompt`／`principlesBlock(…, {subagent:true})`／两处 section 注册点按 `isSubagentSession` 分流）
- 工具面：`src/seams/guards.ts`（`SUBAGENT_FAMILY_TOOL_NAMES`／`MAIN_AGENT_HIDDEN_SUBAGENT_TOOLS`／`computeVisibilitySources(…, {isSubagent})`／`decideGuard` 执行口拒）
- `trajectory` 禁：`src/tools/serenity-bash/{index,service}.ts`（`SerenityBashRunOptions.subagent`）
- 恢复正文：`src/trajectory/interrupted.ts`（`buildSubagentContinueText`）＋ `src/wake/scheduler.ts`（命中分流）
- 压缩：`src/seams/no-compaction.ts`（判据天然放行 subagent）＋测试钉；`src/seams/compact.ts` 删除
- 判据单一真相源：`isSubagentSession`（`src/trajectory/user-quotes.ts`）

## 15. 追加裁决（2026-12-27 14:55 owner）：「先修问题」—— 主 agent 恢复 `send_message`

owner 原话：「先修问题 我们的轨迹目前能查看当前subagent的工作状态 给subagent发消息吗」。

事实底数（当轮取证）：`list_agents` 在主 agent 工具面可见可调（实测返回整棵树与 running/inactive
状态、容量 running/limit）⇒ **工作状态能看**；`send_message` 不在工具面 —— 被 §14 第 2b 条的
`MAIN_AGENT_HIDDEN_SUBAGENT_TOOLS` 隐藏兼 `decideGuard` 0a 拒 ⇒ **发消息能力缺失**。

裁决：**`send_message` 从主 agent 隐藏表移出**（`MAIN_AGENT_HIDDEN_SUBAGENT_TOOLS` 4 → 3：
`subagent_fork`／`list_subagent_models`／`interrupt_agent` 仍隐）。理由：能看到活清单却不能说，
「继续对话／中途 steer」两条宿主能力（`send_message` schema 原文：「工作中的代理在下一步骤接收消息，
空闲代理用消息启动新轮次」）就都报废；owner 要「查看状态 ＋ 发消息」两样齐。

- **子会话不变**：仍隐整族（`SUBAGENT_FAMILY_TOOL_NAMES` 含 `send_message`，执行口拒）。
- **不动**：`interrupt_agent`、`subagent_fork`、`list_subagent_models`（本次未提，维持 §14 第 2 条）。
- **§6.3 表 / §7 第 4 条 / §11 I2 的旧表述**（「只能启动与等待」「不提供中途 steer」）被本条取代：
  主 agent 一侧新增 `send_message` 可用；「结果只走完成通知／最终回复」不变（父仍看不到中间步骤，
  除非它主动用 `send_message` 问）。
- 落地：`src/seams/guards.ts` 的 `MAIN_AGENT_HIDDEN_SUBAGENT_TOOLS`；`tests/guards.test.ts`
  （subagentSurface 断言 4 处改向，新增主会话 `send_message` allow 一条；两条变异靶：加回
  `send_message` 到主隐藏表 ⇒ 2 红；从子族表拿掉 `send_message` ⇒ 1 红）。
