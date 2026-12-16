/**
 * tools/msm/index.ts — msm 工具（v1.30 重构：单入口执行，list/exec 合一）
 *
 * 设计（S142 用户拍板"msm 单入口同意 + 参数简易高效"）：
 *   acc_msm（8 action enum）→ msm（3 参数：name + args + inspect）——
 *   最高频工具参数极简：无 action 选择、无协议 flag 前置学习。
 *
 * LLM 直觉用法：
 *   msm("ssh-connect", ["status"])        — 执行已注册 MSM
 *   msm("ssh-connect")                    — 无参执行
 *   msm("ssh-connect", [], inspect=true)  — 查该 MSM 用法/参数（不执行）
 *   msm("ssh")                            — 未精确命中 → 返回模糊候选（LLM 下轮选对）
 *   msm()                                 — 返回精简分类目录（替代旧全量 list）
 *
 * 管理面（register/deregister/check/guide/catalog/ccc-config）已移入 container_admin。
 * 底层 runMsmAsync/prepareExec 全复用；未命中候选为新增 findSuggestions。
 */

import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import { cccRootForExec, NO_CCC_FROM_AGENT_CWD } from '../../kernel/ccc-roots.js'
import { runMsmAsync, loadMsmEntries, findEntry } from './service.js'
import type { JsonValue } from '../../kernel/json.js'
import { trajectoryConstraintMsmGate } from '../../trajectory/session.js'
import { msmSkillNotice, hasSkillNotice, type TextCarrier } from '../../trajectory/msm-skill.js'
import { alwaysLoadedSkills } from '../../trajectory/skills.js'
import { readLastBound } from '../../trajectory/bound.js'

function agentSessionId(exec: { agent?: { session?: { id?: string } } }): string {
  return exec.agent?.session?.id ?? ''
}

/**
 * 当前上下文的派生消息（面 B 去重的**唯一**输入，INV-1）。
 *
 * 🔴 **读不到就返回 `[]`，不返回 null**：`[]` 会让 `hasSkillNotice` 判"没提醒过" ⇒
 *    **多提醒一次**；返回 null 则要调用方各自决定，任一处写成"跳过"就变成少提醒。
 *    ⇒ INV-3 的方向靠**这里**落实，而不是靠每个调用点自觉。
 */
function contextMessages(exec: { agent?: { session?: unknown } }): readonly TextCarrier[] {
  const session = exec.agent?.session as { deriveMessages?: () => unknown } | undefined
  if (typeof session?.deriveMessages !== 'function') return []
  try {
    const got = session.deriveMessages()
    return Array.isArray(got) ? (got as TextCarrier[]) : []
  } catch {
    return []
  }
}

/**
 * 面 B：执行后把领域关系提示接在**模型看得见的那一面**上。
 *
 * 🔴 **两种返回形态都要接，但接法不同**（这是本函数唯一需要想清楚的地方）：
 *   · **字符串**（成功且非 `--format=json` 的常态）⇒ 接在尾部；
 *   · **对象**（失败路径 ＋ `--format=json`）⇒ 加一个**具名字段**，⛔ 不改其余键。
 *     ⚠️ 为什么不是"对象就不接"：那会把「失败的那次执行」整类排除在渐进式披露之外，
 *     而 R7 的判据是**行动**（执行过一次这个 MSM），失败也是一次行动。
 *     ⚠️ 为什么不是"把对象转成字符串再拼"：`--format=json` 是**机器协议**
 *     （`msmExecResult` 头注逐字：成功简化、失败保结构），抖平它等于破坏契约。
 */
function withSkillNotice(result: JsonValue, notice: string): JsonValue {
  if (notice === '') return result
  if (typeof result === 'string') return `${result}\n\n${notice}`
  if (result !== null && typeof result === 'object') {
    // `JsonValue` 的对象支是索引签名的 record ⇒ 展开加字段仍是 JsonValue（`notice` 是 string）
    return { ...(result as Record<string, unknown>), msmSkillNotice: notice } as JsonValue
  }
  return result
}

function renderText(value: unknown): ContentBlock[] {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2)
  return [{ type: 'text', text }]
}

/** 精简目录（无参调用返回；替代全量 list 的巨输出）——按 skill 分组统计 + 顶部指引 */
function buildMsmIndex(root: string): string {
  const entries = loadMsmEntries(root)
  if (entries.length === 0) return '(no MSM registered — call container_admin register to add one)'
  const bySkill = new Map<string, number>()
  for (const e of entries) {
    const k = e.skill ?? 'uncategorized'
    bySkill.set(k, (bySkill.get(k) ?? 0) + 1)
  }
  const groups = [...bySkill.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([skill, count]) => `  ${skill}: ${count} MSM`)
    .join('\n')
  return (
    `${entries.length} MSMs registered (by skill):\n${groups}\n\n` +
    `Execute: msm("<name>", ["<args>"]) — e.g. msm("ssh-connect", ["status"])\n` +
    `Inspect: msm("<name>", [], inspect=true) — view usage/flags\n` +
    `Partial name returns matching candidates.\n` +
    // 🔴 D237 文案修正：原文写 "Full listing: use container_admin" —— 但 `container_admin` 是**工具**
    //    不是 MSM，照它去 `msm("container_admin", ...)` 只会得到一次未命中（实测踩到）。
    //    注册/注销/质检的**动作名**也各有归口：msm check 走 container_admin(domain=msm)。
    `Registry maintenance: container_admin (domain=msm, action=register|deregister|check).`
  )
}

/** 模糊候选：name/description 子串匹配（未精确命中时返回 top-K，供 LLM 下轮选对） */
function suggestMsm(root: string, query: string, limit = 5): string {
  const q = query.toLowerCase()
  const entries = loadMsmEntries(root)
  const hits = entries
    .filter((e) => e.name.toLowerCase().includes(q) || (e.description ?? '').toLowerCase().includes(q))
    .slice(0, limit)
  if (hits.length === 0) {
    // 🔴 D237：未命中时**不再倾倒全量分类表**（26 行）——它对"我打错了哪个名字"零信息量，
    //    真正有用的是「总共有多少个 + 怎么列出来」。列全表的入口在 container_admin。
    const skills = new Set(entries.map((e) => e.skill ?? 'uncategorized'))
    return (
      `No MSM matches "${query}" (${entries.length} registered across ${skills.size} skills).\n` +
      `Try a shorter fragment, e.g. serenity_bash msm ${query.slice(0, 3)}, or serenity_bash msm for counts by skill.`
    )
  }
  const lines = hits.map((e) => {
    const base = `${e.name} | ${e.skill ?? '-'} | ${e.category ?? '-'} | ${shortDesc(e.description)}`
    const flags = (e.flags ?? []).map((f) => `--${f.name} <${f.type ?? 'string'}>`).join(', ')
    return flags ? `${base} [flags: ${flags}]` : base
  })
  return `No exact MSM "${query}" — did you mean one of these?\n` + lines.join('\n')
}

/**
 * 候选行的**描述截断**（D237：其它调用的"简练结构"那一档）。
 *
 * 判据 = **「帮不帮得了下决定」**：选哪个 MSM 靠前半句的分句就够，后面那些
 * 「子命令清单 / 设计取舍 / 历史沿革」属于**选中之后**才需要的细节（`inspect=true` 给全）。
 * 实测：一条候选描述可达 200+ 字，5 条候选就能吃掉大半屏。
 *
 * ⚠️ 截断点选**分号/句号/破折号**这类天然断句符，不做"每 N 字硬切"——硬切会把词切两半
 *    （中文尤其明显），反而降低可读性。
 *
 * 🔴 **实现更正（自查抓到）**：初版先 `slice(0, max)` 再在里面找断句符 ⇒ 当第一个断句符
 *    出现在很靠前的位置时（如「短说明；后面全是细节」），它落在 `max/3` 之外就被放弃了，
 *    于是退化成硬切 —— **正好违反"在天然断句符处收尾"这条本意**。
 *    ⇒ 正确做法：**先找 max 之后最近的那个断句符**，让它成为截断点（宁可略超 max，
 *      也要停在句读上）；只有在整串都没有断句符时才硬切。
 */
function shortDesc(desc: string | null | undefined, max = 64): string {
  const s = (desc ?? '').trim()
  if (s === '') return ''
  if (s.length <= max) return s
  const BREAKS = ['；', ';', '。', '——', '·', '，', ',']
  // 优先：从 max 处向后找**最近**的断句符（最多再看 max 个字，避免把整段都吞掉）
  const windowEnd = Math.min(s.length, max * 2)
  let best = -1
  for (const brk of BREAKS) {
    const at = s.indexOf(brk, max) // 从 max 开始向后找
    if (at !== -1 && at < windowEnd && (best === -1 || at < best)) best = at
  }
  if (best !== -1) return s.slice(0, best).trimEnd() + '…'
  // 其次：在 max 之内往回找最后一个断句符（句读优先于长度）
  let back = -1
  for (const brk of BREAKS) {
    const at = s.lastIndexOf(brk, max)
    if (at > back) back = at
  }
  if (back >= Math.floor(max / 4)) return s.slice(0, back).trimEnd() + '…'
  return s.slice(0, max).trimEnd() + '…'
}

export const msmTool = defineTool({
  name: 'msm',
  description:
    'Execute a registered CCC MSM (Mech & Semi-Mech). ' +
    'msm(name, args) runs it directly; name not found returns matching candidates; ' +
    'inspect=true shows usage/flags without running; no args returns a summary index. ' +
    'The full CCC MSM list is discoverable via partial-name matching or the index. ' +
    // 🔴 2026-12-05：这句原先只写在系统提示词的 `Serenity MSM` 块里，而那块已被删除
    //    （owner：tool description 已经交代了用法）⇒ **它必须搬到这里**，否则
    //    「注册表由 ACC 管、别手改」这条约束会随那块一起消失（零信号）。
    'The registry itself is managed by `serenity_bash admin msm register|deregister|check` — never edit mech-registry.json directly.',
  parameters: {
    name: {
      type: 'string',
      description: 'MSM name to execute (or a partial fragment — not found returns matching candidates)',
    },
    args: {
      type: 'array',
      items: { type: 'string' },
      description: 'Arguments passed to the MSM (optional; defaults to none). Pass "--help" as first arg to see an MSM\'s own usage.',
    },
    inspect: {
      type: 'boolean',
      description: 'true = print the MSM\'s usage/flags/params WITHOUT executing (default false)',
    },
  },
  output: {
    schema: { type: 'json' },
    render: (args, value) => renderText(value),
  },
  async execute(args, exec) {
    const root = cccRootForExec(exec)
    if (!root) throw new Error(NO_CCC_FROM_AGENT_CWD)
    // 轨迹约束白名单门控（exec 校验；轨迹约束角色限定的 MSM 面）
    const sessionId = agentSessionId(exec)
    const name = args.name as string | undefined
    const gate = trajectoryConstraintMsmGate(root, sessionId, name ? 'exec' : 'list', name)
    if (gate.reject) throw new Error(gate.reject)

    // 无 name → 精简目录
    if (!name || name.trim() === '') {
      // 🔴🔴 **2026-11-20 修（owner 截图报障：回执只有一句 `MSMs allowed in this role:` 加空行）**
      //
      // 两个错叠在一起：
      //  ① **判据错**：`gate.whitelist` 曾对「没写 `msms`」也返回一个**空 Set**，而空 Set 是 truthy
      //     ⇒ 走进了白名单分支。已在 `trajectoryConstraintMsmGate` 里改回「字段在不在」（D181），
      //     没写 `msms` 时**不再返回白名单** ⇒ 落到全量目录。
      //  ② **文案错**：`role` 这个概念**早已退役**（身份 = 轨迹编码，D-族「角色名不存在了」）。
      //     回执里说 "this role" 会让模型去找一个不存在的东西 —— 正是 D151「退役功能的残留引用」。
      //     ⇒ 一律改说 trajectory，且**必须点名是哪条**（否则收到的人不知道该改哪份文件）。
      //
      // ⚠️ **显式 `msms: []` 走另一支**：那不是"没声明"，是"我一个都不给" ⇒ 必须说出来，
      //     ⛔ 不能印一个空标题让人以为这是完整目录。
      if (gate.whitelist) {
        const allowed = [...gate.whitelist]
        if (allowed.length === 0) {
          return (
            'This trajectory declares an EMPTY `msms` whitelist — no MSM is callable here.\n'
            + '  ⇒ That is a deliberate declaration (an explicit `"msms": []`), not a missing field.\n'
            + '  ⇒ To lift it, remove the `msms` key from this trajectory\'s trajectory file '
            + '(omitting it means "unrestricted").'
          )
        }
        return (
          `MSMs allowed for this trajectory (declared \`msms\` whitelist, ${allowed.length} entr${allowed.length === 1 ? 'y' : 'ies'}):\n`
          + allowed.join('\n')
          + '\n  ⇒ This is a NARROWED view, not the full registry. Run `serenity_bash msm` without a whitelist declared to see everything.'
        )
      }
      return buildMsmIndex(root)
    }
    const clean = name.trim()
    // 轨迹约束白名单过滤：name 不在白名单 → 拒绝（角色限定）
    if (gate.whitelist && !gate.whitelist.has(clean)) {
      return (
        `MSM "${clean}" is not in this trajectory's declared \`msms\` whitelist.\n`
        + `  Allowed here: ${[...gate.whitelist].join(', ') || '(none — the whitelist is explicitly empty)'}`
      )
    }

    // 精确查找：未命中 → 返回候选（list/exec 合一的发现路径）
    if (!findEntry(root, clean)) {
      const suggest = suggestMsm(root, clean)
      // 白名单在 `trajectoryConstraintMsmGate(/'exec'/)` 那一支**不返回**（只有 `list` 返），
      // 所以此处 `gate.whitelist` 恒 undefined ⇒ 保留分支只为不改变既有行为契约。
      return gate.whitelist ? `(whitelisted trajectory — candidates filtered)\n${suggest}` : suggest
    }

    // 🔴 面 B 的三道前置门（规格 §5 的分支顺序 4 / 6 / 7，⛔ 顺序不可重排）
    //    4. `inspect === true` ⇒ 只看用法，不构成"行动"（R7 的判据是行动）⇒ 不追加
    //    6. `entry.skill` 为空 ⇒ 未绑定 skill，没有可提醒的关系
    //    7. `entry.skill` ∈ always-loaded ⇒ **面 A 已给全描述**，再提醒是重复同一事实
    //
    // ⚠️ 面 B 的装配**必须晚于执行**（判断依赖 `entry`，而 `entry` 由 `findEntry` 给）：
    //    这里只**解析**出要不要提醒，真正拼接在下面返回值处 —— 两处分开写是为了让
    //    "执行没发生"与"提醒没内容"这两种空集在代码上不同形。
    const entry = findEntry(root, clean)

    // inspect → 协议 schema（复用 prepareExec 的 --schema 协议路径）
    if (args.inspect === true) {
      return runMsmAsync(root, { action: 'exec', name: clean, args: ['--schema', clean] })
    }

    // 执行（默认即 exec；异步 execFile 不阻塞事件循环）
    const executed = await runMsmAsync(root, {
      action: 'exec',
      name: clean,
      args: (args.args as string[] | undefined) ?? [],
    })

    // 面 B（§5 分支 6/7/8）：`entry` 为 null（理论上到不了这里，未命中已在上面返回）⇒ 不提醒
    if (entry === null) return executed
    const bound = readLastBound(exec.agent?.session as never)
    const notice = msmSkillNotice(entry, alwaysLoadedSkills(root, bound?.mdPath ?? null))
    // 🆕 INV-1：**只读当前上下文**判去重 —— ⛔ 不读任何缓存/账本/文件
    if (notice === '' || hasSkillNotice(contextMessages(exec), (entry.skill ?? '').trim())) return executed
    return withSkillNotice(executed, notice)
  },
})
