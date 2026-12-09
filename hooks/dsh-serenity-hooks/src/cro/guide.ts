/**
 * cro/guide.ts — CRO 编写指南（**ACC 内置**，S142 §7.8，2026-09-19）
 *
 * ## 为什么指南在 ACC 而不在 CCC（所有者令）
 *
 * 所有者 2026-09-19：「**ACC 内置，整个机制属于 ACC，CCC 是用户**」。
 * ⇒ 契约 / 调度 / 执行 / 状态暴露 / 容错 / **编写指南** 全在 ACC；
 *   CCC（用户）只负责**写那段程序**。
 *
 * ## 🔴 单真相源纪律（本文件的核心约束）
 *
 * 指南**不复制**契约条款，且**样例快照是"派生"而非"手抄"**：
 * {@link CRO_SAMPLE_SNAPSHOT} 由 {@link buildCroSnapshot} **真正装配**出来 ⇒
 * **schema 一变，样例自动跟着变**，不存在"文档里的样例过期"这一失效模式。
 * （本容器栽过多次"第二真相源"，此处用代码结构而不是纪律去防它。）
 *
 * ## 所有者对本指南的两条明示要求（2026-09-19）
 *
 * 1. 🔴 **必须备注：CRO 程序是可自测的；测试通过再把文件名改成正式名**；
 * 2. 🔴 **要一并给出测试用的参数**。
 */

import { buildCroSnapshot, type CroSnapshotInput } from './core.js'

/**
 * 样例快照输入 —— **代表性数据**（不是真实某条轨迹的现状）。
 *
 * 取值刻意让它能演示所有者举的"天亮/有人/非高峰 + 已在干活 + 日志过大"场景。
 * 🔒 **路径与轨迹名一律用中性占位**（`/home/user/workspace`、`<S###>` 式示例），
 * 不写任何真实机器路径或私有会话名 —— 本文件随 npm 包发布（2026-10-14 隐私核查）。
 */
export const CRO_SAMPLE_SNAPSHOT_INPUT: CroSnapshotInput = {
  dirName: '2026-01-01--S001--example-cognitive-trajectory',
  cccRoot: '/home/user/workspace',
  nowMs: 1_789_800_000_000,
  sessionMdPath: '/home/user/workspace/AGENT_SESSIONS/2026-01-01--S001--example-cognitive-trajectory/SESSION.md',
  sessionMdBytes: 182_000,
  sessionMdMtimeMs: 1_789_799_000_000,
  references: [
    { name: 'campaign-100.md', bytes: 41_200, mtimeMs: 1_789_790_000_000 },
    { name: 'auto-exposure.md', bytes: 8_400, mtimeMs: 1_789_700_000_000 },
  ],
  boundSessionIds: ['session-adccc461-9f32-4d9a-a688-9da81fa1ca35'],
  liveSessionIds: ['session-adccc461-9f32-4d9a-a688-9da81fa1ca35'],
  runningSessionIds: [],
  pendingWakes: [{ id: 'w-20260101-0900-aaaa', at: '2026-01-01T09:30:00+08:00', createdAt: '2026-01-01T07:00:00+08:00', createdBy: 'S001' }],
  scheduler: { armed: true, enabled: true, ticks: 128, lastSkipReason: null },
}

/**
 * 🔴 **样例快照（测试参数）** —— **由真实装配器生成**，故**永不与 schema 漂移**。
 *
 * 用途：写 CRO 程序时把它喂给你的程序做自测（见指南 §8「自测」）。
 * @returns 缩进过的快照 JSON 文本
 */
export function renderCroSampleSnapshot(): string {
  return JSON.stringify(buildCroSnapshot(CRO_SAMPLE_SNAPSHOT_INPUT), null, 2)
}

/**
 * 供指南与测试共用的常量来源。
 *
 * 🔴 2026-12-09：这里曾导出 `CRO_FILENAME`（= 旧名 `continuous-re-occurrence.ts`），
 * 于是**测试反过来钉住了旧世界** —— 指南改对就变红（D338 同族：测试的域停在旧语义上）。
 * ⇒ 现在导出的是**唯一形态**的名字；旧名只作为"该改门了"的信号，测试改成**禁止**它出现。
 */
export { CRO_RULE_FILENAME, CRO_LEGACY_FILENAME } from './runner.js'
export { CRO_TIMEOUT_MS } from './core.js'

/**
 * CRO 编写指南正文（ACC 内置手册；由工具的 guide 动作输出）。
 *
 * 结构照既有 guide 惯例（`MSM_GUIDE` ／ `container_admin config guide`）：
 * 用途 → 位置 → 我给什么 → 你给我什么 → 骨架 → 常见模式 → 坑 → **自测**。
 */
export const CRO_GUIDE = `CRO（Continuous Re-Occurrence · 持续再发生）编写指南

## 0. 这是什么（一句话）
让一条轨迹**自己带一段程序**，由 ACC 在每次检查时跑它，
**由这段程序决定「现在该不该叫我、叫我的时候说什么」**。

今天的唤醒只认时间（"3 点叫我"）；CRO 让它认**情况**（"天亮且家里有人才叫我"）。

## 1. 它在系统里的位置
· **机制属 ACC**（本指南、契约、调度、执行、容错都在 ACC）
· **程序属 CCC**（你写的那段 TS，放在**你自己轨迹的目录**里）
· **执行者** = ACC 的唤醒调度器（每 5 分钟一次 tick）

## 2. 文件放哪、叫什么

  <CCC 根>/AGENT_SESSIONS/<轨迹目录>/cro-rule.ts     ← 🔴 唯一形态

🔴 **只有一个文件名，一种形态。** 你是轨迹、不是传输层：**不读 stdin、不拼 JSON、不写 stdout** ——
那些由 ACC 的 runner 代劳，你只交一个纯函数。

⚠️ **旧形态 \`continuous-re-occurrence.ts\` 已不再执行**（owner 2026-12-09 判它形同门禁）：
文件在 ⇒ ACC 不跑它，而是把「该改门了」这句话注入给你，你自己去改。
所以那 12 份旧程序**不是"还能跑"**，而是**每次 tick 都在提醒你改写**。

  // AGENT_SESSIONS/<你的目录>/cro-rule.ts —— 全文就这些
  export default ({ snap, state, lib }) => {
    if (lib.isBusy(snap)) return { wake: false, reason: '已在干活' }
    const r = lib.intervalDue(snap, state, { key: 'hourly', everyMinutes: 60 })
    return r.due
      ? { wake: true, prompt: '要说的那句话', reason: r.reason }
      : { wake: false, reason: r.reason }
  }

**\`lib\` 给什么**（都在 \`lib\` 上，⛔ 不用自己 import 任何东西）：

| 算子 | 作用 |
|---|---|
| \`readState(snap)\` / \`writeState(snap, v)\` | 读写该轨迹的 \`cro-state.json\`（坏文件不抛） |
| \`isBusy(snap)\` | 有载体在跑 ⇒ true（会话活着 ≠ 在干活） |
| \`localClock(snap)\` | 取当地时刻；**取不到返回 null**（fail-closed，⛔ 不回落本机时钟） |
| \`hourInWindow(h, start, end)\` | 小时窗口，end 开区间，支持跨午夜 |
| **\`intervalDue(snap, state, {key, everyMinutes})\`** | **间隔触发**（最常被手写错的一条） |
| \`markIntervalFired(snap, state, {key})\` | 到期后记账，⛔ 忘了它会无限重复叫 |
| \`formatDecision(d)\` | runner 已代劳，一般不用直接调 |

**间隔触发的完整写法**（这就是「每 60 分钟提醒我」的全部代码）：

  export default ({ snap, state, lib }) => {
    const r = lib.intervalDue(snap, state, { key: 'hourly', everyMinutes: 60 })
    if (!r.due) return { wake: false, reason: r.reason }
    lib.markIntervalFired(snap, state, { key: 'hourly' })   // ← 必须，否则每分钟都叫
    return { wake: true, prompt: '该查一下了', reason: r.reason }
  }


🔴 **文件名必须全写**（不许用缩写）。
🔴 **程序只有一个**：**文件在 = 启用；文件不在 = 禁用**。
   —— 没有**逐条**开关、没有注册表、没有 enabled 字段。
🔴 **但上面那条只管"这一条"** —— 另有一个**全局总闸** \`croEnabled\`
   （设置面板「**CRO（轨迹自编程唤起）**」，缺省**开**）：
   关掉**只停 CRO 阶段** —— \`send-later\` / \`send-now\` / 唤醒表投递**照常工作**。
   ⚠️ 所以「**文件在**」**不等于**「**一定会跑**」：总闸关掉时 ACC **根本不调用**你的程序
   （tick 日志里会记一行跳过理由 —— 这是为了让你事后能分辨
   「**总闸关着没跑**」和「**跑了、程序自己判了不叫**」这两件完全不同的事）。

## 2b. 🔴 机器绑定（**必须指定，否则不运行** —— 所有者令 2026-10-15）

同目录再放一个文件：

  <CCC 根>/AGENT_SESSIONS/<轨迹目录>/cro-host-binding

内容 = **一行机器名**（就是本机 \`hostname\`）。也支持 \`#\` 注释行，方便留痕：

  # 这条轨迹的自唤醒只在 CCC 宿主机上跑
  yh-Standard-PC-Q35-ICH9-2009

**语义（三条，缺一不可）**：
· **只许这一台** —— 文件名里写的那台；别处**不跑**；
· 🔴 **fail-closed** —— **没写这个文件 ⇒ 不跑**（不是"没写就随便跑"）；
· **检查者是唤醒器**（ACC），**不是**你的程序 —— 你的程序**根本不会被调用**。

**为什么要有它**：CRO 程序本身**随 git 走**（它在你轨迹目录里，会跟着 CCC 到第二台机器）。
没有这道门，**同一段程序会在两台机器各跑一次**（同一轨迹被叫两次）。
有了它，第二台机器读到"绑给了别人"就**正确地不跑**。

⚠️ **两条与它有关的纪律**：
1. 🔴 **不要把这个文件加进 \`.gitignore\`** —— 它**必须**跟着仓走。
   否则第二台机器读到的是"没绑"，结果**碰巧一样**（也不跑），
   但你的判据从「**明确绑给了别人**」退化成「**什么都没说**」⇒ 排查时看不出真因。
2. 🔴 **tick 日志会区分两种跳过**：
   「\`not-bound\` 你没绑」与「\`bound-to-other\` 你绑给了别人」是**两件事**，文案不同。
   （2026-10-15 有过一次教训：两种不同的原因报同一句话，害排查指错方向。）

**改绑 / 解除**：直接改这个文件（或删掉 ⇒ 变回"没绑 ⇒ 不跑"）。**没有额外命令**。

## 3. 我给你什么（输入）

ACC 把这条轨迹的状态做成一个 **JSON 快照**，**由 runner 解析好、作为 \`snap\` 参数交给你**。
字段分四组：identity（身份）/ time（时间）/ body（轨迹身体）/ binding + scheduling（绑定与调度）。

🔴 **你不需要读 stdin** —— 那是 runner 的事。你拿到的 \`snap\` 已经是**解析后的对象**：
用 \`snap.body.sessionMdBytes\`、\`snap.binding.runningSessionIds\`（⛔ 不是 \`s.*\` 那种旧路径）。

⚠️ **给的是"快照"，不是"无限能力"**：ACC 看不见的东西（比如"你上次判了什么"）
   **物理上给不了**（那是你进程里的内存）。那类状态**归你自己**——
   用 \`lib.readState(snap)\` / \`lib.writeState(snap, v)\` 读写 \`cro-state.json\`。

## 4. 你给我什么（输出）

**返回一个对象**（⛔ 不写 stdout —— runner 负责序列化）：

  return { wake: true, prompt: '唤起时的提示词', reason: '判定理由（建议填）' }
  return { wake: false }                                  // 不唤起

· \`wake\` 缺省 / false ⇒ **不唤起**（**这是常态**，缺省是"不打扰"）
· \`wake: true\` 时 \`prompt\` **必须非空**（否则视为非法，本轮跳过、不投递空消息）
· 🔴 \`reason\` **强烈建议填**：见 §7 坑 3

## 5. 骨架

  // AGENT_SESSIONS/<你的目录>/cro-rule.ts
  export default ({ snap, state, lib }) => {
    if (lib.isBusy(snap)) return { wake: false, reason: '已在干活' }
    if ((snap.body.sessionMdBytes ?? 0) > 150_000) {
      return { wake: true, prompt: '你的 SESSION.md 已很大，请先压缩再继续。', reason: '日志超限' }
    }
    return { wake: false, reason: '一切正常' }
  }

例（所有者举的 S185 那类情形，仅示意）：
· 日志过大 ⇒ 叫（上例）
· 已在干活 ⇒ 不叫（\`lib.isBusy\`）

## 6. 常见模式
· **环境谓词**（天亮/有人/非高峰）：ACC 给不了这些 —— **你自己去拿**（查设备、读传感器、
  查你自己的程序）。快照里的 \`time\` 只是给你一个时间锚。
· **已在工作就别叫**：用 \`lib.isBusy(snap)\`（= \`snap.binding.runningSessionIds\` 非空）。
  ⚠️ 注意它和 \`liveSessionIds\` 不同：**会话活着 ≠ 在干活**。
· **要求它先自整理**：不需要新机制 —— **就是 \`prompt\` 的一种写法**
  （如"你的 SESSION.md 已 180 KB，请先压缩再继续"）。
· **次数上限 / 连续 N 次才叫 / 间隔触发**：用 \`lib.readState\` ＋ \`lib.intervalDue\`
  ＋ \`lib.markIntervalFired\`（见 §2 的算子表与"间隔触发的完整写法"）。

## 7. 坑
1. 🔴 **不要自己碰 stdin/stdout**：你是**纯函数**，输入输出都由 runner 转手。
   写 \`process.stdin.on(...)\` 会让你的判据加载失败（runner 只认 \`export default\`）。
2. **硬超时 60 秒**：超时会被 SIGKILL、本轮跳过。外部查询请自己设更短的超时。
3. 🔴 **一定要填 \`reason\`**：改成程序判定之后，"当时为什么叫了"**不再能从时间表重建**——
   原因在**你的程序肚子里**（可能有随机、可能看了外部数据）。不写 reason，
   以后出事**无法复现**。这条不是形式主义，是**可重建性**的要求。
4. **失败只影响你自己**：程序报错/超时/输出非法 ⇒ 记一行 + **跳过本轮**，
   **绝不会影响** \`send-later\` / \`send-now\` 等既有机制。所以你可以放心试。
   🔴 且**失败会被注入给你自己**（带原始错误文本，同一条轨迹 6h 至多一次）——
   你不需要盯着流水，它坏了会主动告诉你。
5. 🔴 **不要提前用正式文件名**：见 §8。

## 8. 🔴 自测（**测试通过再把文件名改成正式的**）
判据**是可以自测的** —— 因为它只做一件事：**吃一个 \`{snap, state, lib}\`，吐一个决策对象**。
（纯函数式的边界 ⇒ 不需要真机、不需要等 5 分钟 tick、不需要调度器。）

### 8.1 推荐流程：**用开发名写，绿了再改名**
因为「**文件在 = 启用**」**没有逐条开关**（总闸是全局的，管不了单条），
**改名这个动作本身就是上线动作**：

  1. 先用**开发名**写（如 \`cro-rule.dev.ts\`）
     —— 开发名**不会**被 ACC 启用（启用只认 \`cro-rule.ts\` exact match），可以放心留一半
  2. 配一个自测（如 \`cro-rule.dev.test.ts\`），喂几份快照断言输出
  3. **全部绿了** ⇒ 改名为 \`cro-rule.ts\` ⇒ **这一刻才生效**

⚠️ 若你跳过自测直接上正式名：半成品会被当成生效的判据，**报错并跳过本轮**（不会搞坏系统，
  但那条轨迹的 CRO 就是空转的）—— 而且**它会主动把错误注入给你**。**报错是安全网，不是工作流。**

🔴🔴 **⛔ 不要把文件名改成 \`continuous-re-occurrence.ts\`** —— 那是旧形态，
**它不再被执行**，改了等于**永远不会生效，并且没有任何报错**（它只会把"该改门了"注入给你）。

### 8.2 手工试跑（最快的一条路）
判据是纯函数，所以**直接在 node/bun 里调它**，不必走 runner：

  # 用开发名试跑（把它当模块 import，喂一份快照）
  bun -e 'const m = await import("./cro-rule.dev.ts"); \\
    console.log(m.default({ snap: {}, state: {}, lib: {} }))'

⚠️ 上面是最小形态（人工喂假参数）；**真自测请用 §8.3 的样例快照**，
   因为它同时覆盖了"字段缺失不崩"这一类边界。

### 8.3 测试用的参数
**样例快照 = 由 ACC 的装配器实时生成**（故**永不与 schema 漂移**，schema 一变它跟着变）。
取法：**运行本指南所在工具的 guide 动作**，或用同一机制导出；内容是：

${'```json'}
${renderCroSampleSnapshot()}
${'```'}

该样例刻意覆盖了：
· \`snap.body.sessionMdBytes\` = 182000（**日志过大**那一档）
· \`snap.binding.runningSessionIds\` = []（**空闲**；把它填成一个 id 就能测"已在干活"分支）
· \`snap.scheduling.pendingWakes\` 非空（**已有待办唤醒**）
· 无 S 前缀格式的情形请自己造 \`dirName\`（\`identity.code\` 会是空串——那是**正常**的，
  编号不是固定格式，硬锚永远是 \`dirName\`）

### 8.4 自测该断言什么（建议清单）
· 快照缺字段（\`null\` 体积）时不崩 —— 用 \`?? 0\` 之类兜底
· \`wake:true\` 时 \`prompt\` **确实非空**
· "已在干活"分支：\`runningSessionIds\` 非空 ⇒ \`wake:false\`
· 同一个判据**连跑两次**给同样输入 ⇒ 同样输出（除非你刻意用了随机/外部状态，
  那就必须写进 \`reason\`）
· 间隔类判据：**第一次该 wake，紧接着第二次该 quiet**（\`markIntervalFired\` 漏了就在这里红）

## 9. 一句话
**只写一个纯函数：吃 \`{snap, state, lib}\`，吐一个决策对象。先自测，绿了再改名为 \`cro-rule.ts\`。**
`

/** 供工具动作取用（与 `MSM_GUIDE` 同款出口） */
export function croGuidePayload(): { guide: string } {
  return { guide: CRO_GUIDE }
}
