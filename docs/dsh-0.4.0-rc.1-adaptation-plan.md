# DSH 0.4.0-rc.1 对 dsp（dsh-serenity-plugin）的适配调研

> 体例照 [`dsh-0.3.0-adaptation-plan.md`](./dsh-0.3.0-adaptation-plan.md)。
> **本文件是"调研报告 + 方案"，不是"已实施"**。实施结果与发布细节的单一真相源仍是 `CHANGELOG.md`。
> **实施状态（2026-12-29 更新）**：已按 M1–M6 ＋ F3 实施，随 `v1.166.10` 发布（细节见 `CHANGELOG.md` v1.166.10）。
> 会话侧指针：CCC `AGENT_SESSIONS/2026-08-24--S142--.../SESSION.md`（续 747）与 `LOG/LOG.md`。

| 项 | 值 |
|---|---|
| **调查时刻** | 2026-12-27 11:1x~11:4x |
| **调查对象** | **`0.4.0-rc.1`** |
| **dist-tags（host-probe 原样）** | `latest` = `0.3.0-rc.5` ｜ `next` = `0.4.0-rc.1` ｜ `alpha` = `0.4.0-alpha.3` |
| **tarball 可达性** | `0.4.0-rc.1` → **200**（`0.3.0-rc.5` → 200） |
| **本机运行** | dsh `0.3.0-rc.5` ／ ACC `1.166.8` ／ `hostContract ok 51` ／ `versionOk true` |

---

## 0. 结论速览（BLUF）

1. **类型面断裂收敛为 5 条、4 个文件，全在 client 半**（node 半零错）。根因只有两类：
   会话内容搜索改流式（`ISessions.search` → `searchStream`，`SessionSearchResultItem` → `SessionSearchItem`）＋ 目录读取函数换家（`selectSessionDirectory` → `util-workspace-path` 的 `listedWorkingDirectory`）。
2. **另有两类"类型面看不见"的适配点**：① `declare module '@deepseek-ai/dsh-llm'` 必须改到 `@deepseek-ai/dsh-llm/types`（同一次编译里两个模块名同时出现时一组声明会被静默丢弃）；② Cordis 关联服务键名 `.` → `:`（当前 0.4.0-rc.1 有静默兼容层，**后续破坏性发布将移除**）。
3. **装得上/装不上是第三个独立面**：宿主装插件时按 `engines.dsh`（有则**独占**）否则 `peerDependencies` 逐条 `semver.satisfies(..., {includePrerelease:true})`。本包 package.json **无 `engines`**、peer 是 `^0.3.0-rc.2` ⇒ 对 `0.4.0-rc.1` **不满足**（0.x 的 caret 只放行同 minor）⇒ 不改 peer 会在安装/装载阶段被拒或被 `disabled`。本包的 `dsh.plugin.json` 里的 `engines.dsh` 宿主**不读**（grep 证据见 §3-A8）。
4. **运行时契约（我们用 `hostService`/`hostInjected` 动态读的那 20+ 个服务与成员）逐条核对：0.4.0-rc.1 全部仍在**（§3-A10）。我们订阅的 21 个宿主事件：**无一声明消失**（§3-A9）。
5. **宿主包里被删被换的东西（workflow/Ralph/tool-presentation 等）dsp 全都不引用**（grep 0 命中，§3-A11）。
6. 结论：**适配工作量可控**（约 6 处源码改动 + 版本声明同批改），但有 **3 件要 owner 拍板**（§7）：双档还是单档（默认：单档 `^0.4.0-rc.1`，照 0.3.0 先例）、是否顺带吸收官方 ui-workspace 0.4.0 新功能（默认：只做最小兼容）、何时把本机宿主从 0.3.0-rc.5 升到 0.4.0-rc.1。

---

## 1. 触发与基线核实

- **触发**（`msm dsp-develop host-probe`，2026-12-27 11:14）：
  - 本机现值 `0.3.0-rc.5`；dist-tags 全量：`latest=0.3.0-rc.5`、`next=0.4.0-rc.1`、`alpha=0.4.0-alpha.3` ⇒ 比 latest 新的版本 = `0.4.0-rc.1`（在 next 上）。
  - tarball 可达性：`0.3.0-rc.5` 200 ／ `0.4.0-rc.1` 200 ⇒ 可下载（不是拿 README 当证据）。
- **本机基线**（`dashboard health`）：`accVersion 1.166.8` ／ `dshVersion 0.3.0-rc.5` ／ `hostContract { ok: true, checked: 51, versionOk: true, issues: [] }`。
- **dsp 仓状态**：`dsp-develop status` → package.json / dsh.plugin.json / CHANGELOG 三处均 `1.166.8`，git clean。

---

## 2. 方法（八步链 1–3 步 + 本轮补做的机械化普查）

按维护 skill `references/20-host-compat.md §5.0` 走。支柱仍是 `host-fetch` + `typecheck-host`，本轮在其外**补了三层机械化普查**（因为 owner 要"全面可靠"）：

| 普查 | 脚本（S142 `tests/`） | 回答什么 |
|---|---|---|
| 快照对称性 + 引用解析 + 导出符号增删 | `survey-host-040rc1.dev.test.ts` | ① 两版包差集；② dsp 引用的 74 个宿主说明符在新快照能否解析；③ 57 个引用包的 `.d.ts` 导出符号增删；④ 每包文件改动量 |
| `.d.ts` 非注释行全集差 | `diff-host-dts-040rc1.dev.test.ts` | 捞出「消失的声明」（被删 export / 事件名 / 字段 / 选项键）——187 个变动 `.d.ts` 的逐行增删 |
| 事件名 / 服务名双核对 | `check-host-events-040rc1.dev.test.ts` | dsp 订阅的 21 个事件、19 个服务名逐条对两版宿主 `.d.ts` 文本；另给两版**事件词表差集** |
| 快照传递依赖完整性 | `check-host-imports-complete.dev.test.ts` | 快照内所有 `.d.ts` 的 `@deepseek-ai/*` import 能否落位（抓 `skipLibCheck` 掩盖的缺包） |
| vendor 版本补取 | `probe-cordis-430.dev.test.ts` + `probe-fetch-vendor-430.dev.test.ts` + `diff-vendor-430.dev.test.ts` | cordis 4.2.0→4.3.0、schemastery 3.18.4→3.21.0 的 `.d.ts` 行差（host 新要求 `~4.3.0` / `~3.21.0`） |

**快照事实（可复算）**：
- `_tmp/host-0.4.0-rc.1/`：63 包（`host-fetch` 默认集）→ 本轮**手工补解 60 个**（新包 `dsh-session-search`、`dsh-working-directory`、`dsh-client-input-trigger`、`dsh-client-commands`、`dsh-base`、`dsh-goal`、`dsh-agent-default-model`、`dsh-storage-domain`、`dsh-session-query`、`dsh-plugin-manager`、`dsh-plugin-manager` 之外 50+ 个被宿主 `.d.ts` 传递引用的包）→ **112 包**。
- `_tmp/host-0.3.0-rc.5/` 同法补齐（对称；`dsh-session-search`、`dsh-client-commands`、`dsh-client-input-trigger` 在 0.3.0-rc.5 **不存在** —— 0.4.0 新增）。
- **vendor 版本替换**：快照原带的 cordis 4.2.0 / schemastery 3.18.4 是"仓库已装版本"（host-fetch 的 vendor 钉法）；0.4.0-rc.1 实际要求 `~4.3.0` / `~3.21.0` ⇒ 单独 npm pack 4.3.0 / 3.21.0 覆盖进快照后再跑 `typecheck-host`（才是在真依赖组合上验的）。
- **补齐前后 `typecheck-host 0.4.0-rc.1` 都只有同样 5 条 client 错误**（node 143→181 文件、client 319→420 文件载入）；⇒ 结论不变，但宿主类型不再因缺包退化成 any。

---

## 3. 证据分档

### A. 已核实（可复算）

#### A1–A5 类型面断裂（`dsp-develop typecheck-host 0.4.0-rc.1` 原文，client 半 5 条）

| # | 文件:行 | 现状 | 改成 | 为什么必须改（失效表象） |
|---|---|---|---|---|
| **A1** | `src/client/workspace/contract/slots.ts:50` | `import type { SessionSearchResultItem } from '@deepseek-ai/dsh-api-session-controller/client'` | `SessionSearchItem`（新形状：`sessionId` / `title?` / `field` / `snippet` / `highlights`） | 宿主已删 `SessionSearchResultItem` 导出（`lib/types/client/sessions/manager.d.ts` 里该 interface 消失；`SessionSearchItem` 移入 `lib/types/types.d.ts` 并由 `/client` 再导出）。前端 `tsc` 直接红；`typecheck-host` 实测 TS2724 |
| **A2** | `src/client/workspace/index.ts:254-258` | `const result = await sessions.search(query, signal); if (!result.ok) …; return result.value` | `sessions.searchStream(request, signal)` 返回 `AsyncIterable<SessionSearchFrame>`：`matches` 帧带 `items`；末帧 `done` 带 `{hasMore, available, complete, progress?}` | **`ISessions.search` 在 0.4.0-rc.1 已不存在**（`client/contract/sessions.d.ts:60-176` 无 search；只剩 `searchStream(request: SessionSearchStreamRequest, signal): AsyncIterable<SessionSearchFrame>`）。不改 ⇒ **调用点运行时 TypeError**（`sessions.search is not a function`）＋ 类型红 |
| **A3** | `src/client/workspace/contract/slots.ts:319-322` | `searchSessions: (query: string, signal: AbortSignal) => Promise<{ items: readonly SessionSearchResultItem[]; hasMore: boolean }>` | 两选一：保持聚合形态改类型为 `SessionSearchItem`；或照官方 ui-workspace 0.4.0 改成 `(request: SessionSearchStreamRequest, signal: AbortSignal) => AsyncIterable<SessionSearchFrame>` | 与 A1/A2 同一能力的类型面；`WorkspaceBrowser.tsx:1269` 的 `searchSessions(normalizedQuery, controller.signal).then(...)` 依赖聚合 Promise 形态 ⇒ A3 与 A4 必须同批选同一条路 |
| **A4** | `src/client/workspace/rows/WorkspaceBrowser.tsx:30`（另 `:827`） | `SessionSearchResultItem` 类型引用 | `SessionSearchItem` | TS2724（同上） |
| **A5** | `src/client/workspace/tree.ts:7`、`:9`、`:430`、`:634`、`:642` | `import { selectSessionDirectory } from '@deepseek-ai/dsh-api-session-controller/client/directories'`；`const root = selectSessionDirectory(list, s.id)`；`deriveSearchResults(..., content: { items: readonly SessionSearchResultItem[]; hasMore: boolean }, ...)` | ① `import { listedWorkingDirectory } from '@deepseek-ai/dsh-util-workspace-path'`，`const root = listedWorkingDirectory(list, s.id)`（官方 ui-workspace 0.4.0 `tree.ts:16,409` 正是这样改的，语义等价：投影 `workingDirectory`，否则行 header `cwd`）；② `SessionSearchItem` | **`@deepseek-ai/dsh-api-session-controller/client/directories` 子路径在 0.4.0-rc.1 的 exports 里已没有**（包在、子路径解析不了：`./client/directories` 消失；新 `directories` 只导出 `sessionDirectory(session: SessionFace)` / `executionDirectory(session: ISession)`，都要打开会话才有）⇒ 模块整个解析不了 = 运行期报错 + 类型红 |
| **A6** | `src/kernel/message-source.ts:47` | `declare module '@deepseek-ai/dsh-llm' { interface MessageSourceMap { 'plugin:dsh-serenity-hooks': … } }` | `declare module '@deepseek-ai/dsh-llm/types' { … }`（导入改 `@deepseek-ai/dsh-llm/types`） | 官方升级指引 v0.4.0-alpha.3「在 `@deepseek-ai/dsh-llm/types` 上声明 LLM 映射表条目」：宿主各包已改在同名 `/types` 上合并；同一编译里两个模块名并存 ⇒ **TS 可能静默丢弃一组** ⇒ 我们的 `plugin:dsh-serenity-hooks` kind 会间歇非法（`Type '"plugin:dsh-serenity-hooks"' is not assignable…`），取决于文件加载顺序。**这正是本次 `typecheck-host` 没红也看不见的一类** |
| **A7** | `src/client/workspace/index.ts:217-218`、`:391`；`src/gateway/dsh-peer.ts:162`、`:166`；`src/host/contract.ts:380-384`（`id`/`name` = `connection.authentication`） | `inject` 用 `'remote.directoryPicker'`、`'uiSession.sessionStatus'`；`ctx.get('remote.serenityTrajectory')`；`hostService(..., 'connection.authentication')` | `'remote:directoryPicker'`、`'uiSession:sessionStatus'`、`'remote:serenityTrajectory'`、`'connection:authentication'`（属性访问 `ctx.remote.directoryPicker` / `ctx.uiSession.sessionStatus` **不变**） | 官方升级指引 v0.4.0-alpha.1「Cordis 关联服务键名改用 `:` 替代 `.`」：`remote.<ns>`→`remote:<ns>`、`connection.authentication`→`connection:authentication`、`uiSession.sessionStatus`→`uiSession:sessionStatus`。**0.4.0-rc.1 有静默兼容层（`. → :` 规范化，不告警）⇒ 现在不改也跑**；但官方明说"该兼容将在后续破坏性发布中移除" ⇒ 属**定时炸弹**，同批改掉 |
| **A8** | `package.json:85-106`（peerDependencies）、`dsh.plugin.json:7`（engines.dsh，**宿主不读**） | 18 个 dsh-* peer 全是 `^0.3.0-rc.2`；package.json 无 `engines` | peer 补 `^0.4.0-rc.1`（或改单档）；与 `src/host/contract.ts:658-662` 的 `VERIFIED_HOST_BANDS` 同批 | 宿主 `dsh-app-boot/src/plugin-compatibility.ts:55-74`：**有 `engines.dsh` 就只看它、忽略 peer**；没有才逐条 `semver.satisfies(runtime, range, {includePrerelease:true})`。`^0.3.0-rc.2` 对 `0.4.0-rc.1` 不成立（0.x caret 只放行同 minor）⇒ 0.4.0-rc.1 上安装会 `incompatible-version`，或装载时被 `compatibility-preflight` 把行 `disabled` 并 stderr 告警。⚠️ `dsh.plugin.json` 的 `engines.dsh` 在整个快照（dsh / app-boot / plugin-manager / web-app）**grep 不到读取点** ⇒ 不是宿主门 |
| **A9** | `src/**` 里 21 个事件名 | 订阅/发射的事件全部两版宿主词表都有（含 `agent/pre-step`、`agent/inbox/inserted`、`session/created`、`system-prompt/*` 等） | 不动 | 两版词表差集：**消失 8 个**（`agent/request-error`、`session/page`、`session/search`、`slash/input-begin-command`、`slash/input-consume-token`、`slash/input-insert-reference`、`slash/input-insert-text`、`workspace/name-conflict`）——**dsp 一个都没用**；新增 11 个（`agent/paused`、`agent/request-finish`、`agent/resumed`、`session-persistence/flush`、`tool-workflow/*`×4 退场遗留、`workspace/environment-not-found`、`workspace/environment-resources-invalid`、`workspace/session-deleted`） |
| **A10** | 运行时读宿主服务（`hostService`/`hostInjected`/`ctx.get`，类型系统看不见的字符串面） | 见下表所有条目 | 全部仍在 ⇒ 不动 | 逐条 grep 新快照 `.d.ts`（每次带文件:行，均可复算） |

A10 明细（服务 → 成员 → 新宿主证据）：

| 服务（访问方式） | 我们用的成员 | 0.4.0-rc.1 证据 |
|---|---|---|
| `sessions`（injected） | `list()`、`get(id)`；`Session.snapshotEvents()`、`.header.cwd` | `dsh-session/lib/types/store.d.ts:75,80`（接口与 rc.5 逐字相同）；`lib/types/session.d.ts:68` |
| `agents`（injected） | `create(...)`、`get(id)` | `dsh-agent/lib/types/index.d.ts`（`create(options?)`；`:265` `get(id): Agent \| undefined`）；新 `start(ownerCtx, request)` 是新增，不冲突 |
| `tools`（injected） | `register`、`guard`、`get` | `dsh-tools/lib/types/index.d.ts:70`（register）、`:154`（get）、`:253`（guard） |
| `webServer`（injected） | `register`、`port` | `dsh-host-webserver/lib/types/index.d.ts:262` |
| `settings`（injected） | `configure`、`describe`、`update` | `dsh-settings/lib/types/index.d.ts:80,98,104` |
| `web`（injected） | `registerFetchProvider`、`search` | `dsh-web/lib/types/index.d.ts:90,110` |
| `systemPrompt`（injected） | `section(...)`（全局 + `agent.ctx` scoped）、`suppressRuntimeContext()` | `dsh-system-prompt/lib/types/index.d.ts:355`（suppress）；类型面 typecheck 零错 |
| `sessionProjections`（injected） | `snapshot(session, keys?)` | `dsh-session-projection/lib/types/index.d.ts:281`（与 rc.5 同签名） |
| `skills`（injected） | `registerProvider(create)` | `dsh-skill/lib/types/index.d.ts:267` |
| `shellEnv`（injected） | （inject 列表成员，未用成员） | 包仍在；`dsh-shell-env/lib/types/error.d.ts` 只有引号风格变化 |
| `sessionPersistence`（lazy） | `list()`、`stat(id)` | `dsh-session-persistence/lib/types/index.d.ts:279`（list）、`:273`（stat） |
| `workspaceRegistry`（lazy） | `list()`、`get archivedSessionIds()` | `dsh-workspace/lib/types/index.d.ts:349`（getter） |
| `sessionController`（lazy） | `resolveAgent` | `dsh-api-session-controller/lib/types/index.d.ts:64` |
| `subagents`（lazy） | `sendMessage(sender, targetId, content, options)`、`listDescendants(rootSessionId, signal)` | `dsh-subagent/lib/types/index.d.ts:184,240` |
| `sessionQuery`（lazy） | `observeSession(id, options?)` | `dsh-session-query/lib/types/index.d.ts:56` |
| `connection`（lazy） | `createPeer({principal:{kind:'owner'}, interactions})` | `dsh-client-connection/lib/types/rpc-host.d.ts:37-40`；`ConnectionInteractions = 'answer' \| 'none'`（`connect-protocol.d.ts:3`）；`PrincipalMap.owner` 仍在（`dsh-typert-protocol/lib/types/types.d.ts:365-366`） |
| `connection.authentication`（lazy） | `register(provider)` | `dsh-client-connection/lib/types/authentication.d.ts:16` |
| `agentDefaultModel`（lazy） | `currentSelection()` | `dsh-agent-default-model/lib/types/index.d.ts:42`（返回值 `ModelSelection`，我们只用 `.provider/.model/.reasoningEffort` 的可选读） |
| `agentPresets`（lazy） | `serviceFor(agent, name)` | `dsh-agent-preset-registry/lib/types/index.d.ts:138` |
| `attachments`（lazy） | `saveImage`、`imageLimits` | `dsh-attachment/lib/types/index.d.ts`（`saveImage` 仍在；新 `admission.d.ts`） |
| `storageDomain`（lazy） | `open(spec)` | `dsh-storage-domain/lib/types/index.d.ts:83` |
| `tokenMeter`（lazy） | `estimateMessage(message)` | `dsh-token-meter/lib/types/index.d.ts:64` |
| `goals`（lazy） | `get(agent)`、`resume(agent, ref)` | `dsh-goal/lib/types/index.d.ts:70,109` |
| client 服务 `sessions`(ISessions)/`workspaces`(IWorkspaces)/`remote`/`remoteAccess`/`uiSession.sessionStatus`/`contextMenus`/`shortcuts`/`locale`/`layout`/`slots`/`uiSession` | 见 typecheck-host client 半（零错除 A1–A5） | `dsh-api-session-controller/lib/types/client/*`、`dsh-api-workspace-controller/lib/types/client/service.d.ts`、各 ui-* 包 |

#### A11 宿主包增删/依赖版本（`@deepseek-ai/dsh` CLI package.json 两版对比）

- 依赖范围抬升：`cordis ~4.2.1 → ~4.3.0`；`cordis-plugin-include ~1.2.1 → ~1.3.0`；`cordis-plugin-loader ~1.2.1 → ~1.3.0`；`cordis-plugin-timer ~1.3.1 → ~1.4.0`；`schemastery ~3.20.1 → ~3.21.0`。
- **新增**：`dsh-progress-updates`；库包 `dsh-session-search`（0.4.0 新包，`dist-tags.next=0.4.0-rc.1`，2026-12-26 首发）、`dsh-client-commands`、`dsh-client-input-trigger`。
- **移除**：`dsh-agent-tool-presentation`、`dsh-tool-workflow`、`dsh-workflow-ptc`、`dsh-experimental-ralph-bundle`、`dsh-tool-ralph` —— dsp 源码 grep **0 命中**（这些名字在 dsp `src/` 一个都不出现）。
- `dsh-session` 新增 `retired-events.ts`（只登记旧 workflow 事件类型，不影响我们）；`SESSION_FORMAT_VERSION` 仍 = 4。

#### A12 vendor 包（cordis / schemastery）

- cordis 4.2.0 → 4.3.0 `.d.ts` 行差：**`on/once` 的 `options?: boolean | EventOptions` 变成 `options?: EventOptions`（布尔简写删除）**；新增 `Context.std`（`Namespace<this,'std'>`）、`Fiber.signal`/`Fiber.task`、`Reflect.namespace`、`normalizeServiceName`。dsp 用 cordis 4.3.0 类型重跑 `typecheck-host`：**零新增错误** ⇒ dsp 没有用布尔简写。
- schemastery 3.18.4 → 3.21.0：`.d.ts` **零变化**（只有 package.json/map 变）。

#### A13 `host-fetch` 默认集的盲区（工具面发现，不是宿主问题）

- 默认包集 = peerDeps ＋ client 包 ＋ 硬编码 extras ＋ 两份基准 tsconfig 的 `paths` 派生（`scripts/dsp-develop.ts:1410-1574`）。**它不含宿主 .d.ts 的传递 import** ⇒ 0.4.0-rc.1 的新包（`dsh-session-search`、`dsh-working-directory`、`dsh-client-input-trigger` 等 52 个）全部落空。
- `typecheck-host` 开 `skipLibCheck` ⇒ 这些缺失**不报错**（类型静默退化成 any）；本轮的 `check-host-imports-complete` 才把它们揪出来。
- 影响：**结论没变（补齐前后都只有 5 条 client 错）**，但"零错误"的可信度在补齐前是假的。⇒ 方案里列一条工具面改进（§5-F）。

#### A14 官方参考：宿主自己怎么改（`@deepseek-ai/dsh-client-ui-workspace@0.4.0-rc.1`）

我们的 `src/client/workspace/` 是 vendored 的官方 ui-workspace（0.3.0-rc.2 起 fork，官方行由 `cordis.patch.yml` disabled）。官方 0.4.0-rc.1 的对应改动（可照抄的最小面）：
- `src/client/index.ts:185`: `searchSessions = (request, signal) => sessions.searchStream(request, signal)`；
- `rows/WorkspaceBrowser.tsx:799-811,1244-1320`：`RemoteSearchState` 增加 `unavailable`/`complete`/`progress`，`ARCHIVED_SEARCH` 映射 `{default:'exclude', show:'include', only:'only'}`，`searchStream` 帧循环、`expanded`/`seen`/`continuation` 分页、`searchRetryMs/searchRetryMaxMs` 重试；
- `tree.ts:16,409`: `listedWorkingDirectory(list, s.id)`；`tree.ts:108,112,674,684`: `SessionSearchItem` 且结果带 `field`/`highlights`；
- `contract/slots.ts:17,363-366`: `searchSessions` 改流式类型；
- 另（不属断裂，是功能面）：workspace environments（`defaultEnvironmentId`/`environments`/`updateEnvironment`/`checkResources`、第四个 directoryFlow slot `workspace.dialogs.directoryFlow`、`workspace.rename` 菜单 id → `workspace.edit`）。
- ⚠️ 官方 `WorkspaceView` 新增**必填** `defaultEnvironmentId`，但 `path` 仍在（主目录），我们 vendored 的 `WorkspaceView` 消费点（`tree.ts` 的 `workspace.path`、`title` 等）类型上兼容。

#### A15 兼容门（安装/装载）

- `dsh-app-boot/src/plugin-compatibility.ts:51-53`: `semver.satisfies(runtime, range, {includePrerelease:true})`；`:57-61` **有 `engines.dsh` 独占**；`:62-73` 否则逐条查 `@deepseek-ai/dsh` 与 `@deepseek-ai/dsh-*` peer。
- `dsh-plugin-manager/src/index.ts:625-626,941-944,1165-1166`：安装/列表/改动时 `evaluatePluginCompatibility(...)`，不满足 ⇒ `incompatible-version` 抛错 / `incompatible` 字段。
- `dsh-app-boot/src/compatibility-preflight.ts:89-113`：装载前逐行查 manifest（读包 `package.json`），不满足 ⇒ 整行 `disabled` 并在 stderr 打 `pluginCompatibilityWarning`（`Plugin … is incompatible with dsh 0.4.0-rc.1: requirements {…}`）。
- dsp `package.json` 没有 `engines`；18 个 dsh peer 全是 `^0.3.0-rc.2` ⇒ **在 0.4.0-rc.1 上必被拒/必被 disable**，除非同批改 peer（或加 `engines.dsh`——但那是把门收成一个区间串，与 `VERIFIED_HOST_BANDS`「声明一处、判据派生」的既有口径不符，**不建议**）。

### B. 推断（未实测，单独成表）

| # | 推断 | 依据 | 缺什么证据 |
|---|---|---|---|
| B1 | 0.4.0-rc.1 上插件整机跑起来（apply/装载/各 seam）除了 A1–A5、A6、A7 之外不会再有别的类型断点 | 完整快照（112 包）＋ cordis 4.3.0 ＋ schemastery 3.21.0 的 `typecheck-host` 只剩 5 条 client 错 | **未跑 docker 测试台**（`bench-docker` 要等适配后、插件 tarball 才能装）；未真机 |
| B2 | `^0.3.0-rc.2` 在 0.4.0-rc.1 上会被拒 | `semver.satisfies` 规则 + 0.3.0-rc.1 轮 docker 实测的同类记录（`installation rejected`） | 本轮未真的装一次（本机仍 0.3.0-rc.5，装 0.4.0-rc.1 需 owner 令）；可用隔离 docker 验（适配后） |
| B3 | 0.4.0-rc.1 的 `. → :` 兼容层运行时确实生效 | 官方升级指引原话「当前版本内嵌 cordis 与 cordis-plugin-loader 提供不输出告警的 `.` → `:` 规范化兼容（补丁 P19）」 | 未在 0.4.0-rc.1 真机加载旧键插件验证 |
| B4 | 我们的 dsp bundle 客户端（`dsh.client.inject` 15 项）在 0.4.0-rc.1 仍能解析同一批包名 | 该 15 个包在 0.4.0-rc.1 快照里逐个仍在（列表对照） | 未在真机加载 client bundle |
| B5 | 搜索改为流式聚合（`archived:'include'`）能与旧 `sessions.search` 语义等价 | 官方指南：「`archived: 'include'` 保留已移除端点会返回的已归档会话」；旧实现（0.3.0-rc.5 `list.ts:167-229`）不看归档集合 | 未在 0.4.0-rc.1 测一次实际命中（旧实现用 `sessionQuery`，新实现用 `ctx.sessionSearch` 索引） |

### C. 查不到

| # | 查不到什么 | 说明 |
|---|---|---|
| C1 | `0.4.0-rc.1` 官方 release notes / 从 0.3.0-rc.5 起步的升级指引条目 | `@deepseek-ai/dsh` 内置 `docs/upgrade-guide/README.md` 最高只到 **v0.4.0-alpha.3**（且其 `v<T>` 语义是「从 vT 到下一版」；没有 v0.3.0-rc.5 / v0.4.0-rc.1 两节）。本轮只按 alpha.1/2/3 三节 ＋ 两版源码 diff 推 |
| C2 | `.` 键名兼容层"何时移除" | 指南只说 "later breaking release"，未给版本号 |
| C3 | 官方 0.4.0-rc.1 是否有已知问题/回归 | 未查外部发布页（本报告不做外部未经核实的转述） |

---

## 4. 影响面（每条：从谁调 → 经过哪几层 → 断在哪 → 表象）

**E1（A1–A4）会话内容搜索改流式**
```
用户输入搜索词
 → WorkspaceBrowser.tsx:1269  searchSessions(normalizedQuery, controller.signal).then(...)
   → 注入面 contract/slots.ts:319  searchSessions（聚合 Promise 契约）
     → workspace/index.ts:254  async (query, signal) => { const r = await sessions.search(...); ... }
       → ISessions.search  ← 🔴 0.4.0-rc.1 不存在
         （只有 ISessions.searchStream(request, signal): AsyncIterable<SessionSearchFrame>）
```
- **断点表象**：类型红（TS2339 `Property 'search' does not exist on type 'ISessions'`）＋ 运行时一旦真跑 ⇒ `TypeError: sessions.search is not a function`（搜索框一敲就抛，被 `.then` 前的 async 抛成未处理 rejection）。
- 另：命中行渲染 `WorkspaceBrowser.tsx:346/……` 使用 `item.snippet` → 新 `SessionSearchItem.snippet` 仍在（兼容）；`field`/`highlights`/`title` 是新可选增强。

**E2（A5）行目录读取**
```
tree.ts:426-446 sessionNode(s)
 → tree.ts:9  import selectSessionDirectory from '@deepseek-ai/dsh-api-session-controller/client/directories'
   → tree.ts:430 selectSessionDirectory(list, s.id)  ← 🔴 导出与子路径都没了（exports 无 ./client/directories）
```
- **断点表象**：打包期/类型期红（TS2724）；若忽略类型强行构建，运行期模块解析失败（import 抛错，侧栏渲染树整个挂）。
- 新替代：`listedWorkingDirectory(list, s.id)`（`@deepseek-ai/dsh-util-workspace-path`，`lib/types/index.d.ts:23-30`，形状 `{byId: {[id]: {cwd?, projectionValues?.workingDirectory?}}}`——正是 `SessionListState` 的 `byId` 形状）。

**E3（A6）LLM 映射表的模块声明路径**
```
kernel/message-source.ts:47  declare module '@deepseek-ai/dsh-llm' { interface MessageSourceMap {…} }
 → 宿主包（dsh-session / dsh-compaction / dsh-tools …）在 '@deepseek-ai/dsh-llm/types' 上合并
```
- **断点表象**：**静默类型层**——我们 `createUserMessage({ source: PLUGIN_SOURCE })` 的 kind 合法性取决于 TS 保留了哪组声明；症状是时有时无的 `not assignable to MessageSource`（换成正确模块名即消）。运行时零影响（指南原文）。

**E4（A7）关联服务键名**
```
client/workspace/index.ts:217-218  export const inject = [..., 'remote','remote.directoryPicker', ..., 'uiSession','uiSession.sessionStatus', ...]
gateway/dsh-peer.ts:162/166       hostService(ctx, 'connection.authentication')（回退走 connection.authentication）
client/workspace/index.ts:391     ctx.get('remote.serenityTrajectory')
```
- **断点表象**：0.4.0-rc.1 上**不炸**（兼容层 `.→:`）；**将来**破坏性发布删兼容层后，`inject` 缺依赖（fiber 不激活，侧栏不渲染 / 搜索与目录选择不用）＋ `ctx.get('connection.authentication')` 返回 undefined（网关落回匿名反代 → 3081 登录后接口 401）。属**延期才爆的静默**。

**E5（A8）安装/装载兼容门**
```
dsh plugin add / dsh web 启动 preflight
 → evaluatePluginCompatibility(包 package.json)
   → 无 engines → 逐条查 18 个 dsh-* peer：^0.3.0-rc.2 satisfies 0.4.0-rc.1? → false
 → 安装：ManagementFailure('incompatible-version') ／ 装载：行 disabled + stderr 警告
```
- **断点表象**：**响亮**（拒绝安装 / 行被 disable）；但若只改 peer 不改 `VERIFIED_HOST_BANDS`（`contract.ts:658-662`）：**装上了但 `hostContract.versionOk=false`**，`dashboard health` issues 报越界——两处必须同批。

**E6（A9/A11/A12，无影响，列了以示核过）**
- 消失的 8 个事件 dsp 没用；移除的包 dsp 没用；cordis 的 `on/once` 布尔参数 dsp 没用（4.3.0 类型下零错）。
- ⚠️ 顺带核查：`cordis.patch.yml` 里 disabled 的两行 `web-fetch-http`（id 在 `dsh-base/cordis.patch.yml:539` 仍有）与 `ui-workspace`（id 在 `dsh-web-app/cordis.patch.yml:480` 仍有）都还在 ⇒ patch 不会落空。

---

## 5. 方案（文件:行 ＋ 现状 → 改成 → 为什么 → 机械判据）

### 最小兼容体（推荐默认；M1–M6）

| # | 位置 | 改动 | 机械判据 |
|---|---|---|---|
| **M1** | `src/client/workspace/contract/slots.ts:50`、`rows/WorkspaceBrowser.tsx:30`、`tree.ts:7` | `SessionSearchResultItem` → `SessionSearchItem`（三处 import + 两处类型引用 `slots.ts:322`、`tree.ts:634,642`） | `typecheck-host 0.4.0-rc.1` 该 4 条 TS2724 消失；`npm run typecheck` 仍绿 |
| **M2** | `src/client/workspace/index.ts:254-258` | 最小适配：保持 `WorkspaceBrowserInjected.searchSessions` 的聚合 Promise 形态不变，把内部实现换成消费 `sessions.searchStream({ query, archived: 'include' }, signal)`：收集所有 `matches` 帧的 `items`，从 `done` 帧取 `hasMore`；`available === false` 时返回 `{items: [], hasMore: false}`（不是抛错） | 单测：mock `searchStream` 产出 `matches`×2 + `done` → 断言返回 items 合并、hasMore 取 done；`typecheck-host` 无 TS2339；rg `sessions\.search\(` = 0 |
| **M3** | `src/client/workspace/tree.ts:9,430` | 删 `selectSessionDirectory` import；改 `import { listedWorkingDirectory } from '@deepseek-ai/dsh-util-workspace-path'`；`const root = listedWorkingDirectory(list, s.id)` | `typecheck-host` 的 `selectSessionDirectory` TS2724 消失；单测断言 projection 优先、回落 header cwd（同旧语义） |
| **M4** | `src/kernel/message-source.ts:47`（＋同文件 import 那行） | `declare module '@deepseek-ai/dsh-llm'` → `declare module '@deepseek-ai/dsh-llm/types'`；`import type { ContextFormed, MessageSource } from '@deepseek-ai/dsh-llm'` → 从 `@deepseek-ai/dsh-llm/types` 或保持根入口导入（指引说"导入函数无需改"，只改 augment 目标；为稳妥两者统一到 `/types` 时确认 `createUserMessage` 仍在根） | rg `declare module '@deepseek-ai/dsh-llm'` = 0；rg `declare module '@deepseek-ai/dsh-llm/types'` = 1；`typecheck` 绿；补一条"同一文件里 `createUserMessage({source:{kind:'plugin:dsh-serenity-hooks'}})` 类型合法"的编译期钉（已有同类断言则复用） |
| **M5** | `src/client/workspace/index.ts:217-218`、`:391`；`src/gateway/dsh-peer.ts:162,166`；`src/host/contract.ts:380-384`（及 `tests/host-call-sites.test.ts` 若有字面量） | 关联键名 `.` → `:`：`'remote.directoryPicker'`→`'remote:directoryPicker'`、`'uiSession.sessionStatus'`→`'uiSession:sessionStatus'`、`ctx.get('remote.serenityTrajectory')`→`'remote:serenityTrajectory'`、`hostService(...,'connection.authentication')`→`'connection:authentication'`、contract 条目的 `id`/`name` 同改（`id` 同时是登记键，注意其它表引用） | rg 以上旧字面量（排除 `ctx.remote.*`/`ctx.uiSession.*` 属性访问与注释）在 src = 0；`typecheck-host` 绿；`hostContract` 探针（单测）仍能取到 `connection:authentication` |
| **M6** | `package.json:85-106` peerDeps（18 项）；`src/host/contract.ts:658-662` `VERIFIED_HOST_BANDS`；`package.json:133-189` devDeps 钉版；`dsh.plugin.json:7` 与两处 description | 二选一（见 §7-A）：**(默认) 单档**：`VERIFIED_HOST_BANDS = [{ floor: '0.4.0-rc.1', ceiling: '0.5.0' }]`；peer `^0.3.0-rc.2` → `^0.4.0-rc.1`；devDeps `0.3.0-rc.2` → `0.4.0-rc.1`；`dsh.plugin.json` description 写「适配 DSH 0.4.0-rc.1（仅此一档）」。**或双档**：`floor 0.3.0-rc.2` 与 `floor 0.4.0-rc.1` 并存（注意 A1–A5 的 API 在 0.3.0-rc.5 上**不存在** ⇒ 双档需要运行期探测 + 类型放宽，成本明显更高） | `npm pack --dry-run` 后 peerDependencies 含 `^0.4.0-rc.1`；`tests/host-contract.test.ts`（跨文件逐字对账 peer ↔ band）绿；`evaluatePluginCompatibility(pkg, {}, '0.4.0-rc.1') === undefined` |

### 可选项（不是断裂，视 owner 拍板 §7-B）

- **F1 流式搜索界面**：照官方 0.4.0-rc.1 的 `WorkspaceBrowser` 改（`RemoteSearchState`+帧循环+`expanded`/`seen`/`continuation` + `ARCHIVED_SEARCH` + retry）；我们的 trajectory 行筛选逻辑保留。判据：搜索面板在真机对 `archivedFilter=only` 也返回结果。
- **F2 workspace environments UI**：`IWorkspaces.environments`/`updateEnvironment`/`checkResources`、`workspace.dialogs.directoryFlow`、`workspace.edit` 菜单（我们的 `workspace.rename` 属自声明 vendored 契约，不冲突；不合并上游也行）。
- **F3 工具面**：`host-fetch` 默认集补传递依赖（两种实现：① 递归扫描解包 `.d.ts` 的 `@deepseek-ai/*` import 补齐；② 至少把 0.4.0 新包显式加表）。判据：`check-host-imports-complete` 缺失列表为空；`host-fetch` 幂等；再跑 `typecheck-host` 结果与手工补齐一致（本轮：node 0 错 / client 5 错）。
- **F4 文档/技能同步**：`references/20-host-compat.md` 增 0.4.0-rc.1 沿革节；`dsh.plugin.json` description 与 README 版本行；`CHANGELOG.md`。

### 顺序与同批约束

- **M1+M2+M3 必须同批**（同一块搜索/行目录 UI 的类型面与实现面，拆开任一都会编译红或运行错）。
- **M4 独立可做**（纯类型声明路径）。
- **M5 独立可做**（现版本兼容层兜着，属预防）。
- **M6 必须与 §7-A 的裁决同批**；M6 不落 ⇒ 在 0.4.0-rc.1 上根本装不上/行会被 disable（§3-A8）。

---

## 6. 验证判据（实施完成后按此验收）

1. **适配专用**：`msm dsp-develop typecheck-host 0.4.0-rc.1` → node + client 双半 **exit 0**。⚠️ 复算前提：`_tmp/host-0.4.0-rc.1/` 要含本轮补的传依赖包，且 cordis 已换成 4.3.0 / schemastery 3.21.0（否则又回到 4.2.0 快照；`host-fetch` 的 vendor 钉法见 §3-A13）。
2. **六项门禁**：typecheck / typecheck-host / test / coverage / build / pack-check（＋ `typecheck-scripts` 探针）。
3. **旧名归零**（grep 退出码 1 / 计数 0）：`SessionSearchResultItem`、`selectSessionDirectory`、`sessions.search(`、`declare module '@deepseek-ai/dsh-llm'`、注入/服务旧点号键（`'remote.directoryPicker'`、`'uiSession.sessionStatus'`、`'connection.authentication'`、`'remote.serenityTrajectory'`）。
4. **新名在场**：`SessionSearchItem`、`searchStream(`、`listedWorkingDirectory`、`declare module '@deepseek-ai/dsh-llm/types'`、`'remote:directoryPicker'`、`'uiSession:sessionStatus'`、`'connection:authentication'`。
5. **兼容门**：`npm pack --dry-run` 产物的 peerDeps 含 `^0.4.0-rc.1`；用 `dsh-app-boot` 的 `evaluatePluginCompatibility` 对 `0.4.0-rc.1` 返回 `undefined`（满足）；`tests/host-contract.test.ts` 的跨文件对账绿；`VERIFIED_HOST_BANDS` 与 peer 逐字同串。
6. **变异检验**（判据自己能证伪自己）：M2 聚合器去掉 `archived:'include'` 或丢掉 `done.hasMore` → 对应单测红；M3 换回 `?? ` 顺序错 → 单测红；M5 键名只改一处 → 契约用例红。
7. **真实验证**（不在本轮，属实施后）：本机装 0.4.0-rc.1 需 owner 令（先升宿主）→ deploy/restart-web → `dashboard health`（`accVersion` 新值、`dshVersion 0.4.0-rc.1`、`hostContract ok`、`versionOk true`）→ 真机：侧栏渲染、搜索（含已归档命中）、行目录显示、会话创建/唤醒、`serenity_bash` 调一次；**docker 测试台 `bench-docker`** 用 0.4.0-rc.1+本地 tarball 跑 verify（V1–V9 至少）。
8. **CCC 侧**：`housekeeper`（`.opencode/` 全量 vitest）。

---

## 7. 待 owner 拍板（3 件，每件带默认）

### A. 宿主兼容档：单档 `^0.4.0-rc.1` 还是双档（`^0.3.0-rc.2 || ^0.4.0-rc.1`）？

- 事实底数：A1–A5 的 API（`searchStream`、`listedWorkingDirectory`、`SessionSearchItem`）**在 0.3.0-rc.5 不存在**；`search`、`selectSessionDirectory` **在 0.4.0-rc.1 不存在** ⇒ 双档要同时编过两套类型不成立（只能运行期探测 + 放开类型）。0.3.0-rc.1 轮先例：owner 令「不必保留 0.2.2 兼容」→ 单档化。
- 选项：① **单档 0.4.0-rc.1（默认，倾向）**：peer/band/devDeps 一起切；代价＝本机宿主未升前**不能装新版 dsp**（预期：先升宿主再装）。② 双档：保留装回 0.3.0-rc.5 的可能，成本高、测试面双倍、且与先例相反。
- 默认：**①**。

### B. 是否同时吸收官方 ui-workspace@0.4.0-rc.1 的新功能（environments 编辑 / 流式搜索界面分页 / `conversation.hero.workspace.mark`）？

- 选项：① **只做最小兼容（默认，倾向）**：M1–M3 用「聚合 wrapper 照旧 UI」，不动 vendored 大结构 ⇒ 风险最小、改动面 4 文件；后续要新功能再另轮。② 顺带整段移植官方 0.4.0 ui-workspace（搜索流式 UI + environments 编辑对话框 + 菜单 id 改名等）⇒ 一次到位但改动大。
- 默认：**①**。

### C. 本机宿主何时从 0.3.0-rc.5 升到 0.4.0-rc.1？

- 事实：升级本身要 owner 令（旧轮同样）；dsp 的 M6 落下后，未升的宿主会拒装/停用新版 dsp。
- 默认：**适配代码做完 + docker/typecheck-host 绿之后，再请 owner 令升宿主**（顺序：先代码后升宿，避免半路把本机跑着的 dsh 打断）。

---

## 8. 复算入口（命令清单）

```text
msm dsp-develop host-probe
dashboard health
msm dsp-develop host-fetch 0.4.0-rc.1
msm dsp-develop typecheck-host 0.4.0-rc.1
msm dsp-develop host-diff 0.3.0-rc.5 0.4.0-rc.1      → 写 _tmp/host-diff-0.3.0-rc.5-vs-0.4.0-rc.1.txt
msm dsp-develop run-trajectory-test "<S142 目录>" survey-host-040rc1.dev.test.ts
msm dsp-develop run-trajectory-test "<S142 目录>" diff-host-dts-040rc1.dev.test.ts
msm dsp-develop run-trajectory-test "<S142 目录>" check-host-events-040rc1.dev.test.ts
msm dsp-develop run-trajectory-test "<S142 目录>" check-host-imports-complete.dev.test.ts
msm dsp-develop run-trajectory-test "<S142 目录>" diff-vendor-430.dev.test.ts
```

> 探索脚本住 S142 `tests/`（`survey-host-040rc1` / `diff-host-dts-040rc1` / `check-host-events-040rc1` / `check-host-imports-complete` / `probe-cordis-430` / `probe-fetch-vendor-430` / `diff-vendor-430`）。其中 `diff-host-dts-040rc1` 的整段输出（187 个变动 `.d.ts` 的逐行增删）在 `_tmp/serenity-bash-out/20261227T112030-ebbe74-stdout.txt`（临时，可重跑）。
