# 宁静号 ACC —— 给 DeepSeek Harness 装一个「认知容器」

> **一句话**：本插件把一个普通目录变成 AI 的**认知容器**。进去之后，它自带**记忆、纪律、工具和边界**——
> 模型侧只看见 **`serenity_bash`** 这一个通用入口（外加浏览器槽位与两个按条件出现的工具），
> 路径守卫、安全模式、认知轨迹与日志轮转全在**机制**里，不靠提示词劝阻。

## 1 它是什么 / 不是什么

| | |
|---|---|
| **是** | 一个 **DSH 插件**（npm `@shgroup/dsh-serenity-hooks`）：给宿主加工具、加拦截缝、加装配文本 |
| **是** | 一份**标准**的一个实现 —— 标准在 [serenity-acc-specs](https://github.com/tellmewhattodo/serenity-acc-specs)，本仓是它在 DSH 上的适配层 |
| **不是** | Agent 框架。不定义 agent loop、不选模型、不做 prompt 编排 —— 那是宿主的事 |
| **不是** | DSH 的替代或分支。**本插件从不修改宿主本体** |
| **不是** | 模型路由 / 网关。不代理模型请求，也不替你决定用哪个模型 |
| **不是** | 某个容器的私有产物。换一个符合标准的实现，同一个容器照常工作 |

**支持的宿主档位** = 包内 `package.json` 的 `peerDependencies`。
**当前版本 / 工具数 / 测试规模**：本文一律不写死 —— 版本看 [CHANGELOG.md](https://github.com/tellmewhattodo/dsh-serenity-plugin/blob/master/CHANGELOG.md)，运行态看 `serenity_bash dashboard health`。

### 三个概念（后面所有内容都建在这上面）

| 概念 | 是什么 | 住在哪 |
|---|---|---|
| **CCC**（Concrete Cognitive Container） | 一个目录 ＋ 一个 `.serenity` 标记。**没有标记，插件完全不介入** | 就是那个目录 |
| **认知轨迹**（cognitive trajectory） | 一段**长期工程**，不是一次性对话。它没有生命周期：不完成、不关闭、永存；唯一的状态变化是**归档**（单向移入 `_archived/`） | `AGENT_SESSIONS/<日期>--<编码>--<名字>/SESSION.md` |
| **会话**（session） | 轨迹的**可重建载体**。模型会换、上下文会满、进程会重启 —— 换掉载体，轨迹不动 | 宿主侧的会话日志 |

> 一句话读法：**身份属于轨迹，不属于任何一次会话。** 这条区分了整个插件的行为：
> 左侧会话栏以**轨迹**为主体列出（§5），历史在 `SESSION.md` 里，工具入口收敛到 `serenity_bash`（§4）。

## 2 快速开始（2 分钟）

需要 Node ≥ 20（或 bun），以及一条受支持的 DSH 发布线。

```bash
# 1 装插件（自动加入 DSH 的 web profile）
dsh plugin --profile web add @shgroup/dsh-serenity-hooks

# 2 重启 dsh web（插件与网页端界面一起生效）
dsh web

# 3 验证：进到带 .serenity 标记的目录里开一个会话
#   · 会话开头自带容器身份与技能目录
#   · 标题旁出现状态胶囊（绿点 + SAFE 滑块）
#   · 让它跑 serenity_bash dashboard health：P1 / P2 / 配置 三项全通过
```

卸载：`dsh plugin --profile web remove @shgroup/dsh-serenity-hooks`

从源码安装（改代码时用）：

```bash
git clone https://github.com/tellmewhattodo/dsh-serenity-plugin.git
cd dsh-serenity-plugin
dsh plugin --profile web add link:$(pwd)/hooks/dsh-serenity-hooks
```

⚠️ 不要用 `dsh plugin add github:…`：那个地址指向**仓库根**而不是插件包，装了不生效。

## 3 容器长什么样

**容器就是一个目录 ＋ 一个标记文件**：

```
my-container/
├── .serenity            ← 标记：这个目录是一个容器（没有它，插件完全不介入）
├── .opencode/skills/    ← 领域技能：一个领域一份知识，可自带小工具（MSM）
├── AGENT_SESSIONS/      ← 库房：每条认知轨迹一个目录，SESSION.md 是它的身体；_archived/ 是归档区
├── _tmp/                ← 粘进对话的图片与文件落在这里
└── localstore.json      ← 凭据与本地偏好（默认拒绝入库；私有仓可设置 gitTrack）
```

**安全模式**：拨动标题胶囊里的 SAFE 滑块 ⇒ 原生 `bash`/`pwsh` 从 AI 的工具清单里**移除**，
同时露出 `serenity_bash`（§4）。开关只在人这一侧。

## 4 工具面：`serenity_bash` 是 ACC 操作的唯一入口

### 4.1 十四个工具（其中两个按条件出现）

> 注册面共有 **14 个工具**；模型在工具面上**只看得见 4 个** —— `serenity_bash`、`browser_slot`、
> 以及按条件出现的 `im-bridge` / `diagram`。其余 **10 个旧工具在模型侧恒隐**（注册面保留，
> 由 `serenity_bash` 在本进程内直接调用它们）：模型只面对一套 bash 式命令语汇。

### 4.2 `serenity_bash` 是什么

**借用 bash 语法的有限集入口，不是真正的 bash**：

- 一次一条简单命令，**不调用 shell、不拼命令串**；不支持管道 / 重定向 / 变量 / 通配 / 多命令 / 控制流 / 赋值
- 工作目录**固定为 CCC 根**（没有 `workdir` 参数）
- 路径守卫与 `container_fs` 同一套：越界（RR5）／黑名单／治理文件（`.serenity` 等写保护）／
  凭据硬名单（`localstore.json` 一律拒绝）／轨迹写白名单／symlink realpath 逃逸 —— 全在**单一咽喉**里逐条判
- 退出码：`0` 成功 ／ `1` 命令失败 ／ `2` 语法·用法·上限 ／ `126` 路径被拒 / 命令被拒 ／ `127` 未知命令
- 单个流超过 32,000 字符时保留尾部并附 `[output truncated; full output: <路径>]` —— 全文落在 CCC 内 `_tmp/serenity-bash-out/`，用路径去读即可拿回被截掉的前半段
- 安全模式**开** ⇒ 可见；安全模式**关** ⇒ 隐藏、换回原生 `bash`

两层 help：`serenity_bash help` 列全表，`serenity_bash help <command>` 给单条用法。

### 4.3 命令表

**文件命令**（等价于原 `container_fs`）：

```
pwd  realpath  test  ls [-l] [path]...  tree [-L n]  relpath
mkdir [-p]  rm [-r] [--dry-run]  mv  cp [-r]  touch  reveal  info  find
```

**delegate 命令**（把命令接到本进程内的 ACC 工具）：

| 命令 | 做什么 |
|---|---|
| `dashboard [health\|time\|diag]` | 常开仪表：三项自检 ／ 时钟 ／ 运行态诊断（live 会话、唤醒时钟、CRO、唤醒注册表） |
| `praxis [eap\|neat\|cce\|ontology]` | 按需注入四套方法：EAP ／ Neat ／ CCE ／ 本体工程 |
| `ontology <init\|check\|explain\|verify\|review\|compliance\|viz> <file>` | 本体工程引擎（Turtle 判据集）；`init` 落模板 |
| `git <status\|log\|diff\|commit\|push\|pull>` | CCC 的 git：`status [--short]`、`commit -m msg [paths...] [--no-push]`；**绝不自动强推** |
| `msm [--help <name>] [name] [args...]` | 跑一个已注册的 CCC 小工具（无参 = 目录，`--help` = 用法） |
| `localstore <list\|get\|set\|unset\|show\|doc>` | 凭据与本地偏好（`localstore.json`） |
| `skill <guide\|create\|check\|review\|index\|status>` | 增强型技能的创建器 |
| `trajectory <list\|show\|create\|use\|rebuild\|archive\|uid\|send-now\|send-later\|cro-guide\|resident>` | 认知轨迹：建 ／ 看 ／ 切换 ／ 原地重建 ／ 归档 ／ **未来某刻唤醒**（`send-later`）／ **即时递话**（`send-now`） |
| `admin <config\|msm> <action>` | 机务舱：`config`（说明目录 ／ 轨迹约束 ／ 当前配置）＋ `msm`（注册表管理） |

**只读清单**：`sort`/`grep`/`awk` 一类不存在 —— 需要时用 `find`、`ls -l`、`info` 或读文件工具。

### 4.4 被吸收的 10 个旧工具（模型侧恒隐）

| 旧工具 | 现在怎么调 | 为什么恒隐 |
|---|---|---|
| `container_fs` | `serenity_bash` 文件命令 | 安全模式下由 `serenity_bash` 代替 `bash`；源 `containerFsReplaced` 恒隐 |
| `cognitive_trajectory` | `serenity_bash trajectory …` | 同批收敛到统一 bash 语汇（源 `absorbed`） |
| `dashboard` | `serenity_bash dashboard …` | 同上 |
| `container_git` | `serenity_bash git …` | 同上 |
| `msm` | `serenity_bash msm …` | 同上（先共存一版，随后随同批恒隐） |
| `praxis` / `ontology` | `serenity_bash praxis …` / `ontology …` | 同上 |
| `serenity-skill-creator` | `serenity_bash skill …` | 同上 |
| `localstore` | `serenity_bash localstore …` | 同上 |
| `container_admin` | `serenity_bash admin …` | 同上 |

**保持独立**（不吸收：与 bash 语法不兼容，或输出是图片块）：

| 工具 | 能做什么 |
|---|---|
| `browser_slot` | **浏览器槽位管理器**（最多 20 个独立 Chrome）：`acquire` / `list` / `release` ＋ 19 个页面动作（`ax` / `click` / `fill` / `wait` / `upload` / `dialog` …）。槽位有归属、有状态；忘了归还时**看守会反过来提醒占用它的会话** |
| `im-bridge` ● | 给联系人发消息（微信 / 飞书）：文本、文件、联系人、通道状态。要有已启用的 IM 通道才注册 |
| `diagram` ● | 标签源码 → 图，**进程内**光栅化并贴进对话（不起浏览器、不落文件）。实验性，默认关（设置面板「工具」组） |

● = **按条件出现**：条件不满足时**根本注册都不给它**（AI 连看都看不到，也不占上下文）。

### 4.5 轨迹级约束动作

`trajectory.json` 里可以给一条轨迹收窄权限：`tools`（工具白名单）与**命令级** `commands`
（`serenity_bash` 的命令白名单，三态同 `tools`：缺省不收窄 ／ `[]` 除 `help` 外全拒 ／ 非空只列出）；
越权调用 ⇒ `COMMAND_DENIED`（退出码 126），`help` 恒可用。
`serenity_bash admin config validate` 会查未知命令名，`serenity_bash admin config list` 摘要含 `commands` 列。

### 4.6 几件值得知道的事

> **运行态诊断**：`serenity_bash dashboard diag`（常开可见，无需任何声明）—— live 会话 ／
> 唤醒时钟 ／ CRO 已启用轨迹 ／ 唤醒注册表（未来与已过期分列）。

> **改名一律硬切、无兼容别名**：`cc_fs` → `container_fs`、`logbook` / `trajectory` →
> **`cognitive_trajectory`**、`eap` / `neat` / `cce` → `praxis`、`acc-diag` → **`dashboard diag`**、
> `safe_bash` → **`serenity_bash`**（v1.153.0）。读到旧名时按此表换算。

> 🔴 **已退役的动作与键**（读到它们是**上游资料陈旧**，不是你配错了）：`container_fs` 的 `append` ／
> `dashboard` 的 `wait` ／ `exclusiveTools` 机制 ／ `weixin.autoReplyWithLastMessage` 与
> `weixin.fallbackOnNoSend` ／ `reconstruct`（能力全在 `trajectory rebuild` 里）。

## 5 侧边栏：以轨迹为主体

在容器（带 `.serenity` 的工作区）里，左侧会话栏列的是**活跃轨迹**，不是全部会话：

| 你会看到 | 说明 |
|---|---|
| 一行 = 一条轨迹 | 第一行是轨迹名（`<轨迹目录>/name.md` 首行优先，缺则回落目录名）；第二行是代号、下一次唤醒或宿主标题（没有信息时不占位，行高回落单行） |
| 只列轨迹的载体行 | 非轨迹会话不占位；暂无载体的轨迹也不占位；空白新会话行保留；超出可见条数后显示「展开其余 N 条轨迹」 |
| 右键 = 轨迹生命周期动作 | **查看轨迹详情** ／ **置顶轨迹** ／ **重命名轨迹** ／ **复制轨迹标识**（编码，如 `S142`）／ **归档轨迹**。宿主的会话动作（标为未读、分叉会话、复制 Session ID、归档会话）不出现在轨迹行上 |
| 置顶是轨迹级的 | 记在 `<CCC>/AGENT_SESSIONS/.trajectory-pins.json`，**不挂宿主 session pin** —— 换载体（rebuild 新建会话）后置顶还在 |
| 重命名只改显示名 | 写 `<轨迹目录>/name.md` 首行，**不改目录名**（目录名是键与日期序） |
| 归档是唯一的不可逆变化 | 单向移入 `AGENT_SESSIONS/_archived/`（目录与 `SESSION.md` 原样保留）并清掉它的置顶；界面无还原入口（恢复 = 手工移回） |

> 写动作的服务端在 `POST /serenity/trajectory-action`（只收 WebUI 客户端：`x-serenity-ui: 1`；
> `root` 必须解析回同一 CCC 根、`dirName` 必须是 `AGENT_SESSIONS/` 下的活跃轨迹目录名；
> 动作集合封闭为 `pin` / `unpin` / `rename` / `archive`）。只读的清单口是
> `GET /serenity/trajectory-catalog?workspace=<路径>`。v1.157.0 起。

## 6 机械约束（AI 绕不过去）

> 这是本插件的主要卖点：下面这些**不靠提示词劝阻**，靠机制。每一条你都能在自己那一侧观察到。

| 约束 | 你会看到什么 |
|---|---|
| **容器围墙** | 墙内可用，墙外一律拒绝 —— 路径连解析都不做 |
| **安全模式** | 原生 `bash` 从工具清单里消失（每一步都同步一次）；`serenity_bash` 同一时刻互换出现；即使强行调用也被兜底拒绝 |
| **治理文件与黑名单** | `.serenity` 等治理文件禁止 AI 写入；其余路径黑名单可配置 |
| **凭据守卫** | `localstore.json` 对**所有**工具拒绝（含 read / grep / glob）⇒ 密钥值在结构上出不去 |
| **对外输出守卫** | 对外向的会话若答出敏感词 ⇒ **打回重答**，并告知命中的词与修改方向 |
| **进度提醒** | 做久了提醒 AI「把进度写回工作日志」，并要求它回一个确认码 —— 提醒是机制，不依赖自觉 |
| **日志体积治理** | `SESSION.md` 超过阈值 ⇒ 提醒重写（保留骨架 / 细节外移 / 可并则并）。阈值 `sessionKeeper.sessionMdMaxKB`，0 = 关 |
| **日志自动轮转** | 重建上下文时，把细粒度日志 `LOG/LOG.md` **整份冻结**成 `LOG-<时间戳>.md` 并开新代。**重名自动避让、永不覆盖**、冻结后回读校验字节数 |
| **轨迹级置顶与命名** | 置顶与显示名是轨迹侧的文件（`.trajectory-pins.json` ／ `name.md`），换会话载体不丢；改名与归档走 `POST /serenity/trajectory-action`，界面没有绕过入口 |

> **为什么最后一条值得单列**：它原本是「提醒 AI 记得轮转」的一条纪律 —— 而纪律的失效形态是
> **AI 忘了、没有任何信号、日志无限长**。移到重建路径上之后，忘不忘都一样。

## 7 对外入口（可选）

| 入口 | 默认 | 用途 |
|---|---|---|
| DSH 主界面 | 3080 | 本机自用。**插件不碰这个端口**，也不起这个监听器 |
| 网页登录入口 | 3081（**默认关**） | 手机 / 外网访问完整界面：密码或 6 位动态验证码二选一，按账号失败锁定，登录后反代到 3080 |
| 微信主动发送口 | 3082（只绑 `127.0.0.1`） | 容器**外**的脚本用它发微信；容器内的 AI 不用它，直接用 `im-bridge` |
| 微信桥 | 无端口（出站长轮询） | 家人在微信里直接跟 AI 说话：扫码绑定，收文字 / 语音 / 图片 / 文件 |

- **会话挂在轨迹上**：同一条轨迹固定同一个会话，重启后历史还在（身份在人这一层之外）。
- **路由 = 微信号 → 轨迹编码**（精确匹配优先，`*` 兜底）。
- 默认只监听 `127.0.0.1`；要暴露到公网由你决定方式（隧道 / 反代 / 端口映射都行），插件不绑定任何一种。
- **程序化或远程接入走宿主自带的官方 ACP server**（`dsh --profile acp`，纯 stdio）：本插件不提供 ACP 面，认证放在接入层。

## 8 常见问题

**装完没反应？**
先确认你进的是带 `.serenity` 的目录 —— 不是容器，插件完全不介入。进去后让它跑 `serenity_bash dashboard health` 看三项自检。

**`bash` 怎么不见了？**
安全模式开着。这是设计，不是故障：关掉胶囊里的 SAFE 滑块，原生 `bash` 回来，`serenity_bash` 换下去。

**AI 的工具清单里为什么只有 `serenity_bash`？**
v1.155.0 起 ACC 工具面收敛到它：`container_fs` / `dashboard` / `container_git` / `msm` / `trajectory` 等 10 个工具仍注册，但在模型侧恒隐，模型改用 `serenity_bash` 的命令（§4.3）；`browser_slot` 与两个按条件出现的工具（`im-bridge` / `diagram`）保持独立。

**3081 登录被锁了？**
连续失败 5 次锁 15 分钟起（指数退避）。等锁过期，或检查账号的验证码绑定状态。

**上下文快满了怎么办？**
先让 AI 把进度写回 `SESSION.md`，再按提示做原地重建（`serenity_bash trajectory rebuild`）——**载体换掉，轨迹不动**，不用手动开新会话。

**怎么从手机 / 别的编辑器接进来？**
走宿主官方 ACP：`dsh --profile acp` 起服务，用任一 ACP 客户端连。认证与暴露范围由你那一侧的隧道 / 反代 / Access 决定，插件不发放 key。

**我在 DSH 里用 opencode 的模型，要手抄一串请求头吗？**
不用。插件只补 `x-opencode-session` 这一族**缺的**头，**你写过的值一律不动**；环境里有 `OPENCODE_API_KEY` 而一个 opencode 路由都没有时会自动建一条。不需要就关 `opencodeProvider.autoConfigure`。

**微信里 AI 的回复是怎么发出去的？**
由 **AI 自己发**（`im-bridge`）—— 这是现在**唯一**路径。桥只在两个方向上做事：把入站消息变成一轮对话，以及**当 AI 该发却没发时打回提醒**（最多 2 次）。它不替 AI 说话，也没有兜底转发开关（两个旧开关已退役，见 §4.6）。

**主动发的消息会被记录吗？**
会，跟回复走同一条记录通道，事件里用 `source` 区分。

**轨迹改名 / 置顶 / 归档在哪操作？**
左侧轨迹行右键（§5）：改显示名 = 写 `name.md` 首行；置顶 = 轨迹级（跨载体保留）；归档 = 单向移入 `_archived/`（恢复需手工移回）。

**轨迹声明、定时唤醒、CRO 怎么配？**
本文不展开，各归其位：**声明面**（`trajectory.json` 能写什么、缺省是什么）在标准 §3.0.1；**工具自带手册**是 `serenity_bash admin config docs trajectory-self`（描述自己）与 `serenity_bash admin config docs trajectory-constraint`（限制自己）；**CRO 编写指南**是 `serenity_bash trajectory cro-guide`。

## 9 延伸阅读

| 要什么 | 去哪 |
|---|---|
| **标准**：六条不变量、工具契约面、装配内容、拦截缝语义、验收清单 | [serenity-acc-specs](https://github.com/tellmewhattodo/serenity-acc-specs) |
| **改了什么、为什么**（含当前版本号） | [CHANGELOG.md](https://github.com/tellmewhattodo/dsh-serenity-plugin/blob/master/CHANGELOG.md) |
| 为什么叫「认知容器」/「认知轨迹」 | [docs/cognitive-container-theory.md](https://github.com/tellmewhattodo/dsh-serenity-plugin/blob/master/docs/cognitive-container-theory.md) |
| 轨迹声明面的完整判据 | [docs/trajectory-declaration-file.md](https://github.com/tellmewhattodo/dsh-serenity-plugin/blob/master/docs/trajectory-declaration-file.md) |
| `serenity_bash` 的设计稿 | [docs/serenity-bash-design.md](https://github.com/tellmewhattodo/dsh-serenity-plugin/blob/master/docs/serenity-bash-design.md) |
| 代码地图 | [docs/codebase-overview-v1.22.md](https://github.com/tellmewhattodo/dsh-serenity-plugin/blob/master/docs/codebase-overview-v1.22.md) |
| 维护者的判据库（本仓的维护纪律） | 维护技能 `dsh-serenity-plugin-development` |

### 面向插件开发者

```bash
pnpm typecheck   # 类型检查（node + 浏览器端两套）
pnpm test        # 全量测试（vitest）
pnpm build       # 打包（lib/index.js + client.js）
```

- 一条龙开发脚本 = `scripts/dsp-develop.ts`（typecheck / test / build / commit / push / version / bump / deploy / lockfile / host-upgrade / restart-web / publish / pack-check / tag / push-tag / ls-remote / log / show / amend / host-diff / http-get / ports …），子命令看 `--help`。
- 🔴 **改完 `package.json` 依赖必须跑 `lockfile` 并提交锁文件** —— 漏过一次，CI 从此一直红在「测试根本没跑」。
- **宿主类型基准 = devDependencies**：两份 `tsconfig` 的 `paths` 指向仓库内 `node_modules/@deepseek-ai/*`，由钉版 devDeps 提供 ⇒ **新增 `paths` 条目必须同时加 devDependency**；闸门是 `tests/compliance.test.ts`。
- **包内 README 是生成物**：仓根 `README.md` → `hooks/dsh-serenity-hooks/README.md`（`dsp-develop readme-sync`，相对链接转绝对 URL）。**不要手改包内那份。**

## 许可

MIT（见 [LICENSE](https://github.com/tellmewhattodo/dsh-serenity-plugin/blob/master/LICENSE)）
