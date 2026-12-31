# 03 · 工具与命令卷（`serenity_bash`）

> 本卷只回答一件事：**模型怎么调用 ACC 的全部能力**。模型面只有 1 个工具 `serenity_bash`，ACC 的能力全是它的原生命令。
> 架构总纲见 `01-architecture.md`；轨迹语义见 04 卷；门禁与交付见 `05-operations.md`。代码路径相对包目录
> `hooks/dsh-serenity-hooks/`（下称 `包/`）；`src/…` 即包内源码。

## 1. 工具面：一个工具

- **注册面 = 1**：`src/kernel/invariant.ts` 的 `REGISTERED_TOOLS = ['serenity_bash']`，`CONDITIONAL_TOOL_COUNT = 0`；
  `dsh.plugin.json` 的 `contributes.tools` 逐字同集合。一致性由 `tests/invariant.test.ts` 判
  （`verifyToolConsistency` 比对清单与注册面；`assertManifestProse` 钉住清单/两份 description 的工具数与全部工具名）。
- **旧工具名全部退役（不是隐藏，是没有注册行）**：`container_fs` / `cognitive_trajectory` / `dashboard` /
  `container_git` / `msm` / `praxis` / `ontology` / `serenity-skill-creator` / `localstore` / `container_admin` /
  `browser_slot` / `diagram` / `im-bridge`。`tests/invariant.test.ts` 逐名断言它们不在 `REGISTERED_TOOLS`。
- **收编宿主工具也不在模型面**：`read` / `grep` / `read_image` / `web_fetch` / `glob` / `web_search` 成为原生命令后，
  宿主同名工具在 CCC 内由 `src/seams/guards.ts` 的 `absorbedHostTools` 可见性源**隐藏**（隐藏不是禁用；见 §3.2）。
- 工具对象在 `src/tools/serenity-bash/index.ts` 的 `createSerenityBashTool(ctx)`；装配点在 `src/index.ts` 的
  `config.tools`（`ctx.tools.register(createSerenityBashTool(ctx))` 是唯一一处注册）。

### 1.1 入参

| 参数 | 形状 | 约束 |
|---|---|---|
| `commands` | `string[]`，必填 | 非空数组；每项非空字符串（空/空白 ⇒ `ToolArgsError`）；整次调用的命令总字节 ≤ `SERENITY_BASH_MAX_SCRIPT_BYTES = 8192`，超限 `LIMIT_EXCEEDED`（exit 2） |

- 没有 `workdir` / `description` 参数：**cwd 永远是 CCC 根**（`pwd` 打印 `cccRootForExec(exec)` 解析出的根）。
- 根解析失败 ⇒ 工具抛错（`NO_CCC_FROM_AGENT_CWD`，`src/kernel/ccc-roots.ts`），不进入逐条执行。
- 每条命令是**一条简单命令**：不支持管道、重定向、命令替换、变量展开、通配符展开、赋值、`;`/`&&`/`||`、后台 `&`
  （`src/tools/serenity-bash/parse.ts`）。含空格或 shell 通配字符的参数要加引号；想用通配找文件用 `glob`。
- 不要写 `serenity_bash …` 前缀：命令名等于工具名时以 `UNSUPPORTED_COMMAND`（exit 127）拒绝。

### 1.2 出参（文本渲染）

- 单条命令：`stdout` → `[stderr]` 段 → 空输出写 `(no output)` → 非零退出码追加 `[exit code: N]`（0 不追加）。
- 多条命令：按输入顺序逐条输出，每条前加 `$ <command>` 段头；每条输出物全部保留。
- 单条失败不中断其余：预检或执行失败只让那一条变成 `[stderr]` + 退出码；多命令时错误行带 `commands[i]:` 定位。
- 参数级/结构级失败（空数组、条目非字符串、超总字节）才整次拒绝（`src/tools/serenity-bash/service.ts` `preflight`）。
- 退出码是**结果不是异常**：`0` 成功；`1` 运行失败或无命中（grep 语义）；`2` 参数/语法/范围闸；`124` 搜索超时；
  `126` 路径或命令被守卫拒；`127` 未知命令。
- 截断：每个流超过 `SERENITY_BASH_MAX_STREAM_CHARS = 32 000` 字符时**保留尾部**，全文落盘到
  `_tmp/serenity-bash-out/`（按约定不进 git），并附 `[output truncated; full output: <path>]`；`registry.ts` 中标记
  `uncapped: true` 的命令（当前是 `praxis`）不截断。
- 图片：`diagram` / `read_image` / `browser shot` 返回 durable 图片引用并随文本块呈现；一次调用最多
  `SERENITY_BASH_MAX_IMAGES = 8` 张，超出部分在文本里报 `[N more image(s) omitted]`。
- 出参形状是 `SerenityBashOutcome`（`stdout`/`stderr`/`exitCode`/可选 `image`/多命令 `results`/`images`）；渲染在 `service.ts` `renderSerenityBashOutcome`，图片块在 `src/tools/attachment-image.ts` `renderImageBlocks`。

### 1.3 非阻塞语义

- 工具入口走异步：`runSerenityBashAsync`（`service.ts`），内建文件命令的重 IO 动作在 `src/tools/fs/service.ts`
  的 `runCcFsAsync`（`fs/promises`）；原生命令直接 `await` 能力的 `run`。
- 搜索类（`grep` / `glob` / `find` / `tree`）有 60 秒单命令硬超时（`src/tools/serenity-bash/search-timeout.ts`，
  `SEARCH_TIMEOUT_MS = 60_000`，超时 = `TIMEOUT` 文案 + exit 124，不返回残缺结果）。调用被取消时，异步搜索路径用
  `AbortSignal` 在 await 之间到点（同步路径只在直接单测里走，按墙钟判）。
- `sleep` 用 `setTimeout` 等，不占事件循环；宿主 `exec.signal` 中止时立刻以 `sleep: aborted` 退出等待。

## 2. 命令一览（37 条）

> 唯一真相源是 `src/tools/serenity-bash/registry.ts` 的 `SERENITY_BASH_COMMANDS`。本表是给人看的说明，**不是**机器判据；
> 命令数按该表逐条实数 = **37**（14 条内建文件命令 + 1 条 `help` + 22 条 `kind: 'native'` 能力命令），
> `help` 输出 = 该表逐条渲染出的 `usage — summary`。

### 2.1 内建文件命令与 `help`（15）

| 命令 | 做什么 | 实现落点（`src/…`） |
|---|---|---|
| `pwd` | 打印 CCC 根（虚拟 cwd） | `tools/serenity-bash/service.ts`（`ir.op = 'root'`） |
| `realpath <path>` | 根内解析路径 | `tools/fs/service.ts`（`resolve`） |
| `test -e\|-f\|-d <path>` | 存在性检查；0 存在 / 1 否则 | `service.ts` `normaliseOutput` |
| `ls [-l] [-a\|-A] [-1] [-h] [path]...` | 列目录或 stat 文件；一行一条；`-l` 带 type/size/mtime；隐藏项总被列出 | `service.ts` `executeList` |
| `tree [-L n] [--files-only\|--dirs-only] [path]` | 目录树；深度 1..10，缺省 3 | `tools/fs/service.ts`（`tree`） |
| `relpath <path>` | 相对 CCC 根的路径 | `tools/fs/service.ts`（`relative`） |
| `mkdir [-p] <dir>...` | 建目录（写） | `tools/fs/service.ts`（`mkdir`） |
| `rm [-r] [--dry-run] <path>...` | 删文件/目录（写）；目录需 `-r`，否则 `[SKIP]` | `tools/fs/service.ts`（`rm`） |
| `mv <src> <dst>` | 移动/改名（写）；`dst` 不得存在 | `tools/fs/service.ts`（`mv`） |
| `cp [-r] <src> <dst>` | 复制（写）；`dst` 不得存在 | `tools/fs/service.ts`（`cp`） |
| `touch <path>` | 建空文件/更新 mtime（写） | `tools/fs/service.ts`（`touch`） |
| `reveal <path>` | 在 OS 文件管理器打开 | `tools/fs/service.ts`（`reveal`） |
| `info <path>` | 打印文件元数据 | `tools/fs/service.ts`（`info`） |
| `find [path] -name\|-iname <pattern> [-type f\|d] [-maxdepth n] [--absolute]` | 按名搜索；`-maxdepth` 0..50 | `tools/fs/service.ts`（`find`） |
| `help [command]` | 命令总表，或单条用法 + 能力文档；**恒可用，不过 `commands` 白名单** | `service.ts` `helpOutcome`、`registry.ts` |

文件命令的翻译与参数规范在 `src/tools/serenity-bash/translate.ts`（未知选项/参数个数错 ⇒ `INVALID_ARGS`，整条拒绝）。
`help` 不受守卫与白名单约束；`help <command>` 对原生命令附 `capabilityHelpText` 打印的 `doc.details` 与参数表
（`native.ts`）——原生命令没有工具 schema 可读，这里是它学会用法的唯一来源；未知目标 ⇒ `INVALID_ARGS`（exit 2）。

### 2.2 原生命令（22）

| 命令 | 做什么 | 能力模块（`src/…`） |
|---|---|---|
| `dashboard [health\|time\|diag]` | 容器仪表：健康/时间/诊断（只读、无副作用） | `tools/kit/index.ts` + `tools/kit/service.ts` |
| `praxis [eap\|neat\|cce\|ontology]` | 注入可实践理论；无参 = 目录；`uncapped` | `tools/praxis.ts`（`eap` 正文是包内资产，经 `tools/eap.ts`） |
| `ontology <init\|check\|explain\|verify\|review\|compliance\|viz> <file>` | Turtle 本体判定引擎（`--level` / `--template` / `--skills` / `--format` / `--png`） | `tools/ontology-eng.ts` + `ontology/*` |
| `container_git <status\|log\|diff\|preview\|commit\|merge\|push\|pull>` | CCC 仓操作（**只操作 CCC 仓**） | `tools/git/{index,service,selective,merge,remote,gates,hook,managed,porcelain}.ts` |
| `msm [--help <name>]` / `msm <name> [args...]` | 执行已注册 MSM；无参 = 索引 | `tools/msm/index.ts` + `tools/msm/service.ts` |
| `localstore <list\|get\|set\|unset\|show\|doc>` | 凭据/配置存储（`localstore.json`） | `tools/localstore/index.ts` + `service.ts` |
| `skill <guide\|create\|check\|review\|index\|status>` | serenity-skill 创建与检查 | `tools/skill-creator.ts` + `skills/*` |
| `trajectory <list\|show\|create\|use\|rebuild\|archive\|uid\|cro-guide\|resident\|send-now\|send-later\|sweep\|validate\|migrate>` | 轨迹生命周期、跨轨迹投递与声明管理（细节见 04 卷） | `tools/cognitive-trajectory.ts` + `trajectory/*` |
| `admin <config\|msm> <action>` | CCC 管理面：说明/现值/轨迹约束 + MSM 注册表与手册 | `tools/container-admin.ts` + `tools/msm/service.ts` + `tools/manuals.ts` + `tools/config-docs.ts` + `tools/trajectory-constraint-admin.ts` |
| `diagram '<source>' [--width N] [--name X]` | 标签 DSL 在进程内光栅化成图并贴进对话 | `tools/diagram.ts` + `diagram/{dsl,dsl-render,rasterize,fonts}.ts` |
| `browser <action> [--slot bN] [--flag value]...` | 浏览器槽位与页面控制（30 个 action） | `tools/browser-slot/index.ts` + `browser/*` |
| `read <path> [--offset N] [--limit N]` | 读文本带行号（收编宿主工具） | `tools/serenity-bash/host-commands.ts` |
| `grep [OPTIONS] '<pattern>' [path...]` | 内容搜索（GNU grep 风格；收编宿主工具） | `tools/serenity-bash/grep-command.ts` + `grep-{rg,js,scope,types}.ts` |
| `read_image <path>` | 读图片并附到对话（收编宿主工具） | `tools/serenity-bash/host-commands.ts` |
| `web_fetch <url> [--max-time N]` | 抓 http(s) 文本（收编宿主工具） | `tools/serenity-bash/host-commands.ts` |
| `glob '<pattern>' [path]` | 路径 glob，mtime 倒序（收编宿主工具） | `tools/serenity-bash/host-commands.ts` |
| `web_search <query>` | 经宿主 web 服务检索（收编宿主工具） | `tools/serenity-bash/host-commands.ts` |
| `im-bridge <channel> <action> [flags]` | 本容器的 IM 发送/状态（收编原独立工具） | `tools/im-bridge.ts` + `im/*` |
| `email-bridge <send\|list\|read\|search\|folders\|status\|contacts>` | 本容器的标准邮件（IMAP/SMTP） | `tools/email-bridge.ts` + `email/*` |
| `sidecar status` / `sidecar send <text>` / `sidecar guide` | 本轨迹的常驻机械侧车信道 | `tools/sidecar.ts` + `sidecar/*` |
| `relay <action>` | ACC 数据中继（HTTP item + WebSocket 流） | `tools/relay.ts` + `relay/*` |
| `sleep <seconds>` | 非阻塞等待 0..600 秒 | `tools/sleep.ts` |

原生命令的命令名 → 能力表在 `src/tools/serenity-bash/native.ts` 的 `SERENITY_CAPABILITIES`，参数形状与写动作判定在
`src/tools/serenity-bash/plan.ts` 的 `planSerenityCommand`。

## 3. 执行流水线（哪一层在哪文件）

| # | 层 | 文件 / 函数 | 做的事 |
|---|---|---|---|
| 1 | 入口 | `src/tools/serenity-bash/index.ts` `createSerenityBashTool` | 校验 `commands`；解析 CCC 根；判 subagent 会话；调 `runSerenityBashAsync` |
| 2 | 词法/语法 | `src/tools/serenity-bash/parse.ts` `parseSerenityBash` | unbash 解析成一条简单命令；只收字面量；非字面量/管道/重定向/控制流 ⇒ 整条拒绝 |
| 3 | 翻译 | `src/tools/serenity-bash/translate.ts` `translateCall`、`pathOperandsOf` | 命令名 ∈ `SERENITY_BASH_COMMAND_NAMES`；fs 命令 → IR；native 命令 → `{op:'command', command, args}`；`help` → `{op:'help'}` |
| 4 | 规划 | `src/tools/serenity-bash/plan.ts` `planSerenityCommand` | native 命令字面量 → `{command, args, writeAction?, guardPaths, subcommand}`；未声明选项、非法子命令、越界数字一律拒（`INVALID_ARGS`，exit 2） |
| 5 | 预检（逐条） | `service.ts` `preflight` | 总字节限额；逐条解析→翻译→规划→命令级白名单/子代理限制/接线门/路径守卫；一条不过只影响该条 |
| 6 | 守卫判决 | `src/seams/guards.ts` `decideGuard`（由 `service.ts` 的 `checkPath` 调用） | 安全模式/路径围墙/凭据硬名单/治理文件/黑名单/轨迹约束/工具分配（见 §3.2） |
| 7 | 执行 | `service.ts` `runSerenityBashAsync` → `runCcFsAsync`（fs）或 `runCapability`（native） | fs 走 `src/tools/fs/service.ts`；native 走 `native.ts` 的 `SERENITY_CAPABILITIES` 直接调能力 `run`（不经工具对象） |
| 8 | 归并/截断 | `service.ts` `aggregateOutcomes`、`capStream`、`renderSerenityBashOutcome` | 逐条结果/图片归并；32k 尾部保留 + 全文落盘；`uncapped` 不截 |
| 9 | 呈现 | `index.ts` `renderText` + `src/tools/attachment-image.ts` | 文本块 + 图片块交给宿主 |

### 3.1 预检规则（`preflight`，按序）

1. 整次拒绝：空数组、非字符串条目、总字节 > 8192。
2. `help` 在任何白名单/接线门之前处理 ⇒ **恒可用**。
3. 轨迹 `commands` 白名单（`trajectory.yaml` 的 `commands`；旧 `trajectory.json` 仍读）：命中**整条命令名**或**`<命令> <子命令>`**任一即可；
   字段缺省 = 不收窄；显式 `[]` = 除 `help` 外全拒。条目合法性由 `plan.ts` 的 `checkCommandWhitelistEntry` 判。
4. subagent 会话不得用 `trajectory` 命令（含读动作）⇒ `COMMAND_DENIED`（exit 126）。
5. `mkdir` 不得在 `AGENT_SESSIONS/` 下新建轨迹目录（`trajectoryMkdirRefusal`，`src/trajectory/core.ts`）⇒ `COMMAND_DENIED`。
6. 接线门：`im-bridge` 只对 IM 接线轨迹开放（`src/im/channels.ts` `isImWiredTrajectory`）；`email-bridge` 只对邮件接线
   轨迹开放（`src/email/bridge.ts` `isEmailWiredTrajectory`）。未接线 ⇒ `COMMAND_DENIED`（exit 126）。
7. 路径守卫：fs 命令的每个路径操作数（`pathOperandsOf`）在预检阶段全部过 `checkPath`；native 命令按
   `plan.guardPaths`（只读写类动作或带路径的只读命令）过同一函数。通过 ⇒ 归一成相对根路径，执行期不再二次判。
8. `checkPath`（`service.ts`）：参数含 `*`/`?`/`[` ⇒ `UNSUPPORTED_SYNTAX`（exit 2）；绝对路径按字面解析、相对路径按根解析
   → `decideGuard` 拒 ⇒ `PATH_DENIED`（exit 126）→ 目标（或最近已存在祖先）`realpath` 后仍须落在根内，符号链接逃逸
   ⇒ `PATH_DENIED`（exit 126，点名它解析到的外部路径）。

### 3.2 守卫判决（`decideGuard`，`src/seams/guards.ts`）

| 序 | 判据 | 效果 |
|---|---|---|
| 0a | subagent 面：子会话不得用 subagent 家族/对外通信 | deny |
| 0b | CCC 级 `toolAllocation`（工具名 → 允许的轨迹标识集）：被分配的工具只有指定轨迹可用，未绑定轨迹 fail-closed | deny |
| 0c | 机器级 `hostToolAllocation`（插件 Config）：跨 CCC/非 CCC 同样生效 | deny |
| 1 | 轨迹约束：工具白名单（`trajectory.yaml` 的 `tools`，缺省不收窄；旧 `trajectory.json` 仍读）；写白名单（`writes`，只判写类且带路径的调用，越界文案点名允许前缀） | deny（`COMMAND_DENIED` 之外的工具级拒绝） |
| 2 | 安全模式：只拦已知 shell 工具名（`bash`/`pwsh`，按平台取真名）；**`serenity_bash` 恒可见** | deny |
| 3 | 带路径的调用：越出 CCC 根 ⇒ 拒；`.serenity` / `.serenity-safe-on`（及其子树）禁止写；`localstore.json` **任何工具不可读写**；ACC 受管的 `mech-registry.json` 及其 `references/` 目录节点禁止写（读放行）；黑名单（`safeMode.blacklist`）只在写类调用上判 | deny |

- 写类判定不另持名单：`isSerenityBashWriteCommand(action)` 由 `registry.ts` 的 `write` / `writeSubcommands` 派生
  （action = `<命令>` 或 `<命令> <子命令>`）。
- 可见性与判决分离：`src/seams/tool-visibility.ts` 把各来源的 deny 并集后**只发一次** `tools.restrict({deny})`；
  `guards.ts` 的 `computeVisibilitySources` 计算来源（宿主级分配 / 非 CCC / 安全模式 / 收编宿主工具 / 宿主定时器 /
  轨迹约束 / CCC 级工具分配 / 常驻拒绝 / subagent 面）。「收编宿主工具」源 deny 的就是 `ABSORBED_HOST_COMMAND_NAMES`。
- `ALWAYS_DENY_TOOLS`（`guards.ts`）是 CCC 内恒隐的宿主工具名（`ask_user_question`、`job_output/list/kill`、`workflow`、
  `exit_plan_mode`、`plugin_manager`、`working_directory`），与安全模式开关无关。

## 4. 能力模块要点

### 4.1 文件与搜索

- **路径围墙**：所有路径先过 `checkPath`（根内 + `decideGuard` + symlink realpath 复核）。`rm` 额外拒绝 `.serenity` 与
  CCC 根本身，只能删根内内容；受保护目标（如注册表）在 `rm` 里以 `[SKIP] <原因>` 进 stderr 并把该条退出码置 1，
  不中断同批其余目标。
- **`ls`**：条目元数据一律取自 `runCcFs('list')`；多操作数且含目录时给 `<operand>:` 块头；`-1`/`-h`/`-a` 接受，
  隐藏项本来就列出。**`info`** 返回 `name/type/size/sizeHuman/mtime`（`tools/fs/service.ts`）。
- **`rm -r`**：目录必须带 `-r`，非空目录无 `-r` ⇒ `[SKIP] directory not empty`；`--dry-run` 只预演不删。
- **`find`**：`-name` 按 glob 或子串，`-iname` 不区分大小写；`-type f|d`；`-maxdepth` 0..50；`--absolute` 输出绝对路径；
  受 60 秒超时约束。
- **`grep`**：GNU grep 习惯（`-i`/`-v`/`-c`/`-l`/`-L`/`-o`/`-w`/`-x`/`-F`/`-E`/`-G`/`-e`/`-m`/`-A`/`-B`/`-C`/`-n`/`-r`/`-q` 等，
  `--include`/`--exclude`/`--exclude-dir` 可重复，`--max N` 输出上限缺省 200、最大 1000，`--all` 把 `.git`/`node_modules`/
  `coverage`/`dist` 也纳入）。输出 `path:line: text`；退出码 **0 = 有命中，1 = 无命中**（不是失败），**2 = 范围闸拒绝**
  （`-L` 时语义反转）；无命中时无 `--quiet` 打印 `(no matches)`。
  - 引擎：PATH 上有可执行 `rg` 且查询在契约内 ⇒ 异步 `rg` 子进程；否则回退 JS 扫描器（`grep-js.ts`），两引擎输出逐字一致。
  - 范围闸（`grep-scope.ts`）：目录目标先枚举候选；候选超过 **20000 文件**或 **64 MB** ⇒ 不扫描、exit 2，并列出目标下
    顶层候选分布，让调用方缩窄路径。单文件上限 2 MB，整行显示上限 500 字符，符号链接跳过。
  - `--max` 截断会在输出末尾给 `... (stopped at --max N; narrow the pattern or path)`。
  - 非 `-F` 模式里的 `\|` 归一成 `|`（GNU grep 的或）。
- **`glob`**：只列文件不列目录；支持 `**`、`*`、`?`；mtime 倒序、最多 100 条并报告截断；包含隐藏/被忽略文件；
  跳过 VCS 元数据目录（`.git`/`.svn`/`.hg`/`.bzr`/`.jj`/`.sl`）；模式无 `/` 时按 basename 匹配任意深度。
- **`read`**：带行号；缺省 2000 行、上限 5000 行；`--offset` 1 起；前 8 KB 含 NUL 即判二进制并拒绝；目录拒绝。
- **`read_image`**：PNG/JPEG/WebP/GIF，上限 20 MB；当前模型路由不接受图片输入时不附图并回报原因。
- **`web_fetch`**：只收 http/https；`--max-time` 1..60 秒（缺省 15）；输出 `url` / `status` / `content-type` + 正文，
  正文截到 100k 字符；直接抓取、跟随重定向，不做 HTML→文本转换。
- **`web_search`**：经宿主 `ctx.web.search`（`src/host/access.ts` `hostWeb`），最多 8 条来源；宿主搜索服务不可用 ⇒ 抛错。
- **`tree`**：缺省深度 3，`-L` 1..10；`--files-only` 与 `--dirs-only` 互斥。

### 4.2 `dashboard` / `praxis` / `ontology`

- **`dashboard`**：`health`（CCC 三原则 P1/P2/config + MSM 注册表完整性 + 宿主契约探针，输出 healthy/degraded）/
  `time`（`now_iso`/`now_local`/`epoch_ms`）/ `diag`（ACC 运行时只读诊断：跨 CCC 活会话、唤醒时钟、CRO、唤醒注册表逾期、
  订阅投递读数）。任何时刻可跑、无副作用；无 CCC 时 `health` 也返回 degraded 报告而不抛错（`tools/kit/service.ts`）。
- **`praxis`**：四框架原文注入；无参返回目录。`eap` 正文是随包资产（`assets/eap-paper.md`，经 `tools/eap.ts` 读），
  资产缺失**抛错**并报解析路径，绝不降级成简版。该命令在注册表标 `uncapped`，不受 32k 截断。
- **`ontology`**：`init`（写模板，唯一写子命令）/ `check`（M1–M10 结构；`--level strict` 加 L1–L5 提示）/
  `explain` / `verify`（V1–V4 运行时合规）/ `review`（`--level semantic|onto-clean|full`）/ `compliance` / `viz`（`--png`）。
  `--template`、`--skills`、`--format` 可选；路径须在容器内。引擎正文原样回传，**不凭调用成功推定通过**；退出码
  0 干净 / 1 参数或校验失败 / 2 文件或解析失败 / 4 内部错误。它与 `praxis ontology`（方法文本）是同一领域的两个面：
  一个说、一个跑。

### 4.3 `container_git`

- 子动作：`status`（JSON `{clean, files, summary, ahead, behind}`，`--short` 一行一条）/ `log [n]`（缺省 10，最多 100）/
  `diff [path] [--staged] [--ref R]` / `preview --files <list>`（严格只读）/ `commit` / `merge` / `push` / `pull`。
- **只操作 CCC 仓**：cwd 固定为 CCC 根；`commit` 缺省提交后立即 push（`--no-push` 只提交不推）。位置参数给路径 ⇒
  只提交这些路径；**不给路径 = 整仓 `add -A`**，回执显式说明（会扫到其它轨迹在途文件）。
- `commit --files <list>`：显式逗号分隔文件表，绝不收 `.`/`-A`/通配；被 `.gitignore` 命中的文件按 `git check-ignore -v`
  分区（缺省只 add 可加的并在回执列出命中来源；全被忽略 ⇒ exit 2；`--force-ignored` 才 `git add -f`）；路径越根
  （`..` 或无 `--allow-abs` 的绝对路径）⇒ exit 3；空提交默认拒（`--allow-empty` 放行）；pom/deploy 版本行闸会跑；
  CCC 可选 pre-commit 钩子（`serenity.json` `containerGit.preCommitHook`）只告警不拦。
- `merge`：只把 `origin/<source>` 并进 CCC 根当前分支（先 fetch；`--source` 显式，缺省 `origin/<当前分支>`，否则 master）；
  冲突列出且不提交，除非 `--pick "file:ours|theirs"`；ACC 受管 `mech-registry.json` 冲突自动按 JSON 并集解析
  （`--no-managed-fix` 关）。未知选项与 `--worktree` 零 git 操作拒。
- 退出码：0 成功 / 1 用户输入 / 2 系统错误 / 3 路径逃逸。**push 成功判据 = `--porcelain` 输出里的 ref 行**，
  超时或未确认**绝不**报成功（回执给 `git ls-remote` 核验命令）；非快进推送/拉取打 `[REJECTED]` 并给建议，从不自动 force。
- 与 `localstore.json` 的联动：`localstore.gitTrack` 缺省 deny；此时若文件存在且 `.gitignore` 未覆盖 ⇒ `commit` 拒绝。

### 4.4 `localstore`

- 两个命名空间：**credential**（顶层 `credentials` 节，key 大写蛇形 `^[A-Z][A-Z0-9_]*$`）与 **config**（其余节，
  路径 `section.key`，节名小写连字符、键名小驼峰）。缺省 scope = credential，config 需显式 `--scope config`。
- 文件在 CCC 根：`localstore.json`（JSON，MSM 可直接读）。git 策略 `serenity.json` `localstore.gitTrack`：
  `allow` 才可提交；缺省 `deny`——写入时自动确保 `.gitignore` 覆盖该文件，`container_git commit` 复查并拒绝。
- **值不外泄**：`list` 只列键、`show` 只出元数据（credential 都不回显值）；`get <name>` 是唯一取值动作；
  `doc` 打印存储规格（路径/格式/键约定/git 策略）。
- 读 `localstore.json` 文件本身被守卫硬拒（`SENSITIVE_CREDENTIAL_FILES`，任何工具、任何模式）；凭据值只经
  `localstore get` 或各能力内部读取，不进面板/回执（各能力的回执只给 `has*`/存在性）。

### 4.5 `msm`

- 唯一解码口：`msm`（无参）= 索引摘要；`msm <name> [args...]` 执行；名字不存在返回候选项；`msm --help <name>` 由该
  MSM 自己的脚本文档自述用法；用法文案归脚本，不归 ACC。
- 注册表唯一合法文件：`.opencode/skills/<cccName>/references/mech-registry.json`（`cccName` = `.serenity` 首行；
  v1 包装 `{version, description, entries}` 或裸数组都能读），由 `admin msm register|deregister` 写。守卫对写入 deny、
  读取放行，并保护其 `references/` 目录节点（`rm -r references/`、`mv references/` 同拦）——唯一合法写通道是
  `admin msm register/deregister` 内部写。
- 执行：以子进程跑（`spawn`/`execFile`，超时 `MSM_TIMEOUT_MS = 600_000`），cwd = CCC 根，注入
  `SERENITY_ROOT` / `SERENITY_CCC` / `SERENITY_VERSION`；**没有 stdin 交互通道**（需要二次确认就返回确认请求 + 非零退出码，
  由调用方带 `--confirm`/`--force` 重调）。脚本须有 `function main(` 守卫才能被注册（DC-M2）。
- 注册与体检：`admin msm register <name> --skill <s> --path <root 相对脚本路径> --category mech|semi-mech --description … [--flags JSON]`；
  `admin msm check` 跑 DC-M1~M4（有配对测试 / 有 `main()` 守卫 / 注册表与脚本双向存在 / 路径型 flag 标 `type:"path"`）；
  `admin msm guide` 是开发手册，`catalog` 与 `ccc-config` 保留为旧入口指针。

### 4.6 `skill`

- `guide`（编写/优化方法，先读它再动 skill）/ `create <name>`（脚手架：`SKILL.md` + `skill.ttl` + `references/`，
  **拒绝已存在的 skill 目录**，唯一写动作）/ `check <name>`（A3 分层：顶层必须存在、不是裸导航、点名每个 `references/*.md`；
  加 A1 结构 + A2 基础链）/ `review <name>`（合规问题清单）/ `index <name>`（第二层资源列表预览）/ `status`（全容器
  哪些有本体、哪些是普通 skill）。
- 「有本体」的判据 = 与 `SKILL.md` 同目录存在名为 `skill.ttl` 的文件；普通 skill 不是异常。

### 4.7 `admin`

- 两个域：`config`（本 CCC 全部配置面）与 `msm`（注册表 + 手册）。旧域 `role` 是 `config` 的只读兼容别名。
- `admin config docs`（索引：每章 id / 受众 / 何时读 / 摘要）→ `admin config docs <chapter>`（按章正文）；章节登记唯一处
  = `src/tools/manuals.ts` 的 `MANUALS`（`trajectory-self`、`trajectory-constraint`、`trajectory-subscription`、`im-bridge`、
  `email-bridge`、`config`、`msm`、`cro`、`sidecar`、`skill-authoring`）。`catalog`/`ccc-config`/`config guide` 只是指针。
- `admin config view`：只报当前填了什么（超长值截断 + 形状摘要），回答不了「该怎么填」——那归 `docs config`。
- `admin config validate|apply|list`：轨迹约束（`trajectory.yaml` 正本；旧 `trajectory.json` 仍读）的校验/落地/总览；`validate` 同时汇总声明 schema/drift 问题（`declaration <dir>: ...`）；`guide` 是指针。
- `admin msm register|deregister|check|guide|catalog|ccc-config`：见 §4.5。轨迹约束会话不得注册/注销 MSM
  （`trajectoryConstraintMsmGate`，`src/trajectory/session.ts`）。

### 4.8 `trajectory`

- 子命令以 `plan.ts` 的 `TRAJECTORY_ACTIONS` 为准（14 个）：`list` / `show <code|dir>` / `create --id <code> [--desc|--issue] [--name] [--goal] [--dry-run]` /
  `use <code>` / `rebuild [--note]` / `archive <code> [--dry-run]` / `uid` / `cro-guide` / `resident` /
  `send-now --target <S###|dir> --message "<text>" [--reply-requested]` / `send-later --target <S###|dir> --at <RFC3339|+30m> --message "<text>"` /
  `sweep [--dry-run]` / `validate [<dir|code>]` / `migrate [<dir|code>] [--all] [--dry-run]`。
- 写子命令（走写守卫）：`create`、`use`、`archive`、`rebuild`、`send-now`、`send-later`。
- 声明管理（2026-12-31 新增）：
  - `sweep [--dry-run]`：扫全部活跃轨迹目录，删已无读者无写者的遗留物——`REBUILD-TODO.md`，以及没有 `cro-rule.ts` 时的 `cro-state.json` / `cro-failure-notice.json`；删除前向 `AGENT_SESSIONS/.legacy-sweep.jsonl` 追加一行台账（`at`/`dir`/`file`/`size`/`sha256`/`ruleId`）；`TRAJECTORY-UID` 只报告不删；只匹配一级文件精确名、不递归、不跟软链；`--dry-run` 只列将删、不落盘（同一规则也挂在唤醒调度器 60s tick 上）。
  - `validate [<dir|code>]`：校验轨迹声明（`trajectory.yaml` / 旧 json 的 schema、yaml↔旧镜像 drift、解析失败）；省略目标 = 全部活跃轨迹；`ok:false` 表示有问题。
  - `migrate [<dir|code>] [--all] [--dry-run]`：把旧 JSON 声明迁成 `trajectory.yaml`（迁移即验证；幂等；丢弃退役键 `model`/`cognitiveTrajectory`，含非空值或 `false` 时 blocked；吸收 `name.md`/`im-account`/`email-account`/`cro-host-binding` 为对应 yaml 字段）；`--all` 与指定目标互斥。
- 语义要点与边界见 04 卷；本卷只记两条与工具面相关的硬约束：subagent 不能用本命令（§3.1）；`mkdir` 不能手造轨迹目录。

### 4.9 `diagram`

- 标签 DSL 直接作为参数传入（如 `<diagram width="900" height="520">…<rect id="a" box="40,40,300,140" label="接入层" fill="#dbe7f6"/>…<arrow from="a.s" to="b.n"/>…</diagram>`），
  在进程内光栅化成 PNG 并随结果贴进对话；**不写文件、不开浏览器**。DSL 解析在 `diagram/dsl.ts`，布局渲染在
  `diagram/dsl-render.ts`，光栅化在 `diagram/rasterize.ts`，字体在 `diagram/fonts.ts`（`tools/diagram.ts` 装能力壳）。
- 坐标是画布像素、y 向下；绘制窗口缺省 = 整张画布（`domain="x0,y0,x1,y1"` 可自定）；端点用锚点
  `n/s/e/w/ne/nw/se/sw/c` 可带偏移（如 `a.n+3,0`）或原始 `"x,y"`。
- 回执给图片 + 作者错误 + 四类布局告警（重叠框 / 标签溢出 / 悬空端点 / 线压标签）；越出绘制窗口的元素报错并跳过，
  其余照常渲染。`--width` 必须正整数；`--name` 命名。
- 该命令在注册表里是 `kind: 'native'`、无写子命令：它不落盘，**不再有独立开关**。

### 4.10 `browser`

- 槽位：最多 `MAX_SLOTS = 20`（`b1..b20`），每个槽位 = 一个独立 Chrome 进程（独立 profile 目录、固定分辨率、
  CDP 端口 9301+）。台账与 profile 在全局家目录 `~/.dsh/serenity-browser-slots/`（`SERENITY_BROWSER_SLOTS_DIR` 可覆盖，
  `src/browser/home.ts`、`ledger.ts`、`state.ts`）——**全机唯一、不随任何 CCC**。槽位状态：free / leased / stale
  （空闲过久、CPU/内存超阈、租约过期）/ orphaned（进程死）。
- 30 个 action（`src/browser/actions.ts` 的 `SLOT_ACTIONS`，分组即失效面）：槽位层 `acquire` / `release` / `list` /
  `status` / `reap` / `hold` / `doctor`；页面层 `targets` / `open` / `goto` / `eval` / `text` / `html` / `shot` / `reload` /
  `close` / `click`；高阶 `ax` / `press` / `type` / `fill` / `scroll` / `wait` / `drag` / `upload` / `downloads` / `dialog`；
  放大取证 `zoom`；扩展层 `ext-list` / `ext`。页面层与 `ext` 要求 `--slot`。
- 必须 `acquire` 后驱动、完事 `release`：后台看门狗对久未释放的租约发提醒并在约 30 分钟静默后强制回收；
  长下载/慢查询前 `hold --slot bN --hold-for <分钟>` 让空闲回收跳过它（无永久 hold）。
- **显示后端有头**：wayland / x11（Linux）、cocoa（macOS）、native（Windows）；后端在启动时固定，`status`/`list` 读出
  `backend=…`（`unknown` = 读不出，绝不猜）。无显示服务 ⇒ **拒绝启动，绝不回退无头**；Xvfb（不可见虚拟屏）只在
  锁屏或 `SERENITY_BROWSER_XVFB=on` 时用。
- D-Bus 过滤代理**默认关**；环境变量 `SERENITY_BROWSER_DBUS_FILTER=1` 才启用（`src/browser/process.ts`）。
- 域说明书：`open`/`goto` 成功时自动把该站点的 `BROWSER/<domain>/SKILL.md` 附到回执（没有就不附，静默 = 该站暂无笔记）；
  `release` 成功时列出「用过但仍无 SKILL.md」的站点与应写路径。
- `zoom --ref <e…>` 只放大一个元素（首获 ref 用 `ax`，缺省只列交互角色，图片要 `ax --visual`）；回执标明
  `via natural` 还是 `INTERPOLATED`（后者不增加信息，不能据此读字）。

### 4.11 `im-bridge`

- 通道：`weixin` / `qq` / `feishu`（注册在 `src/im/channels.ts`、`weixin-channel.ts`、`qq-channel.ts`、`feishu-channel.ts`）。
- 动作 `IM_BRIDGE_ACTIONS`：`send` / `send-file` / `users` / `status` / `contacts` / `recent`。`user` 可用别名或原渠道 id；
  `send` 的 `--text` 与 `--text-file` 互斥；`recent` 只对 QQ 群（`user "group:<id>"`，`--limit` 缺省 20、1..100）。
- 账号与凭据：账号表在 CCC 的 `im.accounts`（旧 `weixin` 段只读回退）；凭据在 localstore credential 节，键型
  `WEIXIN_<ACCOUNT>_TOKEN|BASEURL|USERID`、`QQ_<ACCOUNT>_APPID|SECRET`、`FEISHU_<ACCOUNT>_APPID|SECRET`
  （`src/im/route.ts`）；回执不回声任何凭据值。
- 访问门（§3.1）：仅有 `trajectory.yaml` 的 `im.account`（旧 `im-account` 绑定文件仍读）指向一个存在且启用的账号，或旧 `im.routes` 点名该轨迹；且 CCC 有启用的
  通道账号。未接线 ⇒ `im-bridge` 整条 `COMMAND_DENIED`。
- **输出形态按渠道**：微信不渲染 Markdown 也不渲染换行（桥会把 Markdown 剥掉、换行并成空格）⇒ 回复必须是单行纯文本；
  QQ 按 Markdown 渲染（`--plain` 强制纯文本，`--text-file` 用于长文本/多行）；飞书纯文本、保留换行。
- 失败返回稳定错误码 + 修复提示（如 `CHANNEL_NOT_CONFIGURED`、`ACTION_UNSUPPORTED`）；飞书权限检查在
  `src/im/feishu-permissions.ts`（必要 scope 清单固定在其中，缺权限时回报缺哪几项）。配置手册：`admin config docs im-bridge`。

### 4.12 `email-bridge`

- 动作 `EMAIL_BRIDGE_ACTIONS`：`send` / `list` / `read` / `search` / `folders` / `status` / `contacts`。账号来自 ACC 全局
  邮件账号表（插件 Config `email.accounts`，含 IMAP/SMTP 端点与认证字段），`--account` 缺省 = 该 CCC 可用且启用的第一个。
- 访问门：`trajectory.yaml` 的 `email.account`（旧 `email-account` 绑定文件仍读），或旧 `.opencode/serenity.json` 的 `email.routes[].trajectory`。
- `From` 恒为账号地址；附件必须是容器内相对路径。失败返回稳定错误码 + 修复提示；`status` 报账号健康、
  绑定/路由（含目标是否存在）、游标与 `lastError`。配置手册：`admin config docs email-bridge`。

### 4.13 `relay`

- 动作 `RELAY_ACTIONS`：`status` / `peers` / `inbox [--peer <id>]` / `send --to <peer_id> (--file <path>|--text "<utf8>") [--meta <json>] [--content-type <t>] [--item-id <id>]` / `peer add|revoke|rotate|list` / `bind <peer_id> --trajectory <dir>` / `unbind <peer_id>` / `guide`。
- 监听默认 `127.0.0.1:3083`，**默认关**（`relay.enabled=true` 才起；端口在 `src/kernel/ports.ts` 的 `FACE_PORTS`）。
  HTTP item 面 `/relay/v1/*` + 同端口 WebSocket 流 `/relay/v1/stream`。
- 凭据：peer key 只存 localstore credential `RELAY_KEY_<PEER_ID>`（peer id 连字符转下划线），请求头
  `Authorization: Bearer <key>`（key 不进 URL）；**回执/错误永不回显 key 值**。绑定声明在轨迹 `trajectory.yaml` 的
  `relay.peers`（`relay bind/unbind` 写 yaml 并同步旧 `trajectory.json` 镜像）。
- 数据由轨迹自己的 `sidecar.ts` 处理（`channel.onRelay` / `channel.relaySend` / `channel.onStream`）；无 sidecar 或无订阅时
  入站 item 静静留在该轨迹的 inbox。写动作：`send`、`peer add|revoke|rotate`、`bind`、`unbind`。

### 4.14 `sidecar`

- 本轨迹的常驻机械侧车：一个与轨迹经 stdin/stdout NDJSON 双向通话的子进程（无端口、无 token、无 LLM，不做决策）。
  启用条件：轨迹目录存在 `sidecar.ts`（`src/sidecar/protocol.ts` 的 `SIDECAR_FILENAME`）且机器绑定（`trajectory.yaml`
  的 `cro.host`；旧 `trajectory.json` 仍读，或旧 cro-host-binding 文件）允许本机。
- `status`（文件/主机/运行中/pid/重启次数/最近错误）/ `send <text>`（向子进程写一帧，**无队列**，未连接 ⇒
  `SIDECAR_NOT_CONNECTED`）/ `guide`（内置编写指南）。子进程注入的消息默认 wake-now：目标在跑就中途 steer，空闲就立刻起轮。

### 4.15 `sleep`

- 0..600 秒，整数或小数；负数、非数字、指数写法、超过 600 一律 `INVALID_ARGS`（exit 2，不静默截断）。
- 不占事件循环；被取消（`exec.signal` abort）立即以 `sleep: aborted` 结束；成功打印 `slept <seconds>s`。

## 5. 如何新增一条命令

1. **元数据只改一处**：`src/tools/serenity-bash/registry.ts` 的 `SERENITY_BASH_COMMANDS` 加一行
   （`name` / `usage` / `summary` / `write` / `pathArgs` / 可选 `kind:'native'` / `writeSubcommands` / `uncapped` /
   `absorbedFrom`）。工具 description、`help` 输出、错误消息里的可支持命令表、写守卫名单都由这张表派生，
   任何别处都不再手写第二份。
2. **内建文件命令**：在 `translate.ts` 的 `translateCall` 加该命令的选项规范与 IR 分支，并在 `pathOperandsOf` 让它
   携带的路径操作数可枚举；在 `service.ts` 的 `planFs` / `normaliseOutput` 落执行与输出形态；实现落在
   `tools/fs/service.ts` 的 `runCcFs`（重 IO 动作同时给 `runCcFsAsync`）。
3. **原生命令**：在 `plan.ts` 的 `planSerenityCommand` 加分支（严格选项白名单；未知选项必须拒；写动作给
   `writeAction = "<命令> <子命令>"`，带路径的写给 `guardPaths`），另建能力模块导出 `{doc: {details, parameters}, run}`
   （`tools/serenity-bash/capability.ts` 的 `SerenityCapability`），并在 `native.ts` 的 `SERENITY_CAPABILITIES` 登记同名键。
   子命令有固定清单时把清单加进 `plan.ts` 的 `knownSubcommandsOf`（供 `commands` 白名单校验与 `help`）。
4. **守卫不需要改**：写类判定从 registry 派生（`SERENITY_BASH_WRITE_ACTIONS`）；路径围墙走 `plan.guardPaths` →
   `checkPath` → `decideGuard`；若能力要读 `localstore.json`，它天然被 `SENSITIVE_CREDENTIAL_FILES` 拒绝，须改走
   `tools/localstore/service.ts` 的读写函数。
5. **测试**：
   - `tests/serenity-bash.test.ts`：`SAMPLES` 表给每条命令一组样例参数；元数据钉（translator 产出的路径操作数与
     `pathArgs` 声明一致、写类集合由 `write` 派生、description 含全部命令名且长度 ≤ 1200、`help` 逐条含 usage）。
     新命令不加进 `SAMPLES` 会直接红。
   - `tests/serenity-bash-native.test.ts`：原生命令规划与能力分发的镜像用例。
   - `tests/invariant.test.ts`：只有工具面变更才需要动（命令不变则不动）。
   - `tests/coverage-gate.test.ts`：新增 `src` 业务模块必须被测试触及（同名镜像测试、被测试 import、或沿已测模块的 import
     链可达；否则在 `INDIRECT_COVERED` 显式登记并注明宿主与实证）。
6. **文档**：更新本卷 §2 的表格与 §4 的能力要点（说明性文档不参与机器判据）。

## 6. 元数据单一真相源（防第二份名单）

- `registry.ts` 是**命令元数据唯一处**：`SERENITY_BASH_COMMAND_NAMES`、`SERENITY_BASH_NATIVE_COMMAND_NAMES`、
  `ABSORBED_HOST_COMMAND_NAMES`、`SERENITY_BASH_WRITE_ACTIONS`、`isUncappedCommand`、`serenityBashHelpText` /
  `serenityBashHelpFor`、`serenityBashToolDescription`、`coreToolsPromptBlock` 全部从同一张表生成。改一条命令只改那张表。
- 子命令清单各自住在能力模块里并被 `plan.ts` import（`SLOT_ACTIONS`、`IM_BRIDGE_ACTIONS`、`EMAIL_BRIDGE_ACTIONS`、
  `RELAY_ACTIONS`、`SIDECAR_ACTIONS`、`GIT_ACTIONS`、`KIT_ACTIONS`、`LOCALSTORE_SCOPES` 等）；不要在 `registry.ts` 或本卷里
  再抄一份。
- 工具面唯一性由 `kernel/invariant.ts` 的 `REGISTERED_TOOLS` + `dsh.plugin.json` 双写一致保证（`tests/invariant.test.ts`）；
  旧工具名退役由同一测试逐名断言。
- **本卷不是机器真相源**：表里的「37 条」只描述写此卷时 `registry.ts` 的实际条数；命令增删以 `registry.ts` 为准，
  以 `tests/serenity-bash.test.ts` 为判据。

---

**核对方式（可复算）**：命令条数与命令名读 `src/tools/serenity-bash/registry.ts` 的 `SERENITY_BASH_COMMANDS`
（`serenity_bash` 的 `help` 即同表的渲染）；写类集合看 `SERENITY_BASH_WRITE_ACTIONS`；工具面看
`src/kernel/invariant.ts` 的 `REGISTERED_TOOLS` 与 `dsh.plugin.json` 的 `contributes.tools`。
