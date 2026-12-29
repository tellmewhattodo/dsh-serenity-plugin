# 01 · ACC 本体册（架构总纲）

> 宁静号 ACC = DSH（DeepSeek Harness）宿主上的一个 Cordis 插件包 `@shgroup/dsh-serenity-hooks`。
> 它把「一个目录」变成 AI 的**认知容器（CCC）**：长期记忆在文件里、行动走唯一工具、边界由代码拦、
> 会话可重建而轨迹不灭。本册是重构后**现行架构的唯一入口**；其余四卷（02 宿主 / 03 工具 /
> 04 生命周期 / 05 运维）由它派发。
>
> 一句话职责：**给 DSH 装上「认知容器」这一层——轨迹身份、注入与守卫、长期记忆、跨轨迹通讯。**

## 1. 一个工具、一个入口

ACC 对模型只暴露 **1 个注册工具 `serenity_bash`**（`REGISTERED_TOOLS`）——它既是 shell 风格的
文件/搜索工具，也是 ACC 全部能力的原生命令入口（39 条命令，见 03 卷）。ACC 没有第二个工具；
「工具」只是这份工具清单的表达，不是分散注册的插件。

插件装配唯一入口：`src/index.ts` 的 `apply(ctx, config)`（31 个文件里唯一的装配根）。

## 2. 域的划分（谁管什么）

| 域（目录） | 一句话职责 | 对外入口 |
|---|---|---|
| `host/` | 宿主契约：服务清单/事件/版本档 + 唯一读取口 + 编译期类型反证 | `HOST_SERVICES` `probeHostContract` `hostService` |
| `kernel/` | 纯基座：CCC 根解析与枚举、配置形状、注入声明、时间、端口表、不变量清单 | `cccRootForCwd` `listCccs` `makeInjection` `REGISTERED_TOOLS` |
| `seams/` | 宿主事件接缝：提示词、守卫、工具可见性、bootstrap、上下文与生命周期 | `apply` 期间注册；纯判决函数可单测 |
| `trajectory/` | 轨迹身份与生命周期：发现/创建/绑定/载体/换代/中断/订阅/清理 | `trajectory` 命令；`create/use/rebuild/archive` |
| `wake/` `cro/` `sidecar/` | 全容器唯一 60s 时钟 + 五条投递来源（到点唤醒 / CRO / sidecar / 中断兜底 / quiet rebuild） | `registerWakeScheduler`；`send-now` `send-later` |
| `tools/` | 唯一工具面：`serenity_bash` 命令解析→守卫→执行；外加 msm/git/localstore 等能力 | `createSerenityBashTool` |
| `im/` `email/` `relay/` | 对外通讯：微信/QQ/飞书、IMAP/SMTP、数据中继 3083 | `im-bridge` `email-bridge` `relay` |
| `gateway/` | 3081 反向代理与登录边界（TOTP/CSRF/cookie） | `gateway` 面 |
| `browser/` | 本机 Chrome 槽位：20 槽位、CDP 操作、有头显示后端、台账 | `browser` 命令 |
| `surface/` | `webServer` 上的 `/serenity/*` 本地 HTTP 读数/写面 + voyage 页 + 环境卡片 | `registerStatusApi` |
| `client/` | 浏览器半：配置面板、轨迹行、环境卡片、并 vendored 官方 `ui-workspace` | 宿主 client 槽位 |
| `skills/` `ontology/` `diagram/` | 技能发现与分层、本体（Turtle）引擎、图表 DSL 渲染 | `skill` `ontology` `diagram` 命令 |
| `index.ts` | 唯一装配根 | `apply` |
| `scripts/` `bench/`（L5 开发面，不进包） | 开发 MSM（dsp-develop）、容器测试台 | 只读源码/运行态，不发布 |

## 3. 依赖方向（不许成环）

```
   L5  scripts/ bench/            （可读一切；不进发布物）
        │
   L4  src/client/                （宿主客户端契约 only）
        │
   L3  src/tools/ src/surface/    （薄壳：参数校验 → 调域 → 呈现）
        │
   L2  src/im|email|relay|gateway|browser|seams|wake|cro|sidecar|trajectory
        │
   L1  src/tools/skills|ontology|diagram 的纯库；src/trajectory 的纯判据层
        │
   L0  src/host/ ──► DSH 宿主（唯一允许 import 宿主包的一层）
        └── src/kernel/（纯基座，可被任意层用）
```

三条硬规则：
1. **只许向下**；`host/` `kernel/` 不得 import 上层；发现环就是缺陷。
2. **宿主接触点**只在 `host/`：服务与成员只写 `host/contract.ts` 一张表；所有访问经
   `host/access.ts` 的 `hostService`（lazy 服务不裸读 `ctx.<name>`）。
3. **注入只走一条通路**：`makeInjection → toMessage → deliver`（`kernel/injection.ts`）。

## 4. 主链路（七条现实世界路径）

1. **装载**：宿主加载插件 → `apply` → 探契约 → 注册 1 个工具 → 各 seam 订阅宿主事件。
2. **一句话进来**：`system-prompt/assemble` → 容器/质量/轨迹三层块拼装 → `agent/pre-step` 注入
   → 模型调 `serenity_bash` → 预检（路径围墙/安全模式/守卫）→ 执行 → 回执。
3. **轨迹的一生**：`trajectory create/use` 立目录与绑定 → 载体（dsh 会话）由 `current.dsh_session_bind`
   指向 → `rebuild`（原地换载体）或 quiet rebuild（空闲自动重建）→ `archive` 单向进 `_archived/`。
4. **投递**：`send-now` / `send-later` 写 `wake-registry.json` → 60s 时钟 tick 取到 → `acquireWakeAgent`
   找绑定载体（live 或冷载入）→ 注入；CRO 由轨迹自带的 `cro-rule.ts` 每 tick 判；sidecar 是常驻子进程信道。
5. **外部消息进来**：微信/QQ/飞书/邮件 poller → 中立入站事件 `im/inbound-event` → 路由到轨迹 → 注入会话。
6. **人看进来**：客户端调 `/serenity/status|trajectories|trajectory-catalog|…`（服务端判归属、客户端只渲染）。
7. **治理**：`.opencode/serenity.json`（CCC 配置）+ `~/.dsh/serenity-hooks.json`（机器级设置）+
   `localstore.json`（凭据）+ `serenity.json`/`trajectory.json`（轨迹声明）。

## 5. 状态与真相源（一处事实只有一处写）

| 事实 | 真相源 | 备注 |
|---|---|---|
| 轨迹身份/边界 | `AGENT_SESSIONS/<YYYY-MM-DD--S###--…>/` 目录 + `SESSION.md` | `_`/`.` 前缀不算轨迹；`_archived/` 只读归档区 |
| 轨迹 ↔ 会话绑定 | `<轨迹>/current.dsh_session_bind` | 唯一写入口 `bind-file.ts claimBinding`；旧 `.bindings.json`/日志事件已退役 |
| 轨迹声明（约束/模型/账号） | `<轨迹>/trajectory.json` | 旧名 `trajectory-constraint.json`/`skiff.json` 只读族 |
| 轨迹提示词 | `<轨迹>/PROMPT.md` | append/replace 模式闭集 |
| 载体会话 | DSH 会话（`<DSH_HOME>/sessions/<project>/…`）＋ `workspace.attachSession` | 归属真相=工作区 `sessionIds`；`workspaceDirectoryOf` 读主目录 |
| 待办唤醒 | `AGENT_SESSIONS/wake-registry.json` | 只有 `pending` 落盘；终态即删 |
| CRO 启用 | `<轨迹>/cro-rule.ts` 文件存在 | 无注册表；`cro-host-binding` 机器绑定 fail-closed |
| 轨迹订阅 | CCC `serenity.json` 的 `trajectorySubscriptions` | 只覆盖同一 CCC 根 |
| 面板简单开关 | 宿主 profile Config（`settings`） | `readSimpleSettings()` 唯一读口 |
| 机器级设置 | `~/.dsh/serenity-hooks.json`（0600） | gateway/relay/persona 等 |
| 凭据 | `localstore.json`（CCC，git 内） | 所有 key 在此；不进源码/面板回执 |
| CCC 配置 | `.opencode/serenity.json` | 安全模式、IM、邮箱、订阅 |
| 端口 | `kernel/ports.ts FACE_PORTS` | 3080 web / 3081 gateway / 3082 weixin-send / 3083 relay |
| 不变量 | `host/contract.ts`（运行期契约）＋ `type-contract.ts`（编译期） | 合约是「能不能用」的唯一判据 |

## 6. 不变量（可验证；违反一条即为缺陷）

| # | 不变量 | 判据在哪 |
|---|---|---|
| I1 | **零改宿主**：不 patch/fork DSH | 仓内无宿主写路径 |
| I2 | **宿主接触分级**：只经公开入口；未声明服务不访问；接触点收敛 | `host/contract.ts HOST_SERVICES` + `tests/host-call-sites` |
| I3 | **配置归属二分**：机制在 ACC、措辞在 CCC（改它要不要发版） | 逐条审计 |
| I4 | **对外面纯净**：外部可见的会话/面不泄漏本地维护内容 | 输出守卫 + 外部面测试 |
| I5 | **依赖面单一**：`serenity_bash` 是唯一工具；命令元数据只写 `registry.ts` 一次 | `REGISTERED_TOOLS` `tests/serenity-bash.test.ts` |
| I6 | **失败必须可执行**：失败要么响亮、要么带原因＋出路；禁静默 | 门禁非零退出 / 失败文案 |
| I7 | **声明=现实**：文档/注释里的每条事实都要能被复现 | 复现命令；违者改或删 |
| I8 | **载体唯一**：一轨迹至多一载体；归档优先判死 | `bind-file.ts claimBinding`；`alive.ts` |
| I9 | **一切落盘读永不抛**：缺文件/坏 JSON 返回 null/[]/默认 | `bind-file.ts` `pins.ts` 等 |
| I10 | **时钟唯一**：全仓一处 `createClock`；跳拍不排队；旁路容错 | `wake/clock.ts`；`runWakeTick` 阶段各自 try |
| I11 | **写动作必须经 WebUI 头**（`x-serenity-ui: 1`） | `surface/http.ts requireWebUi` |
| I12 | **路由注册必须经 `withRouteDisposal`**、资源必须经 `registerDisposer` | `host/effect.ts` |
| I13 | **路径围墙**：所有入参路径先过 CCC 根校验，符号链接逃逸拒 | `fs/service.ts checkPath` 等 |
| I14 | **凭据不进回执**：凭据值只在 localstore.json；面板/回执只给 has* | `imCredentialBound`、`relay status` |
| I15 | **配置单一读口**：简单配置只经 `readSimpleSettings()`；端口只经 `FACE_PORTS` | `surface/settings.ts`、`kernel/ports.ts` |

## 7. 债务与退役账（重构中）

> 重构前全仓的债务清单来自 6 份只读考古（`artifacts/blueprint-*.md`，2026-12-29）。
> 下列是**本次重构处理的目标**；删除后本表逐条核销。

- **A 死代码/空实现**：`trajectory/bound.ts` 5 个 `@deprecated` 空件；`host/storage-domain.ts`＋`index.ts` 开域块；
  `kernel/injection-sites.ts`；`seams/guards.ts` 诊断残骸；`patches/web-fetch.ts`（自定退役条件已满足）；
  `tools/fs/index.ts` 死工具；`surface/text.ts` 4 个零调用导出；`gateway/dsh-auth*.ts` 残件；
  `email/bridge|route` 零调用导出；`relay/runtime.ts` 2 个零调用；`cro/*` 旧 json 回退与零调用导出；
  `wake/clock.ts` 6 个无人用的选项；`clock/registry` 终态字段。
- **B 重复实现**：`kernel/ccc.ts` `WRITE_TOOLS` 与 guards 两份名单；`SKILL_NAME_KEYS` 两份；三份 `credentialValue`；
  `relay` 两份 `atomicWrite/readJson`；`EmailImapLike` 两份；`read-async.ts` 归一与 `bind-file.ts` 重写；
  `surface/http.ts` 同步/异步两份 `describeActiveTrajectories`；`relay` 两份 `cookieValue`；宿主事件 `callSites` 旧文件名；
  `surface/usage.ts` 与 `msm-skill-notice` 的 `SKILL_NAME_KEYS`。
- **C 兼容残留（逐条确认存量后删）**：`?workspaceId=`/`?workspace=` 旧客户端档（`surface/http.ts`）；
  `role→trajectory` 别名；旧 IM/邮件/订阅回退；旧 `weixin` 配置段；`cro-rule` 旧名旧事件；
  `TRAJECTORY-UID` 只读兼容（本 CCC 现存 1 份）。
- **D 仓库杂物**：旧 `docs/`（~95 份，已按拍 4 重写并删除历史件）；旧 `CHANGELOG.md`/`CHANGELOG-archive.md`
  （拍 4 重写）；本地生成物（`tsconfig.host-*.local.json`、`lib/`、`coverage/`——不进库，只本地清）。
- **E 结构病灶**：五个巨石（`wake/scheduler.ts` 124.5 KB／`ontology/engine.ts` 123.4 KB／
  `surface/http.ts` 82.3 KB／`client/.../WorkspaceBrowser.tsx` 74.2 KB／`index.ts` 52.3 KB）按责任拆文件；
  域级反向依赖（`trajectory→surface/wake/seams`、`kernel→gateway/totp`、`sidecar→cro`）用注入解环。
- **F 测试债**：以修复轮次堆叠的回归钉（5318 条）→ 收敛为不变量集＋变异靶；删「只测历史」的钉；
  flaky 的 CRO 集成测试改可确定触发。

## 8. 读法

- 要知道「某个能力怎么做」→ 03 卷（工具与命令）／04 卷（生命周期）。
- 要知道「为什么这么写」→ 04/02 卷的理由段（结论可重建）。
- 要改代码：先确认 02 卷的宿主契约与不变量表；改完按 05 卷的门禁交付。
