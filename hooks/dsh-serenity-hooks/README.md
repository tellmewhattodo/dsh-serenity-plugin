# 宁静号 ACC —— 把 AI 的工作变成一段可以延续的事业

> 你有没有过这种感觉：和 AI 一起做一个项目，聊到一半上下文满了，它把前面定下的事忘得一干二净；
> 换一个模型，之前说好的规矩全不算数；明明叮嘱过「别动我的配置」，它还是改了；出了问题，翻遍聊天记录
> 也说不清它到底做过什么。
>
> 宁静号 ACC（Serenity ACC）就是为这件事做的。它把一个普通目录变成 AI 的**认知容器**：
> 让 AI 的工作留在看得见、留得住、交接得下去的文件里，不再依赖某一次对话的记忆或某个模型的自觉。

## 1 你带着怎样的目的来

如果你想要的正是下面这些，这套东西就是为你准备的：

- **长期做一件事**（一个项目、一项研究、一条业务线），哪怕中途换模型、重启机器、压缩上下文，事情不断档；
- **让 AI 真的动手做事**（改文件、跑工具、记进度、提交代码），同时始终被清楚的边界拦着——哪些能改、哪些不能碰，越界会被拒绝；
- **换模型像换零件一样容易**：记忆与规矩不在模型里，换谁来都接着干；
- **每一步都有据可查**：它在哪一刻知道了什么、决定了什么、碰过哪些文件，都能在文件里找到，而不是只留一句结论；
- **把规矩写进机制里**：不靠在提示词里反复叮嘱「记得」「最好不要」，那东西一忙就忘、忘了还没有任何信号。

进来之后，你大致可以期待这样几件事：

| 你的期待 | 宁静号 ACC 给你的 |
|---|---|
| 它记得我们做过什么 | 长期工作的身体是 `SESSION.md` 与同目录的对话/日志档案；会话可以重建，档案不丢 |
| 它不会乱来 | 路径围墙、读写黑名单、治理文件保护、凭据守卫都由代码拦；被拒绝的动作留下明确错误码 |
| 我始终能看见、能接管 | 一切状态是目录里的文件；界面左侧以轨迹为主体；安全模式的开关在人这一侧 |
| 我不用被某个模型绑死 | 轨迹属于目录，不属于模型；换模型、换会话载体，轨迹原样继续 |
| 规矩能进化 | 规矩写成文件，改文件即生效；每次决定都带理由，下一次可以从理由重建 |

反过来，**它不是为你准备的场景**也值得先说清楚：

- 只想要一个即开即用的问答窗口——宿主本身就够用，这里多出来的是一整套长期维护的档案与边界；
- 想要一个 agent 框架、流程编排器或模型网关——本插件定义 agent loop、不选模型、不代理请求，那些是宿主的事；
- 完全不打算让 AI 接触文件目录和版本管理——宁静号以目录与文件为载体，这是它的根；
- 想要一个替你做所有决定的「全自动」代理——宁静号把重要开关留在人这一侧，它提供的是可检查、可中止的协作。

### 1.1 一个真实的例子：家庭助手

宁静号里有一条家庭助手轨迹（按服务对象分成两条独立轨迹）。它没有任何专属的「助手框架」：
它就是容器里一条普通轨迹——一份 `SESSION.md`、一个 `trajectory.json`、一组工具与写权限白名单，
外加分配给它的一条微信收发通道。它用到的机制，就是本文写到的全部。

它原先的位置上跑的是一整套独立的家庭 AI 平台（OpenClaw）：专用网关、十四项自带技能、三层记忆系统、两台独立虚拟机。
后来这个平台被整体退役，助手搬进宁静号，只保留微信通道；原来的记忆先整理成一份五百余行的存档，平台的进程、技能包与虚拟机随后被拆掉。
今天它在这三件事上比原来的平台走得远：

- **行动**：它不只是回答问题。它能查资料、调用家庭服务的小工具（邮件、下载、订阅查询等）；
  遇到不属于自己的事，把话原样交给负责那条线（即时递话），等回音，再把结论原样带回给你；
  它的写权限被机械限制在自己的目录与 `_tmp/`，越界由守卫拒绝。
- **记忆**：它的长期记忆就是一份可读、可备份的 `SESSION.md` 加同目录的决策与证据档案——
  谁说过什么、哪条规矩来自谁的哪句话、哪些事已经办完、哪些还挂着等谁回话，都能指回原文。
  上下文满了它会做结构性压缩，把细节迁进带日期的归档、正文只留结论与指针；换模型、重建会话，记忆不动。
  它的档案里已经攒下五百多条带编号的决策与判据、按天登账的里程碑，以及三十多代逐份冻结的日志。
- **规划**：它把「以后要做的事」写成文件——到点要提醒你的清单、定时醒来的时间表、待你拍板的问题
  （每条带着建议与不做的后果），以及它自己的行为章程；它还会从每次纠正里长出规则写进章程，
  下一次接手时照样生效。比如你随口交代一件以后每年要做的事，它会同时写进自己的提醒清单、把执行交给负责家庭后勤的那条线，
  收到回音再转告你，没有回音也不会反复催。

它为什么能超越那套专用平台：**能力不是长在一个专为助手定制的框架里，而是长在容器上。**
同一套容器机制同时服务所有轨迹——文件即记忆、工具即行动、跨轨迹递话即协作、守卫即边界、重建即续命——
所以一条普通轨迹分到一条微信通道，就能形成行动、记忆、规划都在线的长期助手，
不需要再养一个会自己长胖、自己出故障、记忆还得另找地方保全的平台。

### 1.2 另一个真实的例子：开发这套容器的轨迹

你正在读的这份文档，也是由容器里的一条认知轨迹写的。它没有特殊身份——它住在同一个容器里，
身体同样是一份 `SESSION.md`，章程是一份 `PROMPT.md`，写权限被机械限制在自己的目录与 `_tmp/`。
它的职责只有一件：**开发宁静号 ACC 本身**。

它的一个普通工作日大致是这样：

- **先读自己的身体**：`SESSION.md`（目标、边界、决策索引、当前状态、待你拍板的问题）＋ 日志顶部
  上一任载体留下的交接便签——上次做到哪、哪一步没做完。会话只是可重建的载体；上下文被清空后，
  它靠这两份文件零猜测接上（这条轨迹已经跨过几十次重建）。
- **把决定写成可重建的形状**：每做一个取舍，记下「决定了什么、理由、被否的路线」。例如
  「`serenity_bash` 是宁静号唯一的 ACC 操作工具，其他能力都是它的原生命令，而不是另外注册、被隐藏的工具」——
  理由与代价都写在决策记录里，后来的任一任载体都能据此重建结论。
- **改代码并过门禁**：类型检查、宿主类型对账、全量测试、覆盖率、打包、打包清单核对。
- **开发版**：改完 bump `x.y.z-dev.N` → 在本机 profile 上部署 → 重启 `dsh web` →
  用真读数验收（`dashboard health` 的 `accVersion`、装机产物内容核对、真发一条命令看回执）——
  「测试全绿」不等于「正在跑的进程是新的」。
- **正式版**：主题闭环之后才走全链——定稿版本号、写变更记录、全门禁、docker 干净环境安装验证、
  提交、annotated tag、双远端推送、`npm publish`、`npm install` 验公开安装路径、重启、真机验收。
- **留痕**：里程碑级写进 `SESSION.md`（一行结论 ＋ 证据指针），执行细节写进 commit message，
  尝试与失败留在过程日志里——下一次接手的人能顺着指针把每个结论重新取一遍证。

它证明这套东西不是只给「家庭助手」用的：**长期工程本身就是这个容器用法里最严格的样本**——
要跨模型、跨重建、跨版本的，不只是任务清单，还有判断力本身。

## 2 快速开始（2 分钟）

需要 Node ≥ 20（或 bun），以及一条受支持的 DSH 发布线。

```bash
# 1 装插件（自动加入 DSH 的 web profile）
dsh plugin --profile web add @shgroup/dsh-serenity-hooks

# 2 重启 dsh web（插件与网页端界面一起生效）
dsh web

# 3 验证：进到一个带 .serenity 标记的目录里开一个会话
#   · 会话开头自带容器身份与技能目录
#   · 标题旁出现状态胶囊（绿点 + SAFE 滑块）
#   · 让它跑 dashboard health：三项自检全通过
```

卸载：`dsh plugin --profile web remove @shgroup/dsh-serenity-hooks`

从源码安装（改代码时用）：

```bash
git clone https://github.com/tellmewhattodo/dsh-serenity-plugin.git
cd dsh-serenity-plugin
dsh plugin --profile web add link:$(pwd)/hooks/dsh-serenity-hooks
```

不要用 `dsh plugin add github:…`：那个地址指向**仓库根**而不是插件包，装了不生效。

安装后第一次可以直接这样开始：

1. 在容器目录里开一个会话，让它读 `SESSION.md`（没有就建一条新的轨迹）；
2. 让它跑 `dashboard health`，确认三项自检通过；
3. 直接对它说出你要长期做的事——它会先把目标、边界、待决问题写进轨迹，再开始动手。
4. 你可以在左侧栏右键这条轨迹，给它起名字、置顶、或查看详情。

## 3 核心概念

### 3.1 认知容器（CCC）

**一个目录 ＋ 一个 `.serenity` 标记文件。** 没有标记，插件完全不介入；有标记，这个目录就是 AI 的工作境域。

容器里通常长这样：

```
my-container/
├── .serenity            ← 标记：这个目录是一个容器（没有它，插件完全不介入）
├── .opencode/skills/    ← 领域技能：一个领域一份知识，可自带小工具（MSM）
├── AGENT_SESSIONS/      ← 库房：每条认知轨迹一个目录，SESSION.md 是它的身体；_archived/ 是归档区
├── _tmp/                ← 粘进对话的图片、文件与临时产物落在这里
└── localstore.json      ← 凭据与本地偏好（默认拒绝入库；私有仓可设置 gitTrack）
```

为什么做成「目录」：因为目录是你能看见、能备份、能用 git 管理、能带走的记忆。AI 记住的东西落在文件里，
而不是藏在某个模型服务内部——这是整套系统能被检查、被迁移、被交接的前提。

### 3.2 认知轨迹（cognitive trajectory）

一段**长期工程**，不是一次性对话。它以 `AGENT_SESSIONS/<日期>--<编码>--<名字>/` 为家，`SESSION.md` 是它的身体：
里面写目标、身份与边界、决策与理由、里程碑、当前状态、待你拍板的问题。它没有生命周期——不完成、不关闭、
永存；唯一的状态变化是**归档**（单向移入 `_archived/`，目录与 `SESSION.md` 原样保留）。

轨迹还有几个稳定的小配件：`name.md` 首行是它的显示名；`AGENT_SESSIONS/.trajectory-pins.json` 记轨迹级置顶；
`trajectory.json` 可以按需收窄它的权限；`wake-registry.json` 记它给自己或你排的定时唤醒。

### 3.3 会话（session）

轨迹的**可重建载体**。模型会换、上下文会满、进程会重启——换掉载体，轨迹不动。
同一时刻一条轨迹只挂一个当前载体；重建时会话在原地清空重来（或按需新建一个），而轨迹的文件一字不丢。

### 3.4 为什么这样分

- **身份属于轨迹，不属于任何一次会话。** 这样换模型、重开窗口、重建上下文都不会换掉「我们是谁、做到哪了」。
- **记忆在文件里，不在模型里。** 所以你能读、能改、能审、能带走；也不存在「换个模型就失忆」。
- **载体可弃、档案不可弃。** 上下文有界是事实，承认它，把「重建」做成正规动作，而不是等它随机丢失。
- 名字「宁静号」取自忒修斯之船：船板一块块换掉，船还是那条船；航程也不是从最后一次换板开始的。

## 4 工具与命令参考

### 4.1 一个工具

注册面只有 **1 个工具**：常驻的 `serenity_bash`（2026-12-21 起 `im-bridge` 也并入为原生命令；邮箱桥是 `email-bridge` 原生命令）。

ACC 的能力**全部是 `serenity_bash` 的原生命令**——文件操作、仪表、git、MSM、凭据、技能、轨迹、容器管理、浏览器
以及收编的宿主工具（`read`/`grep`/`read_image`/`web_fetch`/`glob`/`web_search`）与 `im-bridge`、`email-bridge`
都经同一个命令入口调用（§4.3）。没有「被隐藏的旧工具」这回事：不存在另外注册、模型侧藏起来、
再由 `serenity_bash` 代理调用的一层；每条命令的完整说明就是 `help <command>` 打出来的那份。

### 4.2 `serenity_bash` 是什么

**借用 bash 语法的有限集入口，不是真正的 bash。**

- 一次调用传 `commands: string[]`：每条一项 = 一条简单命令，按顺序串行执行，所有输出都保留（多条时每条带 `$ <命令>` 段头）；**不调用 shell、不拼命令串**；不支持管道 / 重定向 / 变量 / 通配 / 控制流 / 赋值，也不支持 `;` / `&&` / `||` 这类 shell 命令连接符（多命令就用数组）
- 工作目录**固定为 CCC 根**（没有 `workdir` 参数）
- 路径守卫：越界（容器外）／黑名单／治理文件（`.serenity` 等写保护）／凭据硬名单（`localstore.json` 一律拒绝）／轨迹写白名单／符号链接逃逸——全在**单一咽喉**里逐条判
- 退出码：`0` 成功／`1` 命令失败或判定为否（grep 无命中、test 假）／`2` 语法·用法·上限／`126` 路径被拒或命令被拒／`127` 未知命令
- 单个流超过 32,000 字符时保留尾部并附 `[output truncated; full output: <路径>]`——完整输出落在容器内
  `_tmp/serenity-bash-out/`，用提示里的路径即可读回被截掉的前半段
- 无论安全模式**开**还是**关**，`serenity_bash` 都始终可见可用；安全模式只决定原生 `bash` 是否被隐藏

**一次调用可以传多条命令**（`commands` 数组；每条仍是一条简单命令，用数组表达先后，而不是 shell 连接符）：

```
{"commands": ["ls docs", "info docs/a.md"]}
```

- 每条命令独立预检（解析 / 命令白名单 / 路径守卫 / mkdir 闸门等）：某一条不过 ⇒ 只有那一条失败（自带错误段与退出码），其余条照常执行
- 按数组顺序**串行**执行；前一条失败不挡后一条（预检失败同样不挡住后面的条）
- 每条独立收集 stdout / stderr / 退出码，**全部输出都保留**：单条时格式与旧版逐字一致；多条时每条带 `$ <命令>` 段头——

```
$ ls docs
a.md
sub
$ info docs/a.md
type: file
…
```

- 整次调用的退出码 = 最后一条命令的退出码；`commands` 全部条目合计字节上限 8 KiB
- 数组里任一条是 `praxis` 这类不截断命令 ⇒ 整条回执都不被宿主按 token 折叠；多条命令都出图时按顺序附 `images[]`（一次最多 8 张）

两层 help：`help` 列全表，`help <command>` 给单条命令的用法、读写属性与完整说明。

系统提示词里同时注入由 registry 派生的 `=== Serenity Core Tools ===` 块（每条命令一行 usage ＋ summary），
不依赖模型是否记得去调 `help`。

### 4.3 命令表

**文件命令**（直接在容器目录里读写，不调用 shell）：

```
pwd  realpath  test -e|-f|-d <path>  ls [-l] [-a|-A] [-1] [-h] [path]...  tree [-L n]  relpath
mkdir [-p]  rm [-r] [--dry-run]  mv  cp [-r]  touch  reveal  info  find [path] -name|-iname <pattern> [-type f|d] [-maxdepth <n>]
```

**ACC 命令**（`serenity_bash` 的原生命令）：

| 命令 | 做什么 |
|---|---|
| `dashboard [health\|time\|diag]` | 常开仪表：三项自检／时钟／运行态诊断（live 会话、唤醒时钟、CRO、唤醒注册表） |
| `praxis [eap\|neat\|cce\|ontology]` | 按需注入四套方法：EAP／Neat／CCE／本体工程 |
| `ontology <init\|check\|explain\|verify\|review\|compliance\|viz> <file>` | 本体工程引擎（Turtle 判据集）；`init` 落模板 |
| `container_git <status\|log\|diff\|commit\|preview\|merge\|push\|pull>` | 容器的 git 操作：`status [--short]`、`commit -m msg [paths...] [--no-push]`（无 paths = 整仓 `add -A`）；**`commit --files a.md,b.ts`** 显式清单（忽略文件分流、空提交拒绝、pom 版本行闸、pre-commit hook warn-only）、**`preview --files`** 只读预览、**`merge [--source S] [--pick file:ours\|theirs] [--dry-run] [--no-managed-fix]`** 合并 `origin/<source>` 到当前分支（受管注册表冲突自动 JSON 并集）；未知 flag / `--worktree` 拒绝；**绝不自动强推** |
| `msm [--help <name>] [name] [args...]` | 跑一个已注册的小工具（无参 = 目录，`--help` = 用法） |
| `localstore <list\|get\|set\|unset\|show\|doc>` | 凭据与本地偏好（`localstore.json`） |
| `skill <guide\|create\|check\|review\|index\|status>` | 增强型技能的创建器 |
| `trajectory <list\|show\|create\|use\|rebuild\|archive\|uid\|send-now\|send-later\|cro-guide\|resident>` | 认知轨迹：建／看／切换／原地重建（`rebuild` 默认自动续工；空闲 quiet 重建由 ACC 调度器自行判定，重建后读进度待命，模型不传 flag）／归档／**未来某刻唤醒**（`send-later`）／**即时递话**（`send-now`） |
| `admin <config\|msm> <action>` | 机务舱：`config`（说明目录／轨迹约束／当前配置）＋ `msm`（注册表管理） |
| `diagram '<source>' [--width N] [--name X]` | 标签源码 → 图，进程内光栅化并贴进对话（不起浏览器、不落文件） |
| `browser <action> [--slot b1] [--flag value]` | 浏览器槽位管理器（最多 20 个独立 Chrome）＋ 页面操作＋扩展：`acquire`/`release`/`list` 等槽位动作与 `open`/`goto`/`ax`/`shot`/`click` 等页面动作；`help browser` 列全 30 个动作。槽位有归属、有状态；忘了归还时看守会提醒占用它的会话 |
| `read <path> [--offset N] [--limit N]` | 读文本文件（带行号；默认 2000 行；二进制拒绝）——原宿主 `read` 工具 |
| `grep [OPTIONS] <pattern> [path...]` | 按正则搜文件内容（GNU grep 用法：`-i -v -c -l -L -o -w -x -F -E -e PAT -m N -A/-B/-C N -h -q -r -n --include G --exclude G --exclude-dir D --max N --all`；`路径:行号: 行`；无命中退出码 1；目录目标候选超 20000 文件 / 64 MB 时不扫、退出码 2 并给顶层入口的候选分布（先缩窄路径））——原宿主 `grep` 工具 |
| `read_image <path>` | 读图片（PNG/JPEG/WebP/GIF）并附进对话——原宿主 `read_image` 工具 |
| `web_fetch <url> [--max-time N]` | 抓取 http(s) URL 文本（最多 100k 字符）——原宿主 `web_fetch` 工具 |
| `glob <pattern> [path]` | 按 glob 模式（`**`/`*`/`?`）找文件：mtime 倒序、最多 100 条、跳过 VCS 元数据目录、包含隐藏/被忽略文件——原宿主 `glob` 工具 |
| `web_search <query>` | 经宿主 web provider 搜索网页：可选摘要答案 ＋ 来源 URL 列表（带 snippet/日期）——原宿主 `web_search` 工具 |
| `im-bridge <channel> <action> [--user U] [--text T] [--text-file F] [--file F] [--caption C] [--account A] [--plain] [--limit N]` | 给联系人发消息（微信／QQ／飞书）：`send`/`send-file`/`users`/`status`/`contacts`/`recent`（QQ 群最近消息，看群上下文；数据源=官方网关事件流，官方无历史接口；`--limit` 默认 20、1~100）；长文本或多行 Markdown 用 `--text-file <容器内路径>`（与 `--text` 二选一），QQ 用 `--plain` 强制纯文本；飞书填 App ID + App Secret 即用（不支持 `send-file`）；只有写了 `im-account` 绑定文件（或旧 `im.routes` 点名）的轨迹可运行（原独立工具 `im-bridge`） |
| `email-bridge <send\|list\|read\|search\|folders\|status\|contacts> [--account A] [flags...]` | 经 ACC 全局邮箱账号收发标准邮件（IMAP/SMTP）：`send`/`list`/`read`/`search`/`folders`/`status`/`contacts`；只有写了 `email-account` 绑定文件（或旧 `email.routes` 点名）的轨迹可运行；说明见 `admin config docs email-bridge` |
| `sidecar status \| sidecar send <text> \| sidecar guide` | 机械边舱（opt-in：轨迹目录有 `sidecar.ts` 才启用，机器绑定须通过；无端口、无 token、无 LLM）：常驻子进程经 stdin/stdout NDJSON 与轨迹双向通信；`status` 报 file/host/running/pid/restarts/lastError；`send` 写一条 message 帧（无连接 ⇒ `SIDECAR_NOT_CONNECTED`）；`guide` 是编写指南（也见 `admin config docs sidecar`）；Sidecar 注入缺省 wake-now（在跑 steer 插入当前轮，空闲立即起轮）；订阅流式文本增量用 channel.onDelta（delta 帧 + 同 id 终帧 message；未订阅零新增帧）；设计见插件仓 `docs/sidecar-design.md` |
| `relay status \| relay peers \| relay inbox [--peer <id>] \| relay send --to <peer> (--file <path> \| --text "<utf8>") [--meta <json>] [--content-type <t>] [--item-id <id>] \| relay peer add\|revoke\|rotate\|list [--name <d>] [--owner <o>] \| relay bind <peer_id> --trajectory <dir> \| relay unbind <peer_id> [--trajectory <dir>] \| relay guide` | ACC 数据收发通道（默认关、仅回环 3083）：外部 peer 经 `/relay/v1/*` HTTP item 面 + 同端口 WebSocket `/relay/v1/stream` 与绑定轨迹交换**任意二进制**；以轨迹为中心（绑定 = 轨迹 `trajectory.json` 的 `relay.peers`）；认证用 **key**（只存 localstore `RELAY_KEY_<PEER_ID>`，`Authorization: Bearer <key>`，回执不回显）；轨迹自己的 `sidecar.ts` 就是处理器（`channel.onRelay` / `channel.relaySend` / `channel.onStream`），ACC 不代为处理——无 sidecar/未订阅时数据静留 inbox；设计见插件仓 `docs/relay-design.md` |
| `sleep <seconds>` | 等待 N 秒（0–600，整数或小数；不阻塞事件循环；非法值或超 600 ⇒ `INVALID_ARGS` 退出码 2；`sleep 0` 立即成功；成功打印 `slept <seconds>s`；轮被取消（exec.signal 中止）时立即以 `sleep: aborted` 结束） |

**只读清单**：`sort`/`awk` 一类不存在；`grep` / `glob` 已收为原生命令，按名字找文件也可用 `find`。

### 4.4 收编的宿主工具与旧工具

注册面只有 1 个工具：常驻的 `serenity_bash`（`im-bridge` 于 2026-12-21 并入为原生命令）。

以下宿主工具在 CCC 会话内被隐藏（能力改走 `serenity_bash` 的同名命令，见 §4.3）：
`read`、`grep`、`read_image`、`web_fetch`、`glob`、`web_search`。

仍由宿主提供、不在 `serenity_bash` 内的：`write`/`edit`/`apply_patch`（多行或结构化载荷）、
`skill` 加载、`subagent` 系列、`timeline_*`、goal 系列等。

（`browser_slot` 已并入 `serenity_bash`，命令名 `browser`；旧工具名不再注册。）

### 4.5 轨迹级约束动作

`trajectory.json` 里可以给一条轨迹收窄权限：`tools`（工具白名单）与**命令级** `commands`
（`serenity_bash` 的命令白名单，三态同 `tools`：缺省不收窄／`[]` 除 `help` 外全拒／非空只列出；
条目还可细到原生命令的子动作，如 `"browser shot"`，写整条 `"browser"` = 放行它的全部动作）；
越权调用 ⇒ `COMMAND_DENIED`（退出码 126），`help` 恒可用。
`admin config validate` 会查未知命令名，`admin config list` 摘要含 `commands` 列。

### 4.5.1 按轨迹分配工具（toolAllocation，CCC 级）

有些工具只该让指定的轨迹拿到（例：桌面操作工具只给桌面操作轨迹）。
这件事**不在 `trajectory.json` 里**——那只能收窄轨迹自己的工具面；分配是容器级决定，写在
`.opencode/serenity.json` 的 `toolAllocation`：

```json
{
  "toolAllocation": {
    "desktop-operator": ["computer_screenshot", "computer_windows", "computer_click"]
  }
}
```

含义是**分配 = 独占**：表内工具只有列它的轨迹可见+可调；其它轨迹（以及未绑定轨迹的会话）
一律隐藏+拒；没出现在表里的工具不受影响（照旧）。多条轨迹列同一个工具 ⇒ 共享。
键可写轨迹编码或目录名；适用于**任意工具名**（含宿主／第三方插件注册的，如 `computer_*`）。
改配置即时生效（每步现读），不需要重启。`admin config validate` 会校验形状与键能否匹配到
活跃轨迹（fail-closed：键写错 ⇒ 该工具对所有人隐藏），`admin config view` 显示当前分配表。

### 4.5.2 宿主级分配（hostToolAllocation，插件配置）

CCC 级 `toolAllocation` 只管**本 CCC**：别的 CCC 的配置里没有那张表，第三方插件注册的工具
（如 `computer_*`）在那儿照常可见。要把「某个工具只给指定轨迹」提到**整台 dsh 宿主**一处管理，
写在插件配置（profile 的 `cordis.patch.yml` → `serenity-hooks` 条目 `config`）的 `hostToolAllocation`：

```yaml
hostToolAllocation:
  "home-serenity/desktop-operator": ["computer_screenshot", "computer_windows", "computer_click"]
```

语义与 CCC 级同一套（分配 = 独占：表内工具只有命中目标的会话可见+可调，其余一律隐藏+拒，
表外工具不受影响）。键写 `"<CCC 名>/<轨迹编码或目录名>"`（推荐）或裸 `"<轨迹标识>"`（任意 CCC）；
CCC 名取该 CCC `.serenity` 首行。非 CCC 会话、未绑定轨迹的会话、别的 CCC ⇒ 同样被隐藏+拒（fail-closed）。
它是**机器级**（一个 dsh 进程一份，不是每个 CCC 一份），改后随进程重启生效；
与 CCC 级表同时存在时取交集（两边都允许才可见）。

### 4.6 运行态诊断

`dashboard diag`（常开可见，无需任何声明）：live 会话／唤醒时钟／CRO 已启用轨迹／唤醒注册表（未来与已过期分列）。

### 4.7 轨迹生命周期设置（按 CCC 的重建阈值与 quiet rebuild）

设置面板的「轨迹生命周期」区块按 **CCC** 分别设定（键 = CCC 名，即 `.serenity` 首行），
存在插件配置（profile 的 `cordis.patch.yml` → `serenity-hooks` 条目的 `config`）的 `cccLifecycle`：

```yaml
cccLifecycle:
  home-serenity:
    rebuildThresholdK: 400      # 该 CCC 的提示性重建阈值（K token）；缺省回落全局 rebuildThresholdK
    quietRebuild:
      enabled: true             # quiet rebuild 开关（默认关，实验性）
      thresholdK: 200           # 上下文投影达到该值（K token）才触发
```

- **CCC 覆盖 > 全局兜底**：某 CCC 设了 `rebuildThresholdK` 就只用它；没设则用面板上的全局重建阈值。
- **quiet rebuild（实验性）**：某 CCC 的绑定轨迹**空闲 10 分钟**（实测请求缓存命中 20–30 分钟仍约 86%，30–60 分钟掉到约 26%；旧值 27 分钟距失效墙只剩 3 分钟余量）
  且上下文投影 ≥ 该 CCC 的 quiet 阈值（默认 200k）时，调度器注入一次提示，让模型补记账后调用
  `trajectory rebuild`；调度器在注入成功时给该会话武装 quiet 意图，只有这一次 rebuild 读成 quiet 并消费掉武装（模型传什么 flag 都不改变它；主动 rebuild 永远走续工）。**未加载（冷）会话也纳入**：从会话日志尾部读空闲时长与最近一次 usage
  的 prompt 压力作估算，命中后经宿主载入该会话再复核精确上下文；每 60 秒 tick 最多注入 1 条
  （按最近活跃优先，缓存最热的先清）。重建后**仍会 steer 一句**，但内容是「读轨迹进度并保持不动作」，
  不会自动继续工作；同一空闲期只注入一次、不重试、开关默认关。

### 4.8 宿主 goal 的自动续跑与换代重提

宿主 DSH 的 goal（`ctx.goals`，`create_goal` / `update_goal` 工具）按会话存储。宁静号在两条路径上保住它（设计见 [`docs/host-goal-continuity.md`](https://github.com/tellmewhattodo/dsh-serenity-plugin/blob/master/./docs/host-goal-continuity.md)）：

- **中断兜底遇 goal 自动续**：续跑一条被打断的会话成功后，若该会话有 `active` 且 `disarmed` 的 goal（进程重启后宿主会 disarm）且轮次未用尽，经 `ctx.goals.resume` 重新武装，宿主的 goal 续跑驱动会接着排轮次。`paused` / `blocked` / `complete` 不碰（不推翻人的暂停与策略阻塞）；日志写一行结果。
- **重建（1000m → reconstruct）新会话重提 goal**：累计输入 token ≥ 10 亿时 `trajectory rebuild` 改道新建会话（旧会话归档）；旧会话 `active` goal 的 objective 原文与 `max_goal_rounds` 写进新会话的继续锚点，由新会话首轮自行调 `create_goal` 重建（首轮的载体开场白满足宿主的直人授权门）；非 active 不写。
- 宿主没有 goal 服务时两条都静默降级（不阻断续跑与重建）。

## 5 你会在界面上看到什么

### 5.1 状态胶囊与安全模式

会话标题旁有一个状态胶囊：绿点表示容器状态，SAFE 滑块控制安全模式。**开关只在人这一侧。**
安全模式打开时，原生 `bash`/`pwsh` 从 AI 的工具清单里移除，AI 只能走受守卫的 `serenity_bash`；
关闭时原生 `bash` 回来，`serenity_bash` 依然在。

### 5.2 左侧栏：以轨迹为主体

在容器工作区里，左侧会话栏的每一行都是一条会话；**有轨迹的会话行**多带一段轨迹字段，没有轨迹的会话照常列出：

| 你会看到 | 说明 |
|---|---|
| 一行 = 一条会话 | 有轨迹的会话行占两行：第一行是轨迹名（轨迹目录 `name.md` 首行优先，缺则回落目录名）；第二行是代号、下一次唤醒或宿主标题（没有信息时不占位，行高回落单行）。普通会话行照旧单行 |
| 所有会话都列 | 非轨迹会话按普通会话渲染，不再隐藏；暂无载体的轨迹不占位；空白新会话行保留 |
| 右键分两种 | 轨迹行：轨迹生命周期动作 —— 查看轨迹详情／置顶轨迹／重命名轨迹／复制轨迹标识（编码，如 `S142`）／归档轨迹（同时归档其载体会话），宿主的会话动作不出现在轨迹行上；普通会话行：宿主会话动作（置顶会话、重命名、标为未读、分叉会话、复制 Session ID、在应用中打开、归档会话）＋**创建并绑定轨迹**（新建 `AGENT_SESSIONS/<日期>--<代号>--<描述>/` 并写载体绑定，同一行立刻变轨迹行；已被归档轨迹占用的会话会被拒 409） |
| 置顶是轨迹级的 | 记在 `AGENT_SESSIONS/.trajectory-pins.json`，不挂宿主 session pin——换载体（重建新建会话）后置顶还在 |
| 重命名只改显示名 | 写轨迹目录 `name.md` 首行，不改目录名（目录名是键与日期序） |
| 归档是唯一的不可逆变化 | 单向移入 `AGENT_SESSIONS/_archived/`（目录与 `SESSION.md` 原样保留）并清掉它的置顶；界面无还原入口（恢复 = 手工移回） |

清单数据由 `serenityTrajectory/catalog` 流推给界面（typert remote stream：每个工作区一条 baseline，
随后 ready，之后只在变化时发 update）。首屏在流就绪前给骨架行，不出「先会话后轨迹」的换脸；
改名／置顶／归档／创建绑定之后界面即时变，不再等 30 秒轮询。

写动作的服务端在 `POST /serenity/trajectory-action`（只收 WebUI 客户端：`x-serenity-ui: 1`；
`root` 必须解析回同一 CCC 根、`dirName` 必须是 `AGENT_SESSIONS/` 下的活跃轨迹目录名；动作集合封闭为
`pin` / `unpin` / `rename` / `archive` / `createAndBind`）。只读清单口 `GET /serenity/trajectory-catalog?workspace=<路径>`
仍保留（排障用；界面走上面那条流）。

## 6 机制与承诺（AI 绕不过去）

这些不是靠提示词劝阻，是靠机制；每一条你都能在自己那一侧观察到。

| 约束 | 你会看到什么 |
|---|---|
| 容器围墙 | 墙内可用，墙外一律拒绝——路径连解析都不做 |
| 安全模式 | 原生 `bash` 从工具清单里消失（每一步都同步一次）；`serenity_bash` 始终可用；即使强行调用也被兜底拒绝 |
| 治理文件与黑名单 | `.serenity` 等治理文件禁止 AI 写入；其余路径黑名单可配置 |
| 凭据守卫 | `localstore.json` 对所有工具拒绝（含 read / grep / glob）⇒ 密钥值在结构上出不去 |
| 对外输出守卫 | 对外向的会话若答出敏感词 ⇒ 打回重答，并告知命中的词与修改方向 |
| 进度提醒 | 做久了提醒 AI「把进度写回工作日志」，并要求它回一个确认码——提醒是机制，不依赖自觉 |
| 日志体积治理 | `SESSION.md` 超过阈值 ⇒ 提醒重写（保留骨架／细节外移／可并则并）。阈值 `sessionKeeper.sessionMdMaxKB`，0 = 关 |
| 日志自动轮转 | 重建上下文时，把细粒度日志 `LOG/LOG.md` 整份冻结成 `LOG-<时间戳>.md` 并开新代。重名自动避让、永不覆盖、冻结后回读校验字节数 |
| 轨迹级置顶与命名 | 置顶与显示名是轨迹侧的文件（`.trajectory-pins.json`／`name.md`），换会话载体不丢；改名、归档与创建绑定走 `POST /serenity/trajectory-action`，界面没有绕过入口 |

为什么最后一条值得单列：提醒靠自觉，而自觉的失效形态是 AI 忘了、没有任何信号、日志无限长。
把轮转放在重建路径上之后，忘不忘都一样。

## 7 设计原则与取舍（为什么做成这样）

**为什么用目录与文件当记忆，而不是把一切塞进系统提示词？**
文件能被你看、改、备份、用 git 管理、跨模型搬运；提示词里的记忆会随上下文压缩蒸发，也说不清哪一条还在。
宁静号让「记住」变成「写下来」。

**为什么采用 bash 语法，而不是一套全新的工具调用格式？**
模型在海量语料里已经学会了 bash 的用法。借用这套现成语法规避了「教模型怎么调一个新接口」的成本：
一个 `serenity_bash` 命令入口代替十几个各自带参数说明的工具 schema，注意力留给事情本身。同时我们**只借语法**：
语义是我们自己的有限集，命令经解析后落到确定的实现，不启动 shell，所以每条动作都能被分析、被拦、被复现。

**为什么只有一个 `serenity_bash`，且安全模式开关都在？**
如果每个能力一个工具，模型要在十几个名字与参数之间做选择；收敛到一个入口后，文件、轨迹、git、凭据、
仪表都使用同一套命令语汇和同一套退出码。它恒可见意味着安全路径不是一个临时替补，而是一张稳定的工作台：
模型无论在哪种模式下都走同一条路。而这些能力是它的原生命令——不是「注册了再藏起来」由它代理的别的工具：
没有代理层，一次调用只经过一条路。

**为什么所有路径检查集中在「单一咽喉」？**
散落在每个工具里的检查总有一条会漏。所有命令先经过同一个解析器与同一个路径判定口，
黑名单、治理文件、凭据硬名单、写白名单与符号链接逃逸就不能被绕过。

**为什么强调「机制」而不靠提示词？**
提示词是请求，不是约束；模型忘了不会有信号。宁静号把关键约束写在拦截代码里：被拒绝时给明确错误码，
而不是靠它「自觉」。能观察到的规则才可信。

**为什么需要「认知轨迹」这一层，而不是给会话起个好名字？**
会话是可替换的载体，会随模型、上下文、进程生命周期出现和消失；而一段长期工程需要一个不随载体更换的身份。
把目标、决策、进度、待决问题写在 `SESSION.md` 里，换模型、重建上下文后，下一位接手者可以零猜测接上。

**为什么要主动管理上下文与输出？**
上下文有界是事实。与其等它随机丢失，不如把「重建」做成正规动作，把旧日志整份冻结，把超长输出落盘并留下路径——
资料不会因为一次截断而不可找回。

**为什么凭据只放 `localstore.json`，而且默认拒绝入库？**
单一之家意味着只有一个地方需要保护、一个地方需要迁移、一个地方会过期。所有工具一律拒绝直接读取它，
取值必须经过专门通道，所以秘密不需要散落在各个配置与脚本里。

**为什么归档是单向的？**
归档要保住的是历史的真实性：目录与 `SESSION.md` 原样移走，不删不改。单向让「已经归档」成为一个可信信号，
想恢复就手工移回——代价很小，但错误归档不会悄悄抹掉一段历史。

**为什么插件从不修改宿主？**
宿主提供 agent loop、模型选择与界面；宁静号在它之上加文本、拦截缝与工具。不改宿主意味着能跟着宿主节奏升级，
你的工作方式也不会被锁死在某一个版本里。

## 8 对外入口（可选）

| 入口 | 默认 | 用途 |
|---|---|---|
| DSH 主界面 | 3080 | 本机自用。插件不碰这个端口，也不起这个监听器 |
| 网页登录入口 | 3081（默认关） | 手机／外网访问完整界面：密码或 6 位动态验证码二选一，按账号失败锁定，登录后反代到 3080 |
| 微信主动发送口 | 3082（只绑 `127.0.0.1`） | 容器外的脚本用它发微信；容器内的 AI 不用它，直接用 `im-bridge` |
| 数据收发通道 relay | 3083（只绑 `127.0.0.1`，默认关） | 外部设备/脚本经 `/relay/v1/*`（HTTP item）与 `/relay/v1/stream`（WebSocket 流式）与绑定轨迹交换任意二进制；公网/TLS 不属 ACC |
| 微信桥 | 无端口（出站长轮询） | 家人在微信里直接跟 AI 说话：扫码绑定，收文字／语音／图片／文件 |
| QQ 桥 | 无端口（出站 WebSocket 长连接） | 家人在 QQ 里直接跟 AI 说话：设置面板「IM 桥 → 添加账号 → QQ」填 QQ 开放平台机器人的 AppID + AppSecret；收单聊与群内 @机器人消息；出站是主动消息（需用户在客户端允许主动发送／群主允许机器人主动发言） |
| 飞书桥 | 无端口（官方 SDK 长连接） | 家人在飞书里直接跟 AI 说话：设置面板「IM 桥 → 添加账号 → 飞书」填飞书开放平台应用的 App ID + App Secret（添加时自动检查必要权限并当场提示，账号行有「检查权限」）；收单聊与群聊消息（群用户标识 `group:<chat_id>`）；出站主动消息 |
| 邮箱桥 | 无端口（IMAP 轮询） | 标准邮箱收发：账号/凭据在 ACC 全局 plugin Config 的 `email` 段（设置面板「全局设置 → 邮箱桥（ACC 全局）」直接配置全局账号）；收件路由 = 轨迹目录 `email-account` 绑定文件（一行账号 id，旧 `email.routes` 向前兼容）；CCC 面板「邮箱桥（本 CCC）」编辑开关、hook 并测试连接；说明见 `admin config docs email-bridge` |

- **会话挂在轨迹上**：同一条轨迹固定同一个会话，重启后历史还在。
- **路由 = 渠道对端 id → 轨迹编码**（微信形如 `xxx@im.wechat`，QQ 为 `c2c:<openid>` 或 `group:<group_openid>`，飞书为 `ou_<open_id>` 或 `group:<chat_id>`；精确匹配优先，`*` 兜底）。QQ 的用法详见工具手册 `admin config docs im-bridge`。
- **QQ 出站 Markdown**：QQ 单聊/群聊支持原生 Markdown（`msg_type=2`，官方 2026-04 起对所有机器人开放）——`text` 按 Markdown 直接渲染；发送前自动补齐 QQ 的「列表前空行 / 嵌套 4 空格缩进」；平台以无效 Markdown 拒绝时报 `INVALID_MARKDOWN` 要求改写（或加 `--plain` 发纯文本），权限/能力类拒绝仍回落纯文本。**渠道形态分流**：微信不渲染 Markdown 也不渲染换行——出站把 Markdown 转纯文本、换行压成空格，回复写单行纯文本；飞书 `text` 消息支持换行、不渲染 Markdown——出站转纯文本并保留换行；每轮入站标记按该轨迹绑定的渠道附 `Reply form (WeChat|QQ|Feishu)` 形态要求。细节见 `admin config docs im-bridge`。
- **给某个 CCC 新建一条专门接 IM 的轨迹**：完整配方在容器内手册 `admin config docs im-bridge` 第 4 节（`trajectory create` → 写 `PROMPT.md` 回复纪律 → 轨迹目录写 `im-account` 绑定文件 → `im-bridge status` 验证）。
- **给某个 CCC 新建一条专门接邮件的轨迹**：完整配方在容器内手册 `admin config docs email-bridge` 第 5 节（`trajectory create` → 写 `PROMPT.md` 回复纪律 → 轨迹目录写 `email-account` 绑定文件 → `email-bridge status` 验证）。
- 默认只监听 `127.0.0.1`；要暴露到公网由你决定方式（隧道／反代／端口映射都行），插件不绑定任何一种。
- **程序化或远程接入走宿主自带的官方 ACP server**（`dsh --profile acp`，纯 stdio）：本插件不提供 ACP 面，认证放在接入层。

## 9 常见问题

**装完没反应？**
先确认你进的是带 `.serenity` 的目录——不是容器，插件完全不介入。进去后让它跑 `dashboard health` 看三项自检。

**`bash` 怎么不见了？**
安全模式开着。这是设计，不是故障：关掉胶囊里的 SAFE 滑块，原生 `bash` 回来；`serenity_bash` 无论开关都在。

**AI 的工具清单里为什么只有 `serenity_bash`？**
注册面就 1 个工具：`serenity_bash` 常驻（`im-bridge` 已并入原生命令）。
ACC 的每项能力（以及收编的 `read`/`grep`/`read_image`/`web_fetch`/`glob`/`web_search`）都是 `serenity_bash` 的原生命令（§4.3）——不是「另外注册后被隐藏、再由它代理」：
模型只面对一套 bash 式命令语汇与一套退出码。

**3081 登录被锁了？**
连续失败 5 次锁 15 分钟起（指数退避）。等锁过期，或检查账号的验证码绑定状态。

**上下文快满了怎么办？**
先让 AI 把进度写回 `SESSION.md`，再按提示做原地重建（`trajectory rebuild`）——载体换掉，轨迹不动，不用手动开新会话。

**怎么从手机或别的编辑器接进来？**
走宿主官方 ACP：`dsh --profile acp` 起服务，用任一 ACP 客户端连。认证与暴露范围由你那一侧的隧道／反代／Access 决定，插件不发放 key。

**我在 DSH 里用 opencode 的模型，要手抄一串请求头吗？**
不用。插件只补 `x-opencode-session` 这一族缺的头，你写过的值一律不动；环境里有 `OPENCODE_API_KEY` 而一个 opencode 路由都没有时会自动建一条。不需要就关 `opencodeProvider.autoConfigure`。

**微信里 AI 的回复是怎么发出去的？**
由 AI 自己发（`im-bridge`）——这是唯一路径。桥只在两个方向上做事：把入站消息变成一轮对话，以及当 AI 该发却没发时打回提醒（最多 2 次）。它不替 AI 说话，也没有兜底转发开关。

**主动发的消息会被记录吗？**
会，跟回复走同一条记录通道，事件里用 `source` 区分。

**轨迹改名／置顶／归档在哪操作？**
左侧轨迹行右键：改显示名 = 写 `name.md` 首行；置顶 = 轨迹级（跨载体保留）；归档 = 单向移入 `_archived/`（恢复需手工移回）。

**轨迹声明、定时唤醒、CRO 怎么配？**
各归其位：声明面（`trajectory.json` 能写什么、缺省是什么）在标准 §3.0.1；工具自带手册是
`admin config docs trajectory-self` 与 `admin config docs trajectory-constraint`；
CRO 编写指南是 `trajectory cro-guide`；Sidecar 编写指南是 `sidecar guide`（手册目录 `admin config docs sidecar`）；Relay 通道指南是 `relay guide`（设计见插件仓 `docs/relay-design.md`）。

## 10 延伸阅读与面向开发者

| 要什么 | 去哪 |
|---|---|
| 标准：六条不变量、工具契约面、装配内容、拦截缝语义、验收清单 | [serenity-acc-specs](https://github.com/tellmewhattodo/serenity-acc-specs) |
| 更新记录与版本号 | [CHANGELOG.md](https://github.com/tellmewhattodo/dsh-serenity-plugin/blob/master/CHANGELOG.md) |
| 为什么叫「认知容器」／「认知轨迹」 | [docs/cognitive-container-theory.md](https://github.com/tellmewhattodo/dsh-serenity-plugin/blob/master/docs/cognitive-container-theory.md) |
| 轨迹声明面的完整判据 | [docs/trajectory-declaration-file.md](https://github.com/tellmewhattodo/dsh-serenity-plugin/blob/master/docs/trajectory-declaration-file.md) |
| `serenity_bash` 的设计稿 | [docs/serenity-bash-design.md](https://github.com/tellmewhattodo/dsh-serenity-plugin/blob/master/docs/serenity-bash-design.md) |
| 代码地图 | [docs/codebase-overview-v1.22.md](https://github.com/tellmewhattodo/dsh-serenity-plugin/blob/master/docs/codebase-overview-v1.22.md) |
| 维护者的判据库 | 维护技能 `dsh-serenity-plugin-development` |

```bash
pnpm typecheck   # 类型检查（node + 浏览器端两套）
pnpm test        # 全量测试（vitest）
pnpm build       # 打包（lib/index.js + client.js）
```

- 一条龙开发脚本 = `scripts/dsp-develop.ts`（typecheck / test / build / commit / push / version / bump / deploy / lockfile / host-upgrade / restart-web / publish / pack-check / tag / push-tag / ls-remote / log / show / amend / host-diff / http-get / ports …），子命令看 `--help`。
- 改完 `package.json` 依赖必须跑 `lockfile` 并提交锁文件——漏过一次，CI 从此一直红在「测试根本没跑」。
- **宿主类型基准 = devDependencies**：两份 `tsconfig` 的 `paths` 指向仓库内 `node_modules/@deepseek-ai/*`，由钉版 devDeps 提供；新增 `paths` 条目必须同时加 devDependency。闸门是 `tests/compliance.test.ts`。
- **包内 README 是生成物**：仓根 `README.md` → `hooks/dsh-serenity-hooks/README.md`（`dsp-develop readme-sync`，相对链接转绝对 URL）。不要手改包内那份。

## 许可

MIT（见 [LICENSE](https://github.com/tellmewhattodo/dsh-serenity-plugin/blob/master/LICENSE)）
