# serenity_bash 设计稿（v1 · 有限翻译器）— 已接线（v1.152.0；v1.153.0 更名；v1.154.0 Phase 0；v1.155.0 P1＋P2 吸收）

> 状态（2026-12-16 01:2x）：v1 代码与测试已落盘并通过门禁；v1.151.1 真机验收过后**已接线注册**：`src/index.ts` 注册 `serenityBashTool`、`kernel/invariant.ts` `REGISTERED_TOOLS`、`dsh.plugin.json` `contributes.tools`、两份 README 与描述面（14 个工具，常驻 12）。
> 🔴 更名（v1.153.0，owner 2026-12-16 令）：`safe_bash` → `serenity_bash`，硬切无别名；目录 `src/tools/serenity-bash/`，本稿随同改名。
> 一句话：**输入像 bash，语义是我们自己的有限集**（owner：「我们只是像，但不是」）。
> 与宿主 bash tool 的出入对齐（owner 2026-12-16：「你做的出入尽量和原本的 bash tool 一致，效率更高些」）。
> v1 范围：覆盖 `container_fs` 的 14 个文件动作 ＋ delegate 命令；**无论安全模式开关始终可见**（安全模式只决定原生 `bash` 是否被隐藏）。

## 1. 三条红线

1. **bash 只是输入语言**。AST 校验后翻译成标准指令集（IR），执行走 `container_fs` 的同一套实现（`runCcFs`）。**不调用 shell**、**不拼命令串**。
2. **有限语法 + 有限命令集**：命令表是代码里的单一注册表（`registry.ts`），同时生成工具 description、`help` 输出与错误消息里的支持命令列表。表外命令一律拒绝。
3. **路径规则是我们的，不是 bash 的**：无展开、无通配（路径参数出现 `* ? [` 即拒）、相对 cwd、canonical + containment、受保护路径；与 `container_fs` / guards 同一套规则。

## 2. 输入语法（bash-lite）

一次调用 = **一条简单命令**：`<命令名> [字面量参数…]`。

允许：空白分词；单引号、双引号、反斜杠转义的字面量；`--` 终止选项；声明的选项（含短 bool 合并 `-rf`、`--k=v`）。

拒绝（整条拒、不执行半条）：管道 `|`、重定向 `< > >>`、`&& || ; &`、换行分句、命令替换 `$()`/反引号、进程替换、参数展开 `$X`/`${X}`、算术、赋值、函数、`if/for/while/case`、通配/花括号展开、heredoc/herestring、子 shell `( )`、花括号组 `{ }`。解析失败（`unbash` errors 非空）同样整条拒。

解析器：`unbash` 6.0.6（纯 TS、0 依赖、同步、带位置 AST）。无 `parts` 的词 = 无特殊结构的普通字面量（取 `word.value`）；有 `parts` 的词只接受 `Literal` / `SingleQuoted` / `AnsiCQuoted` / 全 `Literal` 的 `DoubleQuoted`，其余 part 类型一律拒。

## 3. 命令表（v1 = container_fs 14 动作 ＋ help）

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
| `help [command]` | — | 列出支持命令（注册表生成）；带命令名时给该命令的用法与读写属性（两层 help，v1.154.0） | 否 |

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

## 4. 工具参数与输出（与宿主 bash tool 对齐）

- **参数**：只留 `command`（required，一条简单命令）。🔴 `description` 参数已于 2026-12-16 owner 令删除（「删掉 description 支持吧，节省一些注意力」）；cwd 固定为 CCC 根（v1.152.0 owner 令：不暴露 `workdir` 参数）。空 `command` 抛 `ToolArgsError`。
- **输出 outcome**：`{ stdout: string; stderr: string; exitCode: number }`，渲染函数 `renderSerenityBashOutcome` 与 dsh-tool-bash `renderResult` 同形：stdout → `[stderr]\n…` → 标记行；空 body → `(no output)`；非零退出码最后加 `[exit code: N]`。流超 32 000 字符保留尾部（不劈代理对），全文落盘到 CCC 内 `_tmp/serenity-bash-out/<YYYYMMDDTHHMMSS>-<6hex>-<stdout|stderr>.txt`，并附 `[output truncated; full output: <相对 CCC 根的路径>]`；落盘失败才回落 `(unavailable)`。
- **退出码语义**（bash 习惯）：0 成功；1 命令失败（不存在/`[SKIP]` 等）；2 语法/用法/上限错误；126 路径被拒（越界/symlink/黑名单/治理文件/凭据硬名单/写白名单）；127 未知命令。**非零退出码是结果，不是工具错误**（同 bash tool）。
- 仅基础设施失败抛错：无 CCC 根（`NO_CCC_FROM_AGENT_CWD`）、参数校验（`ToolArgsError`）。

## 5. 路径规则

- 相对路径以 **CCC 根** 为 cwd（固定，无 workdir 参数）；绝对路径必须 canonical 后仍在根内；`..` 规范化后再判 containment。
- 路径参数含 `* ? [` → 直接拒（无 glob 语义）。
- 每个路径操作数：先 `decideGuard({ toolName:'serenity_bash', action: <命令名> , pathArg: abs })`（越界、凭据硬名单 `localstore.json`、治理文件、mech-registry 聚合档及 `references/` 目录、`safeMode.blacklist`、轨迹 `writes` 白名单全部复用）；再 `realpath` 检查（已存在路径或最近已存在祖先）必须仍在 `realpath(root)` 内 —— 防 symlink 逃逸。
- **单一咽喉（v1.154.0）**：`pathOperandsOf(ir)` 列出该命令的所有路径操作数，`runSerenityBash` 在进入执行前逐条过 `checkPath`（action = 命令名）；IR 的 switch 只从 checked 里取归一后的相对路径，不再各自调 `checkPath`。
- `guards.ts`：`WRITE_TOOLS` 加 `serenity_bash`；`isWriteTool('serenity_bash', action)` 的写判定**从元数据表 `write` 派生**（`isSerenityBashWriteCommand`，v1.154.0 起不再持第二份名单）。

## 6. 执行层

IR 逐条映射为 `runCcFs(root, args)`（`container_fs` 的同一实现，输出与语义 parity）；`reveal` 走既有 OS 分支。不引入完整 bash 解释器。

## 7. 资源上限

`command` ≤ 8 KiB；`tree -L` 1..10；`find --maxdepth` 0..50；单流输出 32 000 字符截尾并明示（完整输出落 `_tmp/serenity-bash-out/`，提示含路径）。

## 8. 实现清单

- `src/tools/serenity-bash/registry.ts` — 命令元数据表（单一真相源，v1.154.0 起含 `pathArgs` + 派生的 `SERENITY_BASH_WRITE_COMMAND_NAMES` / `isSerenityBashWriteCommand`）+ `serenityBashHelpText()` + `serenityBashHelpFor(name)` + `serenityBashToolDescription()`
- `src/tools/serenity-bash/parse.ts` — unbash → 简单命令 + 字面量判定（`literalWordValue`）
- `src/tools/serenity-bash/translate.ts` — 命令调用 → IR（`parseArgs` 公共选项解析）+ `pathOperandsOf(ir)`（路径操作数的同一份声明）
- `src/tools/serenity-bash/delegate.ts` — delegate 命令的规划器（shell 字面量 → `{ tool, args, writeAction, guardPaths }`，纯函数）
- `src/tools/serenity-bash/service.ts` — `preflight` / `executeFs` / `runSerenityBash`（同步）／ `runSerenityBashWithDelegates`（异步） / `renderSerenityBashOutcome` / 路径守卫 / 输出归一（含 `ls -l` 长格式） / `capStream` 全文落盘（`_tmp/serenity-bash-out/`）
- `src/tools/serenity-bash/index.ts` — `createSerenityBashTool(ctx)` 工厂（v1.155.0 起需 ctx 构造被委派工具；v1.152.0 起在 `src/index.ts` 注册）
- `src/seams/guards.ts` — `WRITE_TOOLS` + `isWriteTool` 接纳 `serenity_bash`
- `tests/serenity-bash.test.ts` — 语法拒收 22 组、翻译表、执行与盘上结果、路径守卫、渲染、自描述、命令级白名单（三态）、两层 help、元数据表对读（v1.154.0 新增 12 条）
- `tests/serenity-bash-delegate.test.ts` — 8 命令映射、写守卫逐路径、命令白名单、工具工厂端到端委派（v1.155.0 新增 15 条）
- `hooks/dsh-serenity-hooks/package.json` — devDep `unbash@6.0.6`；`tsdown.config.ts` `noExternal` 加 `unbash`（接线后内联进 `lib/index.js`）

## 9. 测试与证伪（已跑）

- 全量 `test`：280 files / 4369 tests ✓；`typecheck` ✓；`build` ✓。
- 变异检验（三靶，逐条精确红）：
  1. `realTargetInsideRoot` 短路 → symlink 逃逸用例红 1；
  2. `isWriteTool('serenity_bash', …)` 恒 false → 写侧守卫 4 条红（治理文件/注册表祖先/黑名单写/写白名单）；
  3. `literalWordValue` 直接返回 `word.value` → 展开类拒收红 4（`ls $(pwd)` / 反引号 / `$HOME` / `${HOME}`）。

## 10. 与安全模式 / 现有工具的关系（已接线）

- 安全模式隐藏表仍为 `['bash','pwsh']`（`guards.ts` `SAFE_MODE_SHELL_TOOL_NAMES`）—— `serenity_bash` 不撞名；**恒可见**（owner 2026-12-16 19:06：「serenity_bash 应当永远存在 无论是否安全模式」），已无可按安全模式隐藏它的可见性源。
- **接线已完成（v1.152.0）**：`src/index.ts` 注册 `serenityBashTool`；`kernel/invariant.ts` 的 `REGISTERED_TOOLS`、`dsh.plugin.json` 的 `contributes.tools`、工具数文案（13→14，常驻 11→12）；对应测试与 `verify-installed` 字面量；`container_fs` 由 `containerFsReplaced` 源恒隐。
- `container_fs` 由 `containerFsReplaced` 源恒隐（注册面保留供内部调用）。

## 11. 已知边界

- 无 `cat/echo/grep`（v1 只覆盖 container_fs 动作 ＋ 8 个 delegate 命令）；`ls -l` 的类型位只有 `d`/`-`/`l`/`?`（FileInfo 无权限位，不伪造 `rwx`）。
- symlink 校验对"执行瞬间并发改动"非原子（TOCTOU），单 agent CCC 场景可接受。
- `pwd` 的语义是我们自己的：固定返回 CCC 根（不随命令变）。
- 命令表/描述在工具接线前不会被模型看到；接线时 description 随 `helpers` 自动列出全部命令。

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
