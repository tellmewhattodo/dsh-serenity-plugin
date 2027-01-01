# CHANGELOG — `@shgroup/dsh-serenity-hooks`

> 2026-12-30 重构重写：旧版 657 KB 正文与 1.1 MB 的 `CHANGELOG-archive.md` 已删除；更早历史可从 git 历史查阅。
> 本文件只保留**最近四个正式版**的条目与跨版本索引，更早版本的摘要不再维护。
>
> 结构约定（`msm dsp-develop version` 的机械钉）：
> - 正文取首个 `^## v<版本号>` 段为「最新版」；`## 二、跨版本索引` 表必须含该版本一行（`| v<版本号> | ... |`）。
> - 开发轨 `-dev.N` 只用于本地构建/装机，**不进本文件**；发正式版时补一节并在索引表加一行。
> - 2026-12-30 的大重构（拆五块巨石、解反向依赖、死代码删除、文档与 CHANGELOG 重写）随 **v1.166.11** 正式发布；
>   过程记录见 commit `b17a774`／`12aa34c`／`ccf8225`／`d5be895`／`8599c66` 与 `docs/01-architecture.md` §7。

---

## v1.166.13 — 2027-01-01（**语音记录（会议记录改名）：环境区入口＋1 分钟阈值（不足 1 分钟直接注入全文、不留文件）＋录制态按轨迹绑定与停止兜底＋认知容器隐藏宿主工作区行＋按钮交互审美；DSH 0.4.0-rc.2 适配验证（代码零改动）**）

- **改名与精简**：面板 / 设置 / 注入消息可见文案「会议记录」→「语音记录」；按钮只写「开始」/「结束」（标题已有，去掉静态解释行）；设置组改名「语音记录」；内部标识与目录 `MEETINGS/` 沿用（不破坏存量记录）。
- **1 分钟阈值**（`src/meeting/compose.ts`＋`manager.ts`）：时长 = 分片 `durationMs` 之和（`INLINE_TRANSCRIPT_LIMIT_MS=60_000`，恰好 60 秒算满）；不足 1 分钟时结束消息直接附带转写全文，结束后 `removeMeetingDir` 删整场记录目录（`meeting.json`/`transcript.md` 都不留；结束注入失败则保留 `transcript.md` 兜底）；满 1 分钟仍写 `transcript.md`＋`notes.md` 路径口径；`start()` 不再预写空 `transcript.md`；从未开始采集就结束不注入且不留文件。
- **注入与录制态**：转写正文只落 `transcript.md`，三类注入（开始 / 每 5 分钟内容更新 / 结束）只给路径与统计；录制态按轨迹（`root+dirName`）绑定——新 `src/client/meeting/control-state.ts` 纯函数（`ownsTrajectory`/`isLocalRecording`/`resolveStopAction`）＋`MeetingControl` 按 `key` 切轨迹重置；**停止无反应根治**：`active` 轮询补 `x-serenity-ui: 1` 头，停止走「本地 stop → 服务端 stop 兜底 → 可见错误」。
- **入口与交互**：录音入口从 SerenityPanel 轨迹展开区移到会话面板「环境」区（`EnvironmentRows` 的 `data-environment="meeting"` 区块，`root` 由 `EnvironmentAdapter` 传入）；按钮形态修复（`.sui-meeting button.sui-meetingStart` 起 0,2,1 压过 `.sui-env button` 列表行规则）；play/stop 内联 svg 图标＋四态（hover/active/focus-visible/disabled）＋对齐宿主 sm 尺寸＋停止按钮错误色＋`prefers-reduced-motion`；录制态行重排（点·录制中·等宽时间·结束按钮＋元数据行）。
- **认知容器不显示工作区行**：`EnvironmentRows` 根加 `data-bound`；`styles.css` `[data-session-panel-section="environment"]:has(.sui-env[data-bound="true"]) [data-session-panel-row]{display:none}`——已绑定轨迹的会话不再重复显示宿主的工作区行与项目目录行。
- **DSH 0.4.0-rc.2 适配**：`typecheck-host 0.4.0-rc.2` node 186 / client 431 零错；宿主改动仅在内部 ⇒ 代码零改动（description 记 rc.1／rc.2；`docs/02-host.md` §7 记行）。
- **判据**：`tests/meeting/manager.test.ts`（满 1 分钟走文件、不足 1 分钟附全文且删目录、短记录注入失败保留 transcript、阈值 59_999 vs 60_000）；新 `tests/meeting-rename-workspace-visibility.test.ts` 4 条（语音记录文案、`data-bound`、`:has` 隐藏规则、注入标签）；`tests/meeting-control-button.test.ts` 6 条；`tests/meeting-control-state.test.ts` 9 条；变异检验多靶（CSS `:has` 守卫 / `data-bound` / 阈值 / 选择器特异度 / 图标选择器 / 停止头）均红并还原。
- **验收**：门禁 `gate 0.4.0-rc.2` 10/10 绿（370 files / 5261 tests；coverage 91.45/83.3/92.51；build node 1,789,573 B / client 890,260 B；pack-check 356；typecheck-host rc.2 node 186 / client 431 零错）；本机 dev `1.166.13-dev.5` 部署＋真机 b1（宿主两行 `display:none` 高 0；meeting 区「语音记录 开始」/按钮「开始」/hints 0；合成麦克风 19 秒 → 起录与结束注入均达且短记录附全文无目录残留；截图 `_tmp/browser-shots/voice-record-ui-20270101.png`）；docker 干净环境（`v16613`，宿主 0.4.0-rc.2，本地 tarball 1.166.13-dev.5）**PASS=33 / FAIL=12**（与上一版同批已知 12）；`secretcheck` S1~S3 全过；容器与镜像已清。

---

## v1.166.12 — 2026-12-31（**会议记录：轨迹展开区一键录音＋分片转写＋定时注入；ACC grep CPU 预算 4；轨迹声明 `trajectory.yaml`＋遗留物自动清理＋`model`/`cognitiveTrajectory` 退役**）

- **会议记录**（新 `src/meeting/`＋`src/surface/routes/meeting.ts`＋`src/client/meeting/`）：轨迹展开区「开始会议记录」按钮用浏览器麦克风采集 16 kHz mono PCM，按 60 s 切分 16-bit WAV（低能量点优先切），IndexedDB 暂存＋按 seq 幂等重传（退避 2/5/15/30 s）；服务端状态机＋队列（并发 ≤3）＋ASR 引擎层——复用宿主 `speechToText` 的 `sensevoice-local` / `deepseek-asr`，自动链 `os-native → local-gpu → sensevoice-local → deepseek-asr`（P1 前两档报不可用；auto 失败重试 2 次后换下一家，手动不换家）；静音片跳过 ASR；每 5 分钟把新增转写注入该轨迹（`sendToCognitiveTrajectory`）并要求写 `MEETINGS/<id>/notes.md`，`transcript.md` 为 ACC 追加原文；停止/心跳超时（60 s）收尾注入；注入失败记台账、内容累积到下一窗口；插件重载按 `meeting.json` 恢复；`/serenity/meeting/*` 六个路由（start/active/probe/chunk/heartbeat/stop，均需 `x-serenity-ui`）；插件 Config 新增 volatile `meeting` 段（engine/language/chunkSeconds/injectMinutes/keepAudio/localGpu*），设置页新增「会议记录」组与 probe 读数；`host/contract.ts` 登记 `speechToText`（lazy，members snapshot/resolve/transcribe）。
- **ACC grep CPU 预算 4**：`grep-rg.ts` `baseArgs()` 加 `--threads 4`；新 `grep-slot.ts` 跨调用 1 槽 FIFO 信号量（排队取消抛 `grep: aborted`，60 s 超时预算拿槽后起算），`grep-command.ts` `runGrep` 用 `withGrepSlot` 包整段。
- **轨迹声明 `trajectory.yaml`**：声明层（三键 `cognitiveTrajectory` / `model` 退役）＋ `declaration-ops` ＋ `trajectory validate` / `migrate` / `sweep`；`src/trajectory/legacy.ts` 遗留物自动清理（wake tick 自动删 `REBUILD-TODO.md` 入台账）。
- **验收**：全量 367 files / 5236 tests 绿；新 `tests/meeting/*` 3 文件 16 例；变异检验 5 靶（幂等分片、注入失败累积、110 s 上限、心跳超时、手动不换家）均红并还原；本机 dev 装机真机验证 probe（选 `deepseek-asr`）、start → 合成 WAV chunk → DeepSeek 转写 → stop → 结束注入进本周 SESSION；gate 全绿（见发布记录）。

---

## v1.166.11 — 2026-12-30（**ACC 重构（理解·减法·重组·文档重生）：五块巨石拆分＋反向依赖解环＋死代码/退役能力删除＋README/CHANGELOG/五卷文档重生；修 DSH 0.4.0-rc.1 下 `send-now`／活化／硬重建载体落「未分组」（工作区目录改读 `environments.mainDirectory`，存量载体一次性补挂）；侧栏轨迹行布局 C（首行右档号章、次行右时间）**）

- **未分组修复（DSH 0.4.0-rc.1 形状漂移）**：`Workspace` 记录不再带 `path` ⇒ 新 `src/host/workspace-path.ts` `workspaceDirectoryOf`（`workspaceRegistry.environments.mainDirectory(defaultEnvironmentId)`）＋5 处接线（`scheduler`／`kernel/ccc-roots`／`surface/http`／`surface/session-worktrees`／`host/contract` 增 `environments` 成员）；新 `repairCarrierWorkspaceAttach`（`wake/scheduler.ts`：每 CCC 根只扫一遍、只对有绑定且判活的载体、幂等、失败下拍再试）把已落「未分组」的存量载体会话补挂回该 CCC 工作区（`runWakeTick` 调用）。
- **死代码与退役能力删除**：`host/storage-domain` 契约、`kernel/injection-sites`、`web-fetch` patch、`gateway/dsh-auth*`、多处零调用导出与旧兼容路径（hostContract 服务 32→31、checked 52→50）。
- **结构重构**：五块巨石拆为职责文件——`wake/scheduler.ts` 2296→482 行、`ontology/engine.ts` 123 KB→201 行、`surface/http.ts` 1642→70 行、`WorkspaceBrowser`/`Rows` 各拆 5 件、`src/index.ts` 692→364 行（schema 段搬 `src/config-schema.ts`）；域间反向依赖解环（helper 下沉＋`kernel` 注入 `rolesOf`／订阅投递由 `index` 注入）；新 `tests/architecture-boundaries.test.ts` 护栏（运行时 import 方向、文件级无环、唯一装配根、client 面）；`docs/01-architecture.md` 更新（真相源卡、债务账、不拆包决策）。
- **文档重生**：`README.md`／`README.en.md` 重写（`readme-sync` 同步进包）；`docs/` 只留 `README.md`＋五卷（`01-architecture`／`02-host`／`03-tools-and-commands`／`04-lifecycle`／`05-operations`），旧 ~95 份文档与 `CHANGELOG-archive.md` 删除（`docs/_archive/` 保留）；`CHANGELOG.md` 重写；tests／注释／运行期字符串里的旧 docs 引用改指新卷。
- **侧栏轨迹行布局 C**（owner 选定）：首行右＝轨迹档号章、次行右＝时间（`RowsSession.tsx`＋`Rows.module.css` 新增 `.trajResting`/`.trajHead`；`trajectory-row-text.ts` `codeOnSecondLine`→`codeBadgeOf`）；bar-plaque ⑧⑨ 判据。
- **验收**：gate 10/10 绿（360 files / 5202 tests；coverage 91.52/83.58/92.52；build node 1,743,370 B / client 845,267 B；pack-check 345；typecheck-host 0.4.0-rc.1 node 186 / client 431 零错）；docker bench PASS=33 / FAIL=12（同上一版已知 12 项）；行为差账单 `artifacts/2026-12-30T0050-a3f1-acc-refactor-behavior-diff.md`（差异仅 2 处已批准：契约 32→31 ／ checked 52→50，命令数按真相源修正 37）；本机 dev `1.166.11-dev.1` 部署＋真机复核（侧栏 scope-tabs／treeitem／serenity_bash 卡／版本号）；本版为正式发布。

---

## v1.166.10 — 2026-12-29（**DSH 0.4.0-rc.1 适配（单档 `^0.4.0-rc.1`）：会话搜索改 `searchStream` 聚合（含归档）、`listedWorkingDirectory` 目录读取、`declare module` 改 `@deepseek-ai/dsh-llm/types`、Cordis 关联服务键名 `.`→`:`；`host-fetch` 按 `.d.ts` 传递依赖补齐**）

- **M1–M3 搜索与目录**：`SessionSearchResultItem` → `SessionSearchItem`；`ISessions.search` → `searchStream`（新 `src/client/workspace/search-stream.ts`：`collectSessionSearch` 聚合流帧、请求 `archived:'include'` 保持含归档结果集、`available:false` 返空集不抛）；`selectSessionDirectory` → `listedWorkingDirectory`（`tree.ts`）。
- **M4 类型声明**：`message-source.ts` 的 `declare module '@deepseek-ai/dsh-llm'` 改 `@deepseek-ai/dsh-llm/types`，node tsconfig 增 `/types` 路径映射。
- **M5 Cordis 关联服务键名 `.` → `:`**：`remote:directoryPicker`／`uiSession:sessionStatus`／`remote:serenityTrajectory`／`connection:authentication`；`host/contract.ts` 同改；`host-call-sites.test.ts` 正则字符类补 `:`。
- **M6 单档版本声明**：`VERIFIED_HOST_BANDS [{0.4.0-rc.1, 0.5.0}]`；18 个 dsh-* peer `^0.4.0-rc.1`；devDeps 全切 `0.4.0-rc.1`；cordis `^4.3.0`；schemastery `^3.21.0`。
- **F3 `dsp-develop host-fetch` 传递依赖补齐**（新 `hostDtsTransitivePackages`）：按 `.d.ts` 的 `from`／`import()`／`declare module` 迭代补齐（0.4.0-rc.1 实跑补 15 包，快照 112→127 包）。
- **验收**：新 `tests/workspace-040-adapt.test.ts` 12 条；变异 7 靶全红并还原；gate 10/10 绿（363 files / 5302 tests；coverage 91.56/83.6/92.2；pack-check 312；typecheck-host 0.4.0-rc.1 node 188 / client 431 零错）；docker 测试台 PASS=33 / FAIL=12（同批已知 12）；本机宿主升级 → deploy → health → verify-installed → 真机复核。

---

## v1.166.9 — 2026-12-29（**恢复飞书 IM 渠道（App ID + App Secret 即用，添加时自动检查必要权限）；侧栏改为标题行宁静号标签条 `ScopeTabs` ＋ 认知容器徽标 ＋ scoped「新会话」按钮；主 agent 恢复 `send_message`；浏览器面显示后端可见且无显示不回退无头；普通会话/搜索结果选中态整行反白；Desktop 0.16.0 `ui-workspace` 扩展点；sidecar 注入空理由不出「理由：」行；D-Bus 过滤代理默认关**）

- **恢复飞书 IM 渠道**（`src/im/feishu-account.ts`／`feishu-channel.ts`／`feishu-permissions.ts`）：长连接收（`message_id` 去重；单聊 `ou_<open_id>`、群 `group:<chat_id>` 带发言人前缀）；出站 `im.v1.message.create`；凭据 `FEISHU_<ID>_APPID|SECRET` 存 localstore；添加账号自动调 `GET /open-apis/application/v6/scopes` 核对三组必要权限并在缺权限时当场提示；面板加飞书表单与「检查权限」按钮。
- **侧栏宁静号切换（方案 Q）**：拆 `ActivityBar` → `ScopeTabs` 标题行标签条（≡ ＋ 每工作区芯片 ＋ 运行点；tooltip/aria 带「认知容器 · 名」）；左侧 44px 活动栏删除；scoped 视图标题行「新会话」按钮（`data-sidebar-new-session`）与题注；认知容器判据 = catalog root 非空（`isCognitiveContainer`/`cognitiveContainerWorkspaceIds`）＋组头「认知容器」徽标＋8 语 `workspace.cognitiveContainer`。
- **主 agent 恢复 `send_message`**：`MAIN_AGENT_HIDDEN_SUBAGENT_TOOLS` 4→3。
- **轨迹订阅机制说明面**：`admin config docs trajectory-subscription` 新章 ＋ config 章 §13；面板订阅视图、通知正文、指南与手册文案书面化。
- **浏览器面显示后端可见**：`SlotView.backend`（`list`/`status` 印 `backend=`）；`resolveDisplay` 无显示 ⇒ `backend:'none'`，`launchSlot` 拒绝启动并给出路（不再静默 `--headless=new`）。
- **普通会话/搜索结果行选中态整行反白**；**Desktop 0.16.0 `ui-workspace` 扩展点**（10 个扩展点，`tests/workspace-extension-points.test.ts` 11 条）；**sidecar 注入通知空理由不出行**；**D-Bus 过滤代理**（`SERENITY_BROWSER_DBUS_FILTER=1` 才启用，默认关）。
- **验收**：全量 362 files / 5289 tests 绿；飞书三测试＋变异靶；gate 10 步全绿；docker `v1669` PASS=33 FAIL=12（同批已知 12）；真机侧栏/搜索/行目录/新会话复核。

---

## 二、跨版本索引

| 版本 | 日期 | 一句话 |
|---|---|---|
| v1.166.13 | 2027-01-01 | 语音记录（改名＋环境区入口＋1 分钟阈值短记录直注全文不留文件）＋录制态按轨迹绑定与停止兜底＋按钮交互审美＋认知容器隐藏宿主工作区行＋0.4.0-rc.2 适配验证 |
| v1.166.12 | 2026-12-31 | 会议记录（录音/分片转写/定时注入）＋grep CPU 预算 4＋轨迹声明 trajectory.yaml＋遗留物自动清理＋两键退役 |
| v1.166.11 | 2026-12-30 | ACC 重构（五巨石拆分＋反向边解环＋死代码删除＋文档重生）＋未分组修复（0.4.0 工作区目录＋存量补挂）＋侧栏行布局 C |
| v1.166.10 | 2026-12-29 | DSH 0.4.0-rc.1 单档适配（searchStream／listedWorkingDirectory／dsh-llm/types／冒号服务键／host-fetch 传递依赖补齐） |
| v1.166.9 | 2026-12-29 | 飞书 IM 恢复＋侧栏标题行标签条 ScopeTabs＋认知容器徽标＋恢复 send_message＋订阅指南＋浏览器后端可见＋选中态反白＋Desktop 0.16 扩展点＋D-Bus 代理默认关 |

> 更早版本（< v1.166.8）的条目已随 2026-12-30 重构删除；从 git 历史（`git log`/`git show`）查阅。
