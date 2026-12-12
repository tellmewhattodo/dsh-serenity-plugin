# DSH 0.3.0-rc.1 对 dsp（dsh-serenity-plugin）的适配调研

> 体例照 [`dsh-0.2.0-rc.1-adaptation-plan.md`](./dsh-0.2.0-rc.1-adaptation-plan.md)。
> **本文件是"调研报告"，不是"已实施"**。实施结果与发布细节的单一真相源仍是 `CHANGELOG.md`。
> 会话侧指针：CCC `AGENT_SESSIONS/2026-08-24--S142--.../SESSION.md`（续 546／547）。
>
> **本版（v2）基于 `0.3.0-rc.1` 全量重写**，v1（2026-12-11，基于 `0.3.0-alpha.1`）有两处实质遗漏，
> 已在 §12 逐条登记。**⛔ 不要读 v1 的结论套用到 rc.1**。

| 项 | 值 |
|---|---|
| **调查时刻** | 2026-12-12 21:4x~22:0x |
| **调查对象** | **`0.3.0-rc.1`** |
| **npm 标签现状** | 🔴 `latest` = **`0.2.2-rc.5`（尚未升到 0.3.0）** ｜ `next` = `0.3.0-rc.1` ｜ `alpha` = `0.3.0-alpha.1` |
| **本机运行** | `0.2.2-rc.1` |

### 0.1 「0.3.0-rc.1 是否正式发布了？」—— 三个问题必须分开答

> 这一节回答 owner 2026-12-12 22:0x 的追问。**混着答会得出相反结论**，所以分三行。

| # | 问题 | 答案 | 证据（可复算） |
|---|---|---|---|
| ① | **发出来了吗**（published） | ✅ **发了** | ① packument 的 `time` 表有该版本条目；② `versions` 表含它；③ **tarball HTTP 200**，`last-modified: 2026-12-12 11:59:13 GMT`（**北京时间 19:59**）；④ 版本 manifest 可单独取到（`/@deepseek-ai/dsh/0.3.0-rc.1` 返回 200） |
| ② | **是默认版吗**（`latest`） | ❌ **不是** | `dist-tags.latest = 0.2.2-rc.5`（三次查询一致） |
| ③ | **在预发布通道吗** | ✅ 在 `next` 上（`alpha` 仍是更早的 `0.3.0-alpha.1`） | `dist-tags.next = 0.3.0-rc.1` |

⇒ **一句话：0.3.0-rc.1 已经正式发布到 npm 了，只是还没被指定为 `latest`。**

🔴 **「发布了」与「是 default」是 npm 上两个独立开关**，这正是容易混淆的地方：
`npm publish` 让版本**进入 registry**（①），
`npm dist-tag add` 才让它**成为某个标签的目标**（②③）。
⇒ 现在任何人 `npm i @deepseek-ai/dsh@0.3.0-rc.1` **都能装到真东西**；
但 `npm i @deepseek-ai/dsh` 装到的仍是 0.2.2-rc.5。

⚠️ **对"rc"这个词的准确理解**：`rc` = release candidate（候选发布版），
**它是正式发布的一种**（真版本号、真 tarball、真可安装），**不是"私下预览"**。
与 `alpha` 的区别不在"发没发"，在**成熟度承诺**。⇒ 所以"rc1 有没有正式发布"——
**按 npm 的语义，它有。**

### 0.2 「那它为什么还不是 `latest`？」—— 三条读数，一条推断

> 回答 owner 2026-12-12 22:0x 的追问。**先说一条：那个最直觉的答案是错的。**

❌ **"因为 rc 不能当 latest"是错的。** 反例手边就有：
**当前的 `latest = 0.2.2-rc.5` 本身就是个 rc。**
⇒ 这条仓库**一贯用 rc 当 `latest`**，所以"它不是正式版所以不能当 latest"这个解释不成立。

**第一条读数：时间。它才发了两小时。**

| 版本 | tarball `last-modified`（UTC） | 北京时间 | 距今（22:07 时） |
|---|---|---|---|
| `0.2.2-rc.5`（**当前 latest**） | 2026-11-18 13:17:25 | 11-18 21:17 | **≈24 天** |
| `0.3.0-alpha.1` | 2026-12-11 14:07:09 | 12-11 22:07 | ≈24 小时 |
| **`0.3.0-rc.1`** | **2026-12-12 11:59:13** | **12-12 19:59** | **≈2 小时** |
| `0.3.0-rc.2` | — | — | **不存在（HTTP 404）** |

⇒ **rc.1 发布约两小时后 `latest` 仍指向 rc.5**，这在任何放量节奏里都是**正常状态**，
**不构成任何异常**。`latest` 不是 `publish` 的自动伴随物，它是一次**单独的、由人做的提级动作**。

**第二条读数：整个 0.3.0 线都在 `next` 上，不是这一个包落下。**

| 包 | `latest` | `next` |
|---|---|---|
| `dsh`（CLI） | `0.2.2-rc.5` | **`0.3.0-rc.1`** |
| `dsh-agent` | `0.1.0-rc.6` | **`0.3.0-rc.1`** |
| `dsh-tools` | `0.0.1-rc.1` | **`0.3.0-rc.1`** |
| `dsh-base` | `0.0.1-rc.1` | **`0.3.0-rc.1`** |
| `dsh-session-data` | `0.2.3-alpha.4` | **`0.3.0-rc.1`** |

⇒ **这是"整条线先挂 next 预热"的一致动作**，不是某个包漏改。
⚠️ 同时注意各包 `latest` 停在**互不相同**的旧版本上（`0.0.1-rc.1` / `0.1.0-rc.6` / `0.2.3-alpha.4`）
—— 说明**各包的 `latest` 本来就不同步**，它们是各自独立提级的。
⇒ 所以"rc.1 不是 latest"这件事的关键含义是：**0.3.0 这一代还没被宣布为默认**，
而不是"这个版本有问题"。

**第三条读数：`rc.1` 之后没有 `rc.2`。**

`0.3.0-rc.2` 的 tarball **HTTP 404** ⇒ 现在没有"rc.1 已被后续版本取代"的迹象。
若日后出现 rc.2，那才是"rc.1 被判为不够格"的证据。

**⇒ 推断（标明这是我的推断，⛔ 不是发布方声明）：**
`latest` 还停在 0.2.2-rc.5，最可能是**0.3.0 这条线还在预发布阶段（`next` 通道），
官方尚未宣布 0.3.0 为默认版本**。提级到 `latest` 的时机通常是：
① 该线**再出几个 rc 收口**，或 ② **出 0.3.0 正式版**（去掉 `-rc.1`）。

🔴 **诚实边界（⛔ 别把它当已知）**：**发布方为什么还没提级，没有任何公开声明可查**。
我查过的东西里**没有**一句官方说明"为什么不提 latest"。
⇒ 上面那条只是**从时间线与标签形态反推的最可能解释**，不是事实。
⚠️ 尤其**不能**从"还没 latest"推出"这个版本不稳定/有已知问题" —— 本报告**没有任何证据**支持那个说法
（而且 24 小时前 alpha.1、约 26 小时前 rc.1 的连续发布，读起来更像**正常推线**，不是救火）。

**⇒ 对我们实际意味着什么（这才是要行动的部分）**：

| 结论 | 后果 |
|---|---|
| 0.3.0 **不是默认版** | 本机 `npm i @deepseek-ai/dsh` **不会**自动升上去 ⇒ 不会被动打断会话 |
| 但它**可以主动装** | 想验 0.3.0，随时 `npm i @deepseek-ai/dsh@0.3.0-rc.1`（或 `@next`） |
| `latest` 何时动**不可预知** | ⛔ **不要**把计划押在"等它变 latest"上；也别等它变了才发现没准备 |

⇒ 这正是 §9 倾向「**只做 P0（工具）**」的第三条理由：
**提级时机不在我们手里，而 P0 无论它哪天提级都用得上**（工具修好了，验什么版本都更快）。

---

## 0. 摘要

| 项 | 结论 |
|---|---|
| **准入判定** | 🟡 **不阻断，但"大变化"是真的 —— 它不在 API 签名上，在包结构上** |
| **最大变化（v1 漏掉）** | 🔴 **会话存储被拆成 5 个包**：`dsh-session`（只剩类型）＋ `dsh-session-data` ＋ `dsh-session-store` ＋ `dsh-session-data-persisted` ＋ `dsh-session-persistence`。新增服务 `sessionData`。（§4） |
| **必改（真断裂）** | 🔴 `PromptAssembly.systemUpdates` 变**必填** ⇒ `seams/bootstrap.ts` **四处** `as PromptAssembly` 会类型报错（§5.1） |
| **必先修（工具）** | 🔴 `typecheck-host 0.3.0-rc.1` **当场失败**，且**不是宿主的错**：基准 tsconfig 里硬编码了 `lib/types/index.d.ts`，而 0.3.0 客户端类型搬进 `lib/types/client/`（§3.1） |
| **行为风险** | 🟡 `PromptSection` 的 `replacement`/`retirement` —— **rc.1 上依然存在**（不是 alpha 期临时形态）（§5.2） |
| **零断裂面** | ✅ 4 个运行时值符号 ／ `inject` 10 个服务名 ／ `PreToolDecision`+`PostToolDecision` 四 kind ／ `resume()` 三键 ／ `ToolGuard` 协变安全 |
| **工作量** | 🔴 **小**：`src/` **2 个文件约 30 行**；成本几乎全在**工具侧 P0** |
| 🆕 **Node 引擎门槛** | 🔴 `engines.node` 从 **`>=24.9.0`** 跳到 **`^24.22.3 \|\| >=26.13.1`** ⇒ **不是"升级 dsh"而是"先升 Node"**（§4.4） |
| **时机** | 0.3.0 **仍不是 `latest`**（`latest=0.2.2-rc.5`）⇒ 本机不会自动升上去；适配可以**从容做**，⛔ 不必抢在 rc 阶段盲改 |
| **需 owner 拍板** | A142（§9）：动手时机 |

**一句话（比 v1 更准的一句）**：0.3.0 的"大变化"是**把会话存储从一个包拆成五个包、并把存储从 `dsh-session` 里剥离出去**。这件事对我们**当前代码几乎零冲击**（我们只用 `dsh-session` 的类型和 `deriveEventMessage`，不碰持久化实现），但它**改变了"`sessions` 服务由谁提供"这个前提** —— 而这正是我们 `inject` 的第三项。冲击是**未来的**，不是现在的。

🔴 **而"还没变 `latest`"这件事本身是一个有价值的前提**：它意味着
① 现在动手改 `src/`，**没有任何真机回报**（本机跑不到 0.3.0）；
② 真正决定性的读数（§5.2 的 `replacement` 写入频率）**在升级之前拿不到**；
⇒ 这正是 §9 倾向「只做 P0（工具）」的现实理由，而不只是"风险小"。

---

## 1. 需求与来源

**owner 令（2026-12-12 21:47，逐字）**：

> 「0.3.0-rc1 有了，但还没有变成next，根据这个变更修正报告，据说有大变化」

**owner 澄清（2026-12-12 21:5x，逐字）**：

> 「修报告就行，还不是latest」

⇒ 三件：① 按 rc.1 修正报告 ② 核实"大变化"是什么 ③ 补上 v1 的遗漏。

🔴 **一条已澄清的读数（⛔ 别再当分歧）**：owner 第一句话里的「next」指的是 **`latest`**；
他用第二句**逐字确认**了这一点。实测两面：

| 标签 | 值 | 说明 |
|---|---|---|
| `latest` | **`0.2.2-rc.5`** | 🔴 **还没升上去** —— 这就是「还不是 latest」 |
| `next` | **`0.3.0-rc.1`** | 已经在 next 上 |
| `alpha` | `0.3.0-alpha.1` | 更早的预览位 |

⇒ **两个说法都对，只是指的不是同一个标签**。本报告按 `latest` 的口径理解 owner 的语境：
**0.3.0 尚不是默认版本，本机也不会自动升上去**。
⚠️ 这条**不改变任何技术结论**，但必须写清楚 —— 否则下一个读者会以为这里有过一次事实冲突。

---

## 2. 范围与边界

**管**：dsp 的宿主契约面 ／ 类型面 ／ 运行时绑定面 ／ 包依赖面。

**不管**：osp 侧（已归档）｜不改 DSH（D4）｜**本机宿主升级**（会打断所有会话，是 owner 的动作）。

---

## 3. 取证方法与正控

| 步 | 做法 | 读数 |
|---|---|---|
| 1 | 版本面（dist-tags 端点，**查两次**） | `next=0.3.0-rc.1`／`latest=0.2.2-rc.5`／`alpha=0.3.0-alpha.1` |
| 2 | `host-fetch 0.3.0-rc.1` | **43 包**（与 0.2.2-rc.1 同数） |
| 2b | 🔴 **补抓依赖面**（见 §4.2） | **+8 → 51 包** |
| 3 | rc.1 vs alpha.1 对称 diff | **44 文件 872+/871−，几乎全是 `package.json` 版本齐步走**；代码面只 3 处微动 |
| 4 | 0.2.2-rc.1 vs rc.1 对称 diff | **855 行 stat**（剔 `src/`、`*.map`、README） |
| 5 | import 面按值/类型分类（判据 48） | **只 4 个值符号** |

**正控（防"没找到 ≠ 不存在"）**：
- `defineTool` 在 `dsh-tools/lib/types/registry.d.ts` **零命中**，全包 grep **22 处**
  ⇒ 单文件未命中**不构成删除证据**。本报告所有"仍在"都走**全包 grep**。
- `ToolExecution` 的原所在 `executor.d.ts` 整份删除，但类型**搬进 `contracts.d.ts:292`**。
- `dsh-session-data` **不在** host-fetch 的 43 包基准集里，但 npm 上**真实存在**（有 rc.1）
  ⇒ **"抓不到"与"不存在"是两件事**（§4.2，这是 v1 最大的漏）。

### 3.1 🔴 必须先修工具：基准 tsconfig 硬编码了 0.2.x 的类型路径

`typecheck-host 0.3.0-rc.1` 报：

```
node: 派生 paths 指向缺失目录（2 条）: @deepseek-ai/dsh-client-ui-slots, @deepseek-ai/dsh-client-ui-primitives
  说明 _tmp/host-0.3.0-rc.1/ 解包不全 → 补跑: dsp-develop host-fetch 0.3.0-rc.1 <pkg...>
```

🔴 **那条建议是错路。** 两个包**内容完整**（各 38 个文件俱在），`host-fetch` 也报 `失败 0`。
**真因链**：

| 层 | 事实 |
|---|---|
| 1 | `hooks/client/tsconfig.json:29,37` **硬编码**了 `.../lib/types/index.d.ts`（本机 0.2.2 的布局） |
| 2 | `hostPackagesFromTsConfig()` 只从 `paths` **提取包名**，不读 `package.json` |
| 3 | `runHostTypecheckHalf()` 的存在性检查拿**那条硬编码路径**去 `existsSync` ⇒ 0.3.0 下不存在 |
| 4 | 而两个包自己的 `package.json` **已写明** `"types": "lib/types/client/index.d.ts"` —— 我们没读它 |

⇒ **修法**：派生 paths 改为**从 `package.json` 的 `types`（或 `exports.types`）解析入口**，
⛔ 不假设 `<pkg>/lib/types/index.d.ts`。这是 `scripts/dsp-develop.ts` 的独立修复（**不发版**，`scripts/` 被 gitignore）。

🔴 **判据（这一条比修复本身更值钱）**：**工具失败时给的修复建议，本身也是读数，也要被检验。**
这次的建议（"补跑 host-fetch"）会让人**重复抓同一批包并再次失败**，且每次失败都"看起来像宿主缺包"。

---

## 4. 🔴 最大变化：会话存储从 1 个包拆成 5 个包（v1 完全漏掉）

### 4.1 事实

`dsh-agent/package.json`（rc.1）的 devDependencies 里出现了这些**在 0.2.2 上不存在**的包：

```
@deepseek-ai/dsh-session-data              0.3.0-rc.1   ← 新增
@deepseek-ai/dsh-session-store             0.3.0-rc.1   ← 新增
@deepseek-ai/dsh-session-data-persisted    0.3.0-rc.1   ← 新增
@deepseek-ai/dsh-scope                     0.3.0-rc.1   ← 新增（我们已间接依赖）
@deepseek-ai/dsh-typert-protocol           0.3.0-rc.1   ← 新增
@deepseek-ai/dsh-typert-registry           0.3.0-rc.1   ← 新增
@deepseek-ai/dsh-util-values               0.3.0-rc.1   ← 新增
@deepseek-ai/dsh-agent-loop-testkit        0.3.0-rc.1   ← 新增（测试用）
```

**npm 上逐包核实**（dist-tags 端点）：`dsh-session-data`／`dsh-session-store`／
`dsh-session-data-persisted` **三个都有 `next=0.3.0-rc.1`**（且都有 `latest=0.2.3-alpha.4`，说明它们是独立发版线）。

**`dsh-session` 的 `@module` 注释自己承认了这次剥离**（0.3.0 新增，逐字）：

> 「Session definitions: … **This package provides no service: the Session Store plugin provides `ctx.sessions`.**」

⇒ 0.2.2 的 `dsh-session` **既是类型又提供 Service**；rc.1 之后它**只剩类型**，
`ctx.sessions` 的实现搬到了 `dsh-session-store`，存储抽象在 `dsh-session-data`。

### 4.2 🔴 为什么 v1 漏掉了：`host-fetch` 的基准包集本身是"冻结的"

`hostPackagesFromTsConfig()` 从**基准 tsconfig 的 `paths`** 取包名。而 `paths` 是我们
**照着本机 0.2.2 安装写的** ⇒ **包集天然只含 0.2.x 时代存在的包**。
0.3.0 新增的包**在结构上不可能**出现在里面。

🔴 **这是"扫描域 = 我的地面"的又一实例**（D232 同族）：
我上轮报「**43 包与 0.2.2-rc.1 包集对称**」，那个**对称是假的** ——
两边都用同一份 0.2.x 的 `paths` 派生，当然一样多。
**对称不等于完整**：它只证明"两次抓取用同一张清单"，不证明"这张清单覆盖了宿主真实的依赖面"。

**本次处置**：手工补抓 8 个包 ⇒ **43 → 51**。补抓后：
- `sessionData` 服务声明落到 `dsh-session-data/lib/types/data.d.ts:13`；
- `dsh-session-store` 提供 `ctx.sessions` 实现（`sessions: SessionStore` 的类型声明仍在 `dsh-session:30`）。

⚠️ **51 也不是终点**：这是"我照着 `dsh-agent` 的依赖表补的"，**没有**遍历全部 51 包的依赖闭包。
⇒ 真正的"完整包集"应当由**宿主自己的依赖图**算出来，那是 P0 的第二个落点（§8）。

### 4.3 对我们的实际冲击：**现在是零，将来是硬的**

| 面 | 现状 | 判断 |
|---|---|---|
| 我用 `dsh-session` 的类型（`Session`／`SessionSurface`／`UserMessage`） | 仍在，且 `export type { Session } from './session.ts'` | ✅ 零改动 |
| 我用 `deriveEventMessage`（运行时函数） | 仍在 `index.d.ts:24` | ✅ 零改动 |
| 我用 `inject: [..., 'sessions', ...]` | `sessions: SessionStore` 声明仍在 `dsh-session:30`，**服务由 store 插件提供** | ✅ 现在可用 |
| 我用 `dsh-session-persistence`（`import type {}` 占位） | 包仍在 43 包里 | ✅ 零改动 |
| **将来若 `dsh-session-store` 变成可选插件** | 无证据 | 🟡 **登记**：那时 `inject: ['sessions']` 会变成**装载期硬依赖** |
| 新增 `sessionData` 服务 | 我们**没用** | ⚪ 登记，不跟进 |

🔴 **值得记住的一条宿主演进方向**：宿主正在把"**存储实现**"与"**会话定义**"、
以及"**运行态父子关系**"（`parentAgent` → `ownerCtx` 作用域）都**从 API 里剥离成插件/上下文**。
⇒ 我们作为**重度依赖宿主服务的插件**，将来每次升级都要问一句：
**"我 inject 的这个服务，还是宿主核心提供的吗？"**

### 4.4 🔴 **升级的第一道真门槛不是 API，是 Node 引擎**

这条是 2026-12-12 22:0x 补查（回答 owner「是否正式发布」时顺带发现的），**v1/v2 早先都没写**：

| 版本 | `engines.node` | 备注 |
|---|---|---|
| `0.2.2-rc.1`（本机在跑） | **`>=24.9.0`** | |
| `0.2.2-rc.5`（当前 `latest`） | **`>=24.9.0`** | 整个 0.2.2 线都是这个下界 |
| **`0.3.0-rc.1`** | 🔴 **`^24.22.3 \|\| >=26.13.1`** | **下界抬了 `.22.3`，且改成 caret** |

🔴 **这条比 `systemUpdates` 更早咬人**：
`^24.22.3` 意味着 **`24.9.x`～`24.22.2` 全被排除**（caret 在 0.x 上等价于 `>=24.22.3 <25`），
`|| >=26.13.1` 是另一条腿。⇒ **本机若停在 24.x 早期版本，装 0.3.0 会被 engines 挡下**
（`npm` 默认只 warn，**但 `dsh` 自己的 profile 装载器/CI 可能把它当硬门**——这条**未验**，见 §10）。

⇒ **P0-c（新增）**：升级到 0.3.0 之前，先量一次本机 `node --version`，
并确认它在 `^24.22.3 || >=26.13.1` 之内。**未达就先升 Node，而不是先升 dsh。**

⚠️ **诚实边界**：本机 node 版本我**没能直接读到** —— `sys` 白名单不含 `node`／`bash`，
`dashboard diag` 也不报。已知宿主进程的 argv 里是全局安装的 `dsh/lib/bin.js`（PID 见 `ps`），
**命令行不含版本号** ⇒ 仍然推不出 Node 版本。
⇒ **这一格留给落地时读**（`node --version`，或升级脚本自己在引擎检查处报错时看文案）。

---

## 5. 断裂清单

### 5.1 🔴 必改：`PromptAssembly.systemUpdates` 变必填（rc.1 确认仍在）

```ts
export interface PromptAssembly extends PromptPresentation {
  systemUpdates: (retry: boolean) => readonly SystemUpdate[];   // 🔴 必填
  tools: ToolSchema[];
}
```
（`dsh-system-prompt/lib/types/index.d.ts:159`，rc.1 实测行号）

**我方落点**：`src/seams/bootstrap.ts` **四处** —— `:551` `:557` `:567` `:587`（全部用 `as PromptAssembly`）。

**修法**：

| 方案 | 做法 | 评价 |
|---|---|---|
| **A（倾向）** | 收窄成 `Pick<PromptAssembly, 'tools'>`（或本地 `interface ToolsOnly`） | ✅ 更窄更硬；**0.2.x 与 0.3.0 双档都编译得过** |
| B | 补 `systemUpdates: () => []` | ⛔ **伪造语义**：等于对宿主声明"没有任何系统更新"，而我们根本没参与这条通路 |

### 5.2 🟡 行为风险：`replacement` / `retirement`（**rc.1 依然存在**）

```ts
export interface PromptSection {
  readonly name: string       // 语义：就近作用域 + 该作用域最新注册胜出（⛔ 不再"重名抛错"）
  readonly replacement?: string   // 🆕 文本变更前发这条通知
  readonly retirement?: string    // 🆕 该名不再有可见注册时发退役通知
}
```
（`index.d.ts:81,88`，rc.1）

| 维度 | 0.2.2 | 0.3.0-rc.1 | 影响 |
|---|---|---|---|
| 重名 | **throw** | 就近+最新胜出，不抛 | 🟡 "靠抛错发现重名"这个保护没了 |
| 文本变更 | 静默替换 | 走 `replacement`，**进会话历史** | 🔴 我方 8 个 section 多为**随 CCC 状态变的 provider** |
| 退役 | 无 | `retirement` 字面通知 | 🟡 条件性 section（如 `Serenity Localstore`）翻转即一条通知 |

🔴 **诚实边界**：本报告**只到代码级/类型级**。`replacement` 的**实际写入频率**必须真机首读。
**rc 落地后第一件要读的**：会话日志里 `system/message` 的条数（若每轮一条 ⇒ 立刻要治）。

### 5.3 ✅ `ToolExecution` 搬家但仍在

`executor.d.ts` 整份删除（`=> /dev/null`），但类型定义在 **`contracts.d.ts:292`**，
由 `index.d.ts:8` import ＋ `export * from './contracts.ts'` re-export ⇒ **可达性未变**。
同批删掉的 `ToolExecutor`／`setExecutor`／`ToolActivationContext`，我方**零使用**。

### 5.4 ✅ `ToolGuard` 协变放宽

0.3.0-rc.1：`(execution) => string | ToolGuardDenial | undefined`（原 `string | undefined`）
⇒ 我们返回 string/undefined **仍在联合内**，无需改。

### 5.5 ✅ `PreToolDecision` / `PostToolDecision` 四 kind 逐字未变

`allow`／`deny`／`cancel`／`ask` 四支字段一致（`contracts.d.ts:433-469`）。

### 5.6 ✅ `resume()` 三键仍在

`parentAgent` 被删，但**我方不用**（`trajectory/session.ts:427,442` 只传 `resumeSessionId`/`setup`/`agentOptions`）。
`roots()`／`isOwnedBy()` 同删，我方零命中。
⚠️ 方向性登记：宿主把运行态父子关系改成 **`ownerCtx` 作用域**，将来做子代理归属**不能再靠 `parentAgent`**。

### 5.7 ✅ `dsh-session` 对外面收窄（详见 §4）

被判删导出：`SessionPreparation`／`foldSurface`／`canonicalHeader`／`headerEquals`／`foldRequestHeader`
—— 我方**全零命中**。我方要的四个全在。

### 5.8 🟡 `dsh-agent-loop` 的 `agents` 配置键 = `z.never()`

我方没用（续 537 已从 `inject` 移除 `agentLoop`）。与宿主"agent 创建彻底收进 `ctx.agents`"同一条演进线。

---

## 6. 零断裂面的机械证据

### 6.1 运行时值符号：只有 4 个

| 值符号 | 包 | rc.1 状态 | 证据 |
|---|---|---|---|
| `defineTool` | `dsh-tools` | ✅ | `src/schema.ts:559` ＋ `lib/index.js` 导出表 |
| `createUserMessage` | `dsh-llm` | ✅ | `lib/types/message.d.ts`（声明逐字未变） |
| `deriveEventMessage` | `dsh-session` | ✅ | `lib/types/index.d.ts:24` |
| `z` | `schemastery` | ✅ | 包仍在集内 |

其余 **115 处** `@deepseek-ai/*` 全是 `import type` ⇒ 编译期擦除。

### 6.2 `inject` 十个服务名：全部仍在（rc.1）

`tools`(`dsh-tools:26`) ／ `webServer`(`dsh-host-webserver:32`) ／ `sessions`(`dsh-session:30`) ／
`shellEnv`(`dsh-shell-env:17`) ／ `skills`(`dsh-skill:214`) ／ `agents`(`dsh-agent:22`) ／
`systemPrompt`(`dsh-system-prompt:14`) ／ `sessionProjections`(`dsh-session-projection:26`) ／
`settings`(`dsh-settings:27`) ／ `web`(`dsh-web:17`)。

### 6.3 `ToolsService` 方法面

| 方法 | 0.2.2 | rc.1 | 判定 |
|---|---|---|---|
| `register(tool): () => void` | ✅ | ✅ | **disposer 契约未变**（`index.ts:645` 依赖它） |
| `restrict` / `guard` | ✅ | ✅ | 未变 |
| `get(name, scope?, toolSet?)` | 三参 | **两参** | ✅ 我方只传两参 |
| `getAll(scope?)` | ❌ | ✅ 新增 | 未用 |

---

## 7. 声明面（`VERIFIED_HOST_BANDS`）

现状（`src/host/contract.ts:461`）：

```ts
{ floor: '0.1.7-rc.1', ceiling: '0.2.0' },
{ floor: '0.2.0-rc.1', ceiling: '0.3.0' },
{ floor: '0.2.1-rc.1', ceiling: '0.3.0' },
```

`0.3.0-rc.1`：手写比较器判 **PASS**（落在第三档，且预发布 < `0.3.0` 正式版），
但**真 semver 门**下 `^0.2.1-rc.1` **不满足**（预发布只放行同 `major.minor.patch`）
⇒ 与 D98／D99 完全同族（**两个判据给出相反答案**）。

⇒ **要真支持 0.3.0 必须新增** `{ floor: '0.3.0-rc.1', ceiling: '0.4.0' }`。
⚠️ **rc.1 现在就可以加了**（v1 说"等 rc"，rc 已到）。但注意：**加档 = 声明"我们验证过"，而 §10 说我们没真装载过**。

---

## 8. 工作量与优先级（修订）

| # | 项 | 文件 | 量 | 何时 |
|---|---|---|---|---|
| **P0-a** | 派生 paths 改读 `package.json` 的 `types`/`exports.types` | `hooks/client/tsconfig.json` ＋ `scripts/dsp-develop.ts` | 中（~50 行） | 🔴 **现在** |
| **P0-b** | `host-fetch` 包集改为**遍历依赖闭包**（⛔ 不只读我们的 paths） | `scripts/dsp-develop.ts` | 中 | 🔴 **现在**（否则下次仍会漏新包） |
| 🆕 **P0-c** | **量本机 `node --version`**，确认落在 `^24.22.3 \|\| >=26.13.1` 内（§4.4） | — | **一行读数** | 🔴 **升级 dsh 之前**（未达则先升 Node） |
| **P1** | `as PromptAssembly` → `Pick<…,'tools'>` | `seams/bootstrap.ts` | **小（4 处）** | **0.3.0 进 `latest` 前**（现在改没有真机回报） |
| **P2** | `VERIFIED_HOST_BANDS` 加 `0.3.0-rc.1` 档 | `host/contract.ts` | 小（1 行） | 与 P1 同批 |
| **P3** | `package.json` peerDependencies 加 `^\|0.3.0-rc.1`（17 行） ＋ **新增 8 个包**（§4.1） | `package.json` | 中 | 与 P2 同批 |
| **P4** | 真机首读：`systemUpdates`/`replacement` 写入条数 | — | 观测 | **升级到 0.3.0 后第一件** |

🔴 **P0-b 是 v1 完全没有的一项**，而它是 §4.2 那个漏的**根因修复**：
只修 P0-a（学会读 `types`）能让 typecheck 跑起来，但**新包仍抓不到** ⇒ 类型面还是只看得到 0.2.x 的包。

---

## 9. 需 owner 拍板（A142，已按 rc.1 更新）

| 项 | 内容 |
|---|---|
| **用途** | 决定 0.3.0 这条线**现在动到哪一步** |
| **事实底数** | rc.1 在 `next` 上、**`latest` 仍是 0.2.2-rc.5**（owner 已确认"还不是 latest"）；必改仅 1 处（4 行）；P0 两项都是**工具问题**、不发版；真机验证**未做**（本机仍 0.2.2-rc.1，且**在 0.3.0 进 latest 前也做不到**） |
| **选项** | ① 全做（P0~P3）② 只做 P0（工具）③ 全等 `latest` |
| **我的倾向** | **②**：P0-a/P0-b **不发版、不动 `src/`、零风险**，且不修它升级那天会先花时间在"以为宿主缺包"上；P1~P3 碰 `src/` 与声明面，而**它们的效果在升级之前无法验证** ⇒ 应当与真机升级同批，而不是现在盲改 |
| **要你一个字** | `①` ／ `②` ／ `③` |

> 🆕 **P0-c 已并入 P0 组（§8）**：升级前先量 `node --version`。它不改任何代码，
> 但它**可能是真正挡住升级的那道门**（§4.4），而"以为宿主坏了"的排查会从这里开始。

---

## 10. 诚实边界（**本报告没有证明的事**）

1. **⛔ 没有真机验证**。全程只读类型/源码，**没在 rc.1 上真装载过 dsp**。
2. **⛔ `typecheck-host 0.3.0-rc.1` 未跑绿** —— 被 §3.1 的工具问题挡住。
   ⇒ "类型面零断裂"只对**我方实际使用的符号**成立，**没有全量 tsc 那个读数**。
3. **⛔ 包集 51 不是完整的** —— 我按 `dsh-agent` 的依赖表补了 8 个，**没算依赖闭包**（§4.2）。
4. **⛔ `replacement`/`retirement` 的真实写入形态未验**（§5.2）。
5. **📌 未覆盖面**：`src/client/**` 5 个组件的渲染 API（`PropsRuntime`／`InputActions`／`InjectFace` 等）
   —— 只确认了包与类型文件存在，**没有逐字段对账**。而 0.3.0 **恰恰大改了 client half**
   （`lib/types/client/` 重构 ＋ 大量 `.module.css` 被删），**这一面风险不低，0.3.0 进 `latest` 前应单独补一轮**。
6. **⛔ 结论有保质期**：全部读数**只在 `0.3.0-rc.1` 上成立**。rc.2／正式版发布后要**重新付证据钱**
   （container `cognition-law`：结论会走，条件不走）。
   ⚠️ 本轮**已实测过一次这条**：v1（alpha.1 时写的）漏掉了整个包结构重组 —— 版本一动，结论就换代。
7. **⛔ 本机 `node --version` 没读到**（§4.4）。`sys` 白名单不含 `node`／`bash`，`dashboard diag` 也不报。
   ⇒ `engines.node` 那条门槛是**从包元数据推出来的**，**不是本机实测**。落地时第一行就该量它。
8. **⛔ "engines 会不会硬挡"未验**：npm 默认只 warn，但 `dsh` 自己的装载器是否把 `engines` 当硬门，
   本轮**没有证据**。⛔ 别把"npm 会 warn"当成"能装上"。

---

## 11. 附：取证产物

| 产物 | 路径（`_tmp/`，gitignore，用完即弃） |
|---|---|
| rc.1 vs alpha.1 对称 diff | `_tmp/diff-030rc1.stat`（44 文件，几乎全是 package.json） |
| 0.2.2-rc.1 vs rc.1 对称 diff | `_tmp/diff-022rc1-030rc1.stat`（855 行） |
| 宿主快照（完整 51 包） | `_tmp/host-0.3.0-rc.1/` |
| alpha.1 快照（对比用） | `_tmp/host-0.3.0-alpha.1/` |
| dist-tags 读数 | `_tmp/dsh-disttags-2.json`／`-3.json`（两次一致） |

---

## 12. v1（alpha.1 版）的两处实质遗漏 —— 逐条登记

| # | v1 说了什么 | 实际 | 为什么错 | 教训 |
|---|---|---|---|---|
| 1 | 「**43 包与 0.2.2-rc.1 包集对称**」⇒ 隐含"包结构没变" | 0.3.0 **新增至少 7 个包**，会话存储拆成 5 个 | 对称是**假的**：两边都用同一份 0.2.x 的 `paths` 派生 ⇒ **同源必然同数** | 🔴 **「A 与 B 对称」只能证明"用了同一把尺"，不能证明"尺量全了"**。要证明"完整"，尺子的定义必须**不来自被测对象的历史** |
| 2 | 「最大变化是 `systemUpdates` ＋ replacement/retirement」 | 那只是**其一**；更大的变化是**包结构重组** | 扫描域（基准 tsconfig 的 paths）**在结构上不可能**看到新包 | 同 D232／D338：**扫描域覆盖缺陷域** |

⚠️ 两条**都已写进 §4.2 与 §8 P0-b**，并以 **P0-b 作为根因修复**（⛔ 不只是"补下这份报告"）。
