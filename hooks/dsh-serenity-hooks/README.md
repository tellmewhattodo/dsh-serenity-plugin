# 宁静号 ACC —— 给 DeepSeek Harness 装一个认知容器

版本 `1.166.11-dev.1` · 宿主 DSH `0.4.0-rc.1`（唯一适配档） · MIT 许可 · npm `@shgroup/dsh-serenity-hooks`

`@shgroup/dsh-serenity-hooks` 是 DeepSeek Harness（DSH）上的运行时 ACC 插件。它把一个普通目录变成 AI 的**认知容器（CCC）**：轨迹身份、长期记忆、行动边界与外交通道都落在可检查、可备份、可迁移的文件里，会话只是可替换的载体。

## 1 定位

让 AI 的工作不再依赖某一次对话的记忆，也不依赖某个模型的自觉：目标、决策与进度写进轨迹的 `SESSION.md`，行动只走唯一工具 `serenity_bash`，边界由拦截代码守住，换模型、重建会话、重启进程后由下一位接手者接着做。

## 2 这是什么、为什么

AI 的长任务常常毁在同一处：上下文一满，先前定下的规矩和进度一起消失；换个模型，记忆与边界全归零；靠提示词叮嘱「记得」「别动我的配置」，一忙就忘，忘了没有任何信号。

这个插件把那些事从提示词里搬进机制：

| 你关心的事 | 它落在哪 |
|---|---|
| 我们是谁、做到哪了 | `AGENT_SESSIONS/<轨迹>/SESSION.md`——轨迹的身体 |
| 它凭什么被允许做这一步 | 唯一工具 `serenity_bash` 的统一预检（路径围墙、黑名单、治理文件保护、写白名单、凭据守卫） |
| 它换过哪些载体 | 轨迹与当前载体会话的绑定文件；重建原地换载体，轨迹不换 |
| 它还跟谁有往来 | 跨轨迹投递（`send-now` / `send-later` / CRO / sidecar / 订阅）、IM / 邮件 / relay |
| 谁在什么时候能看见它 | 设置面板、状态胶囊、以轨迹为主体的左侧栏、`dashboard diag` |

几个术语（后文按此口径使用）：

- **ACC（Abstract Cognitive Container）**：这套机制本身——工具面、守卫、注入、轨迹与投递协议。
- **CCC（Concrete Cognitive Container）**：一个具体目录。目录根有 `.serenity` 标记文件；没有标记，插件完全不介入。
- **认知轨迹（trajectory）**：一段长期工程，住在 `AGENT_SESSIONS/<日期>--<代号>--<名字>/`，`SESSION.md` 是它的身体；唯一的状态变化是单向归档。
- **载体（carrier）**：一条 DSH 会话。模型会换、上下文会满、进程会重启；换掉载体，轨迹不动。一条轨迹至多一个载体。
- **投递（delivery）**：把一句话（或一条事件）送到某条轨迹下一次醒来时——`send-now`、`send-later`、CRO、sidecar 与轨迹订阅都走同一条唤醒链路。

## 3 能力总览

- **唯一工具**：`serenity_bash` 是唯一注册的 ACC 工具，37 条原生命令覆盖文件、仪表、git、MSM、凭据、技能、轨迹、容器管理、浏览器、本体、图表、IM、邮件与 relay（§5）。
- **轨迹生命周期**：`trajectory create / use / rebuild / archive`；`rebuild` 原地换代并把工作日志冻结归档；`quiet rebuild` 在绑定轨迹空闲 10 分钟且上下文达到阈值时注入一次安静重建提示（按 CCC 配置，默认关）。声明管理：`trajectory validate`（schema/drift）、`migrate`（旧 JSON → `trajectory.yaml`）、`sweep`（遗留物自动扫除，同时挂在 60 秒唤醒 tick 上）。
- **投递与唤醒**：`send-now` / `send-later` 写唤醒注册表，60 秒时钟取件；CRO 由轨迹自带的 `cro-rule.ts` 每拍自判；sidecar 是常驻子进程信道；轨迹订阅在成员一轮结束时通知观察者。
- **对外通讯**：IM 桥（微信 / QQ / 飞书，`im-bridge`）、邮箱桥（IMAP / SMTP，`email-bridge`）、数据中继 relay（`/relay/v1/*` item 面与同端口 WebSocket 流，端口 3083，默认关）。
- **浏览器槽位**：最多 20 个独立 Chrome profile 的槽位，带占用归属；占用会话忘了归还时由看门狗提醒。
- **本体与图表**：`ontology`（Turtle 判据集引擎：init / check / explain / verify / review / compliance / viz）、`diagram`（标签源码 → 进程内光栅化 → 贴进对话）。
- **安全模式与守卫**：路径围墙、读写黑名单、治理文件保护、凭据守卫、轨迹写白名单、符号链接逃逸拒绝、对外输出守卫、按轨迹的工具分配；安全模式只决定原生 `bash` 是否隐藏。
- **面板与设置**：会话状态胶囊（SAFE 开关）、以轨迹为主体的左侧栏、设置节、容器内 `dashboard` 读数；`/serenity/*` 本地 HTTP 面。
- **语音记录**：会话面板环境区点「开始语音记录」用本机麦克风采集、分片转写（宿主 `speechToText` 的 SenseVoice 本地 / DeepSeek 云端，可设自动链）并按 5 分钟注入该轨迹提示有内容更新；采集/上传/转写/注入解耦，录制不中断；不足 1 分钟直接把转写全文注入结束消息、不留文件，满 1 分钟原文进 `AGENT_SESSIONS/<轨迹>/MEETINGS/<id>/transcript.md`。详见 [docs/06-meeting-recording.md](https://github.com/tellmewhattodo/dsh-serenity-plugin/blob/master/docs/06-meeting-recording.md)。

## 4 安装与启用

### 4.1 一个工具

安装后模型侧只会多出这一个注册工具：`serenity_bash`。文件操作、仪表、git、MSM、凭据、技能、轨迹、容器管理、浏览器、本体与图表，以及收编的 `read` / `grep` / `read_image` / `web_fetch` / `glob` / `web_search` 和 `im-bridge`，全部是它的原生命令（共 37 条）。不存在第二个 ACC 工具，也没有「注册一批再藏起来、由它代理」的中间层。无论安全模式开还是关，它都可见；安全模式只决定宿主的原生 `bash` 是否从模型工具清单里移除。

### 4.2 安装

```bash
# 加进 DSH 的 web profile
dsh plugin --profile web add @shgroup/dsh-serenity-hooks

# 或作为普通依赖安装后写进 profile 条目
npm i @shgroup/dsh-serenity-hooks
```

从源码（改代码时用）：

```bash
git clone https://github.com/tellmewhattodo/dsh-serenity-plugin.git /path/to/dsh-serenity-plugin
dsh plugin --profile web add link:/path/to/dsh-serenity-plugin/hooks/dsh-serenity-hooks
```

DSH profile 位于 `$DSH_HOME`（默认 `~/.dsh`）；本插件的 profile 条目 id 是 `serenity-hooks`，部署层配置（`cordis.patch.yml` / profile 条目 `config`）可开合 `tools`、`guards`、`keeper`、`context`、`api`、`env`、`opencodeSkills` 等开关，并设 `serenityConfigPaths`。安装后重启 `dsh web` 让插件与网页端一起生效。

### 4.3 CCC 侧

在要交给 AI 的目录根放一个 `.serenity` 文件（标记），插件才接管这个目录。一个典型 CCC 长这样：

```
my-container/
├── .serenity                  # 标记：没有它，插件不介入
├── .opencode/serenity.json    # CCC 配置（§6.1）
├── .opencode/skills/          # 领域技能
├── AGENT_SESSIONS/            # 轨迹库；_archived/ 是只读归档区
│   └── 2026-01-01--S001--example/
│       ├── SESSION.md         # 轨迹的身体
│       ├── trajectory.yaml    # 轨迹声明正本（旧 trajectory.json 镜像仍读）
│       └── PROMPT.md          # 轨迹章程
├── _tmp/                      # 临时产物与超长输出落盘
└── localstore.json            # 凭据与本地配置（§6.4）
```

### 4.4 启用与自检

1. 在带 `.serenity` 的目录里开一个会话——系统提示词会带上 ACC 容器身份、技能目录与核心工具块；
2. 让模型跑 `dashboard health`，确认自检通过；
3. 用 `trajectory list` 看已有轨迹，用 `trajectory create --id S002 --desc <描述>` 新建一条；
4. 状态胶囊与左侧栏会显示容器状态与轨迹行（§6.5）。

## 5 工具与命令速览

### 5.1 入参与回执

`serenity_bash` 的唯一入参是 `commands`：字符串数组，每条一项 = 一条简单命令。按数组顺序串行执行，每条独立预检并保留自己的 stdout / stderr / 退出码；某一条失败不阻断其余条。

```json
{"commands": ["ls docs", "info docs/a.md"]}
```

- 不调用 shell：不支持管道、重定向、变量、通配、赋值、控制流，也不支持 `;`、`&&`、`||`；多条命令用数组表达先后。
- 工作目录固定为 CCC 根；越界路径、符号链接逃逸、黑名单、治理文件写保护、凭据硬名单与轨迹写白名单都在同一个预检口拒绝。
- 退出码：`0` 成功；`1` 命令失败或判定为否（如 `test` 为假、`grep` 无命中）；`2` 语法 / 用法 / 上限；`126` 路径或命令被拒；`127` 未知命令。
- 单个流超过 32,000 字符时保留尾部并附 `[output truncated; full output: <路径>]`，完整输出落在 `_tmp/serenity-bash-out/`。
- 两层帮助：`help` 列全表，`help <command>` 给用法、读写属性与说明。系统提示词里同时注入由命令表派生的 `=== Serenity Core Tools ===` 块。
- 命令元数据的唯一真相源是 `src/tools/serenity-bash/registry.ts`；`help`、工具 description 与写守卫的判定都从它派生。

### 5.2 文件命令

| 命令 | 作用 |
|---|---|
| `pwd` | 打印工作目录（CCC 根） |
| `realpath <path>` | 解析为 CCC 根内的规范路径 |
| `test -e\|-f\|-d <path>` | 存在 / 文件 / 目录判断 |
| `ls [-l] [-a\|-A] [-1] [-h] [path]...` | 列目录项或 stat 指定文件 |
| `tree [-L <n>] [--files-only\|--dirs-only] [path]` | 打印目录树（深度 1–10，默认 3） |
| `relpath <path>` | 打印相对 CCC 根的路径 |
| `mkdir [-p] <dir>...` | 建目录（`-p` 创建缺失父级） |
| `rm [-r] [--dry-run] <path>...` | 删文件（目录需 `-r`） |
| `mv <src> <dst>` | 移动 / 重命名（目标须不存在） |
| `cp [-r] <src> <dst>` | 复制（目录需 `-r`，目标须不存在） |
| `touch <path>` | 建空文件或更新 mtime |
| `reveal <path>` | 在系统文件管理器中打开 |
| `info <path>` | 打印文件元数据 |
| `find [path] -name\|-iname <pattern> [-type f\|d] [-maxdepth <n>] [--absolute]` | 按名字找条目（glob 或子串） |

### 5.3 ACC 原生命令

| 命令 | 作用 |
|---|---|
| `dashboard [health\|time\|diag]` | 容器仪表：健康自检 / 时钟 / 运行态诊断 |
| `praxis [eap\|neat\|cce\|ontology]` | 按需加载认知框架（省略 = 索引） |
| `ontology <init\|check\|explain\|verify\|review\|compliance\|viz> <file> [...]` | 本体引擎（Turtle 判据集） |
| `container_git status\|log\|diff\|preview\|commit\|merge\|push\|pull` | CCC 仓库操作（只操作 CCC 仓） |
| `msm [--help <name>]` / `msm <name> [args...]` | 运行已注册的 CCC MSM（无参 = 目录） |
| `localstore <list\|get\|set\|unset\|show\|doc>` | 凭据 / 配置存储（`localstore.json`） |
| `skill <guide\|create\|check\|review\|index\|status> [name]` | 技能创建与检查 |
| `trajectory <list\|show\|create\|use\|rebuild\|archive\|uid\|cro-guide\|resident\|send-now\|send-later>` | 轨迹生命周期与投递 |
| `admin config ...` / `admin msm ...` | CCC 管理：配置检修与 MSM 注册表 |
| `diagram '<source>' [--width N] [--name X]` | 标签源码 → 图，贴进对话 |
| `browser <action> [--slot b1] [--flag value]` | 浏览器槽位与页面控制（30 个动作，`help browser` 列全） |
| `read <path> [--offset N] [--limit N]` | 读文本文件（带行号，默认 2000 行） |
| `grep [OPTIONS] '<pattern>' [path...]` | 按正则搜内容（GNU grep 风格） |
| `read_image <path>` | 读图片并附进对话 |
| `web_fetch <url> [--max-time N]` | 抓取 http(s) 文本（最多 100k 字符） |
| `glob '<pattern>' [path]` | 按 glob 找文件（mtime 倒序，最多 100 条） |
| `web_search <query>` | 经宿主 web provider 搜索 |
| `im-bridge <channel> <action> [...]` | IM 收发与状态（微信 / QQ / 飞书） |
| `email-bridge <send\|list\|read\|search\|folders\|status\|contacts>` | 标准邮件收发（IMAP / SMTP） |
| `sidecar status` / `sidecar send <text>` / `sidecar guide` | 本轨迹的机械边舱（stdin/stdout NDJSON） |
| `relay status\|peers\|inbox\|send\|peer ...\|bind\|unbind\|guide` | 数据中继（HTTP item + WebSocket 流） |
| `sleep <seconds>` | 等待（0–600 秒，不阻塞事件循环） |
| `help [command]` | 列命令或看单条用法 |

### 5.4 收编的宿主工具

在 CCC 会话内，宿主的 `read`、`grep`、`read_image`、`web_fetch`、`glob`、`web_search` 工具被隐藏，能力改走 `serenity_bash` 的同名命令。`write`、`edit`、`apply_patch`、技能加载、subagent、goal 与时间线等仍由宿主提供。完整参数与边界见 [docs/03-tools-and-commands.md](https://github.com/tellmewhattodo/dsh-serenity-plugin/blob/master/docs/03-tools-and-commands.md)。

## 6 配置

### 6.1 CCC 配置（`.opencode/serenity.json`）

| 键 | 作用 |
|---|---|
| `safeMode.blacklist` | 写入黑名单（路径子串）；治理文件（`.serenity` 等）另有代码级保护 |
| `im` | CCC 级 IM 通道：`accounts`（账号行，凭据在 localstore）、`routes`（通道用户 id → 轨迹代号，`*` 兜底）、`hook`（记录脚本） |
| `email` | CCC 级邮件收件路由与记录 hook；账号与凭据在机器级 `email` 段 |
| `trajectorySubscriptions` | 轨迹消息订阅：观察者盯一组成员，任一成员一轮结束即通知观察者（只通知，不控制） |
| `toolAllocation` | 按轨迹独占分配工具：`{ "<轨迹>": ["<工具名>"] }` |
| `cognitiveTrajectory.skills` | CCC 级技能供给，与该轨迹 `SESSION.md` 声明取并集 |
| `localstore.gitTrack` | `localstore.json` 是否进容器仓库（`allow` / `deny`，缺省 `deny`） |
| `containerGit.preCommitHook` | `container_git commit` 的预提交脚本（相对 CCC 根） |
| `userQuotes.enabled` | 用户语录台账开关（缺省关，须显式 `true`） |

### 6.2 轨迹声明（轨迹目录内）

- `trajectory.yaml` —— 轨迹声明**正本**（全部字段可选，不写 = 不收窄）：`name`、`tools` / `msms` / `commands` 白名单（`serenity_bash` 命令级，条目可细到子动作，如 `"browser shot"`）、`writes`、`resident.serves`、`prompt: { injection, replaces }`、`cro.host`、`relay.peers`、`im.account`、`email.account`；兼容期仍读 `systemPrompt` / `systemPromptFile`。**未知键会报错**；读优先级 `trajectory.yaml` → `trajectory.json` → `trajectory-constraint.json` → `skiff.json`（后三个是旧名族，仍读）；写 yaml 正本并同步旧镜像（`trajectory.json`、`name.md`、`im-account`、`email-account`、`cro-host-binding`）。
- **已退役（2026-12-31）**：`model`（不再支持指定轨迹模型，载体恒用宿主默认模型）与轨迹级 `cognitiveTrajectory: { session, keeper, rebuild }`（三项纪律恒参与）；写进文件也不读出。CCC 级 `.opencode/serenity.json` 的 `cognitiveTrajectory.skills` 是另一个键（CCC 级技能供给），仍然有效。
- `PROMPT.md` —— 轨迹章程（append / replace 模式闭集），追加在容器层与质量层之后。
- `SESSION.md` —— 轨迹身体：目标、边界、决策与理由、里程碑、当前状态、待决问题。
- `cro-rule.ts` 存在即启用 CRO；`sidecar.ts` 存在即启用 sidecar；`name.md` / `im-account` / `email-account` / `cro-host-binding` 是旧形态单值文件，仍读（yaml 的 `name` / `im.account` / `email.account` / `cro.host` 优先）。

### 6.3 机器级配置与设置面板

- `~/.dsh/serenity-hooks.json`（权限 0600）：网关（3081，账号密码只存 scrypt hash，可加 TOTP）、relay、主动发送入口 `weixinApi`（3082，仅绑 `127.0.0.1`）、`persona` 与工作语域 `workRegister`。
- DSH profile 的插件 `serenity-hooks` 条目 `config`：`serenityConfigPaths`、`tools` / `guards` / `keeper` / `context` / `api` / `env` / `opencodeSkills`、`keeperThreshold`、`humanChannel`（机器级人机信道账号与订阅）、`email`（ACC 全局邮箱账号）、`hostToolAllocation`（宿主级按轨迹分配工具）、`cccLifecycle`（按 CCC 的生命周期），以及面板可写的 volatile 键 `gatewayEnabled`、`rebuildThresholdK`、`croEnabled`。
- 读取优先级：面板层 > 部署层 > 内建缺省；简单配置只经 `readSimpleSettings()` 一个读口。
- `cccLifecycle` 按 CCC 名（`.serenity` 首行）覆盖重建阈值，并可开 quiet rebuild（缺省关，阈值缺省 200k；空闲窗口 10 分钟）：

```yaml
cccLifecycle:
  my-container:
    rebuildThresholdK: 400
    quietRebuild:
      enabled: false
      thresholdK: 200
```

### 6.4 凭据（`localstore.json`）

所有密钥只存放在 CCC 的 `localstore.json`：`localstore list / get / set / unset / show / doc` 是唯一操作口，面板与回执只给「有没有」，不回显值；文件本身对所有读写工具拒绝直接读取。是否随容器仓库提交由 `localstore.gitTrack` 决定（缺省 `deny`）。relay peer 的密钥在 `RELAY_KEY_<PEER_ID>`。

### 6.5 面板与交互面

- 会话标题旁的状态胶囊：绿点 + SAFE 滑块，安全模式开关只在人这一侧；打开时原生 `bash` 从模型工具清单消失，`serenity_bash` 始终可用。
- 左侧栏以轨迹为主体：轨迹行的第一行是显示名、第二行是代号与下次唤醒；右键是轨迹生命周期动作（查看详情、置顶、重命名、复制标识、归档）；普通会话行可「创建并绑定轨迹」。
- 置顶写 `AGENT_SESSIONS/.trajectory-pins.json`（轨迹级，跨载体保留）；改名写声明 `name`（有 `trajectory.yaml` 时同步 `name.md`；普通轨迹只写 `name.md`）；归档单向移入 `AGENT_SESSIONS/_archived/`，界面无还原入口。
- 写动作的本地 HTTP 面在 `/serenity/*`，只收带 `x-serenity-ui: 1` 头的请求。

### 6.6 语音记录配置（插件 Config `meeting`，volatile 结构化段）

设置页「语音记录」组直接读写 `meeting` 段：`engine`（`auto`/`os-native`/`local-gpu`/`sensevoice-local`/`deepseek-asr`，默认 `auto`）、`language`（默认 `zh`）、`chunkSeconds`（30–110，默认 60）、`injectMinutes`（1–60，默认 5）、`keepAudio`（默认关）、`localGpuEnginePath`/`localGpuModelPath`。语音记录 HTTP 面与存储布局见 [docs/06-meeting-recording.md](https://github.com/tellmewhattodo/dsh-serenity-plugin/blob/master/docs/06-meeting-recording.md)。

## 7 文档索引

| 文档 | 内容 |
|---|---|
| [docs/README.md](https://github.com/tellmewhattodo/dsh-serenity-plugin/blob/master/docs/README.md) | 文档索引与分层规矩（哪一份才算数） |
| [docs/01-architecture.md](https://github.com/tellmewhattodo/dsh-serenity-plugin/blob/master/docs/01-architecture.md) | 架构总纲：域划分、依赖方向、主链路、不变量 |
| [docs/02-host.md](https://github.com/tellmewhattodo/dsh-serenity-plugin/blob/master/docs/02-host.md) | 宿主契约：服务清单、版本档、接触点 |
| [docs/03-tools-and-commands.md](https://github.com/tellmewhattodo/dsh-serenity-plugin/blob/master/docs/03-tools-and-commands.md) | 唯一工具与 37 条命令的完整参考 |
| [docs/04-lifecycle.md](https://github.com/tellmewhattodo/dsh-serenity-plugin/blob/master/docs/04-lifecycle.md) | 轨迹生命周期、载体、重建、投递与唤醒 |
| [docs/05-operations.md](https://github.com/tellmewhattodo/dsh-serenity-plugin/blob/master/docs/05-operations.md) | 运维、门禁、发布、排障 |
| [docs/06-meeting-recording.md](https://github.com/tellmewhattodo/dsh-serenity-plugin/blob/master/docs/06-meeting-recording.md) | 语音记录：录音采集、ASR 引擎、1 分钟阈值、注入与存储 |
| [CHANGELOG.md](https://github.com/tellmewhattodo/dsh-serenity-plugin/blob/master/CHANGELOG.md) | 变更记录与版本历史 |
| [LICENSE](https://github.com/tellmewhattodo/dsh-serenity-plugin/blob/master/LICENSE) | MIT 许可证 |

## 8 开发与门禁

一条命令跑完整条发布门禁：`msm dsp-develop gate`（version → lockfile → readme-sync → typecheck → typecheck-scripts → test → coverage → build → pack-check → typecheck-host）。日常用 `msm dsp-develop test --filter <pattern>`、`msm dsp-develop build`、`msm dsp-develop deploy` 与 `msm dsp-develop publish`。包内 `hooks/dsh-serenity-hooks/README.md` 是生成物，由 `msm dsp-develop readme-sync` 从仓库根 `README.md` 同步（相对链接转为绝对 GitHub URL），不要手改。宿主版本钉在 `0.4.0-rc.1`。细节见 [docs/05-operations.md](https://github.com/tellmewhattodo/dsh-serenity-plugin/blob/master/docs/05-operations.md)。

## 9 许可

MIT，见 [LICENSE](https://github.com/tellmewhattodo/dsh-serenity-plugin/blob/master/LICENSE)。
