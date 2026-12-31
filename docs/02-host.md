# 02 · 宿主册（DSH 装配与契约）

> 本卷只讲「ACC 长在 DSH 的哪里」：插件形态、版本档、服务/事件契约、编译期反证、接触点判据、适配沿革。
> 总纲与域划分见 `docs/01-architecture.md`；工具与命令见 `docs/03-tools-and-commands.md`；
> 生命周期见 `docs/04-lifecycle.md`；门禁与发布见 `docs/05-operations.md`。
>
> 宿主 = DeepSeek Harness（下称 DSH）。本包 `@shgroup/dsh-serenity-hooks` 是 DSH 的 native Cordis 插件。
> 一句话原则：**宿主只经契约接触；契约是「能不能用」的唯一判据，声明与现实不一致即为缺陷。**

## 1. 插件形态与装配

### 1.1 native Cordis 插件约定

`src/index.ts` 按 DSH 官方 native hook 约定导出四样，**无 default export**：

| 导出 | 值/职责 |
|---|---|
| `name` | `'dsh-serenity-hooks'` |
| `inject` | 10 个主动调用服务：`tools` `webServer` `sessions` `shellEnv` `skills` `agents` `systemPrompt` `sessionProjections` `settings` `web` |
| `Config` | schemastery schema，形状住在 `src/config-schema.ts`（`index.ts` 原样 re-export；含同名 TS 类型与常量） |
| `apply(ctx, config)` | 唯一装配根（`src/index.ts` 是唯一装配入口） |

包的对外面（`package.json`）：`exports` 只有 `.`（node 半）与 `./client`（浏览器半）；`dsh.bundle.patch` 指向
`cordis.patch.yml`；`dsh.client.inject` 列 15 个 client 包；`dsh.plugin.json` 声明 id/version/main
（`contributes.tools = ["serenity_bash"]`）。**`dsh.plugin.json` 的 `engines.dsh` 宿主不读**——真正的安装门是
`package.json` 的 `peerDependencies`（或 `engines`，本包无 `engines`）。

`cordis.patch.yml` 装进 profile 时做两件事：`insert` 一行 `serenity-hooks`（config 给
`serenityConfigPaths: ['.dsh/serenity.json', '.opencode/serenity.json']`）；把官方 `ui-workspace` 行 `disabled: true`
（本包 client 半 vendored 同款 UI，两者声明的 sidebar 子槽不能并存）。

### 1.2 `apply` 里做的事（顺序有约束，不是清单）

1. **探契约**：`hostContractReport(ctx, readDshVersion())`，有 issue 就 `console.warn(summarizeHostContract)`；
   整段 try/catch——**探针永不抛错**（宿主对插件 `apply` 抛错 = 整个 dsh 启动失败）。
2. **注册 IM 出站通道**（微信/QQ/飞书）——必须早于工具装配（`im-bridge` 的 description 读通道枚举）。
3. **注册 1 个工具** `serenity_bash`（`config.tools` 门控）；`ctx.tools.register(createSerenityBashTool(ctx))`。
4. **各 seam 订阅宿主事件**：guards / keeper / context / system-prompt / trajectory-name-hint /
   no-compaction / session-md-full-read / uncapped-result-restore / msm-skill-notice / env / opencode-skills /
   bootstrap / lifecycle 等（逐条见 §4）。
5. **服务与面**：`api` 门控下的 `surface/`（`/serenity/*`、voyage 页）与轨迹清单流；`gateway`（3081）；
   `relay`（3083）；`surface/settings` 面板装配；`wake` 调度器（`registerCroTurnTracking` 必须在
   `registerWakeScheduler` 之前；`registerTrajectorySubscriptions` 在它之后）；slot 看守；IM/邮箱桥；补丁类
   （opencode 路由头、多模态）。
6. **资源拆卸登记**：自起的监听器/轮询器经 `host/effect.ts` 的 `registerDisposer`；HTTP 路由经
   `withRouteDisposal`（宿主 `webServer.register` 只返回 disposer、不代管）。

`Config` 默认（`src/config-schema.ts`）：`tools/guards/keeper/context/api/env/opencodeSkills` 默认 `true`；
`gateway.enabled` 默认 `false`；`opencodeProvider.autoConfigure`、`visionPatch.enabled` 默认 `true`；
`keeperThreshold` 150；`entrySkillMaxChars` 30000；`rebuild.thresholdK` 400。schemastery 非 strict ⇒ 退役键静默忽略。

## 2. 版本档

| 项 | 位置 | 内容 |
|---|---|---|
| 已验证宿主档 | `src/host/contract.ts VERIFIED_HOST_BANDS` | 当前单档 `{ floor: '0.4.0-rc.1', ceiling: '0.5.0' }`（半开区间；0.3.x 兼容已放弃） |
| 宿主版本范围串 | 同文件 `REQUIRED_HOST_RANGE` | 由档表派生：`bands.map(b => '^' + b.floor).join(' \|\| ')` ⇒ `^0.4.0-rc.1` |
| cordis 范围 | 同文件 `REQUIRED_CORDIS_RANGE` | `^4.3.0`（与 `peerDependencies['@deepseek-ai/cordis']` 同串） |
| 安装门 | `package.json peerDependencies` | 17 个 `@deepseek-ai/dsh-*` 均为 `^0.4.0-rc.1`；`schemastery ^3.21.0` |
| 对账 | `tests/host-contract.test.ts` | 读 `package.json` 逐字比对：每个 dsh-* peer 必须 **等于** `REQUIRED_HOST_RANGE`；档表与范围串必须派生一致 |

`checkHostVersion(version)`：逐档判「`version >= floor && version < ceiling`」——
`null` ⇒ ok=false（`host version unknown`）；解析不了 ⇒ `not parseable`；低于所有 floor ⇒ `below the verified floor`；
够到某档下限但不在任何档内 ⇒ `outside the verified range`。detail 一律带上 `REQUIRED_HOST_RANGE`。
不用 semver range 语义（手写比较器只做区间判定，预发布低于同版本正式版）。

`readDshVersion()`（`src/host/dsh-version.ts`）两档、顺序有理由：

1. **布局无关档** `dshVersionFromEntry(process.argv[1])`：先 `realpathSync`（全局安装的 `dsh` 是符号链接，
   `argv[1]` 保留调用路径），再向上最多 6 层找 `package.json`，且**核对 `name === '@deepseek-ai/dsh'`**
   （否则在 vitest/npx 下会误取别人的版本）。正在跑的进程就是直接证据，优先于猜安装位置。
2. **静态候选链**：`npm_config_prefix/lib/node_modules/@deepseek-ai/dsh`、`APPDATA/npm/node_modules/...`、
   `~/.npm-global/lib/node_modules/...`。保留它是因为本进程不一定是 dsh CLI（单测、嵌入式）。

读不到返回 `null`，不猜。

**health 里的呈现**（`src/surface/observation.ts` + `src/tools/kit/service.ts`）：`dashboard health` 报告带
`dshVersion`（`readDshVersion()`）与 `hostContract`（`{ ok, checked, hostVersion, versionOk, issues }`）；
`hostContract.ok === false` ⇒ 顶层 `status = 'degraded'`。`GET /serenity/status` 另带 `dshVersion`（`src/surface/status.ts`）。
装载体上只在 `apply` 期打印一行 `summarizeHostContract`（ok 且无 issue 时静默）。

## 3. 服务契约（HOST_SERVICES）

### 3.1 表怎么组织

`src/host/contract.ts HOST_SERVICES` 是数据（单一真相源）；每项字段由 `HostServiceContract` 约束：

| 字段 | 含义 |
|---|---|
| `id` | 稳定标识（报告用；关联服务用规范名如 `connection:authentication`） |
| `name` | 服务名（`ctx.get(name)` 的字符串） |
| `access` | `'injected'`（在插件 `inject` 列表里，cordis 保证存在）或 `'lazy'`（运行期按需取，可能 undefined） |
| `surface` | 缺省 `'host'`（node 进程，探针逐项核）；`'client'` = 浏览器半（只登记，探针跳过） |
| `members` | `{ name, kind: 'function' \| 'value', anyOf? }`；空 = 只要求服务存在 |
| `anyOf` | 互斥族标签：**同族任一成员可用即通过**（宿主改名并保留旧名作回退时的判据；当前无条目使用，机制与测试仍在） |
| `impact` | 缺失后果（人读，进 health 报告） |
| `required` | 缺失是否致命 |
| `callSites` | 谁在用（相对 `src/` 的路径，可带 `#成员`），由 `tests/host-call-sites.test.ts` 与代码双向对账 |

现状：**22 条 host 服务 + 9 条 client 服务**（`remote` `slots` `remoteAccess` `locale` `uiSession` `contextMenus`
`shortcuts` `layout` `workspaces`）。`required: true` 的 6 条：`tools` `sessions` `agents` `webServer` `settings`
`systemPrompt`。其余为可降级能力（如 `goals` `tokenMeter` `workspaceRegistry` `sessionController` `subagents`
`sessionQuery` `connection` `connection:authentication` `agentDefaultModel` `agentPresets` `attachments`）。

### 3.2 唯一读取口（`src/host/access.ts`）

| 读取器 | 形态 | 用途 |
|---|---|---|
| `hostService<T>(ctx, name)` | 只 `ctx.get(name)`，吞异常 | lazy 服务、`hostService(ctx,'connection:authentication')` |
| `hostInjected<T>(ctx, name)` | 先 `ctx[name]`（吞异常），失败回落 `ctx.get` | injected 服务；也用于 `agentDefaultModel`（刻意不进 inject） |
| `hostSessions` / `hostAgents` / `hostWebServer` / `hostSettings` / `hostWeb` / `hostAgentDefaultModel` | 类型化包装 | 调用点只拿类型化结果 |

约定：只读、无副作用；**服务缺失一律返回 `undefined`，不抛错**。**lazy 服务不得裸读 `ctx.<name>`**——
cordis Context 是 Proxy，对未声明 `inject` 的服务名属性读会抛
`cannot get property "<name>" without inject`；必须经 `hostInjected`/`hostService`。
这条由 `tests/host/lazy-service-access.test.ts` 机械守（lazy 名单从 `HOST_SERVICES` 派生，不手抄；
剥离注释/字符串后扫 `ctx|context|c|self|host` 四个接收者）。

### 3.3 探针与摘要

`probeHostContract(ctx, hostVersion = null, services = HOST_SERVICES)` 是纯函数：

- 逐条遍历契约，`surface === 'client'` 跳过；每条服务 `checked += 1`（服务存在性），每个成员 `checked += 1`。
- 服务取不到（`undefined`/`null` 或读取抛错）⇒ issue `{ kind: 'service', required: svc.required }`；
  成员缺失 ⇒ `{ kind: 'member' }`；`anyOf` 族全缺才记一条 `{ id: '<svc>.<anyOf>' }`。
- 版本另判：`checkHostVersion` 失败 ⇒ issue `{ id: 'host.version', kind: 'version', required: false }`。
- `ok = issues.every(i => !i.required)`——**可选服务的缺失不令 ok 为假，只算 degraded**。
  返回值 `{ ok, checked, hostVersion, versionOk, issues }`。

`hostContractReport(ctx?, hostVersion)` 是唯一取数口：`ctx` 未给返回 `null`（不猜、不暗跑探针）；
每次调用**现探**，不缓存（理由见 §8 坑 2）。

`summarizeHostContract(report)`：`ok` 且零 issue ⇒ `host contract ok (<checked> checks, host <ver>)`；
否则按是否含 required 分 `host contract BROKEN (N required)` / `host contract degraded (N optional)`，
后接各 issue 的 `detail`。实测基线（宿主 0.4.0-rc.1）：`checked 50`（22 条 host 服务 + 28 成员；另有 9 条 client 契约不参与计数）、`ok true`、`issues []`。

## 4. 事件契约（HOST_EVENTS）

**编译期名字面**：`HOST_EVENT_NAMES` 是 `as const satisfies readonly (keyof Events)[]`——事件名写错或宿主改名
`dsh-develop typecheck` 当场红；该 import 为 type-only，零运行时依赖。当前 14 个：
`agent/created` `agent/pre-step` `agent/assistant-stream` `agent/turn-stopping` `agent/status`
`agent/inbox/inserted` `agent/disposed` `session/event` `session/created` `session/disposed`
`settings/document-updated` `tools/pre-execute` `tools/post-execute` `system-prompt/assemble`。

**登记表**：`HOST_EVENTS` 每条 `{ name, site, impact, required }`（文档/health 用）。`required: true` 的是
`agent/created` `agent/pre-step` `agent/turn-stopping` `tools/pre-execute`。

**实际订阅方（以源码为准，2026-12-30 核）**：

| 宿主事件 | 订阅点（`src/`） | 处理什么 |
|---|---|---|
| `agent/created` | `seams/context.ts`、`seams/no-compaction.ts`、`gateway/server.ts`、`relay/server.ts` | ACC 身份播种 + 工具可见性；给绑定会话包压缩引擎；同步配置/重连 |
| `agent/pre-step` | `seams/context.ts`、`seams/bootstrap.ts`、`seams/no-compaction.ts` | 每步上下文/约束注入；bootstrap 阶段剥离与锚定 |
| `agent/assistant-stream` | `sidecar/stream.ts` | sidecar 文本增量转发（仅已订阅且在跑的 sidecar） |
| `agent/turn-stopping` | `trajectory/rebuild.ts`、`trajectory/reconstruct.ts`、`im/guard.ts` | 执行 rebuild/换代清空；IM 手动输出闸门 |
| `agent/status` | `cro/turns.ts`、`seams/no-compaction.ts`、`trajectory/carrier.ts`、`trajectory/subscriptions.ts` | CRO「在跑」表；等待空闲；订阅的 running→idle |
| `agent/inbox/inserted` | `seams/bootstrap.ts` | fake-initial-turns 注入 |
| `agent/disposed` | `seams/lifecycle.ts` | per-会话内存态清理 |
| `session/event` | `seams/bootstrap.ts` | 晋升 epoch（`compaction/end` 回落） |
| `session/created` | `im/bridge.ts` | 定时器/人机信道同步 |
| `session/disposed` | `seams/lifecycle.ts` | per-会话内存态清理 |
| `settings/document-updated` | `patches/opencode-provider.ts`、`patches/deepseek-vision.ts` | 按 `ns` 过滤，热改后重评 |
| `tools/pre-execute` | `seams/guards.ts` | 安全模式 / 路径围墙 / 工具白名单（另挂 `ctx.tools.guard` 终局） |
| `tools/post-execute` | `seams/cognitive-trajectory-lifecycle.ts`、`seams/trajectory-name-hint.ts`、`seams/msm-skill-notice.ts`、`seams/session-md-full-read.ts`、`seams/uncapped-result-restore.ts`、`im/guard.ts` | 轨迹计分/提醒；命名提示；skill 持有 MSM 清单；SESSION.md 全文复原；praxis 豁免折叠；IM 输出置位 |
| `system-prompt/assemble` | `seams/bootstrap.ts` | 两阶段工具目录窄化 |
| `llm/stream` | `seams/bootstrap.ts` | 假首轮模型回复短路（waterfall） |

三点如实说明：

- **`src/index.ts` 没有一行 `ctx.on`**：订阅全部发生在 `apply` 装配的模块（`register*` 函数）里；
  `HOST_EVENTS` 的 `site` 字段把装配根也列进了一些条目（如 `agent/created` 的 `index.ts`），是登记视角。
- **`llm/stream` 不在 `HOST_EVENT_NAMES` / `HOST_EVENTS` 两张表里**（`host/type-contract.ts` 有它的 payload 形状断言，
  `seams/bootstrap.ts` 有订阅）。补事件时须同批把这三处补齐。
- 另有 ACC 自发事件（`serenity/config-updated`、`serenity/settings-changed`，由 gateway/relay/im-send 监听）与
  client 面宿主事件（`connection/reset`、`workspace/archive-followup-*`，`src/client/workspace/index.ts`），
  它们不进 `HOST_EVENTS`。

不订阅事件、只走宿主注册面的 seam：`seams/system-prompt.ts`（`ctx.systemPrompt.section` 全局段）、
`seams/env.ts`（`ctx.shellEnv.register`，注入 `DSH_SERENITY_ROOT|CCC|VERSION`）、`seams/opencode-skills.ts`
（`ctx.skills.registerProvider`，rank 250）、`seams/work-register.ts`（纯文本构造）。

## 5. 编译期类型反证

| 文件 | 面 | 机制 |
|---|---|---|
| `src/host/type-contract.ts` | node 半 | 18 个 `import type {} from '@deepseek-ai/dsh-*'` 拉入各包的 `declare module` 声明增强；每条 `Expect<Extends<宿主真相, dsp 假设>>` 是一道编译期闸门 |
| `src/client/host-type-contract.ts` | client 半 | 同款；额外用 `Not`/`IsAny`/`IsNever` 防类型链退化成 `any`/`never`（diagram 图片引用的品牌 id 断言） |

它们**没有运行时语句**（tsc 产物只有 `export {}`），真正的断言发生在 `dsh-develop typecheck` 与
`dsh-develop typecheck-host <ver>`。覆盖：服务成员**签名与返回形状**（`Ret<>`）、`session.header.cwd|origin|parentSession`、
`sessionPersistence.list()` 元素形状、`sessionProjections.snapshot().values.contextPressure`、
`Session.append` 的 `compaction/prune` 与 `user/message`、Agent 对象（`steer`/`inbox.prepend`/`status`/`ctx.systemPrompt`）、
以及每条事件的 **payload 形状**（位置参数或对象）。

**加一条的步骤**：先确认该形状确为 dsp 消费点（注释里写消费点与失效后果）；在文件对应分节加
`type _Xxx = Expect<Extends<真实路径, dsp 依赖形状>>`；断言只表达 dsp **真正依赖**的那部分；
再跑 `typecheck`，并做一次**负控制**（把目标改成错误类型，确认报在该行、再还原）。

`tests/host/type-contract.test.ts` 不重复编译期语义，只锁两条机制前提：两文件必须留在 `src/` 下
（在 typecheck 的 `include` 覆盖内；挪到 `tests/` 就失去守护），且模块可装载（运行时为空导出）。
`client/tsconfig.json` 包含 `../src/client`，所以 client 半也参与 `typecheck`。

## 6. 宿主接触点判据与诚实边界

### 6.1 `tests/host-call-sites.test.ts`（契约 ⇄ 代码双向对账）

扫描域：`src/**` 全部 `.ts/.tsx`（**不跳隐藏目录**；只排除 `src/host/contract.ts` 自己）。先剥注释，再识别四种形态：
`ctx.<service>`（含 `?.`）、类型化读取器 `hostXxx(ctx)`（按服务名映射）、`hostService`/`hostInjected` 的字符串字面量参数
（允许 `.` 与 `:` 分隔符，不解析泛型）。cordis 框架自带成员（`get/on/effect/plugin/inject/emit/waterfall/set`）不算宿主服务。
三条断言：① 代码用了但没登记 ⇒ 红；② 登记了但零调用 ⇒ 红（陈旧声明）；③ `callSites` 路径在磁盘上不存在 ⇒ 红。
另有正控（命中 > 30、服务 > 5），防扫描域失效后空转成绿。

### 6.2 诚实边界：宿主**包**的值导入是现状，不是违规

「服务访问必须经 `host/access.ts`」约束的是**宿主服务对象**（`ctx.<service>`），不约束从宿主 npm 包 import 纯函数/类型。
仓内实例（均为直接 import，属正常形态）：

- `src/kernel/injection.ts` — `import { createUserMessage } from '@deepseek-ai/dsh-llm'`（注入消息构造）
- `src/trajectory/session.ts` — 同上（会话/agent 侧消息）
- `src/tools/serenity-bash/index.ts` — `import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'`
- `src/config-schema.ts` — `import z from '@deepseek-ai/schemastery'`
- `src/client/*` — 宿主 client UI 包（如 `@deepseek-ai/dsh-client-ui-conversation`、`.../ui-slots`）

其余接触点：`host/effect.ts`（`ctx.effect` 拆卸登记 + `withRouteDisposal` 路由包装；`ctx.effect` 缺失时响亮降级、
不阻断 apply）；`host/workspace-path.ts`（工作区主目录跨版本读取）；`host/session-controller.ts`（`resolveAgent`/`create` 的最小形状）。

## 7. 宿主适配沿革（精简）

| 宿主版本 | 做了什么 | 关键坑 |
|---|---|---|
| 0.3.0-rc.1（v1.140.0 起） | 版本档**三档 → 单档** `^0.3.0-rc.1`；运行期契约缺陷修复；类型基准抬到 0.3.0-rc.1 | 只删 `type-contract` 的 `_SessionsCreate` 不会让运行期契约表闭嘴 ⇒ 容器一直 `BROKEN (1 required)`（§8 坑 3）；`sessions.create` 整体上移到 `ctx.agents` |
| 0.3.0-rc.2（v1.150.1） | 已验证；**代码零改动** | 以 `typecheck-host 0.3.0-rc.2` node+client 绿与全量测试为证 |
| 0.3.0-rc.5（v1.166.2） | 已验证；**代码零改动**（`typecheck-host rc.5` node+client 绿，测试 5032 绿） | 版本档仍按 \(^0.3.0-rc.2\) 的 0.3.x 线走；`dsh.plugin.json` 的 description 记两个 rc |
| 0.4.0-rc.1（v1.166.10） | 单档硬切 `{0.4.0-rc.1, 0.5.0}`；会话搜索改 `searchStream` 聚合；`selectSessionDirectory` → `listedWorkingDirectory`；`declare module` 改 `@deepseek-ai/dsh-llm/types`；Cordis 关联服务键 `.` → `:`；`host-fetch` 按 `.d.ts` 传递依赖补齐（新 `hostDtsTransitivePackages`，快照 112→127 包）；cordis `^4.3.0` / schemastery `^3.21.0` | 0.3.x 没有 `searchStream`/`listedWorkingDirectory`，双档无法同时编过 ⇒ 照 0.3.0 先例放弃兼容；`.` → `:` 有静默兼容层但属定时炸弹；`declare module` 写错模块名会**静默丢声明** |
| 0.4.0-rc.2（v1.166.13） | 已验证；**代码零改动**（`typecheck-host 0.4.0-rc.2` node 186 / client 431 零错，测试 5238 绿） | 版本档仍按 `{0.4.0-rc.1, 0.5.0}` 走（同 rc 线由区间比较放行）；`package.json`／`dsh.plugin.json` 的 description 记两个 rc；peer `^0.4.0-rc.1` 与 devDeps 不动 |

更早（0.1.5-rc.* / 0.1.7-rc.* / 0.2.0-rc.* / 0.2.1-rc.* / 0.2.2-rc.*）：逐档放宽、处理 `settings` 服务换代
（`SettingsProvider` → `SettingsForms`）、`subagents.start` → `startActivation` 等成员改名；历史细节看 git 历史。

### 适配新宿主版本的步骤

1. `msm dsp-develop host-probe` 看 dist-tags 与本机值；`host-fetch <ver>` 解包到 `_tmp/host-<ver>/`（自动补传递依赖）。
2. `msm dsp-develop typecheck-host <ver>`（node + client 两份派生 tsconfig）——报错即适配清单；
   再跑 `msm dsp-develop host-diff <旧> <新>` 看包差与 `.d.ts` 增删。
3. 修类型与键名：`src/host/type-contract.ts` / `src/client/host-type-contract.ts` 改断言；`src/host/contract.ts`
   同批改 `members`（`required` 只收两代交集）与关联服务键名；`HOST_EVENT_NAMES`/`HOST_EVENTS` 同步；
   `tests/host-call-sites.test.ts` 的检测器只修判别力、不加白名单。
4. 改档位：`VERIFIED_HOST_BANDS`、`REQUIRED_CORDIS_RANGE`、`package.json` 全部 dsh-* peer（与档表逐字同串）、
   devDependencies、`dsh.plugin.json` 描述。
5. 测试：`msm dsp-develop test`（全量）+ `coverage`；新适配点加测试并做变异靶。
6. 文档与记账：更新 `CHANGELOG.md`（v1.166.10 式条目）与本卷 §7；`README.md`（`readme-sync` 同步进包）。
7. `msm dsp-develop gate`：version → lockfile → readme-sync → typecheck → typecheck-scripts → test → coverage →
   build → pack-check → typecheck-host；遇红即停；`--skip-host` 只给 dev 轨调试。

## 8. 常见坑（每条都带发现方式）

| 坑 | 判据/处置 | 怎么发现的 |
|---|---|---|
| **lazy 服务裸读抛错**：`ctx.<lazyName>` 在真 cordis 下抛 `cannot get property ... without inject`，`try/catch` 回落分支永远走不到 | 一律走 `hostInjected`/`hostService`；`tests/host/lazy-service-access.test.ts` 守 | v1.31.3 真机首测炸，而当时的 fake ctx 单测全绿（普通对象读属性只返回 undefined） |
| **装载期缓存契约快照 = 长期假阴性**：`apply` 时 lazy 服务尚未实例化，`ctx.get` 返回 undefined，缓存后 health 一直报缺 | `hostContractReport` 每次现探，不缓存答案 | v1.34.1 实测：快照报 `workspaceRegistry not available`，同一时刻 `GET /serenity/cccs` 正常返回 4 个工作区 |
| **类型面删了 ≠ 运行期契约安静**：成员名是运行时字符串，tsc 看不见 | 删宿主能力时 **type-contract 断言** 与 **HOST_SERVICES 成员** 同批改 | docker 真机 0.3.0-rc.1 实测：六项门禁全绿，容器一直印 `host contract BROKEN (1 required): sessions ... create` |
| **`required` 成员必须是「两代都提供」的交集**：把只在某一代存在的成员（如 `settings.configure`）列 required，会让另一代宿主判「服务不可用」⇒ 依赖功能静默跳过 | 只把交集成员进 required；单代能力由调用点可选链守卫 | 读装机 `dsh-settings` 的 `.d.ts` 发现 `configure` 不在 `SettingsProvider` 上；若列为 required 会弄坏仍在跑的老宿主 |
| **Cordis 关联服务键名 `.` → `:`**（`remote:directoryPicker`、`uiSession:sessionStatus`、`connection:authentication`）：当前有静默兼容层，后续破坏性版本将移除 | `inject` 与 `ctx.get` 字符串一律用冒号；属性访问 `ctx.remote.directoryPicker` 不变 | 0.4.0-rc.1 升级指引；`host-call-sites.test.ts` 检测器第三次自纠时把字符类补上 `:` |
| **Workspace 记录不再有 `path`**（0.4.0-rc.1）：主目录在 `workspaceRegistry.environments.mainDirectory(defaultEnvironmentId)` | `host/workspace-path.ts workspaceDirectoryOf` 两代都认；`HOST_SERVICES.workspaceRegistry` 登记 `environments` | 2026-12-29 实测：`findWorkspaceByPath` 恒 undefined，`send-now` 自动建的载体落「未分组」；修复 commit `b17a774` |

> 读法：改任何宿主接触点之前，先看 `HOST_SERVICES` 里该服务的 `callSites` 与 `required`，再跑
> `host-call-sites` / `lazy-service-access` / `type-contract` 三条；改完按 `docs/05-operations.md` 的门禁交付。
