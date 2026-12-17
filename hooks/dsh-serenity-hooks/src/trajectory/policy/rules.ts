/**
 * trajectory/policy/rules.ts — 轨迹约束面的**纯逻辑助手**（零 DSH 依赖，可独立单测）
 *
 * ## 2026-10-19 重做后的职责边界（R↓，别再混起来）
 *
 * | 模块 | 管什么 |
 * |---|---|
 * | `./profile.ts` | **判据 + 读盘**（"这是不是 轨迹约束"、"约束面是什么"） |
 * | `./rules.ts`（本文件） | **从约束面派生出的纯函数**（白名单集合、提示词读取器、基础提示词文本） |
 * | `../session-create.ts` | 会话创建/复用、提问、守门查询 |
 *
 * ⇒ 本文件**不再读 `serenity.json`**：`轨迹约束.roles` 整段已退役（owner 2026-10-19 重做）。
 * 它只接收一个已解析好的 `TrajectoryConstraint`，因此**不涉及任何 IO**（除提示词文件，那是刻意懒读的）。
 *
 * ## S12（2026-10-19，轨迹中心重构）
 *
 * 原名 `role/轨迹约束/config.ts`。改名理由（框架 §6.3「角色不是一个概念，是一段历史」）：
 * 它派生的是**某条轨迹的约束面**，与"配置读取"无关（本文件零配置读取，见上一段）
 * ⇒ `config` 这个名字描述的是**它曾经的样子**，`rules` 描述它**现在做的事**。
 */

import { existsSync, statSync } from 'node:fs'
import { resolveInside, readUtf8 } from '../../kernel/ccc.js'
import type { TrajectoryConstraint } from './profile.js'

/** 白名单推导 ────────────────────────────────────────────────────────────── */

/** 提示词来源提示串（`apply` 回执与面板共用；避免两处措辞漂） */
export const TRAJECTORY_CONSTRAINT_HINT =
  'systemPromptFile hot-reloads by mtime; the rest of trajectory-constraint.json is re-read every turn'

/**
 * 旧工具名 → `serenity_bash` 的兼容映射（v1.158.0）。
 *
 * 为什么必须有（R↓）：v1.158.0 起 ACC 的每项能力都是 `serenity_bash` 的原生命令，旧 10 个工具**不再注册**
 * （`container_fs` / `cognitive_trajectory` / `dashboard` / `container_git` / `msm` / `praxis` /
 * `ontology` / `serenity-skill-creator` / `localstore` / `container_admin`）—— 而存量轨迹的
 * `trajectory.json` 里 `tools` 白名单还写着这些旧名，且**不含** `serenity_bash`。
 * 若照名直判，白名单会把 `serenity_bash` 判成"不在白名单"而 deny ⇒ 这些轨迹当场失能（星火/小汪就是这种）。
 *
 * 判据：旧名出现在白名单里 = 这条轨迹本来就要那项 ACC 能力 ⇒ 映射到收容它的 `serenity_bash`。
 * ⚠️ 代价如实登记：这把白名单**放宽**到整个 serenity_bash 命令面（旧白名单表达不了命令粒度）。
 * 能力粒度的收窄由 `commands` 字段承载（v1.154.0）；`msms` 名单门（`profileMsmWhitelist`）不受影响。
 */
export const LEGACY_TOOL_NAMES_ABSORBED_BY_SERENITY_BASH: readonly string[] = [
  'container_fs',
  'cognitive_trajectory',
  'dashboard',
  'container_git',
  'msm',
  'praxis',
  'ontology',
  'serenity-skill-creator',
  'localstore',
  'container_admin',
  'safe_bash',
]

/**
 * 该轨迹会话**可见**的工具面（tools ∪ `msm`）。
 *
 * 🔴 **返回值 `null` 有专门含义（D181，owner 2026-10-20 裁「不写当然不收窄」）**：
 *
 * | `tools` | `msms` | 返回 | 语义 |
 * |---|---|---|---|
 * | 缺省 | 缺省 | **`null`** | **不收窄任何工具面**（这条轨迹要的是别的设定，如只写 `resident`） |
 * | `[]` | 缺省 | `{'msm'?}` 空/仅 msm | **全隐藏**（除恒可用的 `skill`） |
 * | `['a']` | … | `{'a', …}` | 只给这些 |
 *
 * ⛔ **调用方不许把 `null` 当空集处理** —— 那正是 S196 被锁死的形态（D179(b)）。
 * 判据是**字段在不在**，不是数组空不空。
 *
 * 🔴 `msms` 非空 ⇒ 自动加入 `serenity_bash`：`msms` 非空意味着这个轨迹 **有 MSM 通道**，
 * 而 MSM 的唯一合法调用入口是 `serenity_bash msm` ——不给它 `serenity_bash` 就等于
 * 声明了一堆调不动的能力。⚠️ 这是**并集**，不是覆盖：`tools` 里显式写的照旧生效。
 * 🔴 旧工具名（v1.158.0 前的白名单）经 {@link LEGACY_TOOL_NAMES_ABSORBED_BY_SERENITY_BASH} 映射到 `serenity_bash`。
 *
 * @returns 白名单集合；**`null` = 不收窄**（调用方须显式判 `null`）
 */
export function profileToolWhitelist(profile: TrajectoryConstraint | null | undefined): Set<string> | null {
  if (!profile) return null
  // 🔴 D181：`tools` 缺省**且** `msms` 缺省 ⇒ 这条轨迹没打算限制工具面
  if (profile.tools === undefined && profile.msms === undefined) return null
  const out = new Set<string>()
  for (const t of profile.tools ?? []) {
    out.add(LEGACY_TOOL_NAMES_ABSORBED_BY_SERENITY_BASH.includes(t) ? 'serenity_bash' : t)
  }
  if ((profile.msms?.length ?? 0) > 0) out.add('serenity_bash')
  return out
}

/** 该轨迹会话可 exec 的 MSM 白名单（`msm` 工具内部再过滤；独立于工具白名单） */
export function profileMsmWhitelist(profile: TrajectoryConstraint | null | undefined): Set<string> {
  return new Set(profile?.msms ?? [])
}

/**
 * 工具分配判据（`toolAllocation`，owner 2026-12-17）——该轨迹可否使用 `toolName`。
 *
 * @param allocation 分配表（工具名 → 允许的轨迹标识集合）；null/undefined = 没有分配表
 * @param identifiers 当前会话的轨迹标识（编码 ＋ 目录名；未绑定轨迹 ⇒ 空数组）
 * @returns `true` = 允许；`false` = 明确被分配给了别的轨迹
 */
export function toolAllocationAllows(
  allocation: ReadonlyMap<string, ReadonlySet<string>> | null | undefined,
  toolName: string,
  identifiers: readonly string[],
): boolean {
  const allowed = allocation?.get(toolName)
  if (allowed === undefined) return true
  return identifiers.some((id) => allowed.has(id))
}

/** 该轨迹**必须隐藏**的工具名（分配表里存在、但没分给它的那些）——visibility 源用 */
export function toolAllocationDenyNames(
  allocation: ReadonlyMap<string, ReadonlySet<string>> | null | undefined,
  identifiers: readonly string[],
): string[] {
  if (!allocation || allocation.size === 0) return []
  const deny: string[] = []
  for (const [tool, allowed] of allocation) {
    if (!identifiers.some((id) => allowed.has(id))) deny.push(tool)
  }
  return deny.sort()
}

// ── 宿主级按轨迹分配（hostToolAllocation，owner 2026-12-18）──────────────────

/**
 * 宿主级按轨迹分配（`hostToolAllocation`，ACC 插件配置 — 进程级）。
 *
 * 与 CCC 级 `toolAllocation` 同一语义（分配=独占），但作用域是**整台 dsh 宿主**：
 * 所有 CCC 的会话 + 非 CCC 会话。为什么需要它：CCC 级配置只在本 CCC 内生效；
 * 别的 CCC 的 `.opencode/serenity.json` 没有这张表 ⇒ 第三方插件（如 computer_use）
 * 的工具在那儿照常可见。这张表把「只给谁用」提到宿主级一处管理。
 *
 * 键：`"<cccName>/<轨迹标识>"`（限定 CCC，推荐）或 `"<轨迹标识>"`（任意 CCC）；
 *     轨迹标识 = 轨迹编码或目录名。工具名：**精确名**（不支持通配）。
 */
export interface HostToolAllocationRule {
  /** 配置里写的原文（trim 后） */
  readonly target: string
  /** 限定 CCC 的名；`null` = 不限定 CCC */
  readonly ccc: string | null
  /** 轨迹标识（编码或目录名） */
  readonly trajectory: string
  readonly tools: readonly string[]
}

export interface HostToolAllocation {
  readonly rules: readonly HostToolAllocationRule[]
  /** 表里出现过的全部工具名（去重、排序）—— visibility 源的 deny 候选集 */
  readonly tools: readonly string[]
}

/** 一个会话在 hostToolAllocation 维度上的身份 */
export interface HostToolAllocationScope {
  /** 该会话所属 CCC 的名字（`.serenity` 首行）；非 CCC 会话 = null */
  readonly cccName: string | null
  /** 轨迹标识（编码 ＋ 目录名）；未绑定 ⇒ 空数组 */
  readonly identifiers: readonly string[]
}

/**
 * 归一化插件配置里的 `hostToolAllocation`（**纯函数**）。
 * 非法条目（非对象／非数组／空键／空轨迹／空工具列表）跳过 —— 插件配置是手写的，
 * 校验在 `validateHostToolAllocation`（启动告警）里出声，这里只负责产出可用的表。
 */
export function normalizeHostToolAllocation(raw: unknown): HostToolAllocation {
  const rules: HostToolAllocationRule[] = []
  const all = new Set<string>()
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { rules: [], tools: [] }
  for (const [rawKey, value] of Object.entries(raw as Record<string, unknown>)) {
    const target = rawKey.trim()
    if (target === '' || !Array.isArray(value)) continue
    const slash = target.indexOf('/')
    const ccc = slash > 0 ? target.slice(0, slash).trim() : null
    const trajectory = (slash > 0 ? target.slice(slash + 1) : target).trim()
    if (trajectory === '' || (ccc !== null && ccc === '')) continue
    const tools = [...new Set(
      value
        .filter((v): v is string => typeof v === 'string')
        .map((v) => v.trim())
        .filter((v) => v !== ''),
    )]
    if (tools.length === 0) continue
    rules.push({ target, ccc, trajectory, tools })
    for (const t of tools) all.add(t)
  }
  return { rules, tools: [...all].sort() }
}

function hostRuleMatches(rule: HostToolAllocationRule, scope: HostToolAllocationScope): boolean {
  if (rule.ccc !== null && rule.ccc !== scope.cccName) return false
  return scope.identifiers.includes(rule.trajectory)
}

/**
 * 该会话可否使用 `toolName`（宿主级分配判据）。
 *
 * - 工具**不在**宿主分配表 ⇒ `true`（不受影响，照旧）
 * - 工具在表里 ⇒ 必须有至少一条列它的规则**命中本会话身份**；否则 `false`（fail-closed）
 */
export function hostToolAllocationAllows(
  allocation: HostToolAllocation | null | undefined,
  toolName: string,
  scope: HostToolAllocationScope,
): boolean {
  if (!allocation || allocation.rules.length === 0) return true
  const rulesWithTool = allocation.rules.filter((r) => r.tools.includes(toolName))
  if (rulesWithTool.length === 0) return true
  return rulesWithTool.some((r) => hostRuleMatches(r, scope))
}

/** 该会话**必须隐藏**的工具名（宿主级）—— visibility 源用 */
export function hostToolAllocationDenyNames(
  allocation: HostToolAllocation | null | undefined,
  scope: HostToolAllocationScope,
): string[] {
  if (!allocation || allocation.tools.length === 0) return []
  return allocation.tools.filter((tool) => !hostToolAllocationAllows(allocation, tool, scope))
}

/**
 * 该轨迹可**写**的路径前缀（owner 2026-10-20 令：「轨迹设定自己的写白名单」）。
 *
 * 🔴 与 `profileToolWhitelist` 共用同一条判据（D181/D183）：**字段在不在，不是数组空不空**。
 *
 * | `writes` | 返回 | 语义 |
 * |---|---|---|
 * | 缺省 | **`null`** | 不收窄（写权限 = 路径守卫那几条，与今天一致） |
 * | `[]` | `[]`（空数组） | **一个写都落不下**（显式意图） |
 * | `['a/']` | `['a/']` | 写目标必须落在 `a/` 之内 |
 *
 * ⛔ **调用方不许把 `null` 当 `[]`** —— 那会把"我没想到这件事"读成"我不许写任何东西"，
 * 正是 S196 被静默锁死的形态（D179(b)）。
 *
 * ⚠️ 返回的是**原始条目**（相对 CCC 根或绝对路径都可），解析成绝对路径由调用方按自己的 root 做 ——
 * 本模块不持有 root（判据在 `seams/guards.ts`）。
 */
export function profileWriteWhitelist(
  profile: TrajectoryConstraint | null | undefined,
): string[] | null {
  if (!profile) return null
  if (profile.writes === undefined) return null
  return profile.writes
}

/** 轨迹纪律参与项（`profile` 缺省已在 `readTrajectoryConstraintAt` 归一为全 true） */
export function constraintCognitiveTrajectory(
  profile: TrajectoryConstraint | null | undefined,
): { session: boolean; keeper: boolean; rebuild: boolean } {
  return {
    session: profile?.cognitiveTrajectory.session === true,
    keeper: profile?.cognitiveTrajectory.keeper === true,
    rebuild: profile?.cognitiveTrajectory.rebuild === true,
  }
}

// ── 系统提示词 ──────────────────────────────────────────────────────────────

/**
 * 解析约束面声明的**系统提示词全文**（一次性读取；`create` / `validate` / `list` 用）。
 *
 * 顺序：`systemPromptFile`（**推荐**：超长提示词在 JSON 里内嵌不可读）→ 内嵌 `systemPrompt` → 空串。
 * 文件缺失/逃逸 ⇒ **抛错**（调用方 catch 降级；`validate` 据此报 issue）。
 *
 * ⚠️ 热路径**不用**它（那会用每次工具调用去读盘）——热路径用 `createProfilePromptReader`。
 */
export function resolveConstraintSystemPrompt(root: string, profile: TrajectoryConstraint | null | undefined): string {
  if (!profile) return ''
  const file = profile.systemPromptFile?.trim()
  if (file) {
    const abs = resolveInside(root, file) // 逃逸 → throw
    if (!existsSync(abs)) {
      throw new Error(`轨迹约束 "${profile.code}": systemPromptFile "${file}" not found (resolved: ${abs})`)
    }
    return readUtf8(abs).trim()
  }
  return profile.systemPrompt ?? ''
}

/**
 * 提示词来源（`list`/`validate` 展示用）。
 *
 * 🔴 **2026-10-19 修（T4 的漏网面）**：v1.72.0 起提示词有两代来源——**新形态**
 * 是轨迹目录里的 `PROMPT.md`（`trajectory/prompt.ts`，**优先**），旧形态才是
 * `systemPromptFile` / `systemPrompt`。本函数原先只认旧形态 ⇒ 两条只写了 `PROMPT.md`
 * 的轨迹在 `container_admin config list` 里恒显示 `promptSource: 'none'`。
 *
 * 那是**读数器过时**，不是配置缺失：`validate` 侧早已按两条来源判（见
 * `trajectory-constraint-admin.ts` 的 `hasTrajectoryPromptOrLegacy`），而 `list` 侧漏了。
 * ⇒ 返 **四种**值，把"有章程但来源是新形态"这一格单独说出来。
 *
 * @param hasPromptFile 该轨迹目录下**是否真有** `PROMPT.md`（调用方查，本函数不做 IO）
 */
export function constraintSystemPromptSource(
  profile: TrajectoryConstraint | null | undefined,
  hasPromptFile = false,
): 'trajectory-file' | 'file' | 'inline' | 'none' {
  if (hasPromptFile) return 'trajectory-file'
  if (profile?.systemPromptFile?.trim()) return 'file'
  if (profile?.systemPrompt?.trim()) return 'inline'
  return 'none'
}

/**
 * 提示词**读取器**（长期热更新；改文件即生效，无需重启）。
 *
 * 为什么返回函数而不是字符串（R↓，实证代价）：旧实现在创建时把提示词**快照**进系统提示词段闭包
 * ⇒ CCC 改了提示词文件必须重启 dsh web 才生效（实测：改完 18KB 提示词，live agent 仍用旧文本）。
 * 现形态由系统提示词段的 `text()` **每轮调用**本读取器：
 *   - `systemPromptFile`：按 **mtime + size** 缓存重读（命中缓存零 IO；未变不解析）
 *   - 内嵌 `systemPrompt`：静态（改 JSON 仍需重载配置，这与文件热更的差别是**必然**的 —— 文件有 mtime，JSON 没有）
 *   - 读取失败：返回**上次成功内容**（⛔ 绝不返回空——空提示词会让角色失去人格与纪律），并按标签去重告警一次
 *
 * @param root CCC 根
 * @param profile 约束面
 */
export function createProfilePromptReader(root: string, profile: TrajectoryConstraint | null | undefined): () => string {
  const file = profile?.systemPromptFile?.trim()
  if (!file) {
    const inline = profile?.systemPrompt ?? ''
    return () => inline
  }
  let abs: string | null = null
  try {
    abs = resolveInside(root, file) // 逃逸 → 抛错（此处降级为空读取器 + 告警）
  } catch (err) {
    console.warn(`[serenity-hooks] ✗ 轨迹约束提示词路径非法（${file}）: ${String((err as Error)?.message ?? err)}`)
  }
  if (abs === null) return () => ''
  const absPath: string = abs
  let cachedMtime = -1
  let cachedSize = -1
  let cachedText = ''
  let warned = false
  return () => {
    try {
      const st = statSync(absPath)
      if (st.mtimeMs === cachedMtime && st.size === cachedSize) return cachedText
      const text = readUtf8(absPath).trim()
      const isReload = cachedMtime !== -1
      cachedMtime = st.mtimeMs
      cachedSize = st.size
      cachedText = text
      warned = false
      if (isReload) {
        console.info(`[serenity-hooks] ↻ 轨迹约束提示词已热重载（${file}，${text.length} 字符）`)
      }
      return text
    } catch (err) {
      if (!warned) {
        warned = true
        console.warn(
          `[serenity-hooks] ✗ 轨迹约束提示词读取失败（${file}）——沿用上次成功内容: ${String((err as Error)?.message ?? err)}`,
        )
      }
      return cachedText
    }
  }
}

/**
 * 轨迹约束 基础提示词（dsp 只给这部分；CCC 的 `systemPrompt` 段由调用方拼接）。
 *
 * ## 🔴 为什么**不再枚举**清单（owner 2026-10-19 令）
 *
 * 旧版在这里抄了两份清单（`MSMs: a, b, c` / `Tools: read, grep, …`）。那是**第二真相源**，
 * 而真相源本来就在模型自己手里：
 *   · **工具清单** = 这一轮实际注册给它的 tool schema —— 模型已经看得见，抄一遍只会漂
 *   · **MSM 清单** = `msm()` 无参调用返回的目录 —— 已按白名单过滤，且**每次实时读配置**
 *
 * ⚠️ **漂移不是理论风险，是已发生的缺陷**（2026-10-19）：角色配置早就长到 8 个工具，
 * 而这个函数是从**创建时冻结的快照**求值的 ⇒ 提示词里一直写着旧的 4 个
 * ⇒ 模型照着提示词办事，**它自己以为没有的能力就不去调** ⇒ 症状是"工具用不了"，
 * 而守卫那边（每调用实时读配置）其实是放行的。两个真相源打架，输的总是提示词。
 *
 * ⇒ 现在只声明**边界与发现路径**，不抄内容：清单在哪，怎么取，越界会怎样。
 *
 * @param code 轨迹编码（轨迹约束的身份 —— 不是"角色名"，那个概念已退役）
 */
export function buildTrajectoryBasePrompt(code: string): string {
  return [
    '=== Serenity 轨迹约束 ===',
    `Cognitive trajectory: ${code} (this is the trajectory you ARE, not a role you play)`,
    'Your capability boundary is enforced mechanically by this CCC — anything outside it is rejected at the call site, not by your judgment.',
    'Discover your surface, do not memorize it (both are generated from the live config on every turn):',
    '  · Your tools are exactly the tool schemas you see in this session — if a tool is not in your schema, it is not available.',
    '  · Your MSMs are listed by running `msm` with no arguments — that directory is already filtered to this trajectory.',
    '  · Usage for any MSM: `msm --help <name>` or pass "--help" as the first argument: `msm <name> --help`.',
    'Do not infer unavailability from anything you remember or from an earlier list: this surface changes when the CCC configuration changes, and it takes effect without restarting.',
    '',
    '---',
    '',
  ].join('\n')
}
