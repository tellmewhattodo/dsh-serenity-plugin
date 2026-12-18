# serenity_bash 设计稿（v1 · 有限翻译器）— 已接线（v1.152.0；v1.153.0 更名；v1.154.0 Phase 0；v1.155.0 P1＋P2 吸收；v1.158.0 原生命令模型）

> 状态（2026-12-16 19:5x）：**当前模型 = v1.158.0 原生命令模型**（owner 2026-12-16 19:28 令：「serenity_bash 是宁静号自身最重要的 tool，别的 tool 不是隐藏被代理 而是属于 serenity_bash」）。工具面共 **4 个注册工具**：常驻 `serenity_bash`、`browser_slot`，按条件出现 `im-bridge`、`diagram`。旧 10 个工具（`container_fs` / `cognitive_trajectory` / `dashboard` / `container_git` / `msm` / `praxis` / `ontology` / `serenity-skill-creator` / `localstore` / `container_admin`）**不再注册**（不是隐藏、不是被代理——不存在工具对象）；它们的能力是 `serenity_bash` 的**原生命令**。详见 §3.2 与 §13。
> 更新（2026-12-17，owner 裁「browser_slot 搬进去」）：工具面收敛为 **2 个注册工具**——常驻 `serenity_bash` ＋ 条件 `im-bridge`；`diagram`（12-16）与 `browser`（12-17，原名 `browser_slot`）都是 `serenity_bash` 的原生命令。`trajectory.json` 的 `commands` 白名单支持细到子动作（如 `"browser shot"`）。
> 历史状态（2026-12-16 01:2x）：v1 代码与测试已落盘并通过门禁；v1.151.1 真机验收过后**已接线注册**：`src/index.ts` 注册 `serenityBashTool`、`kernel/invariant.ts` `REGISTERED_TOOLS`、`dsh.plugin.json` `contributes.tools`、两份 README 与描述面（当时 14 个工具，常驻 12——v1.158.0 已改为 4 个注册工具、常驻 2、条件 2，本节读数仅存史）。
> 🔴 更名（v1.153.0，owner 2026-12-16 令）：`safe_bash` → `serenity_bash`，硬切无别名；目录 `src/tools/serenity-bash/`，本稿随同改名。
> 一句话：**输入像 bash，语义是我们自己的有限集**（owner：「我们只是像，但不是」）。
> 与宿主 bash tool 的出入对齐（owner 2026-12-16：「你做的出入尽量和原本的 bash tool 一致，效率更高些」）。
> 当前范围（v1.158.0）：文件命令（原 `container_fs` 的 14 个动作）＋ 9 个原生命令（原 ACC 工具的 9 项能力）＋ `help`；**无论安全模式开关始终可见**（安全模式只决定原生 `bash` 是否被隐藏）。

## 1. 三条红线

1. **bash 只是输入语言**。AST 校验后翻译成标准指令集（IR），文件命令执行走同一套实现（`runCcFs`），原生命令直接调能力模块的 `run`（不经工具对象）。**不调用 shell**、**不拼命令串**。
2. **有限语法 + 有限命令集**：命令表是代码里的单一注册表（`registry.ts`），同时生成工具 description、`help` 输出与错误消息里的支持命令列表。表外命令一律拒绝。
3. **路径规则是我们的，不是 bash 的**：无展开、无通配（路径参数出现 `* ? [` 即拒）、相对 cwd、canonical + containment、受保护路径；与 guards 同一套规则。

## 2. 输入语法（bash-lite）

一次调用 = `commands: string[]`：**每条一项 = 一条简单命令** `<命令名> [字面量参数…]`；按数组顺序串行执行（前一条失败不影响后一条，所有输出都保留）。单条命令的输出格式与数组只有一项时完全不变；多条时每条带 `$ <命令>` 段头。

允许：空白分词；单引号、双引号、反斜杠转义的字面量；`--` 终止选项；声明的选项（含短 bool 合并 `-rf`、`--k=v`）。

拒绝（整条拒、不执行半条）：管道 `|`、重定向 `< > >>`、`&& || ; &`、换行分句、命令替换 `$()`/反引号、进程替换、参数展开 `$X`/`${X}`、算术、赋值、函数、`if/for/while/case`、通配/花括号展开、heredoc/herestring、子 shell `( )`、花括号组 `{ }`。解析失败（`unbash` errors 非空）同样整条拒。

解析器：`unbash` 6.0.6（纯 TS、0 依赖、同步、带位置 AST）。无 `parts` 的词 = 无特殊结构的普通字面量（取 `word.value`）；有 `parts` 的词只接受 `Literal` / `SingleQuoted` / `AnsiCQuoted` / 全 `Literal` 的 `DoubleQuoted`，其余 part 类型一律拒。

## 3. 命令表（文件命令 = 原 container_fs 14 动作 ＋ 原生命令 9 条 ＋ help）

| 命令 | IR / container_fs 动作 | 语义要点 | 写 |
|---|---|---|---|
| `pwd` | root | 打印虚拟 cwd（固定 = CCC 根） | 否 |
| `realpath <path>` | resolve | 根内 canonical 绝对路径 | 否 |
| `test -e <path>` | exists | 存在 exit 0／不存在 exit 1（无输出，同 bash） | 否 |
| `ls [-l] [path]...` | list | 每行一个条目名；文件操作数报它自己一行（多操作数且含目录时给块头 `<operand>:`）；`-l` 加列：类型位（`d`/`-`/`l`/`?`）＋ 大小（右对齐）＋ mtime（到分钟）＋ 名字（数据全部取自 `runCcFs list` 的 FileInfo）；v1.156.0 起支持多操作数与文件 | 否 |
| `tree [-L <n>] [--files-only\|--dirs-only] [path]` | tree | 深度 1..10（缺省 3）；两选项互斥；输出缩进树文本 | 否 |
| `relpath <path>` | relative | 相对根的路径 | 否 |
| `mkdir [-p] <dir>...` | mkdir | 不带 `-p` 时父目录不存在 → 报错 | 是 |
| `rm [-r] [-f] [--dry-run] <path>...` | rm | 目录需 `-r`；`[SKIP]` 行进 stderr 且 exit 1；`--dry-run` 只预览 | 是 |
| `mv <src> <dst>` | mv | dst 已存在报错 | 是 |
| `cp [-r] <src> <dst>` | cp | 目录需 `-r`；dst 已存在报错 | 是 |
| `touch <path>` | touch | 存在更新 mtime；不存在建空文件 | 是 |
| `reveal <path>` | reveal | OS 文件管理器（win `explorer /select,` 既有行为） | 否 |
| `info <path>` | info | 元数据文本 | 否 |
| `find [path] -name <pattern> [--maxdepth <n>] [--absolute]` | find | 匹配器即 container_fs 的 glob/fuzzy；输出每行一个匹配 | 否 |
| `help [command]` | — | 列出支持命令（注册表生成）；带命令名时给该命令的用法、读写属性，原生命令还附能力文档与 `Parameters:` 表（v1.158.0 起，模型没有工具 schema 可读，`help <command>` 是唯一文档入口） | 否 |

`ls` 只输出名字（同默认 `ls`）；`tree` 输出缩进树；`find` 输出命中路径每行一条；`mkdir/mv/cp/touch/reveal/info` 沿用 container_fs 的结果文本作 stdout。

### 3.1 delegate 命令（v1.155.0 P1 吸收，owner 2026-12-16 令「把 P1 都搞定」）

8 个 ACC 工具变成 shell 命令（`kind: 'delegate'`，参数由 `delegate.ts` 的 `planDelegate` 映射到目标工具的参数对象）：

| 命令 | 目标工具 | 写子命令（`writeSubcommands`） |
|---|---|---|
| `dashboard [health\|time\|diag]` | `dashboard` | 无 |
| `praxis [eap\|neat\|cce\|ontology]` | `praxis` | 无 |
| `ontology <init\|check\|explain\|verify\|review\|compliance\|viz> <file> [flags]` | `ontology` | `init`（guardPaths=[file]） |
| `git <status [--short]\|log [n]\|diff [path] [--staged] [--ref R]\|commit -m msg [paths...] [--no-push]\|push\|pull>` | `container_git` | `commit`（guardPaths=paths）／`push`／`pull` |
| `msm [--help <name>] [name] [args...]` | `msm` | 无（**共存**：独立 `msm` 工具仍可见，owner Q5） |
| `localstore <list\|get\|set\|unset\|show\|doc> [name] [value] [--scope credential\|config]` | `localstore` | `set`／`unset` |
| `skill <guide\|create\|check\|review\|index\|status> [name]` | `serenity-skill-creator` | `create`（guardPaths=[`.opencode/skills/<name>`]） |
| `trajectory <list\|show\|create\|use\|rebuild\|archive\|uid\|send-now\|send-later\|cro-guide\|resident> [...]` | `cognitive_trajectory` | `create`／`use`／`archive`／`rebuild`／`send-now`／`send-later` |
| `admin <config\|msm> <action> [args...] [flags]` | `container_admin` | `msm register`／`msm deregister`（register 的 `--path` 进 guardPaths） |

**v1.155.0 P2 定案（owner 2026-12-16）**：只再吸收 `container_admin`（`admin` 命令）与 `msm`（独立 `msm` 工具下线 —— **最后**做，因 msm 坏了会卡住维护本身）；`im-bridge`、`diagram`、`browser_slot` **不吸收**，保持独立工具。`ABSORBED_TOOL_NAMES`（guards.ts）列全部 9 个模型侧恒隐工具（dashboard/praxis/ontology/container_git/localstore/serenity-skill-creator/cognitive_trajectory/container_admin/msm；container_fs 由 containerFsReplaced 单独恒隐）。

- 执行链：`translateCall` 对 delegate 命令产出 `{ op: 'delegate', command, args }`（不做参数校验）→ `runSerenityBashWithDelegates`（**异步入口**）调 `planDelegate`（失败 ⇒ `INVALID_ARGS` exit 2）→ 写动作按 action=`<命令> <子命令>` 对 `guardPaths` 逐条过同一个 `checkPath` → 注入的执行器在本进程内调目标工具的 `execute` 并用它自己的 `output.render` 投影成文本 → stdout。
- 注册面保留但**模型侧恒隐**：`guards.ts` 的 `absorbed` 源 deny 全部被吸收工具（`ABSORBED_TOOL_NAMES`，含 `container_admin` 与 `msm`；`container_fs` 另由 `containerFsReplaced` 恒隐）；`im-bridge`/`diagram`/`browser_slot` 不在表内。delegate 调用不经注册表/可见性，直接调目标工具的 `execute`。
- 同步 `runSerenityBash` 只跑内建文件命令；遇 delegate IR 返回 exit 1 并指明需异步入口（测试与误用都有明确回执）。
- 模型侧提示文案里的旧工具名同批改成新命令（`seams/cognitive-trajectory-lifecycle.ts` 交接提醒、`trajectory/session.ts`、`wake/scheduler.ts`、`trajectory/{bound,reconstruct,rebuild}.ts`、`cro/rule-contract.ts`、`tools/cognitive-trajectory.ts` 的内部指引）。

> ⚠️ **以上 §3.1 是 v1.155.0 的历史记录（D61 保留）**：其中 `kind: 'delegate'`、`delegate.ts`/`planDelegate`、`runSerenityBashWithDelegates`、`ABSORBED_TOOL_NAMES`、`containerFsReplaced`、`absorbed` 源、工具对象 `execute`/`output.render` 代理、独立 `msm` 工具共存、注册面保留而模型侧恒隐等形态，均已被 v1.158.0 原生命令模型**取代并删除**。当前事实见 §3.2 与 §13。

### 3.2 原生命令模型（v1.158.0，当前）

9 个 ACC 能力是 `serenity_bash` 自己的原生命令（`kind: 'native'`），不经工具对象、不经代理：

| 命令 | 能力模块导出的契约 | 写子命令（`writeSubcommands`） |
|---|---|---|
| `dashboard [health\|time\|diag]` | `DASHBOARD_CAPABILITY` | 无 |
| `praxis [eap\|neat\|cce\|ontology]` | `PRAXIS_CAPABILITY` | 无 |
| `ontology <init\|check\|explain\|verify\|review\|compliance\|viz> <file> [flags]` | `ONTOLOGY_CAPABILITY` | `init`（guardPaths=[file]） |
| `git <status [--short]\|log [n]\|diff [path] [--staged] [--ref R]\|commit -m msg [paths...] [--no-push]\|push\|pull>` | `GIT_CAPABILITY` | `commit`（guardPaths=paths）／`push`／`pull` |
| `msm [--help <name>] [name] [args...]` | `MSM_CAPABILITY` | 无 |
| `localstore <list\|get\|set\|unset\|show\|doc> [name] [value] [--scope credential\|config]` | `LOCALSTORE_CAPABILITY` | `set`／`unset` |
| `skill <guide\|create\|check\|review\|index\|status> [name]` | `SKILL_CAPABILITY` | `create`（guardPaths=[`.opencode/skills/<name>`]） |
| `trajectory <list\|show\|create\|use\|rebuild\|archive\|uid\|send-now\|send-later\|cro-guide\|resident> [...]` | `TRAJECTORY_CAPABILITY` | `create`／`use`／`archive`／`rebuild`／`send-now`／`send-later` |
| `admin <config\|msm> <action> [args...] [flags]` | `ADMIN_CAPABILITY` | `msm register`／`msm deregister`（register 的 `--path` 进 guardPaths） |

能力契约（`capability.ts`）：

- `SerenityCapability = { doc: { details, parameters? }, run(args, env) }`；`SerenityCapabilityEnv = { root, exec, ctx }`。
- 9 个能力模块不再 `defineTool`，各导出 `XXX_CAPABILITY`；参数文档随能力走（旧工具 schema 的参数说明由 `help <command>` 打印），但**不是校验器**——校验在 `plan.ts` 规划器与各能力内部。
- `native.ts` 三件事：`SERENITY_CAPABILITIES`（9 命令 → 能力）、`runCapability()`（直调能力 `run`，不经工具对象）、`renderCapabilityValue()`（能力值→文本唯一渲染点）、`capabilityHelpText()`（`help <command>` 正文：`details` ＋ `Parameters:` 表）。
- `help <command>` 输出形态：registry 的 usage 行 ＋ 写属性行（`write subcommands: …` / `read-only command`）＋ `capabilityHelpText`（`details` ＋ `Parameters:` 表）。例：`help trajectory` 打 usage ＋「write subcommands: use, create, archive, rebuild, send-now, send-later」＋ 原 `cognitive_trajectory` 的 EAP 长描述 ＋ `Parameters:` 表。
- 执行链：`translateCall` 产出 `{ op: 'command', command, args }` → `runSerenityBashAsync`（异步入口，原 `runSerenityBashWithDelegates`）调 `planSerenityCommand`（失败 ⇒ `INVALID_ARGS` exit 2）→ 写动作按 action=`<命令> <子命令>` 对 `guardPaths` 逐条过同一个 `checkPath` → 注入的执行器调 `runCapability`，输出经 `renderCapabilityValue` 投影成文本 → stdout。
- 同步 `runSerenityBash` 只跑内建文件命令；遇 `op: 'command'` 返回 exit 1 并指明需异步入口。
- `registry.ts`：`kind: 'fs' | 'native'`；`SERENITY_BASH_NATIVE_COMMAND_NAMES`（原 `SERENITY_BASH_DELEGATE_COMMAND_NAMES`）与 `SERENITY_CAPABILITIES` 键一一对应。
- 工具面：`src/index.ts` 只注册 4 个工具（`serenity_bash`、`browser_slot`，条件 `im-bridge`、`diagram`）；`kernel/invariant.ts` `REGISTERED_TOOLS = ['serenity_bash','browser_slot','im-bridge','diagram']`、`CONDITIONAL_TOOL_COUNT = 2`。
- 守卫清理：`src/seams/guards.ts` 删 `containerFsReplaced` / `absorbed` 两恒隐源与 `ABSORBED_TOOL_NAMES`；`WRITE_TOOLS` 不再含 `container_fs`（旧 10 工具已不存在，无需恒隐）；`isWriteTool('serenity_bash', action)` 查 registry 的写动作表 `SERENITY_BASH_WRITE_ACTIONS`（内建写命令名 ＋ native 的 `<命令> <子命令>`）。
- 存量轨迹白名单兼容：`src/trajectory/policy/rules.ts` 的 `LEGACY_TOOL_NAMES_ABSORBED_BY_SERENITY_BASH`（旧工具名，含 `safe_bash` → `serenity_bash` 映射）；`msms` 非空自动加 `serenity_bash`（MSM 唯一入口是 `msm` 命令）。代价如实登记：映射把旧白名单放宽到整个 serenity_bash 命令面，命令粒度由 `commands` 字段承载。

## 4. 工具参数与输出（与宿主 bash tool 对齐）

- **参数**：只留 `commands: string[]`（required，至少一项；每条一项 = 一条简单命令，硬切无 `command` 别名）。🔴 `description` 参数已于 2026-12-16 owner 令删除（「删掉 description 支持吧，节省一些注意力」）；cwd 固定为 CCC 根（v1.152.0 owner 令：不暴露 `workdir` 参数）。空数组/非字符串/空串抛 `ToolArgsError`。
- **执行顺序**：先对全部命令做完整 preflight（解析/翻译、`commands` 白名单、subagent 禁 trajectory、mkdir 闸门、路径守卫、原生 plan＋写 guardPaths）——任一条不过 ⇒ 整次调用拒绝、一条都不执行；全部通过后按数组顺序串行执行，前一条失败不影响后一条。整次调用的 `exitCode` = 最后一条命令的退出码（单条命令即那条的退出码）。
- **输出 outcome**：单条命令形状不变 `{ stdout: string; stderr: string; exitCode: number, image? }`；多条时 `{ stdout: '', stderr: '', exitCode, results: [{ command, stdout, stderr, exitCode }], images?, imagesOmitted? }`（`images` 上限 `SERENITY_BASH_MAX_IMAGES` = 8，超出计数进 `imagesOmitted`）。渲染函数 `renderSerenityBashOutcome` 与 dsh-tool-bash `renderResult` 同形：stdout → `[stderr]\n…` → 标记行；空 body → `(no output)`；非零退出码最后加 `[exit code: N]`；多条时每条加 `$ <命令>` 段头。流超 32 000 字符保留尾部（不劈代理对），全文落盘到 CCC 内 `_tmp/serenity-bash-out/<YYYYMMDDTHHMMSS>-<6hex>-<stdout|stderr>.txt`，并附 `[output truncated; full output: <相对 CCC 根的路径>]`；落盘失败才回落 `(unavailable)`。
- **uncapped（v1.159.0 `praxis`）＋宿主层豁免（v1.159.1）**：元数据 `uncapped: true` 的命令跳过我们的 32k `capStream`（逐条判）；宿主 `dsh-spill-policy`（默认 `maxInlineTokens: 12500`）仍会按 token 预算折叠超限结果 ⇒ `seams/uncapped-result-restore.ts` 以 `prepend` 挂在 `tools/post-execute` 最外层，把下方被折叠的 `content` 复原为执行产出（`commands` 数组里任一条是 uncapped 命令即豁免；其余工具与全局 12500 预算都不动）。owner 2026-12-16 22:5x 令：「加大限制量到不超 或者专门给praxis豁免」⇒ 取豁免。
- **退出码语义**（bash 习惯）：0 成功；1 命令失败（不存在/`[SKIP]` 等）；2 语法/用法/上限错误；126 路径被拒（越界/symlink/黑名单/治理文件/凭据硬名单/写白名单）；127 未知命令。**非零退出码是结果，不是工具错误**（同 bash tool）。
- 仅基础设施失败抛错：无 CCC 根（`NO_CCC_FROM_AGENT_CWD`）、参数校验（`ToolArgsError`）。

## 5. 路径规则

- 相对路径以 **CCC 根** 为 cwd（固定，无 workdir 参数）；绝对路径必须 canonical 后仍在根内；`..` 规范化后再判 containment。
- 路径参数含 `* ? [` → 直接拒（无 glob 语义）。
- 每个路径操作数：先 `decideGuard({ toolName:'serenity_bash', action: <命令名> , pathArg: abs })`（越界、凭据硬名单 `localstore.json`、治理文件、mech-registry 聚合档及 `references/` 目录、`safeMode.blacklist`、轨迹 `writes` 白名单全部复用）；再 `realpath` 检查（已存在路径或最近已存在祖先）必须仍在 `realpath(root)` 内 —— 防 symlink 逃逸。
- **单一咽喉（v1.154.0）**：`pathOperandsOf(ir)` 列出该命令的所有路径操作数，`runSerenityBash` 在进入执行前逐条过 `checkPath`（action = 命令名）；IR 的 switch 只从 checked 里取归一后的相对路径，不再各自调 `checkPath`。
- `guards.ts`：`WRITE_TOOLS` 含 `serenity_bash`（不含已不存在的 `container_fs`）；`isWriteTool('serenity_bash', action)` 的写判定查 registry 派生的写动作表 `SERENITY_BASH_WRITE_ACTIONS`（`isSerenityBashWriteCommand`：内建写命令名由 `write` 派生，native 的 `<命令> <子命令>` 由 `writeSubcommands` 派生）。

## 6. 执行层

IR 逐条映射为 `runCcFs(root, args)`（`container_fs` 的同一实现，输出与语义 parity）；`reveal` 走既有 OS 分支。不引入完整 bash 解释器。

## 7. 资源上限

`commands` 全部条目合计 ≤ 8 KiB；`tree -L` 1..10；`find --maxdepth` 0..50；单流输出 32 000 字符截尾并明示（完整输出落 `_tmp/serenity-bash-out/`，提示含路径）；一次调用最多带回 8 张图。

## 8. 实现清单

- `src/tools/serenity-bash/registry.ts` — 命令元数据表（单一真相源，v1.154.0 起含 `pathArgs` + 派生的 `SERENITY_BASH_WRITE_COMMAND_NAMES` / `SERENITY_BASH_WRITE_ACTIONS` / `isSerenityBashWriteCommand`；v1.158.0 起 `kind: 'fs' | 'native'`、`writeSubcommands`、`SERENITY_BASH_NATIVE_COMMAND_NAMES`）+ `serenityBashHelpText()` + `serenityBashHelpFor(name)` + `serenityBashToolDescription()`
- `src/tools/serenity-bash/parse.ts` — unbash → 简单命令 + 字面量判定（`literalWordValue`）
- `src/tools/serenity-bash/translate.ts` — 命令调用 → IR（`parseArgs` 公共选项解析）+ `pathOperandsOf(ir)`（路径操作数的同一份声明）
- `src/tools/serenity-bash/plan.ts` — 原生命令规划器 `planSerenityCommand()`（shell 字面量 → `SerenityCommandPlan { command, args, writeAction?, guardPaths, subcommand }`，纯函数；原 `delegate.ts`/`planDelegate`/`plan.tool` 已删/改名）
- `src/tools/serenity-bash/capability.ts` — 能力契约类型：`SerenityCapability = { doc: { details, parameters? }, run(args, env) }`、`SerenityCapabilityEnv = { root, exec, ctx }`
- `src/tools/serenity-bash/native.ts` — `SERENITY_CAPABILITIES`（9 命令 → 能力）、`runCapability()`（直调能力 `run`，不经工具对象）、`renderCapabilityValue()`（能力值→文本唯一渲染点）、`capabilityHelpText()`（`help <command>` 文档正文）
- `src/tools/serenity-bash/service.ts` — `preflight` / `executeFs` / `runSerenityBash`（同步）／`runSerenityBashAsync`（异步，原 `runSerenityBashWithDelegates`） / `renderSerenityBashOutcome` / 路径守卫 / 输出归一（含 `ls -l` 长格式） / `capStream` 全文落盘（`_tmp/serenity-bash-out/`）
- `src/tools/serenity-bash/index.ts` — `createSerenityBashTool(ctx)` 工厂（原生命令需 ctx 取宿主服务；在 `src/index.ts` 注册，4 个注册工具之一）
- 9 个能力模块（相对 `src/tools/`：`kit/`(dashboard)、`praxis.ts`、`ontology-eng.ts`、`git/`、`msm/`、`localstore/`、`skill-creator.ts`、`cognitive-trajectory.ts`、`container-admin.ts`）不再 `defineTool`，各导出 `XXX_CAPABILITY`（`DASHBOARD_CAPABILITY` / `PRAXIS_CAPABILITY` / `ONTOLOGY_CAPABILITY` / `GIT_CAPABILITY` / `MSM_CAPABILITY` / `LOCALSTORE_CAPABILITY` / `SKILL_CAPABILITY` / `TRAJECTORY_CAPABILITY` / `ADMIN_CAPABILITY`）
- `src/seams/guards.ts` — `WRITE_TOOLS` 含 `serenity_bash`（不含 `container_fs`）+ `isWriteTool` 查 registry 写动作表；已删 `containerFsReplaced` / `absorbed` 两源与 `ABSORBED_TOOL_NAMES`
- `src/trajectory/policy/rules.ts` — `LEGACY_TOOL_NAMES_ABSORBED_BY_SERENITY_BASH`（旧工具名 → `serenity_bash` 映射）；`msms` 非空自动加 `serenity_bash`
- `src/index.ts` — 只注册 4 个工具；`kernel/invariant.ts` `REGISTERED_TOOLS = ['serenity_bash','browser_slot','im-bridge','diagram']`、`CONDITIONAL_TOOL_COUNT = 2`
- `tests/serenity-bash.test.ts` — 语法拒收 22 组、翻译表、执行与盘上结果、路径守卫、渲染、自描述、命令级白名单（三态）、两层 help、元数据表对读（v1.154.0 新增 12 条）
- `tests/serenity-bash-native.test.ts` — 9 原生命令规划/执行、写守卫逐路径、`help <command>` 能力文档与参数表、`runSerenityBashAsync`、`runCapability` 直调（按 v1.158.0 新模型重写）
- `tests/tools-execute-face.test.ts`、`tests/tools-render-face.test.ts` — 已按新模型重写（4 注册工具面、能力值渲染）
- `hooks/dsh-serenity-hooks/package.json` — devDep `unbash@6.0.6`；`tsdown.config.ts` `noExternal` 加 `unbash`（接线后内联进 `lib/index.js`）

## 9. 测试与证伪（已跑）

- 全量 `test`：280 files / 4369 tests ✓；`typecheck` ✓；`build` ✓。
- 变异检验（三靶，逐条精确红）：
  1. `realTargetInsideRoot` 短路 → symlink 逃逸用例红 1；
  2. `isWriteTool('serenity_bash', …)` 恒 false → 写侧守卫 4 条红（治理文件/注册表祖先/黑名单写/写白名单）；
  3. `literalWordValue` 直接返回 `word.value` → 展开类拒收红 4（`ls $(pwd)` / 反引号 / `$HOME` / `${HOME}`）。

## 10. 与安全模式 / 现有工具的关系（已接线）

- 安全模式隐藏表仍为 `['bash','pwsh']`（`guards.ts` `SAFE_MODE_SHELL_TOOL_NAMES`）—— `serenity_bash` 不撞名；**恒可见**（owner 2026-12-16 19:06：「serenity_bash 应当永远存在 无论是否安全模式」），已无可按安全模式隐藏它的可见性源。
- **接线已完成（v1.152.0）**：`src/index.ts` 注册 `serenityBashTool`；`kernel/invariant.ts` 的 `REGISTERED_TOOLS`、`dsh.plugin.json` 的 `contributes.tools`、工具数文案（13→14，常驻 11→12）；对应测试与 `verify-installed` 字面量；`container_fs` 由 `containerFsReplaced` 源恒隐。**（以上为 v1.152.0 历史读数；v1.158.0 起注册面为 4 工具，`container_fs` 不再注册也无恒隐源，见 §3.2 与 §13。）**

## 11. 已知边界

- 无 `cat/echo/grep`（覆盖文件命令 ＋ 9 个原生命令 ＋ `help`）；`ls -l` 的类型位只有 `d`/`-`/`l`/`?`（FileInfo 无权限位，不伪造 `rwx`）。
- symlink 校验对"执行瞬间并发改动"非原子（TOCTOU），单 agent CCC 场景可接受。
- `pwd` 的语义是我们自己的：固定返回 CCC 根（不随命令变）。
- 旧 10 个工具名在模型面不存在（不是隐藏、不是工具对象），历史轨迹白名单里的旧名由 `LEGACY_TOOL_NAMES_ABSORBED_BY_SERENITY_BASH` 映射到 `serenity_bash`；旧轨迹里 `tools` 含旧名但不含 `serenity_bash` 的不会失能。

## 12. Phase 0（v1.154.0）：命令级白名单 / 元数据表 / 两层 help

三件机制（合并其它工具前必须先有；owner 2026-12-16 回 Q2「同意」）：

1. **命令级白名单**（`trajectory.json` 的 `commands`，owner Q2）：
   - 三态同 `tools`（判据是字段在不在，D181）：缺省 = 不收窄；`[]` = 除恒可用的 `help` 外全拒；非空 = 只允许列出的命令。
   - 执行：`runSerenityBash` 在 help 早退之后、路径守卫之前判：`trajectoryConstraint.commands` 不含该命令 ⇒ `COMMAND_DENIED`、退出码 **126**。
   - 校验（`container_admin config validate`）：命令名不在元数据表 ⇒ issue（拼错永远匹配不上 ⇒ 不静默）；摘要（`list`）加 `commands` 列，三态读数同 `writes`。
2. **元数据表**：`SerenityBashCommandSpec` = `{ name, usage, summary, write, pathArgs }`；写判定由 `write` 派生（`guards.ts` 消费 `isSerenityBashWriteCommand`，⛔ 不再持 `CC_FS_WRITE_ACTIONS` 的第二份 serenity 名单）；`pathArgs` 与 translator 产出的路径操作数由测试对读（每条命令都要在两张表上同时登记）。
3. **两层 help + token 成本实测**：
   - description 只列命令名（`Commands: pwd, realpath, … (run \`help <command>\` for usage).`），用法进 `help` / `help <command>`。
   - 实测（2026-12-16 11:16）：description **907 chars / 16 行 → 666 chars / 1 行**（−241 chars，约 −27%）；`help` 总表 910 → 941 chars（+31，来自 `help [command]` 用法）。测试断言 description ≤ 700 chars。
    - 后续（P1）每新增一条命令只占约 10 个字符（名字），不再平铺用法。

## 13. v1.158.0：原生命令模型（当前形态）

owner 令（2026-12-16 19:28）：「serenity_bash 是宁静号自身最重要的 tool，别的 tool 不是隐藏被代理 而是属于 serenity_bash」。

### 13.1 变化

- **工具面**：从 14 注册（12 常驻 + 2 条件，其中 10 个模型侧恒隐）改为 **4 个注册工具**——常驻 `serenity_bash`、`browser_slot`；条件 `im-bridge`、`diagram`。旧 10 工具不再注册，不是隐藏也不是被代理：不存在工具对象。
- **能力归属**：9 项原 ACC 能力（`dashboard` / `praxis` / `ontology` / `git` / `msm` / `localstore` / `skill` / `trajectory` / `admin`）变成 `serenity_bash` 的原生命令（`kind: 'native'`）；文件命令不变（原 `container_fs` 14 动作）。`im-bridge`、`diagram`、`browser_slot` 保持独立注册工具（图像输出或有状态交互，不吸收）。
- **执行方式**：从「工具对象 + `execute` + `output.render` 代理」改为契约函数 `{ doc, run }` 直调：`capability.ts` 定义 `SerenityCapability` 与 `SerenityCapabilityEnv`；`native.ts` 提供 `SERENITY_CAPABILITIES` / `runCapability()` / `renderCapabilityValue()` / `capabilityHelpText()`。
- **规划器**：`delegate.ts` / `planDelegate` / `plan.tool` 删或改名为 `plan.ts` 的 `planSerenityCommand()`，产出 `SerenityCommandPlan { command, args, writeAction?, guardPaths, subcommand }`。
- **入口与 IR**：`service.ts` 的 `runSerenityBashWithDelegates` → `runSerenityBashAsync`；IR `op: 'delegate'` → `op: 'command'`；`registry.ts` 的 `SERENITY_BASH_DELEGATE_COMMAND_NAMES` → `SERENITY_BASH_NATIVE_COMMAND_NAMES`。
- **能力模块**：9 个模块不再 `defineTool`，各导出 `XXX_CAPABILITY`（`DASHBOARD_CAPABILITY` / `PRAXIS_CAPABILITY` / `ONTOLOGY_CAPABILITY` / `GIT_CAPABILITY` / `MSM_CAPABILITY` / `LOCALSTORE_CAPABILITY` / `SKILL_CAPABILITY` / `TRAJECTORY_CAPABILITY` / `ADMIN_CAPABILITY`）。
- **help 文档**：模型没有工具 schema 可读 ⇒ `help <command>` 打印 registry 的 usage、读写属性（`write subcommands: …`）、能力的 `details`（原各工具 description 的长说明）与 `Parameters:` 表（原参数说明）。
- **守卫清理**：`src/seams/guards.ts` 删 `containerFsReplaced` / `absorbed` 两源与 `ABSORBED_TOOL_NAMES`；`WRITE_TOOLS` 不再含 `container_fs`；`isWriteTool('serenity_bash', action)` 查 registry 的写动作表。
- **存量白名单兼容**：`src/trajectory/policy/rules.ts` 的 `LEGACY_TOOL_NAMES_ABSORBED_BY_SERENITY_BASH` 把旧工具名（含 `safe_bash`）映射到 `serenity_bash`；`msms` 非空自动加 `serenity_bash`。
- **测试**：`tests/serenity-bash-native.test.ts`、`tools-execute-face.test.ts`、`tools-render-face.test.ts` 已按新模型重写。

### 13.2 被否掉的旧形态（为什么不保留）

- **隐藏 + 代理**：注册旧工具再在模型面恒隐、由 `serenity_bash` 调它们的 `execute` —— 留下第二份工具对象与第二套 schema/渲染，身份上说这些能力仍「属于别的工具」；owner 令明确否定。现行是能力模块只导出 `{ doc, run }`，连工具壳都没有。
- **保留独立 `msm` 共存**：v1.155.0 曾留共存（owner Q5），v1.158.0 起 `msm` 工具不再注册，入口只有 `msm` 命令。
