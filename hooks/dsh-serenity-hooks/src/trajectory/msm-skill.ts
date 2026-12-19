/**
 * trajectory/msm-skill.ts — **MSM × Skill 绑定的纯判定层**（2026-12-01，owner 令）
 *
 * ## owner 的判据（逐条原话见 proposals/2026-12-01T0005-a3f1-msm-skill-binding-design.md §0）
 *
 * 一句话形态：**关系要在上下文里机械展开，而不是让人去查注册表**。
 *
 * | 面 | 何时出现 | 内容 |
 * |---|---|---|
 * | **A** | 每轮（always-loaded skill） | 该 skill 所持 MSM 的**全描述**（R10：它代替 `list`） |
 * | **B** | 执行了一个 MSM | 「它属于 skill X，判断依据不在你手上」 |
 * | **C** | 加载了一个 skill | 「本 skill 持有这些 MSM」 |
 *
 * ## 🔴🔴 三条不变式（INV-1~3），判据冲突时以此裁决
 *
 * 1. **INV-1 上下文唯一性**：去重的**唯一**输入是当前上下文的派生消息
 *    （`Session.deriveMessages()`）。⛔ 任何第二份状态（Map / Set / 文件 / 投影 / 会话级缓存）
 *    都是**缺陷，不是优化** —— 而"加个小缓存"看起来永远像优化。
 * 2. **INV-2 退行免费**：`rebuild` / 压缩之后提醒**会重现**，这是**正确行为**。
 *    ⛔ 不得为"改善体验"而持久化 —— 宁静号的运作方式是**无限 rebuild**，而 rebuild 的语义
 *    就是抛弃历史（owner 原话：「rebuild 退行很简单，什么都不用做，历史就消失了」）。
 * 3. **INV-3 失效方向**：任何判定失效时，失效方向必须偏向**多一次提醒**，
 *    ⛔ 绝不偏向"少提醒"。
 *
 * ## 🔴 本文件为什么全是纯函数
 *
 * 判别点抽出来才**能变异**（承 `tryShotChain` / `decideZoomPath` 的先例）：
 * 埋在装配里就没法"故意弄坏"，也就没法证明判据有判别力。
 * ⇒ 本文件**不读盘、不 import 宿主、不持任何状态**。
 */

import type { MsmEntry } from '../tools/msm/service.js'

/**
 * ## 🔴 本文件为什么连 `alwaysLoadedSkills()` 都不收（规格 §3 的那一行**没照抄**）
 *
 * 可执行规格 §3 把 `alwaysLoadedSkills(root, mdPath)` 列在 `msm-skill.ts` 里。
 * **实测不能放**：它要读 `.opencode/serenity.json`（`readCognitiveTrajectorySkills`）
 * ＋ 读轨迹 `SESSION.md`（`parseDeclaredSkills`）⇒ 是**有盘面 I/O** 的函数，
 * 而本文件头注的承诺是「**不读盘**、不 import 宿主、不持任何状态」，C7 判据也靠这条才成立。
 *
 * ⇒ 落点改为 `trajectory/skills.ts`（那两个读盘函数本就在它的依赖面里，
 *   `mergeSkillNames` 更是**它的导出**）⇒ 本文件仍收**纯判定**三件：
 *   `msmsOfSkill` / `msmSkillNotice` / `skillMsmNotice` / `msmIndexSection` / `hasSkillNotice`。
 * 🔴 判据形态：**规格与文件头注冲突时，以"这条判据还能不能被变异"裁决** ——
 *   把读盘塞进来，C7（无状态）与 C10（面 A 不 spawn）就会**同时**失去判别力。
 */

/**
 * 只依赖 `content[].text` 的最小结构（⛔ 不 import 宿主 `Message`）。
 *
 * 宿主 `Session.deriveMessages()` 的返回满足该形状；这样纯函数可独立单测，
 * 不需要构造宿主的 Message 全量对象。
 */
export interface TextCarrier {
  content?: ReadonlyArray<{ type?: string; text?: string }>
}

/** 面 B 的领域关系小标题（判据 C1 用它判"有没有追加"） */
export const MSM_SKILL_NOTICE_HEADING = '—— 领域关系 ——'

/** 面 A 的块标题 */
export const MSM_INDEX_HEADING = '=== Serenity MSM Index (always-loaded skills) ==='
/**
 * 标记串：**只为去重存在，⛔ 不承载任何可见文案**。
 *
 * 🔴 标记名与文案**必须分离**：文案以后随便改（措辞／语言／加理由），**标记不动**
 *    ⇒ 改措辞不会让去重失效。这是本方案唯一需要守的纪律。
 */
export function skillNoticeMarker(skill: string): string {
  return `<!-- msm-skill-notice:${skill} -->`
}

/**
 * 某 skill 持有的 MSM。
 *
 * 🔴 **输出必须稳定排序**（判据 C11）：`S↑` 要求同输入必得同输出。
 *    ⛔ 不要依赖 `loadMsmEntries()` 的 Map 迭代序 —— 那份顺序是**实现细节**，
 *    换一个 Node 版本或改一处插入顺序就会变，而"面 A 每轮都在上下文里"，
 *    顺序漂移会让缓存与前缀匹配全部失效（且没有任何信号）。
 */
export function msmsOfSkill(entries: readonly MsmEntry[], skill: string): MsmEntry[] {
  return entries
    .filter((e) => (e.skill ?? '') === skill)
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** 当前上下文里是否已出现该 skill 的标记（INV-1：**只读上下文，不读任何缓存**） */
export function hasSkillNotice(messages: readonly TextCarrier[], skill: string): boolean {
  const marker = skillNoticeMarker(skill)
  for (const m of messages) {
    for (const block of m?.content ?? []) {
      if (typeof block?.text === 'string' && block.text.includes(marker)) return true
    }
  }
  return false
}

/**
 * 面 B：msm 执行后的领域关系提示。
 *
 * @returns `''` ⇒ 调用方不追加。三种不该追加的情形：
 *   ① `entry.skill` 为空（未绑定 skill 的 MSM）
 *   ② `entry.skill` ∈ always-loaded（**面 A 已给出全描述**，再提醒是重复同一事实）
 *   ③ skill 名不可安全渲染（防注入：见下）
 */
export function msmSkillNotice(entry: MsmEntry, alwaysLoaded: readonly string[]): string {
  const skill = (entry.skill ?? '').trim()
  if (skill === '') return ''
  // 🔴 ② always-loaded 豁免：owner 原话「顶层 skill 和硬性加载的 skill，它们的 msm 则直接随系统提示词一起了」
  //
  // ⚠️ 用 `includes` 而非 `Set.has`：本文件禁止可变容器（C7）。always-loaded 只有个位数条目，
  //    O(n) 无关紧要；**守卫不动、形状让步**（代价放在这里，不放在闸上）。
  if (alwaysLoaded.includes(skill)) return ''
  // ③ 防注入：skill 名会进正文，含换行/控制字符时宁可不提示（失效方向偏向"少一条提示"，
  //    但这里的"少"是为了不伪造结构；INV-3 管的是判定失效，不管注入防御）
  if (!isRenderableName(skill)) return ''
  return (
    `${MSM_SKILL_NOTICE_HEADING}\n` +
    `This MSM belongs to skill \`${skill}\`. Its criteria — what to check first, what NOT to do —\n` +
    `are not in your hands yet: \`skill ${skill}\` loads them.\n` +
    skillNoticeMarker(skill)
  )
}

/**
 * 面 C：加载 skill 后的 MSM 清单。
 *
 * 🔴 **不去重**（owner 原话：「加载 skill 自动列出 msm 不用去重，因为 skill 加载频率远低于
 *    msm 执行频率」）。⚠️ 它是**一条独立消息**（走 `additionalContexts`），
 *    ⛔ 不是接在宿主 skill 回执尾部的行 ⇒ 文案必须**自己站得住**，不能写"如上所示"。
 */
export function skillMsmNotice(entries: readonly MsmEntry[], skill: string): string {
  if (!isRenderableName(skill)) return ''
  const mine = msmsOfSkill(entries, skill)
  if (mine.length === 0) return ''
  const lines = mine.map((e) => `  ${e.name.padEnd(20)} ${firstSentence(e.description ?? '', 120)}`)
  return (
    `—— skill \`${skill}\` 持有的 MSM ——\n` +
    lines.join('\n') +
    `\n（共 ${mine.length} 个；完整用法在 serenity_bash 里运行 \`msm --help <name>\` 查看）`
  )
}

/**
 * 面 A：always-loaded skill 所持 MSM 的**全描述**索引（R10）。
 *
 * 🔴 **全描述 = 注册表 `description` 原文**，⛔ 不截断、⛔ 不摘要 ——
 *    它**代替 `list`**，截短了就替代不了（list 给的就是这段）。
 * 🔴 **只读 `MsmEntry`，⛔ 不 spawn 任何 MSM**：面 A 每轮装配，
 *    去跑 `--schema` 会变成每轮几十个进程（判据 C10）。
 *
 * @param alwaysLoaded 只渲染这些 skill 的条目（顶层 ＋ 硬加载）
 */
export function msmIndexSection(entries: readonly MsmEntry[], alwaysLoaded: readonly string[]): string {
  const skills = alwaysLoaded.filter(isRenderableName).slice().sort((a, b) => a.localeCompare(b))
  const blocks: string[] = []
  for (const skill of skills) {
    const mine = msmsOfSkill(entries, skill)
    if (mine.length === 0) continue
    const lines = mine.map((e) => {
      const flags = (e.flags ?? []).map((f) => `--${f.name} <${f.type ?? 'string'}>`).join(', ')
      const head = `    ${e.name.padEnd(20)} ${(e.category ?? '-').padEnd(10)} ${e.description ?? ''}`
      return flags === '' ? head : `${head}\n${' '.repeat(20)} flags: ${flags}`
    })
    blocks.push(`  [${skill}]  ${mine.length} MSM\n${lines.join('\n')}`)
  }
  if (blocks.length === 0) return ''
  return (
    `${MSM_INDEX_HEADING}\n` +
    'These MSMs belong to skills loaded every turn — no `skill` call is needed.\n' +
    'They are listed with their full registry `description` so you do not have to look them up.\n\n' +
    blocks.join('\n\n')
  )
}

/** skill 名能否安全进正文（⛔ 换行/控制字符会伪造结构） */
export function isRenderableName(name: string): boolean {
  if (name === '' || name.length > 128) return false
  // 只允许常规技能名与 `2026-01-01--S1--desc` 这类轨迹目录名（含中文/空格在比 w 之外一律拒绝）
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)
}

/** 取描述首句（面 C 用；⛔ 面 A 不许用这个 —— 那里要原文） */
function firstSentence(text: string, max: number): string {
  const s = text.trim()
  if (s === '') return ''
  const cut = s.search(/[。；\n]|\.\s/)
  const one = cut === -1 ? s : s.slice(0, cut)
  return one.length <= max ? one : one.slice(0, max) + '…'
}
