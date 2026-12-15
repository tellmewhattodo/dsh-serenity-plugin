# safe_bash 设计稿（v1 · 有限翻译器）

> 状态：设计已对齐（2026-12-16 00:5x owner 三轮确认）。未开工前本文是唯一规格。
> 一句话：**输入像 bash，语义是我们自己的有限集**（owner：「我们只是像，但不是」）。
> v1 范围：替代 `container_fs`（14 个动作）；安全模式下替代被隐藏的 `bash`。

## 1. 三条红线

1. **bash 只是输入语言**。AST 校验后翻译成我们自己的标准指令（IR），由进程内执行器落地。**不调用 shell**、**不拼命令串**。IR 之后的平台落地层（见 §6）与 IR 解耦。
2. **有限语法 + 有限命令集**：命令表是代码里的单一注册表，同时生成工具描述、`help` 输出与错误消息。表外命令一律拒绝。
3. **路径规则是我们的，不是 bash 的**：无展开、无通配、相对根、canonical + containment、受保护路径；与 `container_fs` / guards 同一套规则，不另立第二套。

## 2. 输入语法（bash-lite）

一次调用 = **一条简单命令**：`<命令名> [字面量参数…]`。

允许：
- 空白分词；单引号 `'...'`、双引号 `"..."` 内的字面量字符；反斜杠转义（仅引号/空白/反斜杠）。
- `--` 之后全按字面量参数处理（各命令自定是否支持）。
- 选项：只接受命令表里声明的选项（`-r` / `--key value` / `--key=value` 的声明形态）。

拒绝（校验层逐条点名拒绝原因，整条不执行）：
- 管道 `|`、重定向 `< > >>`、`&&` `||` `;` `&`、换行分句；
- 命令替换 `$()` / 反引号、进程替换 `<() >()`；
- 参数展开 `$X` `${X}`、算术 `$(( ))`、测试表达式 `[[ ]]` / `(( ))`；
- 变量赋值 `a=1`、函数、`if/for/while/case`、花括号 `{ }`；
- 通配 `* ? [` 展开（出现即报「globbing not supported」）、花括号展开、tilde `~` 展开、别名、IFS 拆分、heredoc / herestring。

解析器：`unbash`（纯 TS、0 依赖、带位置 AST、tolerant）。**所有层级（含嵌套 script）的 errors 非空即拒绝**；AST 出现上表之外的节点类型即拒绝，错误里报节点类型与位置。

## 3. 命令表（v1 = container_fs 14 动作）

「bash 外形 + container_fs 语义」；输出 JSON 与 `container_fs` 对应动作逐字一致（parity 可测）。

| 命令（写法） | 对应 `container_fs` action | 语义要点 | 读写 |
|---|---|---|---|
| `pwd` | root | 打印 CCC 根 | 读 |
| `realpath <path>` | resolve | 根内 canonical 绝对路径；越界报错 | 读 |
| `test -e <path>` | exists | 存在 → 退出码 0 / 输出 `true`；否则 1 / `false` | 读 |
| `ls [path]` | list | 目录列表（`{path,entries,count}`） | 读 |
| `tree [-L <n>] [--files-only\|--dirs-only] [path]` | tree | 深度缺省 3、上限 10；两选项互斥 | 读 |
| `relpath <path>` | relative | 相对根的路径（`'.'` 表根） | 读 |
| `mkdir [-p] <dir>...` | mkdir | `-p` 对齐 container_fs 的 recursive；不带 `-p` 时父目录不存在 → 报错 | 写 |
| `rm [-r] [--dry-run] <path>...` | rm | 目录必须 `-r`；受保护路径 `[SKIP]` 不中断整批；`--dry-run` 只预览 | 写 |
| `mv <src> <dst>` | mv | dst 已存在报错；自动建父目录 | 写 |
| `cp [-r] <src> <dst>` | cp | 目录必须 `-r`；dst 已存在报错；自动建父目录 | 写 |
| `touch <path>` | touch | 存在更新 mtime；不存在建空文件（自动建父目录） | 写 |
| `reveal <path>` | reveal | 仅此命令走 OS 进程（见 §6） | 读（外部 GUI） |
| `info <path>` | info | 元数据文本（同 container_fs info） | 读 |
| `find [path] -name <pattern> [--maxdepth <n>] [--absolute]` | find | 匹配器即 container_fs 的 glob/fuzzy 匹配；`pattern` 是参数不是 shell 展开 | 读 |

另加工具命令：`help`（列全部支持命令与用法，由注册表生成）。

> 说明：`test -e` 的退出码形态与 JSON 返回形态二选一 —— 设计取「JSON `{ok, exists}` + 退出码 0/1」以便模型读；实现时与 `container_fs exists` 输出对齐。

## 4. 标准指令集（IR，即「标准语法」）

AST 经校验后翻译成与平台无关的 IR；IR 是稳定契约，执行层只认 IR。

```ts
type SafeBashIr =
  | { op: 'root' }
  | { op: 'resolve'; target: PathArg }
  | { op: 'exists'; target: PathArg }
  | { op: 'list'; target?: PathArg }
  | { op: 'tree'; target?: PathArg; depth?: number; only?: 'files' | 'dirs' }
  | { op: 'relative'; target: PathArg }
  | { op: 'mkdir'; targets: PathArg[] }
  | { op: 'rm'; targets: PathArg[]; recursive: boolean; dryRun: boolean }
  | { op: 'mv'; src: PathArg; dst: PathArg }
  | { op: 'cp'; src: PathArg; dst: PathArg; recursive: boolean }
  | { op: 'touch'; target: PathArg }
  | { op: 'reveal'; target: PathArg }
  | { op: 'info'; target: PathArg }
  | { op: 'find'; target?: PathArg; pattern: string; maxDepth?: number; absolute: boolean }
```

`PathArg` = 用户写的原始字符串（未经展开）；规范化与校验在 §5。

**全有或全无**：parse → 形状校验 → 命令校验 → 构造完整 IR → 路径校验，全部通过后才开始执行；任何一步失败都不产生副作用（`rm` 的逐条 `[SKIP]` 仍按 container_fs 语义在批内处理）。

## 5. 路径规则（我们的，不是 bash 的）

- 相对路径以 **CCC 根**为 cwd；绝对路径只有 canonical 后仍在根内才接受。
- 无任何 bash 展开（`~`、`$X`、`*`、`{}` 都不解释；含通配字符的路径参数直接拒绝）。
- canonical：`resolve(root, p)` → 对存在路径 `realpathSync` → `pathInside(root, abs)`（`kernel/ccc.ts`，跨盘安全）。越界即 `PATH_ESCAPE`。
- 写类目标（`mkdir/rm/mv/cp/touch` 的每个目标，含 `mv/cp` 的 src）沿用 `container_fs` 的 `validateWritePath` + 受保护清单：
  - 凭据硬名单（`localstore.json` 等）；治理文件 `.serenity` / `.serenity-safe-on`；根目录本身；
  - `mech-registry.json` 聚合档与其祖先目录；`safeMode.blacklist`；轨迹 `writes` 写白名单。
- **guard 接线**：现有 `guards.ts` 的 `extractPathArg` 只取一个 pathArg，读不了整段脚本 ⇒ `safe_bash` 的校验（§5 规则）必须走**同一个共享校验函数**（从 guards/fs 抽出），guard 层对 `safe_bash` 只做工具名/轨迹约束级检查，路径级由工具内共享校验兜住（两道）。

## 6. 执行层

- **v1**：IR → 进程内 `node:fs` / `node:path`（与 `container_fs` 的 `service.ts` 同一实现或抽共享层），三平台同一套语义；`reveal` 是唯一例外（mac `open -R` / linux `xdg-open` / win `explorer /select,`，参数数组 + `shell:false`）。
- 为何不把 IR 翻译成平台命令串（`rm -rf` / `Remove-Item`）：win 无 coreutils、PowerShell/cmd 参数转义与输出格式各不相同、输出归一化还得再写一层解析 ⇒ 多一层不可测语义。IR 预留 CLI 适配器口子；若以后确实要「发 OS 原始命令」，在 IR 之后加适配器即可，不回头改翻译器。
- 依赖：`unbash`（pin 版本，node bundle 内联，纯 TS 0 依赖）；不引入 `just-bash` 等完整解释器。

## 7. 输出、错误与自描述

- 成功：与 `container_fs` 同形 JSON（字符串结果如 `pwd` 直接文本）。
- 失败：`{error: <code>, message}` —— `PARSE_ERROR`(位置) ／ `UNSUPPORTED_SYNTAX`(节点类型+位置) ／ `UNSUPPORTED_COMMAND`(附支持命令表) ／ `INVALID_ARGS`(附用法) ／ `PATH_ESCAPE` ／ `PROTECTED_PATH` ／ `NOT_FOUND` 等。
- **单一真相源**：注册表（名、usage、flags、读写类、路径位、IR 构造器）→ 工具 description、`help` 输出、错误里的支持表、测试的用例集。测试钉住「description 列出每一条命令」与「每条命令都有用例」。

## 8. 资源上限（进程内执行必须有）

`script` ≤ 8 KiB；参数 ≤ 64；`tree -L` 1..10；`find --maxdepth` 默认有界（如 20）；输出字节截断并明示；`find/tree` 用有界遍历。超限报 `LIMIT_EXCEEDED`。

## 9. 测试与证伪矩阵

- 翻译表：每条命令的写法 → IR 形状（golden）；每条命令的拒绝变体（缺参、多余参、未知 flag）。
- 攻击样本（逐条必须拒，整条无副作用）：`ls $(touch pwned)`、`ls; rm -rf .`、`cat ../../etc/passwd`、`rm -rf /`、`ls | sh`、`a=1; echo $a`、反引号、`echo ${HOME}`、`reboot`、`rm -rf .serenity`、symlink 指向根外、`rm -rf .opencode/skills/<ccc>/references`（注册表祖先）。
- 路径沙箱：越界绝对路径、`..` 逃逸、symlink 目标检查、Windows 盘符/UNC/保留名、大小写（win）—— 用 `path.win32` 单测 + 平台模拟。
- 与 `container_fs` 的 parity：同一动作两边输出逐字比对。
- 变异检验：分别弄坏①命令白名单 ②路径 containment ③语法拒收，看测试是否精确红。
- 门禁：六项 + `typecheck-scripts`（若动 scripts）＋ CCC housekeeper 不涉及。

## 10. 与安全模式 / 现有工具的关系

- `safe_bash` 是 dsp 的 `defineTool`（与 `container_fs` 平级，`src/tools/safe-bash/`）。
- 安全模式的隐藏表目前是 `['bash','pwsh']`（`guards.ts:470`），`safe_bash` 不撞名；安全模式下令模型看见 `safe_bash` 而不是 `bash`。
- **v1 与 `container_fs` 并存**（不删旧工具）；是否隐藏 `container_fs` 留到 parity 验后另行拍板。
- 不碰 `read/write/edit/glob/grep` 等既有工具。

## 11. 被否方案

- 自写 bash 解析器：自造语义，风险不可证伪；用 unbash 并 fail-closed。
- 引入 `just-bash` 完整解释器：beta、70+ 命令、全套 bash 语义，与「有限集」相反。
- 拼 OS 命令串（`sh -c` / PowerShell 字符串）：注入面 + 三平台语义差异。
- 把容器 fs 动作继续塞进一个 `action` 枚举：模型负担大、无助记（本工具的由来）。

## 12. 已知弱点（如实登记）

- Node 路径校验对并发 host 改动非原子（TOCTOU）：CCC 单 agent 场景可接受，写前 realpath 校验 + `lstat` 减轻。
- `unbash` 兼容 GNU Bash 5.3，个别边缘写法（如 `;&`、`coproc`）可能解析通过但被我们的形状校验拒绝 —— 这是预期的 fail-closed。
- Windows 文件系统大小写不敏感与保留名由 Node 内核行为决定，测试只覆盖已声明形态。
- 「像 bash」的预期落差：「为什么 `ls -la` 不行 / 为什么 `*` 不展开」——错误消息必须直接说「not supported by safe_bash」。
