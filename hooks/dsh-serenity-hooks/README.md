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
#   · 让它跑 serenity_bash dashboard health：三项自检全通过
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
2. 让它跑 `serenity_bash dashboard health`，确认三项自检通过；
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

### 4.1 十四个工具（其中两个按条件出现）

注册面共有 **14 个工具**；模型在工具面上**只看得见 4 个**——`serenity_bash`、`browser_slot`，以及按条件出现的
`im-bridge` / `diagram`。ACC 的其余能力全部通过 `serenity_bash` 的命令调用（§4.3），不再单独暴露给模型：
模型只面对一套 bash 式命令语汇。

### 4.2 `serenity_bash` 是什么

**借用 bash 语法的有限集入口，不是真正的 bash。**

- 一次一条简单命令，**不调用 shell、不拼命令串**；不支持管道 / 重定向 / 变量 / 通配 / 多命令 / 控制流 / 赋值
- 工作目录**固定为 CCC 根**（没有 `workdir` 参数）
- 路径守卫：越界（容器外）／黑名单／治理文件（`.serenity` 等写保护）／凭据硬名单（`localstore.json` 一律拒绝）／轨迹写白名单／符号链接逃逸——全在**单一咽喉**里逐条判
- 退出码：`0` 成功／`1` 命令失败／`2` 语法·用法·上限／`126` 路径被拒或命令被拒／`127` 未知命令
- 单个流超过 32,000 字符时保留尾部并附 `[output truncated; full output: <路径>]`——完整输出落在容器内
  `_tmp/serenity-bash-out/`，用提示里的路径即可读回被截掉的前半段
- 无论安全模式**开**还是**关**，`serenity_bash` 都始终可见可用；安全模式只决定原生 `bash` 是否被隐藏

两层 help：`serenity_bash help` 列全表，`serenity_bash help <command>` 给单条用法。

### 4.3 命令表

**文件命令**（直接在容器目录里读写，不调用 shell）：

```
pwd  realpath  test  ls [-l] [path]...  tree [-L n]  relpath
mkdir [-p]  rm [-r] [--dry-run]  mv  cp [-r]  touch  reveal  info  find
```

**ACC 命令**（把命令交给对应的 ACC 能力）：

| 命令 | 做什么 |
|---|---|
| `dashboard [health\|time\|diag]` | 常开仪表：三项自检／时钟／运行态诊断（live 会话、唤醒时钟、CRO、唤醒注册表） |
| `praxis [eap\|neat\|cce\|ontology]` | 按需注入四套方法：EAP／Neat／CCE／本体工程 |
| `ontology <init\|check\|explain\|verify\|review\|compliance\|viz> <file>` | 本体工程引擎（Turtle 判据集）；`init` 落模板 |
| `git <status\|log\|diff\|commit\|push\|pull>` | 容器的 git：`status [--short]`、`commit -m msg [paths...] [--no-push]`；**绝不自动强推** |
| `msm [--help <name>] [name] [args...]` | 跑一个已注册的小工具（无参 = 目录，`--help` = 用法） |
| `localstore <list\|get\|set\|unset\|show\|doc>` | 凭据与本地偏好（`localstore.json`） |
| `skill <guide\|create\|check\|review\|index\|status>` | 增强型技能的创建器 |
| `trajectory <list\|show\|create\|use\|rebuild\|archive\|uid\|send-now\|send-later\|cro-guide\|resident>` | 认知轨迹：建／看／切换／原地重建／归档／**未来某刻唤醒**（`send-later`）／**即时递话**（`send-now`） |
| `admin <config\|msm> <action>` | 机务舱：`config`（说明目录／轨迹约束／当前配置）＋ `msm`（注册表管理） |

**只读清单**：`sort`/`grep`/`awk` 一类不存在——需要时用 `find`、`ls -l`、`info` 或读文件工具。

### 4.4 其他模型侧工具（保持独立）

三个工具不合并进 `serenity_bash`（与 bash 语法不兼容，或输出是图片块）：

| 工具 | 能做什么 |
|---|---|
| `browser_slot` | 浏览器槽位管理器（最多 20 个独立 Chrome）：`acquire` / `list` / `release` ＋ 19 个页面动作。槽位有归属、有状态；忘了归还时看守会提醒占用它的会话 |
| `im-bridge`（按条件） | 给联系人发消息（微信／飞书）：文本、文件、联系人、通道状态。要有已启用的 IM 通道才注册 |
| `diagram`（按条件） | 标签源码 → 图，进程内光栅化并贴进对话（不起浏览器、不落文件）。实验性，默认关（设置面板「工具」组） |

按条件出现的工具：条件不满足时根本不注册（AI 看不到，也不占上下文）。

### 4.5 轨迹级约束动作

`trajectory.json` 里可以给一条轨迹收窄权限：`tools`（工具白名单）与**命令级** `commands`
（`serenity_bash` 的命令白名单，三态同 `tools`：缺省不收窄／`[]` 除 `help` 外全拒／非空只列出）；
越权调用 ⇒ `COMMAND_DENIED`（退出码 126），`help` 恒可用。
`serenity_bash admin config validate` 会查未知命令名，`serenity_bash admin config list` 摘要含 `commands` 列。

### 4.6 运行态诊断

`serenity_bash dashboard diag`（常开可见，无需任何声明）：live 会话／唤醒时钟／CRO 已启用轨迹／唤醒注册表（未来与已过期分列）。

## 5 你会在界面上看到什么

### 5.1 状态胶囊与安全模式

会话标题旁有一个状态胶囊：绿点表示容器状态，SAFE 滑块控制安全模式。**开关只在人这一侧。**
安全模式打开时，原生 `bash`/`pwsh` 从 AI 的工具清单里移除，AI 只能走受守卫的 `serenity_bash`；
关闭时原生 `bash` 回来，`serenity_bash` 依然在。

### 5.2 左侧栏：以轨迹为主体

在容器工作区里，左侧会话栏列的是**活跃轨迹**，不是零散的会话：

| 你会看到 | 说明 |
|---|---|
| 一行 = 一条轨迹 | 第一行是轨迹名（轨迹目录 `name.md` 首行优先，缺则回落目录名）；第二行是代号、下一次唤醒或宿主标题（没有信息时不占位，行高回落单行） |
| 只列轨迹的载体行 | 非轨迹会话不占位；暂无载体的轨迹也不占位；空白新会话行保留；超出可见条数后显示「展开其余 N 条轨迹」 |
| 右键 = 轨迹生命周期动作 | 查看轨迹详情／置顶轨迹／重命名轨迹／复制轨迹标识（编码，如 `S142`）／归档轨迹。宿主的会话动作（标为未读、分叉会话、复制 Session ID、归档会话）不出现在轨迹行上 |
| 置顶是轨迹级的 | 记在 `AGENT_SESSIONS/.trajectory-pins.json`，不挂宿主 session pin——换载体（重建新建会话）后置顶还在 |
| 重命名只改显示名 | 写轨迹目录 `name.md` 首行，不改目录名（目录名是键与日期序） |
| 归档是唯一的不可逆变化 | 单向移入 `AGENT_SESSIONS/_archived/`（目录与 `SESSION.md` 原样保留）并清掉它的置顶；界面无还原入口（恢复 = 手工移回） |

写动作的服务端在 `POST /serenity/trajectory-action`（只收 WebUI 客户端：`x-serenity-ui: 1`；
`root` 必须解析回同一 CCC 根、`dirName` 必须是 `AGENT_SESSIONS/` 下的活跃轨迹目录名；动作集合封闭为
`pin` / `unpin` / `rename` / `archive`）。只读清单口是 `GET /serenity/trajectory-catalog?workspace=<路径>`。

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
| 轨迹级置顶与命名 | 置顶与显示名是轨迹侧的文件（`.trajectory-pins.json`／`name.md`），换会话载体不丢；改名与归档走 `POST /serenity/trajectory-action`，界面没有绕过入口 |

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
模型无论在哪种模式下都走同一条路。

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
| 微信桥 | 无端口（出站长轮询） | 家人在微信里直接跟 AI 说话：扫码绑定，收文字／语音／图片／文件 |

- **会话挂在轨迹上**：同一条轨迹固定同一个会话，重启后历史还在。
- **路由 = 微信号 → 轨迹编码**（精确匹配优先，`*` 兜底）。
- 默认只监听 `127.0.0.1`；要暴露到公网由你决定方式（隧道／反代／端口映射都行），插件不绑定任何一种。
- **程序化或远程接入走宿主自带的官方 ACP server**（`dsh --profile acp`，纯 stdio）：本插件不提供 ACP 面，认证放在接入层。

## 9 常见问题

**装完没反应？**
先确认你进的是带 `.serenity` 的目录——不是容器，插件完全不介入。进去后让它跑 `serenity_bash dashboard health` 看三项自检。

**`bash` 怎么不见了？**
安全模式开着。这是设计，不是故障：关掉胶囊里的 SAFE 滑块，原生 `bash` 回来；`serenity_bash` 无论开关都在。

**AI 的工具清单里为什么只有 `serenity_bash`？**
ACC 的工具面收敛到它：文件操作、仪表、git、msm、轨迹等全部经 `serenity_bash` 的命令调用（§4.3）；
`browser_slot` 与两个按条件出现的工具（`im-bridge`／`diagram`）保持独立。

**3081 登录被锁了？**
连续失败 5 次锁 15 分钟起（指数退避）。等锁过期，或检查账号的验证码绑定状态。

**上下文快满了怎么办？**
先让 AI 把进度写回 `SESSION.md`，再按提示做原地重建（`serenity_bash trajectory rebuild`）——载体换掉，轨迹不动，不用手动开新会话。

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
`serenity_bash admin config docs trajectory-self` 与 `serenity_bash admin config docs trajectory-constraint`；
CRO 编写指南是 `serenity_bash trajectory cro-guide`。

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
