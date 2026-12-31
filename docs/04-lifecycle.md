# 04 · 生命周期与投递

> 01 卷给出真相源卡、依赖方向与不变量 I1–I15；本卷只讲**机制怎么走**：一条轨迹从建目录到换载体、
> 归档，以及所有「把话送进某条轨迹」的通路、它们背后的时钟与配置面。
> 引用路径一律相对插件包根 `hooks/dsh-serenity-hooks/`（其下一级是 `src/`）。

## 1. 轨迹身份与目录

### 1.1 目录名就是身份

- 落点恒为 `<CCC 根>/AGENT_SESSIONS/<目录名>/`（`sessionsRoot`，`src/trajectory/core.ts:154`）。
- 目录名两种形态，都由 `create` 生成：
  - `YYYY-MM-DD--<code>--<desc>`（`create --desc`，`src/trajectory/core.ts:821`）；
  - `YYYY-MM-DD--<code>`（`create --issue`，`core.ts:761`；此时工单号本身即编码）。
- **编码是终身的轨迹身份**：形态由 `isValidTrajectoryCode` 钉死（`[A-Za-z0-9._-]`、首字符字母或数字、
  ≤64、**不含 `--`**、不含中文，`core.ts:352`）；创建时查禁「形态 + 占用」两道闸，占用扫描**含归档区**
  （`findCodeCollision`，`core.ts:800-819`）——归档只改位置，不释放编码。
- 读取只走 `parseTrajectoryCode` / `trajectoryDescOf`（`core.ts:361/376`）：剥日期前缀 → 第一段是编码 →
  其余全是描述（描述可含 `--`、空格、中文，都合法）。不另造第二套解析。
- `_` 与 `.` 前缀目录不是轨迹：`readAllSessions` 一律跳过（`core.ts:250`）。其中
  `AGENT_SESSIONS/_archived/` 是唯一归档区（`ARCHIVED_DIR`）、`_relay/`、`_im-logs/`、`_corpus/`、
  `_user-quotes/`、`_tmp/` 是数据区；`AGENT_SESSIONS/*.json`（唤醒注册表、诊断快照、置顶）也不是轨迹。
- 轨迹没有生命周期终点概念：它不完成、不关闭，只**换位置**（`core.ts:1394-1407`）。

### 1.2 目录里的文件（各有什么、谁写）

| 文件 | 写入方 | 说明 |
|---|---|---|
| `SESSION.md` | 轨迹自己的模型 | 持久身体；跨 rebuild/reconstruct 不动（`trajectory/rebuild.ts:6-10`） |
| `LOG/LOG.md` + 冻结代 `LOG-<stamp>.md` | `rotateCarrierLog`（rebuild 执行时） | 交接便签住在 `LOG.md` 的 `## Handover note` 节；轮转**回读校验**，目标已存在则改名避让，绝不覆盖（`trajectory/carrier-log.ts:40-50`） |
| `PROMPT.md` | 人 / 轨迹 | 轨迹提示词正文；注入模式由 `trajectory.yaml` 的 `prompt` 段决定（见 §8.2） |
| `trajectory.yaml`（正本）；旧镜像族 `trajectory.json` → `trajectory-constraint.json` → `skiff.json` 仍读 | `writeDeclaration` / 人 | 声明面：约束、`name`、`resident`、`prompt`、`cro.host`、`relay.peers`、`im.account`、`email.account`。**写 yaml 正本**并同步旧镜像；退役键 `model` / `cognitiveTrajectory` 写了也不读（`trajectory/declaration.ts`、`declaration-ops.ts`） |
| `current.dsh_session_bind` | 唯一写入口 `claimBinding`（§2） | 当前载体声明（单槽位） |
| `name.md` | `writeTrajectoryName` | 旧显示名文件，首行有效，≤80 字（`core.ts:1250-1310`）；有 `trajectory.yaml` 时 `name` 字段优先，改名同步写 yaml + `name.md` 镜像 |
| `cro-rule.ts` | 人 / 轨迹 | CRO 判据（§5）；**文件在 = 启用** |
| `sidecar.ts` | 人 / 轨迹 | Sidecar 常驻程序（§6）；**文件在 = 启用** |
| `cro-wake-log.log` / `sidecar-log.log` | ACC | 纯文本、tab 分隔、保留 2 日、写入时裁剪（`cro/log.ts:73`、`sidecar/log.ts:13`） |
| `cro-failure-notice.json` | ACC | CRO 通知节流账，**按 kind 各记一桶**（`cro/failure-notice.ts:30`） |
| `cro-host-binding` | 人 | 旧形态机器绑定（一行机器名），**只读兼容**；新形态是 `trajectory.yaml` 的 `cro.host`（§5.2） |
| `TRAJECTORY-UID` | 已退役（只读） | 旧标识；写已退役，仍可用来指名一条轨迹（`core.ts:431`、`tools/cognitive-trajectory.ts:820-826`） |

### 1.3 声明正本与兼容族（2026-12-31 起）

- **读优先级**：`trajectory.yaml` → `trajectory.json` → `trajectory-constraint.json` → `skiff.json`（后三个是旧名族，仍读）。
  坏 YAML / 坏 JSON ⇒ 按普通轨迹处理并告警（同旧行为）；schema 有问题 ⇒ 告警一次（合规字段仍生效）。
- **写（`writeDeclaration`，原子写）**：落 `trajectory.yaml`，并同步旧镜像——`trajectory.json`（yaml 去掉 `name`/`im`/`email` 后，
  旧版 ACC 仍能读）、`name.md`（有 `name` 时）、`im-account` / `email-account`（有 `im.account` / `email.account` 时）、
  `cro-host-binding`（仅该文件本就存在时刷新）。
- **单值字段读优先级**：yaml `name` ＞ `name.md`；`im.account` ＞ `im-account`；`email.account` ＞ `email-account`；`cro.host` ＞ `cro-host-binding`。
- **yaml 字段**（全部可选）：`name`、`tools`、`msms`、`commands`、`writes`、`resident: { serves }`、
  `prompt: { injection, replaces }`、`cro: { host }`、`relay: { peers }`、`im: { account }`、`email: { account }`；
  兼容期旧字段 `systemPrompt` / `systemPromptFile` 仍读。**未知键会报错**（validate / 读时告警）。
- **已退役的键**（写了也不读，validate 会报并指名）：`model`（指定轨迹模型能力整体下掉，载体恒用宿主默认模型 `agentDefaultModel`；
  热切换模块已删）、`cognitiveTrajectory: { session, keeper, rebuild }`（轨迹级三项纪律恒参与）。
  ⚠️ CCC 级 `.opencode/serenity.json` 的 `cognitiveTrajectory.skills` 是另一个键（CCC 级 skill 供给），仍然有效。
- 写入点：`writeTrajectoryName`（改显示名）在有声明文件时写 yaml 正本 + `name.md`/`trajectory.json` 镜像，普通轨迹（无声明文件）只写 `name.md`；
  `relay writeBinding/unbindPeer` 写 yaml `relay.peers` + json 镜像。新增依赖 `yaml` 已内联进 `lib/index.js`。

### 1.4 声明校验 / 迁移 / 遗留物扫除（`trajectory` 命令）

- `trajectory validate [<dir|code>]`：校验声明（yaml / 旧 json 的 schema；yaml↔旧镜像 drift：`trajectory.json` / `name.md` /
  `im-account` / `email-account` / `cro-host-binding` 不一致；解析失败）。省略目标 = 全部活跃轨迹；`ok:false` 表示有问题。
  `admin config validate` 也汇总这些声明问题（每条 `declaration <dir>: ...`）。
- `trajectory migrate [<dir|code>] [--all] [--dry-run]`：把旧 JSON 声明迁成 `trajectory.yaml`。迁移即验证：normalize 前后约束面相等才落盘；
  幂等（已是 yaml ⇒ `already-yaml`）；无声明文件 ⇒ `no-declaration` 跳过。丢弃退役键：`cognitiveTrajectory`（全 true ≡ 缺省，含 false 则 blocked 待确认）、
  `model`（空串；非空 blocked 待确认）；`uid` 不在 schema（blocked）。吸收 `name.md` → `name`、`im-account` → `im.account`、
  `email-account` → `email.account`、`cro-host-binding` → `cro.host`。`--all` 与指定目标互斥。
- `trajectory sweep [--dry-run]`：扫全部活跃轨迹目录，删已无读者无写者的遗留物——`REBUILD-TODO.md`（交接便签已改住 `LOG/LOG.md`）、
  以及**没有 `cro-rule.ts` 时**的 `cro-state.json` / `cro-failure-notice.json`；删除前把一行台账追加到
  `AGENT_SESSIONS/.legacy-sweep.jsonl`（`{at,dir,file,size,sha256,ruleId}`）。`TRAJECTORY-UID` 只报告不删（有只读兼容读者）；
  有效轨迹一级文件精确名匹配、不递归、不跟软链，`.bak-*` / 归档区 / 其它文件永不自动删。`--dry-run` 只列将删、不落盘。
  同一规则也挂在唤醒调度器 60s tick 上（`wake/legacy-phase.ts`，无命中零日志）。

## 2. 载体绑定：一轨迹至多一载体

- **单槽位文件** `<轨迹>/current.dsh_session_bind`，内容 `BindDeclaration`：`sessionId`（硬锚）、`at`、
  `action`（activate / switch / create / rebuild / reconcile / release）、`note`（非判据）、
  `createdAsUser`（布尔事实，不从 note 文案推），`trajectory/bind-file.ts:102`。读永不抛；写是同目录 tmp + rename。
- 写入口**只有** `claimBinding`（`bind-file.ts:350`）。它当场执行两条不变量：
  1. **载体唯一**：该 `sessionId` 已写在别的轨迹名下（`findTrajectoryHolding` 扫活跃区 + `_archived/` 一层）⇒
     `SESSION_TAKEN` 拒绝；写在**本条**名下属幂等重入。
  2. **轨迹唯一**：本条已有另一个 `sessionId` ⇒ 仅当 `opts.takeover === true`，或**探针判定旧载体已死**
     （`alive(cur.sessionId) === false`）时才覆盖；否则 `TRAJECTORY_OCCUPIED`。`alive` 缺省 = 文件在就算占用
     （保守降级），生产调用点必须显式传 `hostAliveProbe`。
- **读侧的有效性由「会话真实存在」决定，不由「文件存在」决定**：`isBindUsable` 三态
  `absent` / `usable` / `stale`，`stale` ⇒ 视同没绑定，但**不删文件**（沿革保留），`bind-file.ts:257-268`。
- **活着的判据只有两个出口**（`trajectory/alive.ts`）：
  - 纯判据 `isSessionAlive`：**归档优先**（在归档集 ⇒ 判死，即使仍 live）→ 进程内 `agents.get` 命中 → 磁盘上有会话日志；
  - 生产探针 `hostAliveProbe(ctx, root)`：归档集**每探针快照一次**（窗口 ≤1 tick）；`agents.get` 未命中再查日志，
    给了 `root` 就只查它自己的 project 目录（O(1)），磁盘读失败**保守判活**。
  - `use` 是逃生门：它拿来的是**自己**这条会话，「还能调用」本身就是活着的证明，故不查存活、走 takeover（§3.2）。
- 四条状态迁移必须成对出现：**acquire**（写槽位）/ **switch**（先清 A 再写 B；`use` 的硬守卫已禁止改宗）/
  **release**（删文件，不是写空串）/ **takeover**（换代，必须显式声明）。`replaced` 字段回报被顶掉的会话 id。
- 唯一写入口的包装：`appendBound`（`trajectory/bound.ts:246`），它加一层「宿主会话形状校验」（`header.id`/`header.cwd`）。
- 再判一道门槛 `carrierState`（`bound.ts:353`）：`never`（从来无交代）/ `occupied`（有交代但会话不在）/ `live`。
  「能不能自动新建载体」只认 `never`。

### 2.1 载体与工作区

- 载体 = 一条 DSH 会话（`$DSH_HOME/sessions/<project>/<session-id>/`，`trajectory/cleanup.ts:25`）。
  会话 id 两种形态：`session-<uuid>` 与 `skiff-*`，目录名与 id **逐字相同**——不许补前缀去猜（`cleanup.ts:272-278`）。
- 归属真相是宿主工作区的 `sessionIds`；主目录路径经 `host/workspace-path.ts workspaceDirectoryOf` 读：
  0.4.0 起 `Workspace` 记录**不再有 `path`**，改读 `workspaceRegistry.environments.mainDirectory(defaultEnvironmentId)`，
  两代都认（`host/workspace-path.ts:4-11`）。不认这个形状 ⇒ 自动建的载体掉进「未分组」。

## 3. 轨迹生命周期动作

### 3.1 `create`

`tools/cognitive-trajectory.ts` → `trajectory/core.ts createSession`：写目录 + `SESSION.md` 模板（可选 `name.md`）。
`--id` 显式编码与自动分配 `S<max+1>`（扫描活跃 + 归档取 max）走同一套占用闸（§1.1）。`--dry-run` 只报路径。

### 3.2 `use`

`useSession`（内存激活 + `[SESSION CONTEXT]` 文本）+ `appendBound(..., takeover: true)`（`tools/cognitive-trajectory.ts:535-629`）。
硬守卫：当前会话已承载**另一条**轨迹 ⇒ 直接报错（`--force` 已退役，终身归属）。
回执必须显式给出 `binding: written | not-written`、被顶掉者 `bindingReplaced`、失败半边 `bindingHint`
（三种失败读数不同，不许混成一句「已激活」）。进程重启后，归属由**本条会话自己的 events** 恢复
（`parseSessionContextFromEvents`，`core.ts:946`），不做全局扫描。

### 3.3 `rebuild`：原地换载体（同一 dsh 会话）

- 语义（`trajectory/rebuild.ts`）：`trajectory rebuild` **只排队**（`pendingRebuilds`，key = dsh 会话 id，
  10 分钟 TTL）；到 `agent/turn-stopping` 才执行 `performRebuild`——用锚点消息 **replace** 除 node 0
  （系统提示词节点，宿主保护）以外的全部 surface 节点，并**先 append `compaction/prune`** 给被替换区间定价
  （shadow-price 协议，`rebuild.ts:445-508`）。
- 锚点 = `[TRAJECTORY-REBUILD]` 标记 + 协议正文（`DEFAULT_FAKE_INITIAL_MESSAGES`，剥掉 acknowledge 尾句）+
  「继续 …」+ SESSION.md 相对路径行 + 交接便签指路 + 可选任务焦点（`--note`，单行化 ≤200 字）。
- 执行成功后：LOG 轮转（`rotateLogAfterRebuild`）→ `deliver(... delivery:'wake-now')` **steer** 一条自动继续指令
  （quiet 变体改为「读进度并保持待命」）→ 落 `.rebuild-diag.json`（进程内累计计数 + 最近事件，`rebuild.ts:270-319`）。
- 排队阶段就写绑定 `appendBound(session, 'rebuild', …)`（引擎会话日志保留，跨 rebuild 有效）。
- 阈值由宿主 profile Config 决定（`rebuildThresholdK`，可被 `cccLifecycle[<CCC 名>].rebuildThresholdK` 覆盖）；
  原「总闸 `rebuild.enabled=false`」已砍：超限重建恒开。

### 3.4 quiet rebuild：空闲经济重建

- **触发在地板侧**（`wake/quiet-rebuild.ts`，每 tick 最后一阶段跑）：条件全 AND——
  该 CCC 的 `cccLifecycle[<CCC 名>].quietRebuild.enabled === true` 且 `thresholdK > 0`；已绑定载体；
  无 pending 唤醒指向它；不在跑（`listRunningSessionIds` + `agent.status`）；非 subagent；最后事件距今
  ≥ `QUIET_REBUILD_IDLE_MINUTES`（10 分钟，`surface/settings.ts:256`）；上下文压力 ≥ `thresholdK * 1000`；
  同一空闲期未注入过（latch = sessionId → 注入时 lastEventAt）；排除 `_archived/` 与缺 `SESSION.md` 的绑定。
  **冷会话也纳入**：取不到 live Session 就从会话日志尾部读最后事件时间与最近 usage；命中后先 `resolveAgent`
  冷载入再用 live 事实复核。**每 tick 至多 1 条**（`QUIET_REBUILD_MAX_PER_TICK`），按最近活跃优先。
- **注入文案** `buildQuietRebuildPrompt`（`wake/wake-texts.ts:181`）：英文、带 `[ACC automatic · idle quiet rebuild]`
  标记，写明空闲分钟、当前约多少 k token、阈值，要求先补记账再调 `trajectory rebuild` 然后停。
- **与主动 rebuild 的差异全在 ACC 侧**：注入成功后 `armQuietRebuildIntent(sessionId)`（`trajectory/quiet-intent.ts`），
  `rebuild` 命令**消费**这个武装（`tools/cognitive-trajectory.ts:637`）决定 quiet——**模型没有 `--quiet` 参数**
  （旧参数让模型猜机械事实，已删）。武装一次性、10 分钟 TTL、turn 结束未 rebuild 即清。quiet 锚点与 steer 文案
  都是「读进度、待命、别开工」；主动 rebuild 是「读进度、自动继续」。

### 3.5 `reconstruct`：另起新载体

- **触发**：`rebuild` 调用里**机械接手**（`tools/cognitive-trajectory.ts:665-720`）：读 `tokenUsage.totals` 四桶，
  累计 ≥ `RECONSTRUCT_TOKEN_THRESHOLD`（1e9，`trajectory/reconstruct.ts:105`）才分流；读不到 ⇒ fail-open 走原地 rebuild。
  原地清空不会让累计量回落，故两种超限的机械选路是 `selectHandoverPath`：累计超 ⇒ `new-log`（reconstruct），
  仅上下文超 ⇒ `in-place`（rebuild）。
- **subagent 守卫**（`trajectory/reconstruct-guard.ts`）：三态 `none` / `running` / `unknown`；
  只有 `none` 才换载体，另两态**退回原地清空**并落诊断（`deferred-subagents` / `guard-unknown`）。
  快路径读宿主 `sessions.list()` 沿 `header.parentSession` 判血缘（零磁盘）；服务不可用才退回
  `subagents.listDescendants`，3s 超时。执行前（turn-stopping）再判一次。
- **执行**（`performReconstruct`，`reconstruct.ts:418`）：① `createAndBindTarget(..., { takeover: true })` 建新会话并
  落绑定；② **锚点先于开场白**（`beforeOpening` 回调里用 `agent.inject` 把锚点进 `next-step`，开场白仍走 `followup`
  进 `next-turn`——宿主 `claim()` 先整批取 `next-step`，首轮第一步同时拿到 `[锚点, 开场白]`）；③ 新会话标题钉成
  与 `use` 同一形态；④ `scheduleArchiveOldSession` **延后 2s + 最多 3 次** 归档旧会话，回读 `archivedSessionIds` 判成立。
  锚点 = rebuild 锚点 + 旧 goal 原文（`buildGoalRecreateLine`）+ 一行「上一代会话已封存，别回头找它」。
- 执行失败/守卫退回都落 `.reconstruct-diag.json`（事件：`queued` / `rebuilt` / `archived` / `archive-failed` /
  `deferred-subagents` / `guard-unknown` / `rerouted` / `route-skipped` / `failed`）。

### 3.6 `archive`（单向）

`archiveSession`（`core.ts:1414`）：`renameSync` 整个目录到 `AGENT_SESSIONS/_archived/`，**逐字节不动**。
四条判据：单向（无 unarchive；恢复 = 手工 `mv`）；目标已存在 ⇒ 响亮报错，**绝不覆盖**；落点恒在 `_archived/`；
`--dry-run` 只报路径。归档后 `readAllSessions` 看不见它，但 `listBindDeclarations` 仍扫归档区一层——
已归档轨迹的载体声明对「载体唯一」检查**不隐形**（`bind-file.ts:194-233`）。

### 3.7 `send-now` 自动建载体

`sendToCognitiveTrajectory`（`wake/scheduler.ts:208`）在 `acquireWakeAgent` 返回 `noBinding`（且非 `notReady`）
时才尝试自建，且再过一道 `carrierState`：`never` ⇒ `createAndBindTarget`；`occupied` / `live` ⇒ **拒绝并如实报错**
（要重跑就恢复那个会话或显式 rebuild takeover）。
`createAndBindTarget`（`trajectory/carrier-create.ts:65`）三步 + 收尾：
1. `sessionController.create({ workspaceId })`——CCC 根能查到工作区就传 `workspaceId`（与用户在 UI 新建会话**同一条宿主分支**，
   宿主自己 `attachSession`）；查不到才退回 `{ cwd }`，并事后 `attachToWorkspace` 兜底；
2. `resolveAgent(sessionId)` 拿真 agent（`create` 只回 id）；
3. `appendBound(..., 'activate', { note: 'auto-created by send-now', createdAsUser: true, alive: hostAliveProbe, takeover? })`；
4. 开白（`buildCarrierOpening` / `deliverCarrierOpening`，`origin:'acc'`，但正文带机器判据标记）让宿主看见
   「有真人说过话」（自动标题与 `titleInput` 只认 `source.kind==='user'`），再把标题用宿主 `sessionTitle.rename`
   钉成与 `use` 同形。
   `send-later` 到点投递**不走**这条自建路（预约的前提是目标已存在；给从未存在的轨迹预约多半是写错名字）。
- **载体无可用模型时响亮报错**（`trajectory/session.ts:274-305`，`createTrajectoryAgent` 路径）：
  轨迹级 `model` 声明已于 2026-12-31 退役，模型唯一来源 = 宿主承认的默认模型（`agentDefaultModel`）；取不到 ⇒ `console.warn`
  写明「谁没给、试过什么、后果（每一轮都会以 `prompt variable "{{model}}" has no value` 失败）」与修法。

## 4. 唤醒与投递

### 4.1 `wake-registry.json`

- 落点 `<CCC 根>/AGENT_SESSIONS/wake-registry.json`，**只存 pending 行**：条目字段 `id`（`w-<当地到分钟>-<4 hex>`）、
  `target`（`S###` 或目录名）、`at`（RFC3339 带偏移）、`message`、`state`、`createdBy`、`createdAt`、`attempts`、
  `lastResult`、`deliveredAt`（`trajectory/wake-registry.ts:39-60`）。
- 状态机：`pending` →（投递成功）`delivered` ｜（超窗）`missed` ｜（`wake rm`）物理移除。
  **终态即删**：`finalizeWake` 在同一笔读写里写终态并移除整行（审计归 SESSION.md 与工具输出，`wake-registry.ts:254`）；
  `updateWake` 只用于**仍在办**的推进（失败重试）；`purgeFinalizedWakes` 每 tick 幂等清存量。
- 补跑窗口 `WAKE_CATCH_UP_MS` = 2 小时（`wake-registry.ts:33`）：`splitDueWakes` 给出 `due`（到期且在窗内）
  与 `expired`（超窗，置 missed 不投）。`addWake` 拒 `at ≤ now`（预约语义的地基），时刻写 `RFC3339` 或 `+30m`/`+2h`。

### 4.2 唯一 60s 时钟

- `wake/clock.ts` 的 `createClock`：`TICK_MS = 60_000`；每实例**私有的串行链**（`chain`），不模块级共享；
  **跳拍而非排队**——上一拍还在跑（`tickPending`）⇒ 本拍直接丢弃并写一行带读数的 warn（跑了多久、累计跳几拍），
  **不调 `countTick`**（`ticks` 是所有 CRO 判据的时间基准，跳掉的一拍不是完成的钟）。定时器 `unref`。
- 全仓只有一处调用：`wake/scheduler.ts` 的 `clock = createClock(clockOpts)`；装配在 `registerWakeScheduler`：
  `clock.start()` + `registerDisposer`；事件面 `session/created`、`serenity/settings-changed` 热启动。
  **无闸恒武装**（旧 `wakeSchedulerEnabled` 已砍）：武装不与「有没有可扫 CCC」耦合，无 CCC 时 tick 内部廉价跳过并写
  `lastSkipReason`。进程态快照 `wakeSchedulerState()` 供 `dashboard diag` 与容器观测读。

### 4.3 一次 tick 的阶段顺序（`runWakeTick`，`wake/scheduler.ts:360`）

CCC 根集合来自 `kernel/ccc-roots.listCccs` 的**并集**（工作区注册表 ∪ 持久化会话 ∪ live 会话；冷 CCC 也被扫到）。
对每个根，顺序固定：

1. `purgeFinalizedWakes(root)`——清存量终态（幂等，无终态不写盘）；
2. `repairCarrierWorkspaceAttach(ctx, root)`——给未挂工作区的载体补挂（幂等，无命中零写）；
3. `loadWakeRegistry`：读坏 ⇒ 记一行错误，**但不清静 CRO / sidecar / quiet rebuild**（以空表继续）；
4. `expired` → `finalizeWake(missed)`；`due` 逐条**串行** `deliverWake`：
   `notReady`（宿主懒服务未就绪）⇒ 不计失败、不动 attempts、不写 lastResult；`ok` ⇒ `finalizeWake(delivered)`；
   失败 ⇒ `updateWake(pending, attempts+1, lastResult)`；
5. `runCroPhase`（§5）；6. `runSidecarPhase`（§6）；7. `runInterruptedSafetyNet`（容器级中断兜底，落在所有轨迹级来源之后，
   已被叫过并恢复的会带 `turn/start` 而不重复）；8. `runQuietRebuildPhase`（§3.4，放最后，避开刚被叫醒的会话）。
每阶段各自 try/catch，一条坏程序不妨同 tick 的其它轨迹与其它来源。

### 4.4 取用与投递

- `acquireWakeAgent`（`wake/agent.ts:30`）：候选 = `listBoundSessionIds(root, dirName, hostAliveProbe)`（按绑定时间倒序）；
  live 命中即用（`live(bound <id>)`）；否则 `sessionController.resolveAgent` 冷载入（`cold-resume(<id>)`）；
  无候选 ⇒ `{ error, noBinding: true }`；`sessionController` 缺席 ⇒ `{ error, notReady: true }`。
- `deliverWake`（到点唤醒）：`resolveWakeTarget`（`S###`/目录名 → 目录名 + SESSION.md）→ 取 agent →
  `deliver(makeInjection({ origin:'acc', form:'notice', summary:'到点唤醒（来自 <target>）', text: buildWakeText, delivery:'next-turn' }), agent)`。
  正文 = `[认知轨迹唤醒] 到点（来自 <发起者>）。当前时间：…` + 空行 + message（`wake/wake-texts.ts:10`）。
- `sendToCognitiveTrajectory`（`send-now` / 投递型通知共用）：`deliver: 'wake-now'` + 正文 `buildSendText`
  （`[即时消息] 来自 <sender>。当前时间：…`；`replyRequested === true` 时多两行「这条需要回话…用 trajectory send-now 回给它」）。
  通道按目标 `agent.status` 逐分支选：空闲 ⇒ `followup`；在跑 ⇒ `steer`；`steer` 抛错 ⇒ 退回 `followup`
  （宁可排队，不可静默丢消息）。**本次刚建的载体**（`createdNote !== ''`）一律 `followup`——它那一刻的 running
  只是开场白排队造成的假象，走 `steer` 会让任务插到锚点前面（`scheduler.ts:286-319`）。
- 结果形状 `WakeDeliveryResult { ok, detail, notReady? }`（`wake/types.ts:8`）。常见失败形态：
  目标未命中（`目标认知轨迹未命中（…）`）；无绑定（`noBinding`，仅 `send-now` 可转自建，§3.7）；
  有过载体但会话不在了（拒绝自建，附两个出路）；`notReady`（不计失败）；投递抛错（`投递失败（<how>）: …`）；
  `steer` 与 `followup` 均失败。回执只到「已注入 / 已起轮」，**不表示**目标已执行或已答复；判「它真的动了」看它自己的 SESSION.md。
- `send-later` = 登记注册表、消防即忘、无回执、不可撤回；`send-now` = 此刻同步回执、不落注册表。

## 5. CRO（轨迹自编程唤起）

### 5.1 判据与执行

- **启用判据 = `<轨迹>/cro-rule.ts` 文件存在**（`trajectory/policy/files.ts:132 isCroEnabled`）：无 enabled 字段、
  无注册表。旧名 `continuous-re-occurrence.ts` **不再执行**，只作为「该改门了」的信号：它会被扫到、被门挡下、
  并被通知（`evaluateCro` 的 legacy 分支 + `cro-phase` 的节流通知）。
- `cro/core.ts`：`evaluateCro` 读快照输入（`readCroSnapshotInput`，`core.ts:525`）→ `buildCroSnapshot` → **子进程**跑
  `cro-rule.ts`（`runCroProcess`，**只 spawn 从不 import**），stdin 一份 JSON 快照、stdout 一行 JSON 决策
  （`{ wake, prompt, reason }`）。单条硬超时 `CRO_TIMEOUT_MS = 60_000`；stdout 截断、坏 JSON / 缺 prompt 都是
  结构化 `skipped`（不投空消息）。快照 `CroSnapshot`（`core.ts:90`）= identity（dirName/code/cccRoot）+ time + body
  （SESSION.md 路径/字节/mtime、references 清单）+ binding（boundSessionIds/liveSessionIds/runningSessionIds）+
  scheduling（pendingWakes 摘要 **不含 message 正文**、scheduler 进程态）。
- `wake/cro-phase.ts runCroPhase`：闸 = `readSimpleSettings().croEnabled !== false`（关掉只停本阶段，其余投递不受影响）；
  **受控并发** `CRO_CONCURRENCY`（上限 4）；并发体只回标记（`host-skip` / `wake` / `quiet` / `skip`），计数在并发结束后统一 filter。
  每条轨迹结局都留痕：唤起/未唤起/跳过写本轨迹 `cro-wake-log.log`（四态：`ok` / `fail` / `not-ready` / `no-wake`），
  写流水失败绝不影响投递。
- 唤起正文 `buildCroWakeText`：`[CRO 唤起] 本轨迹自带的 CRO 程序判定：现在该唤起。…判定理由：<reason 或 未提供说明>`+ prompt；
  走 `followup`（`delivery:'next-turn'`），不落唤醒表（CRO 是持续判定，不是预约）。**失败不回滚、不重试**——下一 tick 重判。
  CRO 也能自举载体：`noBinding` 且 `carrierState === 'never'` 时建一条；`occupied` 一律拒（每 tick 重判会载体爆炸）。
- **判据坏了要通知轨迹自己**：`skipped` 且带 `failureNotice` ⇒ 用 `buildCroNoticeText`（标记 `[CRO 判据待修]`，
  **不复用唤起模板**）经 `deliverCroWake` 注入；节流落 `cro-failure-notice.json`，`legacy` 与 `failure` 各记一桶，6h 窗口。

### 5.2 机器绑定（fail-closed）

`resolveCroHostBinding`（`trajectory/cro-host.ts:105`）在 spawn **之前**判：这是本机的活吗？
读取两代并读——先 `trajectory.yaml` 的 `cro.host`（旧 `trajectory.json` 仍读），没有再回落独立文件 `cro-host-binding`（一行机器名，首条有效行，
支持 `#` 注释，>1024 B 判写错）。四态稳定码：`bound-to-self`（allowed）/ `not-bound` / `bound-to-other` / `read-error`
（后三者 allowed=false，日志逐条分开写——「没绑」与「绑给别人」是两件事）。
绑定键 = 机器名（`os.hostname()`；取不到 ⇒ 空串 ⇒ 全部不通过）。绑定文件**随 CCC git 入库**（第二台机器要读得到、
才会正确判「不是我的」）。sidecar 复用同一个判定，但**不套 `croEnabled`**。

## 6. Sidecar（常驻子进程信道）

- 启用判据 = `<轨迹>/sidecar.ts` 存在（`sidecar/manager.ts:5`）。每目录至多一个常驻子进程；
  文件指纹（内容/存在）变了 ⇒ 重启；机器绑定同 §5.2（fail-closed）；任何失败绝不拖累既有链路。
- 进程：走 `lib/sidecar-runner.js`（`SIDECAR_RUNNER_BASENAME`），先试 `bun` 再试 `process.execPath`；
  env 带 `SIDECAR_DIR` / `SIDECAR_CCC_ROOT` / `SIDECAR_SCRIPT`。
- 协议（`sidecar/protocol.ts`）：stdin/stdout **NDJSON**，每行一个 JSON 对象、帧恒带 `v:1`、单行 ≤64 KiB；
  未知 type 忽略（向前兼容），坏行记 `error` 丢该行。
  - ACC → 子进程：`hello`（dirName/cccRoot/accVersion）、`message`、`delta`、`ack`、`relay`、`stream_*`。
  - 子进程 → ACC：`inject`（`id` + `text`，可选 `reason`、`delivery: wake-now|next-turn`，缺省 `wake-now`）、
    `note`、`subscribe`（`events`，配 `channel.onDelta` / `channel.onRelay` / `channel.onStream`）、`relay_send`
    （`file` 与 `text` 二选一）、`stream_send` / `stream_control` / `stream_end`。
  - `inject.delivery` 只认两个白名单值，写错就 `sidecar-bad-inject`（不静默改默认）。
- 注入正文 `buildSidecarInjectText`（`wake/wake-texts.ts:166`）：`[Sidecar]` + 空行 +（reason 非空才有）`理由：…` + 空行 + text；
  `reason` 为空/空白 ⇒ **不出「理由：」行**。
- 崩溃拉起：早退（活不到 10s）计数，退避 1s→2s→…→30s 封顶；连续 5 次早退 ⇒ `gaveUp`，停止重启并给轨迹注入
  一条 `[Sidecar 待修]` 通知（`notifyGaveUp`）；`running` / `restarts` / `earlyExits` / `gaveUp` / `lastError` / `host`
  在 `sidecarStatus`（`manager.ts:745`）可读。
  每轨迹流水落 `sidecar-log.log`（同上 2 日窗）。

## 7. 轨迹订阅

- 配置 = CCC `serenity.json` 的 `trajectorySubscriptions`（读 `kernel/ccc.ts readTrajectorySubscriptions`）：
  一条订阅 = `watcher`（观察者轨迹）+ `members`（成员集合）+ 可选 `note`。**只覆盖同一 CCC 根**。
- 语义 = **通知，不是控制**：任一成员「一轮结束」⇒ 观察者收到一条不带工作内容的通知。
  「一轮结束」的唯一判据 = `agent.status` 从 `running` 跃迁到 `idle`（没见 running 的 idle 不算——那是载体刚被载入）；
  不另立判据，也不设频率上限。
- `trajectory/subscriptions.ts`：`registerTrajectorySubscriptions` 订 `agent/status`；`onTurnFinished` 现读配置、
  现解析、现投递（**无跨事件状态表**，结构上不可能只增不清）；`buildSubscriptionText` 给出
  「〔轨迹订阅〕<成员> 已完成一轮工作（<时刻>）…仅通知，不构成指令…订阅备注…配置位于 .opencode/serenity.json 的 trajectorySubscriptions」。
- 三个失败面：成员解析不出（跳过，不是错误）；观察者唤不醒 / 投递返回 `ok:false` ⇒ **响亮日志** + 计数
  （`subscriptionStats` / `subscriptionEval`）。**不写 `wake-registry.json`**（订阅是事件驱动，注册表是时刻驱动）。
- 装配依赖 `SubscriptionDeps` 注入，生产由 `defaultSubscriptionDeps(ctx, send)` 填；`send` 由 `index.ts` 注入
  `sendToCognitiveTrajectory`（trajectory 层不得 import wake 域）；发起者标签固定 `trajectory-subscription`。
  root 按**事件发生那条会话**的 cwd 解析（一个进程可服务多个 CCC），不固定一个根。

## 8. 注入通路

### 8.1 唯一通路与通道

- `kernel/injection.ts`：`makeInjection`（归属字段由 `origin` 自动推导）→ `toMessage`（过 `assertInjection` + `sourceOf`）→
  `deliver`（只认 `wake-now`→`steer`、`next-turn`→`followup`；`this-step`/`face-replace` 走 `toMessage` 由调用方自己接，
  `deliver` 收到显式抛错）。
- 六轴：`origin`（user / acc / agent）、`form`（宿主 `ContextForm`；`origin:'user'` 时**必须缺席**）、`text`（+ `blocks`）、
  `delivery`（意图，不是通道）、`corpus`、`userQuote`。后两者由 `origin` 推导：`corpus = origin !== 'agent'`，
  `userQuote = origin === 'user'`（真人直说才带 origin 缺席 ⇒ 语录判据）。`origin:'acc'` 与 `'agent'` 落在自有 kind
  `plugin:dsh-serenity-hooks`；`agent` 强制 `form:'relay'`。
- 各处注入点（到点唤醒、即时消息、CRO 唤起与通知、sidecar、quiet rebuild、rebuild 锚点与自动继续、reconstruct 锚点、
  载体开场白、IM 入站、轨迹订阅、keeper 提醒）都走这条通路；`Injection` 的六轴只在这一处定义。

### 8.2 系统提示词装配（`seams/system-prompt.ts`）

全局 `systemPrompt.section`，order `-50`；按 `context.agent` 的 cwd 动态解析 CCC 根；非 CCC 无 agent ⇒ 空。
装配序（`serenitySystemPrompt`，`system-prompt.ts:697`）：

1. `Serenity Soul`（无条件，最前；轨迹层无权替换）；
2. `Serenity ACC` 身份块（无条件）+ `Serenity Core Tools`（由 `tools/serenity-bash/registry.ts` 命令表派生，一行一条）；
3. （replace 模式且被取代块在早位时）轨迹提示词；
4. `Serenity Metaphor` / `Serenity Principles` / `Serenity EAP` / `Serenity CCE`——四块**可被轨迹 `replace`**；
5. `Serenity Persona`（`persona.mode` + overrideText 都在才出；只收窄表达，不置换 EAP）；
6. `Serenity Work Register`（缺省开，关则返回空串不 push）；
7. `Serenity Safe Mode`（`.serenity-safe-on` 在时）+ `Serenity Localstore`（`localstore.json` 在时）；
8. 入口 skill 全文（`entrySkillSectionText`，CCC 顶层入口 skill，不截断）；
9. （append 模式）轨迹提示词；
10. `Serenity Session`（活跃会话 id + dirName + mdPath + todowrite 首位约定，`sessionBlock`）。

`subagentSystemPrompt` 更短：Soul / ACC / Core Tools / subagent 块 / Principles（subagent 变体）/ EAP / Work Register /
安全与 localstore；不含 Metaphor、CCE、persona、入口 skill、Session、轨迹提示词。

另外两个 section 层块：
- **轨迹约束节**（`trajectory/prompt.ts` + `trajectory/prompt-injection.ts`）：`trajectory.yaml` 的 `prompt` 段给
  `injection: append | replace` 与 `replaces[]`；`replace` 的合法块闭集 `['metaphor','principles','cce','eap']`
  （`prompt-injection.ts:47`）；`replace` 但无 `PROMPT.md` ⇒ 降级 append 并告警；`append` 写了 `replaces` ⇒ 忽略并告警。
  每次装配重读盘（改设定下一轮生效）；`PROMPT.md` 另有按 mtime/size 的重载。
- **技能供给节**（`trajectory/skill-section.ts`，`name: 'serenity-trajectory-skills'`，order `-45`）：
  由 `trajectory/skills.ts buildCognitiveTrajectorySkillsSection` 装配——CCC 级 `cognitiveTrajectory.skills` ∪
  SESSION.md frontmatter 声明的技能（`extractFrontmatter` / `parseDeclaredSkills`），上限 32KB；
  `alwaysLoadedSkills` 决定无条件装载项。入口 skill section 与轨迹技能节同源但不同层。

### 8.3 bootstrap 假首轮与相关接缝

- `seams/bootstrap.ts`：新会话在工作流入口先注入协议正文（`DEFAULT_FAKE_INITIAL_MESSAGES`，一条一段）并靠一段**假首轮**
  （`FAKE_TURN_ACK_TEXT = 'acknowledge'`、`FAKE_TURN_SUMMARY = 'fake initial turn'`、`fakeTurnAckStream`）完成宿主侧的
  bootstrap 晋升（工具目录在晋升前是收敛的：`DEFAULT_BOOTSTRAP_TOOLS`）。`hasFakeInitialTurnHistory` 与
  `hasUserMessageHistory` 是「这条会话是否已经走过那一轮」的判据，防重复注入。
- `seams/no-compaction.ts`：已绑定会话**不做宿主自动压缩**（上下文交接归 rebuild/reconstruct）。
- `seams/session-md-full-read.ts`：读到 SESSION.md 时把分页读扩成整文件（`extendToWholeFile`），避免半份状态被当全份。
- `seams/uncapped-result-restore.ts`：把被宿主截断的 `serenity_bash` 回执还原成未截断（按命令名入口判定）。
- `trajectory/user-quotes.ts`：真人语录采集只认「origin 字段缺席」的真人消息（acc/agent 一律不是语录）。

## 9. 入站外部消息

- **IM（微信 / QQ / 飞书）**：各通道 poller/长连接把自家消息归一成中立事件 `ImInboundEvent`
  （`im/inbound-event.ts:62`：`userId` / `text` / `media` / `hasVoice` / `replyRef` / `channel` …），
  进通道中立主流程 `handleInboundEvent`（`inbound-event.ts:357`）。路由：
  - 机器级绑定目标预先解析好（`preset.target`）⇒ 直接用它，**不看本 CCC 的 `enabled`**；
  - 否则 `readWeixinSettings(root).enabled` 必须开，`resolveImInboundTrajectory(root, accountId, fromUserId)` 查绑定与
    CCC `routes`（`im/route.ts:393`）；多个轨迹绑同一账号 ⇒ `conflict`，**不投递**并出声；未命中 ⇒ `resolveInboundTarget` 再试别的 CCC，仍没有才放弃。
  - 会话 id = **该轨迹此刻的载体**（`carrierSessionIdForIm` 读绑定，派生值只作未绑定兜底）。
  - **同会话锁只包住「投递」这一步**（`acquireSessionLock`）：防两条并发入站各建一个载体；投递本身走
    `deliverToTrajectory`（`trajectory/session.ts:653`，在跑 `steer`、否则 `followup`，**不等回答**）。
  - 纯语音无转写 ⇒ 回一句降级提示、不建会话（不静默）。
  - **IM 原始记录**：`AGENT_SESSIONS/_im-logs/<channel>/<YYYY-MM-DD>.jsonl`（媒体持久副本在
    `_im-logs/<channel>/media/<日期>/`）。该目录由 **CCC 侧的消息 hook 脚本**写入；插件侧**只读**（`im/log-scan.ts`
    汇总联系人；旧根 `_weixin-logs/` 作为同族 recognise 并按 `channel` 字段分渠道）。去重/游标不在 IM 主流程里。
- **邮件**：`email/poller.ts` → `email/inbound.ts pollEmailAccount`，流水：解析（`mime.ts`）→ 自回环过滤 → 去重 →
  路由（`decideEmailRoute`，按 CCC 邮箱设置与别名解析，跨 CCC 枚举 `listCccs`）→ 投递轨迹（`deliverToTrajectory`）
  → 钩子（`runEmailHook`）→ 推进游标。不变量：投递失败 / 目标缺失 / 冲突**不推进游标**；去重标记只在投递成功后写；
  毒件解析失败**推进游标**（不堵队）。去重键 `sha256:<messageId>`，无 Message-ID 退 `uid:<uidValidity>:<uid>`。
  游标、去重集与 journal 落 `$DSH_HOME/serenity-email-state.json`（缺省 `~/.dsh/`，0600，`email/state.ts:61`）；
  附件单件 ≤20MB、合计 ≤50MB。投递目标会话 id 取该轨迹载体（查不到才用派生 `skiff-email-<code>`）。

## 10. 状态与配置文件

| 文件 | 谁写 / 谁读 | 可手改？ | 单一真相源 |
|---|---|---|---|
| `<CCC>/.opencode/serenity.json`（回退 `.dsh/serenity.json`） | 面板写 / `kernel/ccc.ts` 读 | 可 | CCC 配置：安全模式黑名单、`im`、`email`、`trajectorySubscriptions`、`gitPreCommitHook`、`userQuotes`、`cognitiveTrajectory.skills`、`localstore.gitTrack` |
| `~/.dsh/serenity-hooks.json`（`$DSH_HOME` 下，**0600**） | 面板写 / `kernel/config.ts` 读 | 可 | 机器级设置：gateway、relay、persona、workRegister、`croEnabled` 等 |
| 宿主 profile Config（`serenity-hooks` 命名空间） | 面板写 / `readSimpleSettings()` 读 | 否 | 面板简单开关、`cccLifecycle[<CCC 名>]`（`rebuildThresholdK`、`quietRebuild`） |
| `<CCC>/localstore.json` | `localstore` 命令写 | 可（敏感） | 凭据与凭据型配置；秘密只住这里，不进回执/日志（I14） |
| `<轨迹>/trajectory.yaml`（旧镜像族 `trajectory.json` / `trajectory-constraint.json` / `skiff.json` 仍读） | `trajectory-constraint-admin` MSM / 人 | 可 | 轨迹声明面（§1.2、§1.3） |
| `AGENT_SESSIONS/wake-registry.json` | `addWake` / `updateWake` / `finalizeWake` | 可（坏条目被丢弃，不阻整表） | 待办唤醒；只存 pending |
| `<轨迹>/cro-host-binding` 或 `trajectory.yaml` 的 `cro.host`（旧 `trajectory.json` 仍读） | 人 | 可 | CRO 机器绑定（yaml 字段优先，旧文件回落） |
| `<CCC>/.serenity` | 人 / 初始化 | 可 | 标记文件（CCC 根判据；首条非空行为 CCC 名） |
| `<CCC>/.serenity-safe-on` | 面板 / 人 | 可 | 安全模式开（安全模式块与守卫读它；CCC 治理文件，代理写被拦） |
| `<CCC>/_tmp/acc-usage.json` | `kernel/usage.ts` 累计写 | 否 | 技能装载/注入与 MSM 用量统计（有键数上限） |
| `AGENT_SESSIONS/_relay/` | `relay/store.ts` 等 | 否 | 中继队列（inbox / outbound / audit / keys） |
| `AGENT_SESSIONS/.rebuild-diag.json` / `.reconstruct-diag.json` | ACC 覆盖写 | 否（进程内累计计数，进程重启归零） | 交接诊断；判读须与 `dashboard diag` 的进程启动时刻对照，判断是否上一进程残留 |
| `AGENT_SESSIONS/.trajectory-pins.json` | `trajectory/pins.ts` | 可 | 置顶清单（列表排序） |
| `$DSH_HOME/serenity-email-state.json`（0600） | `email/state.ts` | 否 | 邮件游标 / 去重 / journal |
| `AGENT_SESSIONS/_im-logs/<channel>/<YYYY-MM-DD>.jsonl` | CCC 侧消息 hook | 否 | IM 原始记录（插件只读） |

## 11. 会话清理与工作区面

- **`/serenity/session-cleanup`**（`surface/routes/session-cleanup.ts`）：GET = 预览（dryRun，列候选）；
  POST = **物理删**（须 `x-serenity-ui: 1` 头，WebUI 按钮）。判据 = DSH 会话日志的 `lastActive` 早于
  `olderThanDays`（缺省 30，≥1），**live 会话保护跳过**。删除 = `rm -rf` 整个会话目录；失败逐个记 `errors` 不中断。
  DSH 无删除会话 API，归档不改日志 ⇒ 这是唯一能让旧日志真正消失的路径。
- **`/serenity/session-worktrees`**（`surface/session-worktrees/route.ts`）：宿主「会话环境」面板的**只读**快照面
  （GET 取快照 + POST 刷新重取），内容是各仓库 worktree 状态、本地分支、关联 issue（`.worktrees.json` 登记 +
  `git inspect` + issue 查询）。准入比普通读面严：须 WebUI 头、owner 身份、同源、会话非归档、
  非 subagent、属工作区 `sessionIds`、cwd 与 CCC 根都是真实路径且 `.serenity` 存在。**不提供任何写动作**。
- 归档会话的行为：宿主归档只往 `archivedSessionIds` 加 id、**不动日志**。ACC 侧据此做三件事：
  `isSessionAlive` 把归档排在最前（归档即死）；`listBindDeclarations` 仍扫 `_archived/` 一层使归档轨迹的槽位对
  「载体唯一」检查生效；`session-worktrees` 对归档会话返回 null（不展示）。轨迹归档（`_archived/`）与宿主会话归档
  是两件不同的事：前者移目录，后者加集合 id。

## 12. 失败读数速查

| 现象 | 先看哪里 |
|---|---|
| 唤醒/投递没发生 | `AGENT_SESSIONS/wake-registry.json` 是否还 pending、`dashboard diag` 的时钟 `armed` / `lastTickAt` / `lastSkipReason`、tick 日志 |
| `无绑定会话记录` | `<轨迹>/current.dsh_session_bind` 是否存在、`carrierState` 的 `never/occupied/live` |
| CRO 不唤起 | `cro.host` / `cro-host-binding` 的判定码（`not-bound` / `bound-to-other` / `read-error`）、`croEnabled`、该轨迹 `cro-wake-log.log` 末行、`cro-failure-notice.json` |
| sidecar 不在跑 | `sidecarStatus`（`restarts` / `earlyExits` / `lastError` / `gaveUp`）、`sidecar-log.log`、机器绑定判定 |
| rebuild 没生效 | `AGENT_SESSIONS/.rebuild-diag.json` 的 `lastEvent`（`queued` / `rebuilt` / `queued-quiet` / `ttl-dropped` / `superseded` / `empty-surface` / `failed`）与 `dashboard diag` 的进程启动时刻对照 |
| reconstruct 没换代 | `.reconstruct-diag.json`（`deferred-subagents` / `guard-unknown` / `archive-failed` / `rerouted`） |
| 订阅配了不生效 | `subscriptionEval` 的 `statusEvents` / `idle-without-running` / `skips` 计数与 `subscriptionStats` 的 `lastError` |
