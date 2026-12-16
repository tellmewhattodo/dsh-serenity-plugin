# safe_bash 能力吸收报告：ACC 其它工具能否交还给 bash 语义

> 状态说明（2026-12-16）：本报告为带日期的历史调研稿，正文结论（含“14 个工具”“恒隐”“被吸收”等旧模型措辞）保留不删；其结论已被 **v1.158.0 原生命令模型**取代——旧 10 个工具不再注册（不是隐藏、不是被代理），能力是 `serenity_bash` 的原生命令，注册面为 4 个工具。现况见 `docs/serenity-bash-design.md` §3.2 与 §13。
> 日期：2026-12-16；状态：**研究稿（未开工）**；读者：owner
> 相关：`docs/safe-bash-design.md`（v1 已上线 v1.152.0）、`src/tools/safe-bash/registry.ts`、`src/seams/guards.ts`
> 背景（owner 2026-12-16 令）：「深入研究 ACC 其它 tool 是否能被 safe_bash 取代或部分取代；目的是可靠地将能力归还给 bash 语义；我们不是真正的 bash，是借用它的语法。」

---

## 0. 一页结论

除已被吸收的 `container_fs` 与 `safe_bash` 自身，ACC 还剩 **12 个工具**，按「能否被 safe_bash 取代」分三档：

| 档 | 工具 | 结论 |
|---|---|---|
| **P1 可直接吸收**（纯文本/JSON 输出、无图像附件、不靠工具名做权限门） | `dashboard`、`praxis`、`ontology`、`container_git`、`msm`、`localstore`、`serenity-skill-creator`、`cognitive_trajectory` | 变成若干条 shell 风格子命令（如 `dashboard health`、`git status`、`msm <name>`）。`cognitive_trajectory` 的只读动作先做，`rebuild` / `send-now` / `send-later` 后置 |
| **P2 需先补机制再吸收** | `container_admin`、`im-bridge` | `container_admin` 与注册表写保护耦合、面很广，放 Phase 2；`im-bridge` 的**轨迹级可见性目前是按工具名（`deny:['im-bridge']`）判的**，合并后必须先改成命令级运行期 gate，否则所有会话都获得发送权（权限扩面） |
| **P3 不建议吸收 / 保持独立** | `diagram`、`browser_slot` | `diagram` 的输出是**图片块**（`output.render` 附件），`safe_bash` 目前只能渲染文本；`browser_slot` 有 **30 个动作**、**状态化 lease**（槽位归属/端口）、图片块输出（`shot` / `zoom`）与交互等待，图像与状态态不适合塞进一次性简单命令 |

一句话：**能归还的大约是 8 个『数据/文档/管理类』工具；图像与有状态交互留独立工具。** 但「合并」本身不是免费的——**先把命令级权限、写守卫、描述成本三件机制补齐**（第 3 节），否则会出现权限粒度丢失与静默默认放行，那就不叫「可靠」。

> 2026-12-16 追加两节专项（owner 提问，仅分析未动作）：**§2.5 `msm` 作为 bash 命令的语法契合 vs 安全机制的冲突**、**§2.6 `safe_bash` → `serenity_bash` 更名评估**；两问与其余四问合并列在 §5（Q5 ／ Q6）。

---

## 1. 判据：什么算「能被 safe_bash 取代」

| 维度 | 合并前（独立工具） | 合并后的要求 | 红灯 |
|---|---|---|---|
| **输出形态** | 每个工具有自己的 `output.schema`（`string` / `json`），`diagram` 与 `shot` 还有图片块 | safe_bash 的 outcome = `{stdout,stderr,exitCode}` → 文本 | 需要**图片/附件块**输出的（`diagram`、`browser_slot shot/zoom`）→ 不能吸收 |
| **状态** | 每个工具自带 schema 帮助模型记参数 | 命令参数是字面量；复杂对象（坐标、ref、长文本）靠引号与选项 | 有**跨调用租约/目标**的（`browser_slot`）→ 暂不吸收 |
| **权限是否依赖工具名** | 六源可见性（`computeVisibilitySources`）与轨迹 `tools` 白名单都按工具名 | 合并后只剩一个工具名 → 能力粒度必须由**命令**承载 | 不补命令级 gate 就吸收 `im-bridge` 等 → **权限扩面** |
| **副作用/不可逆** | tool 级 schema + 提示说明 | 命令需同样可判写类别（`write` 元数据）、逐路径守卫（黑名单/治理文件/凭据硬名单/写白名单） | 没接守卫的写命令 → 静默绕过 |
| **发现成本** | 工具表每轮注入 schema；当前 14 个工具 | 一个工具 + 一个命令表 description；命令一多会膨胀，需两层 help | 描述膨胀超过省下的 schema → 白合并 |
| **迁移成本** | 文档/测试/系统提示/轨迹白名单 | 每吸收一个工具要同批更新这些面 | 留着旧工具名做死代码（D151 族）→ 双向漂移 |

---

## 2. 逐工具一览（12 个现存工具）

> 「动作数」取源码里的动作常量（非转述）；「输出」指工具返回值的形态；「权限门」指该能力目前是否靠工具名判可见。

### 2.1 可直接吸收（P1）

| 工具 | 动作面 | 输出 | 关键状态/权限门 | 拟议 safe_bash 命令语法 |
|---|---|---|---|---|
| **`dashboard`** | 3：`health` / `time` / `diag` | JSON/文本，纯读 | 常驻；只读宿主与注册表现值 | `dashboard health` · `dashboard time` · `dashboard diag` |
| **`praxis`** | 4 节：`eap` / `neat` / `cce` / `ontology`（无参给目录） | 长文本（知识原文） | 纯知识注入，无副作用 | `praxis [eap\|neat\|cce\|ontology]` |
| **`ontology`** | 6：`init` / `check` / `explain` / `verify` / `review` / `compliance` | 文本报告（首行带 exit code）；**只有 `init` 写文件** | `init` 写 `.ttl` → 须接路径守卫；`review` 产审查提示文本 | `ontology check <file> [--level strict]` · `ontology init <file>` · `ontology review <file> [--level …]` |
| **`container_git`** | 6：`status` / `commit` / `push` / `log` / `pull` / `diff` | 文本/JSON | `commit` 带 paths、`push`/`pull` 外部副作用；不自动强推 | `git status` · `git log [-n N]` · `git diff [path]` · `git commit -m <msg> [paths…]` · `git push` · `git pull` |
| **`msm`** | `name` + `args[]` + `inspect`（任意已注册 MSM） | 文本/JSON（参数是字符串数组） | 轨迹约束的 `msms` 白名单按 **MSM 名** 判（不是工具名）→ 合并后仍成立；`args` 含 JSON 时靠引号字面量 | `msm <name> [args…]` · `msm --help [name]`（inspect 语义） |
| **`localstore`** | 6：`list` / `get` / `set` / `unset` / `show` / `doc`（scope credential\|config） | 文本/JSON | 不走文件路径（`localstore.json` 在任何工具的路径面被凭据硬名单拒）；`set` 是写凭据/配置；值会出现在命令文本里（与现状 tool 参数同级） | `localstore list` · `localstore get <key>` · `localstore set <key> <value>`（`--scope config`）· `localstore show <key>` · `localstore doc` |
| **`serenity-skill-creator`** | 6：`guide` / `create` / `check` / `review` / `index` / `status` | 文本 | `create` 建目录写文件 → 须接路径守卫；其余只读 | `skill guide` · `skill create <name>` · `skill check <name>` · `skill review <name>` · `skill index <name>` · `skill status` |
| **`cognitive_trajectory`** | 11：`list` / `show` / `create` / `use` / `rebuild` / `archive` / `uid` / `send-now` / `send-later` / `cro-guide` / `resident` | JSON/文本 | 只读 6 个（list/show/uid/resident/cro-guide…）；`create`/`use`/`archive` 改轨迹目录与绑定；`rebuild` 触发重建/takeover；`send-now`/`send-later` 跨轨迹投递/唤醒注册表（带副作用） | **先只读**：`trajectory list` · `trajectory show <x>` · `trajectory uid` · `trajectory resident` · `trajectory cro-guide`；写动作 Phase 2：`trajectory create <name> …` · `trajectory use <dir>` · `trajectory archive <x>` · `trajectory rebuild …` · `trajectory send-now <target> <msg>` · `trajectory send-later <target> <at> <msg>` |

> ⚠️ 上表「P1」里 `container_git` / `ontology` / `skill-creator` 的**写动作**、`cognitive_trajectory` 的**写/投递动作**，建议归 Phase 2（先只读上线），原因见第 4 节。

### 2.2 需先补机制（P2）

| 工具 | 动作面 | 为什么不是 P1 |
|---|---|---|
| **`container_admin`** | 两域：`config`（docs / view / guide / validate / apply / list）＋ `msm`（register / deregister / check / guide / catalog / ccc-config）＝ 12 个动作 | ① 文档量大（各章手册正文在 manuals 里）→ 命令化后靠 `admin config docs <chapter>` 按需取；② `msm register/deregister` **改 mech-registry.json**，该文件在写面上受保护（直接写被守卫拒，唯一通道是 container_admin 自己）→ 合并时要保留「内部服务可写、外部路径写被拒」的边界；③ `apply` 改 CCC 配置。整体低频，放后面 |
| **`im-bridge`** | 5：`send` / `send-file` / `users` / `status` / `contacts` | 🔴 **轨迹级可见性按工具名判**：`computeVisibilitySources` 的 `imBridge` 源对未在 `im.routes` 点名的轨迹 `deny:['im-bridge']`。合并进 safe_bash 后，safe_bash 是常驻工具 ⇒ 若不做**命令级运行期 gate**，所有会话都能 `im send`（权限扩面）。另：`im/guard.ts` 的「本轮是否成功发送」判定与重试打回也按工具名/调用形状读（`e.name === 'im-bridge'`），须同批改。建议：要么保留独立工具，要么 Phase 2 做命令级 gate 后吸收 |

### 2.3 不建议吸收（P3）

| 工具 | 动作面 | 硬边界 |
|---|---|---|
| **`diagram`** | 1：标签源码 → 图 | **输出是图片块**（`output.render` 返回附件块，走 `tools/attachment-image.ts`），safe_bash 只能给文本 outcome ⇒ 吸收等于丢功能。除非未来扩展 safe_bash 的 output 支持附件块（另一项工程） |
| **`browser_slot`** | **30 个动作**：槽位层 7（acquire/release/list/status/reap/hold/doctor）＋ 页面层（targets/open/goto/eval/text/html/shot/reload/close/click/ax/press/type/fill/scroll/wait/drag/upload/downloads/dialog/zoom）＋ 扩展层 2（ext-list/ext） | ① **状态化 lease**：槽位归属/端口/看守提醒是跨调用、跨会话状态；② `shot`/`zoom` 返回**图片块**；③ `upload`/`downloads`/`dialog`/`wait`/`drag` 是交互与文件上传语义，压成一行命令会把现在清晰的帮助文本埋掉。非图像的简单动作（`goto`/`click`）若要命令化，可作为**未来独立评估**，不建议与本次合并捆在一起 |

### 2.4 已吸收

- `container_fs` → `safe_bash`（v1.152.0 起 `container_fs` 恒隐、`safe_bash` 覆盖其 14 个动作 ＋ `help`；cwd 固定 CCC 根；安全模式开=safe_bash、关=原生 bash）。

### 2.5 专项（owner 2026-12-16 追加）：msm 作为 bash 命令的语法契合 vs 安全机制

> owner 原话：「我其实觉得 msm 本身倒是最适合作为一个 bash 命令放到 safe_bash 中的，不过好像这样就和安全机制违背了」。

**语法上确实最契合。** `msm` 的调用形状本来就是 `name + args[]`（`msm <name> [args…]`）：注册表里每个 MSM 有 `--help` 式用法，模型在 shell 里敲 `msm <name> …` 与真实命令无异。把它变成 `safe_bash` 的一个命令，几乎零语法翻译成本。

**但「安全机制违背」的担心是对的，而且不止一条。** 拆开看有四层冲突：

1. **权限面从「工具级」塌到「一个工具名」。** 现在 `msm` 有两条独立的门：
   - 轨迹 `trajectory.json` 的 `tools` 白名单是**按工具名**（给不给 `msm`）；
   - 执行时还有 `msms` 白名单（`trajectoryConstraintMsmGate`，按 **MSM 名**判，缺省不收窄）。
   吸收进 `safe_bash` 后：① `tools` 的 msm 门不再是工具名（`tools` 给了 `safe_bash` 就“给了 msm”），除非补**命令级白名单**；② `msms` 门可以原样保留（它在 msm service 内部、与工具名无关）——所以真正的缺口是①，不是②。
2. **`msm` 是「开放分派器」，不是内建受限操作。** `safe_bash` 现有 15 条命令的共同性质：全部由 `runCcFs` 落到 `node:fs`，可静态枚举、逐路径守卫。`msm` 则把**任意注册 MSM**（网络、SSH、设备、发消息……）装进一个命令：吸收了它，`safe_bash` 就从「受限文件操作集」变成「受限操作＋任意能力分派器」——「safe」这个词所描述的模型心智边界会失效（名字叫 safe、内容开放）。**要么在命令表上显式分两栏（内建受限命令 / 授权分派入口 `msm`），要么别放进来。**
3. **安全模式开关的轴冲突（这一条最实）。** v1.152.0 刚定的可见性：安全模式**开**=见 `safe_bash`、**关**=原生 `bash`（`safe_bash` 被隐）。而 `msm` 今天是**两模式都常驻**的 ACC 工具（安全模式从没隐过它——它本身不是 shell，是工具面）。若 `msm` 只作为 `safe_bash` 的命令存在，则安全模式**关**时 `safe_bash` 被隐 ⇒ **`msm` 在非安全模式也会一起消失**，除非
   - 把 `msm` 保留为独立工具（那就不算吸收），或
   - 让 `safe_bash`/`serenity_bash` 在两种模式都可见（但这与刚定的「关=原生 bash」的干净对换冲突，且削弱安全模式「关时没有受限壳入口、只有原生 bash」的语义）。
4. **参数语义仍需命令元数据处理。** msm 的 args 是字符串数组、可以含 JSON（如 `--flags '{...}'`）、可以出现看起来像选项/通配的字面量。safe_bash 的解析器把一切都当**字面量**（无展开、无通配、无替换）——这与 bash 的差异要在 `msm` 命令的说明里写清（「引号内字面量原样传递，不展开」），否则模型以为 `*` 会展开或 `$VAR` 会取环境变量。

**结论与建议（待你拍板）**：
- `msm` 作为 shell 命令在**语法**上首选；但**不应作为 `safe_bash` 的内建命令**悄悄并入。可选三条路：
  1. **保留 `msm` 独立工具**（推荐默认——它在两种模式都要用；只需在文档里承认它语法像命令）；吸收其它工具时不动它。成本最低、权限面零变化。
  2. **吸收进 `serenity_bash` 但显式作为「外部分派入口」**：命令表分栏（内建受限命令 / 授权分派）；`tools` 白名单改为命令级（`commands`）+ 保留 `msms` 门；并且要明确「安全模式关时怎么访问它」（要么 `serenity_bash` 两模式可见，要么承认非安全模式下没有 msm 命令——会破现有「两模式可用」）。
  3. **在保留独立工具的前提下**，额外把 `msm` 语法暴露进 shell 命令作为同一实现的第二入口（不推荐：两个入口=两份真相源，D151 族）。
- 我的建议 = **①**，并等 Phase 0 的命令级白名单机制落地后，若你仍想要「一个入口」，再评估 ②（届时安全模式可见性轴要先定）。

### 2.6 专项（owner 2026-12-16 追加）：`safe_bash` 更名为 `serenity_bash` 的评估

> owner 原话：「如果我们将 safe_bash 更名为 serenity_bash，好像就是个好主意了哦」。
> ⚠️ 本条只是分析，**未做任何改名动作**。

**为什么这是个好主意（赞成理由）**：
- **名字在泄露一个会过期的假设**。`safe_bash` 的 `safe` 暗示「安全模式专用 / bash 的安全版」。但它的实质是「**Serenity 的 bash 语法入口**」：不是 bash（借用语法、有限集、fail-closed），而且规则在演化——我们正准备吸收更多 ACC 工具、且正在决定它是否只该在安全模式出现。`safe_` 前缀会把未来收窄。（同族判据：结论会走，条件不走——名字把今天的一项策略当成了永久身份。）
- **与 ACC/CCC 命名一致**。已有 `serenity-skill-creator`、`cognitive_trajectory` 这类 ACC 理念前缀名；`serenity_bash` 一句就能让模型/人知道「这是宁静号的 shell 语义入口」，与宿主原生 `bash`/`pwsh` 区分得更清楚。
- **去掉 safe 前缀不等于去掉安全**。安全来自 description 第一句（limited/sandboxed/finite command set）＋ 命令表＋拒绝文案＋逐路径守卫，而不是来自名字。反过来，保留 `safe_` 会让人以为「出了安全模式就没有安全 bash」——而我们本来就是要让它在规矩下可用。
- **snake_case 合规**：DSH 工具名惯例（`container_fs` / `cognitive_trajectory` / `safe_bash`）一样成立。

**成本与风险（必须一起看）**：
- **硬切无别名（D61）**：`safe_bash` 一旦发布过（v1.152.0 刚上），改名就是一次**协议面硬切**——必须全仓/全文档同批：`src/tools/safe-bash/*` 目录与常量（`safeBashTool`/`SAFE_BASH_*`）、`src/index.ts`、`REGISTERED_TOOLS`、`dsh.plugin.json`、两份 description/README、`guards.ts`（`WRITE_TOOLS`、`safeBash` 源与 `deny:['safe_bash']`）、`host/contract.ts` 如有、测试（含 `tools-execute-face` / `guards` / `context-register` / `safe-bash.test.ts` 文件名）、`docs/safe-bash-design.md`（或同时改名）、`verify-installed --must`、`trajectory.json` 若白名单引用（当前没有）、以及**系统提示词/skills/其它轨迹文档**里的引用。历史 LOG/CHANGELOG 文本保留旧名（带日期的历史陈述不回改，D61）。
- **语义权衡**：去掉 `safe_` 后，**模型看到的名字不再自带「受限」提示**。补偿 = `description` 第一句必须仍明确“limited, sandboxed bash-like shell (not real bash)”，且拒绝文案保留「什么被拒、为什么」。这一条是改名后的第一判据。
- **时机**：单为改名付一次硬切不值得；但**吸收方案（命令级白名单、是否两模式可见、msm 去留）一旦定案，名字的「条件」也就定了** ⇒ 建议把改名并入吸收的 Phase 0 一起做，一次硬切、无第二次迁移。若你希望名字先对，也可以单独发一版（同样一次硬切）。不紧急。
- **也要回答一个前提问题**：`serenity_bash` 如果将来**只在安全模式出现**（关=safe_bash 隐），那 `serenity_` 前缀是否仍准确？——准确（它是「宁静号提供的 bash 语法入口」，只在需要时出现），只是要接受「安全模式关时模型只看得到原生 bash」。

**建议**：记为待裁（Q6）。**倾向：可以改，改在吸收 Phase 0 与 msm/可见性定案同批硬切**；如果只是现在顺手改，收益主要是语义清晰，成本是一次全量引用替换（可机械列单，半小时级）。

---

## 3. 合并前必须补的三件机制（决定「可靠」与否）

### 3.1 命令级权限与可见性（最重要）

现在所有权限都**按工具名**判：

- 六源可见性（`computeVisibilitySources`）：`nonCcc` / `safeMode` / `imBridge` / `trajectoryConstraint`（轨迹 `tools` 白名单）/ `alwaysDeny` / `containerFsReplaced` / `safeBash`；
- 轨迹 `trajectory.json` 的 `tools` 白名单（按工具名收窄）；
- `ALWAYS_DENY_TOOLS` 等隐藏表。

一个 `safe_bash` 吸收 N 个能力后：

- 轨迹白名单给出 `safe_bash` = **全部被吸收能力一起给**（粒度从工具级降到「全给/全不给」）；
- `im-bridge` 的轨迹级可见（路由点名才可见）无法用工具名表达；
- 写路径白名单（`writes`）、`msm` 的 `msms` 白名单等是否仍成立，要逐条确认。

⇒ **必须新增一层「命令级」权限**：例如 `trajectory.json` 增加 `commands` 白名单（缺省=按旧的 `tools` 语义推？需拍板），`imBridge` 源改为运行期命令 gate（未点名时 `safe_bash im …` 返回拒绝），未授权命令默认拒绝（fail-closed），并做变异检验（只给 `safe_bash` 不给 `im` 命令 → `im send` 必拒）。

### 3.2 写类别与逐路径守卫

`guards.ts` 的 `WRITE_TOOLS` / `isWriteTool(toolName, action)` / `extractPathArg` / 黑名单 / 治理文件保护 / 凭据硬名单 / mech-registry 聚合档保护 / 轨迹 `writes` 白名单，全部依赖「工具名 + action」。safe_bash 的现有做法是**每个路径操作数自己调 `decideGuard({toolName:'safe_bash', action: …})`** 并做 realpath+symlink 检查。

新命令要全部接入同一套规则。建议把 `registry.ts` 从「命令表」升级为**命令元数据表**：`{ name, usage, summary, write, pathArgSpec }`，守卫从元数据派生，避免手写第二份清单（单真相源）。没有这一步，新加写命令（如 `git commit`、`skill create`、`localstore set`）就是静默旁路。

### 3.3 发现成本与 help 两层

- tool description 每轮注入；当前 safe_bash description 列 15 条命令。**若将 60+ 子命令平铺进 description，会膨胀到几千 token，抵消合并收益**（合并 14 个工具的 schema 本来能省 token）。
- 需要两层：`help`（总表，短）＋ `help <command>`（用法细节）；description 只保留命令名总览 + 一行提示。
- Phase 0 先量一次「合并前工具 schema token vs 合并后（描述 + help 约定）token」，作为是否值得吸收的判据。

### 3.4 双轨与迁移

每个工具先并存一版（旧 tool 仍在、新命令可用），真机验收通过后再移除旧 tool，并同批更新：

- 系统提示词 / skills 里的工具名引用；
- 轨迹 `trajectory.json` 白名单；
- 测试、`README.md`、`docs/`；
- `verify-installed` 字面量。

> ⚠️ 挂账提醒：v1.152.0 已把 `container_fs` 恒隐，但仓内外大量文字仍在提 `container_fs`（README、skills、系统提示示例等）—— 吸收其它工具时应一并清点，避免累积同名漂移。

---

## 4. 建议的推进顺序

| 阶段 | 内容 | 验收要点 |
|---|---|---|
| **Phase 0（机制，不新增命令）** | ① 命令级权限/白名单（含 `imBridge` 轨迹级 gate 的命令版）② registry 命令元数据表 + 写守卫接入 ③ `help <command>` 两层 ④ token 成本实测 | 变异检验：只给 `safe_bash` 而 `im` 命令未授权 ⇒ `im send` 拒；写命令在 `writes` 白名单外 ⇒ 拒；`msm` 仍按 `msms` 白名单 |
| **Phase 1（只读、无状态、纯文本；P1 的第一半）** | `dashboard health\|time\|diag` → `praxis […]` → `ontology check\|explain\|verify\|review\|compliance` → `git status\|log\|diff` → `msm <name>` ／ `msm --help` → `trajectory list\|show\|uid\|resident\|cro-guide` → `localstore list\|get\|show\|doc` | 真机：同一条 shell 语法完成原先工具的动作；description 不膨胀 |
| **Phase 2（写/管理/投递；P2 与 P1 的第二半）** | `git commit\|push\|pull`、`ontology init`、`skill create`、`localstore set\|unset`、`admin config …`／`admin msm …`、`trajectory create\|use\|archive\|rebuild\|send-now\|send-later`；`im-bridge`（若决定吸收，须先完成命令级 gate） | 写守卫逐条变异；`im` 未授权必拒；`mech-registry` 只能经 admin 写 |
| **Phase 3（条件/不做）** | `browser_slot` 非图像动作（可选评估）；**`diagram` 与 `shot/zoom` 明确不吸收**（除非给 safe_bash 加附件输出）；`container_admin` 文档面可前移 | 需 owner 对 Q3 拍板 |

---

## 5. 要你定的六问（明天看时各一个字即可）

1. **Q1 目标优先级**：你要的是「减少工具个数（省 schema token）」还是「统一 bash 语汇（模型只学一种操作语言）」？两者都从合并受益；但若 description 膨胀可能反噬上下文成本 → **默认：先量 token，再决定平铺还是两层 help**。
2. **Q2 命令级白名单**：是否同意在 `trajectory.json` 引入 `commands` 白名单（否则轨迹 `tools` 白名单在合并后失去粒度）？**默认：同意引入；缺省 = 旧工具被吸收后对应命令自动沿用原有工具级许可。**
3. **Q3 图像能力去留**：是否同意 `diagram` 与 `browser_slot`（尤其 `shot`/`zoom`）**保持独立工具**不改？**默认：保持独立**（safe_bash 当前输出模型装不下图片块）。
4. **Q4 旧工具收尾**：每个被吸收工具是「并存一版后删」还是「长期保留只读兼容」？**默认：并存一版 + 真机验收后删**（与 v1.152.0 `container_fs` 的处理同款）。
5. **Q5 `msm` 去留**（见 §2.5）：默认 = **保留 `msm` 独立工具**（两种模式都要用；不塞进 `safe_bash` 内建命令）；若你坚持吸收，选「命令表分栏＋命令级白名单＋先定安全模式可见性轴」那条。
6. **Q6 改名 `safe_bash` → `serenity_bash`**（见 §2.6）：默认 = **不单独改名，并入吸收 Phase 0 与 msm/可见性定案同批硬切（无别名）**；若想现在改，我就单独发一版（同样全量硬切）。

---

## 6. 证据指针（全部可从源码复算）

- 现有实现：`docs/safe-bash-design.md`；`hooks/dsh-serenity-hooks/src/tools/safe-bash/{registry,service,parse,translate,index}.ts`；`src/seams/guards.ts`（`computeVisibilitySources` 六源＋`containerFsReplaced`＋`safeBash`）；`src/kernel/invariant.ts` `REGISTERED_TOOLS`；`src/host/contract.ts`。
- 各工具动作面（逐个取自源码常量，不是转述）：
  - `src/trajectory/core.ts` —— `COGNITIVE_TRAJECTORY_ACTIONS` **11** 项
  - `src/browser/service.ts` —— `SLOT_ACTIONS` **30** 项
  - `src/tools/git/service.ts` —— `GIT_ACTIONS` **6** 项
  - `src/tools/kit/service.ts` —— `KIT_ACTIONS` **3** 项（health/time/diag）
  - `src/tools/container-admin.ts` —— `ADMIN_ACTIONS`：config **6** ＋ msm **6**
  - `src/tools/localstore/index.ts` —— 6；`src/tools/skill-creator.ts` —— 6；`src/tools/im-bridge.ts` —— 5；`src/tools/praxis.ts` —— 4 节；`src/tools/ontology-eng.ts` —— 6 命令；`src/tools/diagram.ts` —— 1；`src/tools/msm/index.ts` —— name/args/inspect。
- 权限按工具名的证据：`src/seams/guards.ts` `computeVisibilitySources`（六源 `deny` 全是工具名；`imBridge` 源 `deny:['im-bridge']`；`trajectoryConstraint` 源 `REGISTERED_TOOLS.filter(n => !allowed.has(n))`）＋ `src/trajectory/policy/rules.ts`（`tools` 白名单）；`src/im/guard.ts:183`（`e.name === 'im-bridge'`）。
- 本轮（v1.152.0）已做：`container_fs → safe_bash`（`containerFsReplaced` 恒隐 + `safeBash` 安全模式可见性互换 + cwd 固定 CCC 根）；CCC 会话 `systemPrompt.suppressRuntimeContext()`（可选 runtime-context 条目撤销，required 的 `working-directory:current` 保留）。
