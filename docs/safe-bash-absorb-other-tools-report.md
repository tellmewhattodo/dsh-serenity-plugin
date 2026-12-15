# safe_bash 能力吸收报告：ACC 其它工具能否交还给 bash 语义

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

## 5. 要你定的四问（明天看时各一个字即可）

1. **Q1 目标优先级**：你要的是「减少工具个数（省 schema token）」还是「统一 bash 语汇（模型只学一种操作语言）」？两者都从合并受益；但若 description 膨胀可能反噬上下文成本 → **默认：先量 token，再决定平铺还是两层 help**。
2. **Q2 命令级白名单**：是否同意在 `trajectory.json` 引入 `commands` 白名单（否则轨迹 `tools` 白名单在合并后失去粒度）？**默认：同意引入；缺省 = 旧工具被吸收后对应命令自动沿用原有工具级许可。**
3. **Q3 图像能力去留**：是否同意 `diagram` 与 `browser_slot`（尤其 `shot`/`zoom`）**保持独立工具**不改？**默认：保持独立**（safe_bash 当前输出模型装不下图片块）。
4. **Q4 旧工具收尾**：每个被吸收工具是「并存一版后删」还是「长期保留只读兼容」？**默认：并存一版 + 真机验收后删**（与 v1.152.0 `container_fs` 的处理同款）。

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
