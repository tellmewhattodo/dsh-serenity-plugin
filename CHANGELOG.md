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

## v1.166.8 — 2026-12-27（**ACC 数据收发通道 Relay（`relay` 原生命令 ＋ `/relay/v1/*` HTTP item 面 ＋ 同端口 WebSocket `/relay/v1/stream` 流式面 ＋ sidecar 合并 `channel.onRelay`/`relaySend`/`onStream`）；修子会话/无真人会话进程重启后被重插假首轮；`serenity_bash` 新增 `sleep <seconds>`**）

- **Relay**（`src/relay/`，默认关，3083）：HTTP item 面（分片上传／一步提交／event／messages pull-ack／health-info；sha256 原子落盘、幂等、审计 jsonl 无 key）；同端口 WS 全双工流式面（任意二进制瞬态、不落盘；`Authorization: Bearer <key>`）；每 peer 独立 key（`RELAY_KEY_*` 存 localstore，timingSafeEqual，吊销即时）；新 face `relay`；sidecar 合并 `onRelay`/`relaySend`/`onStream`；新原生命令 `relay`。
- **假首轮持久判据**（`seams/bootstrap.ts hasFakeInitialTurnHistory`）：进程重启后已跑过的子会话/无真人会话不再重插假首轮。
- **`sleep` 原生命令**（`src/tools/sleep.ts`）：`sleep <seconds>` 0..600 秒，非阻塞、`exec.signal` 中止即退；越界/非数字拒 `INVALID_ARGS` exit 2。
- **验收**：全量 354 files / 5197 tests 绿；P1 实现 P2 真机验收（AC1–AC15／WS 5b）；gate 10 步全绿；docker 测试台与真机读数见 git 提交。

---

## 二、跨版本索引

| 版本 | 日期 | 一句话 |
|---|---|---|
| v1.166.11 | 2026-12-30 | ACC 重构（五巨石拆分＋反向边解环＋死代码删除＋文档重生）＋未分组修复（0.4.0 工作区目录＋存量补挂）＋侧栏行布局 C |
| v1.166.10 | 2026-12-29 | DSH 0.4.0-rc.1 单档适配（searchStream／listedWorkingDirectory／dsh-llm/types／冒号服务键／host-fetch 传递依赖补齐） |
| v1.166.9 | 2026-12-29 | 飞书 IM 恢复＋侧栏标题行标签条 ScopeTabs＋认知容器徽标＋恢复 send_message＋订阅指南＋浏览器后端可见＋选中态反白＋Desktop 0.16 扩展点＋D-Bus 代理默认关 |
| v1.166.8 | 2026-12-27 | ACC Relay 数据通道（HTTP item＋WS 流式＋sidecar 合并）＋假首轮持久判据＋sleep 原生命令 |

> 更早版本（< v1.166.8）的条目已随 2026-12-30 重构删除；从 git 历史（`git log`/`git show`）查阅。
