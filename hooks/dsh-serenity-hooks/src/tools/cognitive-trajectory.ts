/**
 * trajectory.ts — serenity_bash 的 `trajectory` 命令（v1.158.0 起为原生命令；不再注册 `cognitive_trajectory` 工具）
 *
 * v1.33（S142 §32 用户裁决）：由 `logbook` **更名并收敛为 `trajectory`**（v1.34：工具名再硬切为
 * `container_trajectory`，无别名）——cognitive trajectory 是一等概念
 * （SESSION.md 是它的持久身体），本工具管它的**载体生命周期 + 一次性时间安排**。
 * 动作面现行 **8 个**：list / show / create / use / rebuild / **`send-now`** / **`send-later`** / **`cro-guide`**。
 * 🔴 2026-09-16（所有者裁决）：**第 7 个动作 `send-message`（即时投递）**
 *    ——与 `wake-later` 共用取用通路，差别只在**时刻**（现在 vs 未来）与**回执**（有 vs 无）；
 *    实现落在 `wake/scheduler.ts` 的 `sendToTrajectory()`（"怎么把一句话送到一条轨迹"是调度器的知识）。
 *    设计稿 = `docs/04-lifecycle.md`（v0.2 定稿）。
 * 🔴 2026-09-17（所有者裁决 · **命名 A 案**）：**两个投递动作更名** —— `wake-later` → **`send-later`**、
 *    `send-message` → **`send-now`**。判据（R↓）：两者本是**同一条投递通路**（同取用机制 / 同载荷 /
 *    同落点语义），只差**时刻**；而「唤醒（冷载入）」是**两条路径共有**的属性，不配做区分
 *    ⇒ 族名取共享词干 **`send-`**、轴取 **`-now` / `-later`**（同构）。**硬切无别名**（D46/D61 先例）；
 *    机制层词汇（`wake-registry.json` / `w-*` id / `WakeEntry` / 调度器名 / 配置键 `wakeSchedulerEnabled`）
 *    **一律不动** —— 接受"机制叫 wake、动作叫 send-later"的**分层命名**（二者本是两层）。
 *    🔴 **2026-09-21 补注（不改写历史，只标失效时点）**：上句里那个**配置键 `wakeSchedulerEnabled`
 *    已随后续所有者令被砍**（唤醒调度器无闸、恒武装）⇒ 该词从"机制层词汇"里**自然减员**；
 *    现行总闸键是 CRO 阶段的 **`croEnabled`**。
 *
 * 与旧面（logbook 11 动作 + trajectory 12 动作）的对应（用户逐条裁决，R↓）：
 *   · `summary` → 并入 `list`（全库统计随清单一起给）
 *   · `health`/`qa` → **淘汰**：其判据是"旧六节模板合规"，而 ACC 层的编写标准已升级为 EAP
 *     ⇒ 只把**不依赖模板**的两项并入 `use`：空壳 / 长期无活动（**提示，不阻断**）
 *   · `close`/`archive` → 删：`completed` 本就由 SESSION.md 的 `[x]` 推导（不靠 close 写）；
 *     归档能力由 `container_fs mv → _archived/` 承担
 *   · `hook-develop-guide` → **淘汰**（v1.34.1：SEP 整体废除——「能落 harness 已有原语，
 *     就不要自造协议 + 脚本管道」；轨迹挂哪些 skill 改由 SESSION.md frontmatter 声明 +
 *     `systemPrompt.section` 注入，见 `docs/04-lifecycle.md`）
 *   · autopilot 面（all/init/random/diag/doc/check/status/guide）→ `container_admin` 的 autopilot 域
 *   · `wake-add`/`wake-list`/`wake-rm` → **`wake-later`**（v1.33 收敛；**2026-09-17 更名 `send-later`**）
 *   · 2026-09-20（CRO 落地）：新增 **`cro-guide`** —— CRO 编写指南的出口（纯读）。
 *     判据（R↓，为何在此而不新增域）：CRO 程序放在**轨迹自己的目录**里 ⇒ "怎么写它"是
 *     **逐轨迹**的知识，而管轨迹的人正是用本工具的人（设计 §9-5「既有 guide 位置，不新增域」）。
 *
 * 保留 osp 对齐语义的部分：create 的 `--desc`/`--issue` 二选一。
 * 活跃会话跟踪：内存 Map（按 dsh 会话 id 隔离）+ 从 events 恢复（S134）。
 */

import type { Context } from 'cordis'
import type { JsonValue } from '../kernel/json.js'
import type { SerenityCapability } from './serenity-bash/capability.js'
import { join } from 'node:path'
import { existsSync, statSync } from 'node:fs'
import { findSerenityRoot } from '../kernel/ccc.js'
import { agentCwdFor } from '../kernel/ccc-roots.js'
import { appendBound, readLastBound, resolveSessionCognitiveTrajectoryLabel, type BindWriteResult } from '../trajectory/bound.js'
import { addWake, WAKE_CATCH_UP_MS, type WakeEntry } from '../trajectory/wake-registry.js'
import { sendToCognitiveTrajectory } from '../wake/scheduler.js'
import { takeQuietRebuildIntent } from '../trajectory/quiet-intent.js'
import { CRO_GUIDE } from '../cro/guide.js'
import {
  listSessions,
  showSession,
  createSession,
  useSession,
  findSession,
  archiveSession,
  parseTrajectoryCode,
  readTrajectoryUid,
  UID_FILENAME,
  COGNITIVE_TRAJECTORY_ACTIONS,
  DEFAULT_SESSION_SCOPE,
  getActiveSessionInfo,
  summarize,
} from '../trajectory/core.js'
import { listResident } from '../trajectory/resident.js'
import { activeTrajectoryDirNames, sweepLegacyTrajectories } from '../trajectory/legacy.js'
import {
  migrateTrajectoryDeclaration,
  resolveTrajectoryTarget,
  validateTrajectoryDeclarations,
} from '../trajectory/declaration-ops.js'
import { listRunningSessionIds } from '../cro/turns.js'
import { sessionsRootDir } from '../trajectory/cleanup.js'
import { hostAgents } from '../host/access.js'
import { hasRunningSubagentDescendants, type SubagentGuardResult } from '../trajectory/reconstruct-guard.js'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { toMessage, makeInjection } from '../kernel/injection.js'
import {
  DEFAULT_LOOKBACK_MS,
  projectDirNameForCwd,
  scanInterruptedSessions,
  createResumeOne,
  formatPendingTools,
  type ScanResult,
  type ResumeOutcome,
} from '../trajectory/interrupted.js'

/**
 * 当前**正在跑轮次**的 dsh 会话 id（用于把 live 会话排除出"待续"名单）。
 *
 * 🔴 **为什么必须排除**：一个正在跑的会话，其日志末条**不是** `session/end-seed`
 * （它还在写），所以按判据本来也不会命中；但排除是**双保险** ——
 * 万一某轮刚被中断、宿主还没来得及继续，把 live 会话当"待续"会导致**重复投递**。
 *
 * ── 🔴🔴 2026-10-23 A105：**从「live 表」改为「在跑表」，且从 `ctx` 取数** ──────────
 *
 * **修前有两个缺陷，叠在一起让这段排除在生产上形同虚设：**
 *
 * ① **`ctx` 传的是 `undefined`** ⇒ `listLiveSessions(undefined)` ⇒ `hostSessions(undefined)`
 *    ⇒ 取不到宿主 ⇒ **live 表恒空** ⇒ `scanInterruptedSessions` 的 `liveIds` 是空集。
 *    ⚠️ 原注释写「ctx 在 execute 里拿不到（本工具只拿到 exec）」，**那句是错的**：
 *    本工具的工厂 `createCognitiveTrajectoryTool(ctx)` **闭包捕获了真 ctx**，
 *    且同文件的 `continue-all-interrupted` 分支早就靠它取 `hostAgents(ctx)` / `hostService(ctx,…)`
 *    —— 见那一支的注释「**必须用工厂参数 `ctx`，不能用 `exec`**」。**同一份源码里，
 *    一处说"拿不到"、另一处说"必须用它"**，这正是两个读数打架的典型形态。
 *
 * ② **粒度错了：`live ≠ 在跑`。** `listLiveSessions` 答的是「宿主认不认识这个会话」
 *    （会话对象已载入本进程），**不是**「它此刻有没有轮次在跑」。
 *    ⇒ 一条**已载入但空闲**的会话会被误排除 ⇒ **它恰恰是"上一轮被重启打断、最该被接走"的那一类**。
 *    2026-10-23 实测：同一时刻 `acc-diag` 把一条会话列为 live，而本动作把它当命中扫出 ⇒
 *    两个口径两个答案；随后真机证明那条会话当时**确实该被接走**。
 *
 * ⇒ **现在答的是「此刻有没有在跑」**，取数口 = `listRunningSessionIds(nowMs)`（`cro/turns.ts`）：
 *   由 `agent/status=running` 置位、`idle` 清位，`TURN_TTL_MS` 兜底。
 *
 * 🔴 **不要再改回「宿主认不认识它」** —— 这是本函数最容易被"改得更省事"而改回去的地方。
 *    「宿主认识」是**载入状态**，「在跑」是**轮次状态**，两者互不蕴含：
 *    载入而空闲（该接走）、在跑但刚被中断（该接走）、在跑且健康（才该排除）。
 *    只有第三格该排除 ⇒ 判据必须是轮次状态。
 *
 * 拿不到 running 表时退化为空集（不阻断扫描，只少一层保护）—— 与修前同口径。
 */
function collectRunningSessionIds(nowMs: number): Set<string> {
  const out = new Set<string>()
  try {
    for (const id of listRunningSessionIds(nowMs)) {
      if (typeof id === 'string' && id) out.add(id)
    }
  } catch {
    /* running 表不可用 → 退化为空集 */
  }
  return out
}

/**
 * 渲染 `interrupted` 扫描结果（人读）。
 *
 * 显示口径：**先给"有没有"，再给每一条的定位信息，最后给边界说明**。
 * ⚠️ 明确写出"这些会话是否续跑由调用方决定" —— 否则读者会以为本动作已经处理了。
 */
function renderInterruptedScan(input: {
  projectDir: string
  lookbackHours: number
  scan: ScanResult
}): string {
  const { projectDir, lookbackHours, scan } = input
  const lines: string[] = []
  const excludedCount = scan.excluded.length
  const undecidableCount = scan.undecidable.length
  lines.push(`═══ 末轮未跑完的 dsh 会话（回看 ${lookbackHours}h）═══`)
  lines.push(`  扫描域: ${projectDir}`)
  // 🔴🔴 D245：**窗口内总数 = 检查 + 排除**，两个数必须同屏。
  //    修前只报「检查 N」⇒ 读者以为"就这么点会话"，而实际上被排除的那批**看不见**
  //    （真机实测：guard 看到「检查 7 · 命中 0」判「没事」，而同一刻生产日志写着
  //     「排除在跑 4 个」—— 该救的 4 个就此无人过问）。
  lines.push(
    `  检查 ${scan.scanned} 个 · 命中 ${scan.sessions.length} · 跳过 ${scan.skipped}` +
      (excludedCount > 0 ? ` · 排除在跑 ${excludedCount} 个` : '') +
      ` · 不可判定 ${undecidableCount} 个` +
      ` · 耗时 ${scan.elapsedMs}ms${scan.errors.length > 0 ? ` · 读取失败 ${scan.errors.length}` : ''}`,
  )
  if (excludedCount > 0) {
    lines.push(
      `  ⓘ 窗口内共 ${scan.scanned + excludedCount} 个会话，其中 ${excludedCount} 个**此刻有轮次在跑**，` +
        `按「正在跑的不该被判为待续」的纪律被排除：`,
    )
    for (const id of scan.excluded) lines.push(`      - ${id}`)
    lines.push('    ⚠️ 这些**没有**被检查过。若你认为其中某个其实已死（进程重启后残留的"在跑"标记），')
    lines.push('      请告知 ACC 维护方 —— 那是「在跑」表的判据问题，不是扫描的问题。')
  }
  // 🔴🔴 A108：「不可判定」单开一桶 —— ⛔ 不许把它与「跳过（看过、判定没事）」混为一谈。
  if (undecidableCount > 0) {
    lines.push('')
    lines.push(`  ⚠️ **不可判定 ${undecidableCount} 个** —— 这些**既不是"命中"也不是"没事"**，是"判不出来"：`)
    for (const u of scan.undecidable) {
      const at = u.lastEventAt !== null ? new Date(u.lastEventAt).toISOString() : '(时间未知)'
      lines.push(`      - ${u.sessionId}（末事件 ${at}）`)
      lines.push(`        ${u.reason}`)
    }
    lines.push('    ⇒ 成因通常是：**一整轮长到 8 MiB 都装不下它的起点**（`turn/start` 在窗口之外）。')
    lines.push('    🔴 **是否处理由你决定**（ACC 不代判）。本仓纪律：**宁可多醒不可漏** ⇒ 倾向按"该接走"处理。')
  }

  if (scan.sessions.length === 0) {
    lines.push('')
    const tails: string[] = []
    if (excludedCount > 0) tails.push(`另有 ${excludedCount} 个在跑，未检查`)
    if (undecidableCount > 0) tails.push(`另有 ${undecidableCount} 个**不可判定**`)
    lines.push(
      tails.length > 0
        ? `✓ 被检查的 ${scan.scanned} 个里没有末轮未跑完的 —— ${tails.join('；')}（见上）。`
        : '✓ 没有末轮未跑完的会话 —— 无需处理。',
    )
    return lines.join('\n')
  }

  lines.push('')
  for (const s of scan.sessions) {
    const at = s.lastEventAt !== null ? new Date(s.lastEventAt).toISOString() : '(时间未知)'
    lines.push(`  · ${s.sessionId}`)
    // 🔴 D244：**形态 ＋ 窗口读数一并给人** —— 调用方要能自己判"该不该注入"。
    //    ⚠️ `lastTurnEndKind` 为 null 是**语义**（形态 B 没有末条 turn/end），不是"没读到"。
    const formText = s.form === 'unclosed' ? '未收尾（窗口内无 turn/end）' : '有收尾（reason.kind 命中）'
    lines.push(`      轮次 turn=${s.turn ?? '?'} · 末事件 ${at}`)
    lines.push(
      `      形态 ${s.form} = ${formText}` +
        ` · 末条 turn/end.kind=${s.lastTurnEndKind ?? 'null'}` +
        ` · 窗口内最后 turn/start=${s.lastTurnStartTurn ?? 'null'}`,
    )
    if (s.pendingTools.length > 0) {
      lines.push(`      ⚠️ 有调用无结果的工具（副作用未知）: ${formatPendingTools(s.pendingTools)}`)
    }
  }

  lines.push('')
  lines.push('判据（两种形态，任一命中即收）:')
  lines.push('  A `interrupted-end`: 末条 `turn/end.reason.kind` ∈ {interrupted, aborted}，且其后没有新的 turn/start。')
  lines.push('      interrupted = 进程崩溃后被 resume 补收尾 ／ aborted = 被正常终止（重启、销毁、用户中断）。')
  lines.push('  B `unclosed`: 窗口内最后一条 `turn/start` 之后没有 `turn/end`（进程在轮内任意位置死掉，宿主来不及写收尾）。')
  lines.push('🔴 **怎么用「形态」判该不该续**（调用方口径，ACC 不代判）:')
  lines.push('  · 投递方式 `cold-resume` ⇒ 该会话**未被载入本进程**（死着）⇒ 真需要接走；')
  lines.push('  · 投递方式 `live+steer` ⇒ 它在进程里 ⇒ ⚠️ **「载入」≠「空闲」**：')
  lines.push('      `form=unclosed` 且 `窗口内最后 turn/start` == 命中 turn ⇒ 可能**那一轮正在跑** ⇒ 先核再注入。')
  lines.push('🔴 本动作**只读** —— 是否续跑、续哪条、几点续，由调用方（你的认知轨迹）决定。')
  lines.push('⚠️ 未完成的工具调用「副作用未知」≠「没执行」：它们可能已写文件 / 已发消息。')
  lines.push('   续跑前应先核对副作用，而不是把那一轮整段重放。')

  if (scan.errors.length > 0) {
    lines.push('')
    lines.push('读取失败（诊断）:')
    for (const e of scan.errors.slice(0, 10)) lines.push(`  · ${e.sessionId}: ${e.message}`)
  }
  return lines.join('\n')
}

/**
 * 渲染 `continue-all-interrupted` 的结果（人读）。
 *
 * 三种形态必须能一眼分清：**dryRun（只预告）** ／ **有命中且全成功** ／ **有失败**。
 * ⚠️ 明确写出"已注入 ≠ 已跑完" —— 与 `send-now` 的回执口径一致（D-族：回执只到注入）。
 */
function renderContinueResult(input: {
  projectDir: string
  lookbackHours: number
  scan: ScanResult
  outcomes: ResumeOutcome[] | null
  dryRun: boolean
}): string {
  const { projectDir, lookbackHours, scan, outcomes, dryRun } = input
  const lines: string[] = []
  const excludedCount = scan.excluded.length
  const undecidableCount = scan.undecidable.length
  const head = dryRun ? '续跑预告（dryRun，未注入任何消息）' : '中断续跑结果'
  lines.push(`═══ ${head}（回看 ${lookbackHours}h）═══`)
  lines.push(`  扫描域: ${projectDir}`)
  // 🔴🔴 D245：与 `renderInterruptedScan` 同口径 —— 排除数必须同屏（理由见那里的注释）。
  lines.push(
    `  检查 ${scan.scanned} 个 · 命中 ${scan.sessions.length} · 跳过 ${scan.skipped}` +
      (excludedCount > 0 ? ` · 排除在跑 ${excludedCount} 个` : '') +
      ` · 不可判定 ${undecidableCount} 个` +
      ` · 耗时 ${scan.elapsedMs}ms`,
  )
  if (excludedCount > 0) {
    lines.push(`  ⓘ 另有 ${excludedCount} 个会话**此刻有轮次在跑**，未检查：${scan.excluded.join('、')}`)
  }
  if (undecidableCount > 0) {
    lines.push(
      `  ⚠️ 另有 ${undecidableCount} 个**不可判定**（既非同中、也非没事），**未处理**：` +
        scan.undecidable.map((u) => u.sessionId).join('、'),
    )
    lines.push('    ⇒ 若要处理它们，须人工/调用方判断（ACC 不代判）。')
  }

  if (scan.sessions.length === 0) {
    lines.push('')
    const tails: string[] = []
    if (excludedCount > 0) tails.push(`另有 ${excludedCount} 个在跑，未续`)
    if (undecidableCount > 0) tails.push(`另有 ${undecidableCount} 个不可判定`)
    lines.push(
      tails.length > 0
        ? `✓ 被检查的 ${scan.scanned} 个里没有末轮未跑完的 —— ${tails.join('；')}（见上）。`
        : '✓ 没有末轮未跑完的会话 —— 无需续跑。',
    )
    return lines.join('\n')
  }

  lines.push('')
  if (dryRun) {
    lines.push('将对这些会话注入续跑消息:')
    for (const s of scan.sessions) {
      const at = s.lastEventAt !== null ? new Date(s.lastEventAt).toISOString() : '(时间未知)'
      lines.push(`  · ${s.sessionId}  turn=${s.turn ?? '?'}  末事件 ${at}`)
      if (s.pendingTools.length > 0) lines.push(`      副作用未知: ${formatPendingTools(s.pendingTools)}`)
    }
    lines.push('')
    lines.push('要真的执行，去掉 dryRun 再调用一次。')
    return lines.join('\n')
  }

  const okCount = (outcomes ?? []).filter((o) => o.ok).length
  const failCount = (outcomes ?? []).length - okCount
  lines.push(`结果：已注入 ${okCount} ／ 失败 ${failCount}`)
  lines.push('')
  for (const o of outcomes ?? []) {
    lines.push(o.ok ? `  ✓ ${o.sessionId}  (${o.how ?? '已注入'})` : `  ✗ ${o.sessionId}  ${o.error ?? '未知原因'}`)
  }
  lines.push('')
  lines.push('⚠️ 回执只到「消息已注入」——**不表示**目标已经跑完或已答复。')
  lines.push('   要确认它真的动了，去看该会话的日志 / 它自己的 SESSION.md。')
  if (scan.errors.length > 0) {
    lines.push('')
    lines.push('扫描期读取失败（诊断）:')
    for (const e of scan.errors.slice(0, 10)) lines.push(`  · ${e.sessionId}: ${e.message}`)
  }
  return lines.join('\n')
}
/** 当前 dsh 会话 id（use/close 按会话隔离的 scope） */
function agentScope(exec: { agent?: { session?: { id?: string } } }): string {
  return exec.agent?.session?.id ?? DEFAULT_SESSION_SCOPE
}

/**
 * 当前 dsh 会话对象（绑定的读写都要用它）；无 `append` → null。
 *
 * 🔴 **2026-09-21 修 F3（原实现是 F1 的上游成因）**：本函数原先把会话**削成只带 `append` 的包装对象**。
 * 但 `appendBound` / `readLastBound` 定位"这是哪条会话、哪个 CCC 根"靠的是
 * `session.header.id` 与 `session.header.cwd`（见 `trajectory-bound.ts` 的 `sessionHeader`）——
 * **包装对象没有 header** ⇒ ① `appendBound` **在读 id 处直接 `return false`**（静默 no-op）
 * ⇒ **`use` 这条路从来不写当前载体的绑定**（实证吻合：S142 §7.4 记录"当前载体的绑定**直到
 * 17:05 那次 rebuild 才写入**"）② `readLastBound` 同样恒 null ⇒ G1 切换守卫只能靠内存回退。
 * ⇒ 改为**返回原会话对象**（只增字段、不削字段）：只用 `append` 的调用点行为不变，
 *   而绑定读写从此拿得到 header。
 */
function agentDshSession(
  exec: { agent?: { session?: unknown } },
): { append: (type: unknown, data: unknown) => unknown; header?: unknown } | null {
  const s = exec.agent?.session as { append?: unknown } | undefined
  return s && typeof s.append === 'function'
    ? (s as { append: (type: unknown, data: unknown) => unknown })
    : null
}

/**
 * 当前绑定的权威 dirName（优先持久化 bound——防内存被误 use 污染；无 bound 回退内存 active）。
 * 供 G1 守卫对比目标会话是否切换。
 */
function currentBoundDirName(exec: { agent?: { session?: unknown } }, scope: string): string | null {
  const dsh = agentDshSession(exec)
  const bound = dsh ? readLastBound(dsh) : null
  if (bound) return bound.dirName
  return getActiveSessionInfo(scope)?.dirName ?? null
}

// ── v1.34.1：SEP（Session Extension Protocol）整体废除 ──
// 原「CCC 注册 session-tool MSM → ACC 在生命周期点 spawn 它」的协议 + 脚本管道已删除
// （所有者裁决「能落 harness 已有原语，就不要自造协议 + 脚本管道」）。扩展面改为：
//   · 轨迹挂哪些 skill → SESSION.md frontmatter 声明 + systemPrompt.section（docs/04-lifecycle.md）
//   · 其余扩展 → harness 已有原语（工具/section/配置），不再经 ACC 的钩子通道。

/** `trajectory` 命名的参数（规划器按命令行语法归一后的键；缺省/互斥等校验在各分支与 core 里） */
export interface TrajectoryArgs {
  action?: string
  name?: string
  uid?: string
  note?: string
  desc?: string
  id?: string
  issue?: string
  goal?: string
  force?: boolean
  dryRun?: boolean
  target?: string
  at?: string
  message?: string
  replyRequested?: boolean
  all?: boolean
}

/**
 * `trajectory` 能力（原 logbook；v1.33 S142 §32 更名 + 动作收敛；v1.158.0 起是 serenity_bash 的原生命令）。
 * `run` 的 `env.ctx` 供 use/create/rebuild 等分支取宿主服务。
 */
export const TRAJECTORY_CAPABILITY: SerenityCapability = {
  doc: {
  // 🔴 本描述按 **EAP 五层压缩层级**组织（owner 令 2026-10-16；2026-10-20 二次重写；
  //    2026-10-24 三次重写 = owner 令「用符合 EAP 的自然语言」）。
  //    用**数组 join** 而非一长串 `+`：每个元素 = 一段，段的边界在源码里可见。
  //    ⚠️ 相邻字符串字面量在 JS 里**不会**自动拼接（那不是 JS 语法）——必须显式 join 或 `+`。
  //    🔴 第三版的关键改动是**行文形态**：前两版用全大写 + 斜杠枚举 + ⇒ 箭头做压缩标记，
  //       那**把重建成本推给读者**（EAP 反对的形态）。本版全部改为自然英语散文，
  //       句子自己承担结构；段落顺序仍对应五层（公理/本体/拓扑/动力学/表面）。
  //    🔴 join 分隔符是 `\n\n` 而非空格：自然语言靠**段落**分段，粘成一行会毁掉这一点。
  //    🔴 判据守恒：66 条语义逐条仍在（校验件 = AGENT_SESSIONS/S142 的 prompt-cost11.dev.test.ts）。
  details: [
    'A cognitive trajectory is a durable body — its SESSION.md — that outlives every conversation carrying it.',
    'The trajectory is the subject and the conversation is only its carrier, so rebuilding the carrier leaves SESSION.md byte for byte identical. A trajectory has no lifecycle: it never completes, closes, or expires, and its age never counts against it — only where it is stored changes, so archiving removes it from the active list without touching its directory. Identity is the code, the fixed `YYYY-MM-DD--<code>[--<desc>]` segment of the directory name, never the summary or the title; create --id chooses it.',
    'What this tool never does: it never deletes a trajectory, never edits the content of SESSION.md, and never schedules recurring work, because that belongs to cro-guide.',
    'A trajectory is a directory under AGENT_SESSIONS/ holding a SESSION.md, a carrier is a dsh session bound to one, and the binding declaration is the file current.dsh_session_bind inside the trajectory: one file per trajectory, a single slot, never a table.',
    'A session belongs to at most one trajectory for its whole life, so use refuses a session already carrying another, and there is no override flag — to give another trajectory a carrier, open a new session. A trajectory has at most one current carrier, and the binding declaration is the only truth about which, so other open sessions are simply unbound; never infer a binding from a session looking active. A declaration whose session no longer exists counts as unbound, and no cleanup is required, because a stale declaration deliberately records who carried the trajectory last.',
    // 🔴 2026-12-06：这一段原先复述了 `action` 参数里已经逐条列出的动作分组（两处同一事实）。
    //    保留**分组判据**（那句"按会不会改变我的绑定"），⛔ 删掉动作清单一半 —— 清单只在参数描述里留一份。
    'Actions are grouped by effect, and the grouping answers one question: would this change what I am bound to?',
    'Choose by rule, not by guess. Not yet bound and starting new work: create, which activates itself at once when there is no prior binding. Already bound and recording a separate future line: also create, since that leaves your binding intact and you can activate it later with send-now. Want this conversation to move: use, and treat its refusal — when the session already carries another trajectory — as the design rather than an error to work around. Want another trajectory to act: send-now, whose target needs no prior setup, since a live session is created, bound, and injected when none exists.',
    'Read a receipt for no more than it says. send-now returns a synchronous receipt meaning the message was injected and the turn started; it never means the target ran or replied, and to prove the target moved you must read its SESSION.md. send-now never queues behind the current turn — a busy target is steered mid-turn while an idle one starts at once. send-later is fire-and-forget by design, with no receipt and no recall.',
    // 🔴 2026-12-08 owner 令：「send-later 是可以用于等待的，这个在 tool 中强调下，目前我们轨迹规划时间的能力不太好」
    //    诊断：此前 send-later 在这里只被描述成"投递"（fire-and-forget），**"等待原语"这层用途一个字都没有**
    //    ⇒ 轨迹普遍不知道"有上界的等待"该由谁承担，于是要么原地空转查同一个读数，要么把"要不要等"丢回给 owner。
    //    这一段补的就是那层：**等待不是只有 send-now 一种，send-later 才是真正等得起的那个**。
    'Waiting is a first-class use of send-later, not a workaround. When something has a bounded but unknown delay — npm propagation, a background job, a cache warming, a human who must answer — the right move is to schedule yourself a wake at a time you estimate, then END THE TURN. Come back and read the outcome. Do not spin: repeatedly re-reading the same measurement neither advances it nor changes its answer, and it burns the one resource you cannot restock. Do not hand the wait back to the human either — "shall I wait, or will you?" spends their attention on a decision that has only one sensible answer. Estimate the bound generously, say what you expect to see when you wake, and let the scheduler carry the interval. This is also how the ordinary self-addressed wake works: schedule yourself, finish the turn, and let the wake start the next one — nobody else has to ask you to continue.',
    'Set the wake to the time you actually expect the condition to hold, not to the moment you stopped checking. A wake that fires too early costs one extra look; a wake set at the far end of a generous bound costs nothing but wall time. If the condition turns out to be wrong when you wake, the correct response is to reschedule with a new estimate and say what changed — never to fall back on polling.',
    'The asymmetry is deliberate: send-now may create a missing carrier, send-later never does, because scheduling work for a trajectory that never existed is almost always a mistyped name. A carrier guard applies to send-now: it creates a carrier automatically only for a trajectory that has never had one, and otherwise refuses, either because a declaration exists but its session is gone or because the declared session cannot be resolved at all — one trajectory keeps one carrier.',
    // 🔴 2026-12-06 删：原先这里有一句 `Required and optional parameters are stated on each parameter
    //    below; read those rather than this description.` —— 它是**纯指针**（109 chars 只为说"别读这里"），
    //    而 schema 本身就把参数列在下面；说完这句反而多占一段。
    'Two rules of conduct, not operations. create and send-now both cost real work and must serve a human intent, so call create only when the user asked for a new line of work or confirmed one — never to tidy up and never to pre-provision what nobody requested; when in doubt, ask. That is etiquette with a cost rather than a mechanical gate. And to describe yourself rather than operate: your own charter in PROMPT.md, a resident declaration through resident.serves in trajectory.yaml (the legacy trajectory.json mirror is still read), and self-restriction by tool, write and command whitelists all live in admin config docs trajectory-self (in serenity_bash) — read that chapter before changing any file in your own directory. To create a trajectory that serves an IM channel (im-bridge), follow the full recipe in admin config docs im-bridge section 4: trajectory create → write its PROMPT.md reply discipline → set im.account in trajectory.yaml (the legacy im-account file is still read) → verify with im-bridge status.',
  ].join('\n\n'),
  parameters: {
    action: {
      type: 'string',
      enum: [...COGNITIVE_TRAJECTORY_ACTIONS],
      required: true,
      description: [
        'Subcommand — grouped by effect.',
        'LIFECYCLE (changes THIS conversation\'s binding):',
        'list (inventory + stats) / show (a code, dir name, or fuzzy keyword) /',
        'create (new trajectory; --id sets its code, --name sets its display name (name.md; the declaration name field takes priority once trajectory.yaml exists). Activates itself when you have no binding, otherwise leaves your binding untouched and tells you how to activate it) /',
        'use (activate context for THIS conversation; refuses if this session already carries another trajectory — no override) /',
    'rebuild (clear-and-rebuild current conversation — optional --note sets the task focus for the rebuilt self; it auto-continues from SESSION.md; only the ACC idle quiet rebuild makes it stand idle, never a flag) /',
        'archive (move a trajectory to the archived area; one-way, refuses to overwrite, content untouched — --dryRun previews).',
        'DELIVERY (sends one message to ANOTHER cognitive trajectory; your binding is unchanged):',
        'send-now (deliver RIGHT NOW; the target needs no prior setup — if it has no live session, one is created and bound automatically) /',
        'send-later (one future instant + one message; fire-and-forget, and it does NOT auto-create a target. 🔴 This is also THE waiting primitive: for any bounded-but-unknown delay, schedule yourself a wake and end the turn — do not spin on the same reading, and do not ask the human whether to wait).',
        'REFERENCE: cro-guide (no parameters: prints the CRO programming guide, including a ready-to-use sample snapshot) /',
        'resident (READ-ONLY: the roster of trajectories that declared themselves RESIDENT, each with its own `serves` sentence. Residency governs BEING FOUND, not being kept alive — it never touches the scheduler).',
        'DECLARATION HYGIENE (trajectory directory declarations — trajectory.yaml is the primary file, legacy trajectory.json is its mirror during the dual-track period): sweep (delete legacy files that have no reader/writer anymore; --dry-run previews) /',
        'validate (schema + drift check; optional <dir|code> target, default all active trajectories) /',
        'migrate (write trajectory.yaml from the legacy JSON declaration; <dir|code> or --all; --dry-run previews; idempotent).',
        // 🔴 2026-12-06：这一段原先 300+ chars，把两个**已退役**动作的历史、日期、以及
        //    "别去调它们"的劝告全写了一遍。**route 保留，叙述砍掉**：
        //    判据在 tests/trajectory-tool.test.ts（要求出现 RETIRED ＋ scheduler）——
        //    没有路标，模型会一直找一个不存在的入口；但"为什么退役/哪天退役"属 CHANGELOG。
        'Not available: the `interrupted` / `continue-all-interrupted` actions are RETIRED — unfinished sessions are continued automatically by the container\'s wake scheduler (60s tick). Do not call them; there is nothing to call.',
      ].join(' '),
    },
    name: { type: 'string', description: 'show/use/archive/uid identifier (a trajectory code S### or custom code / dir name / legacy UID / fuzzy keyword); create: the trajectory display name written to name.md (≤80 chars, single line; declaration name in trajectory.yaml takes priority when present)' },
    uid: { type: 'string', description: `uid: READ-ONLY legacy field. Omit to read a trajectory's legacy ${UID_FILENAME}. Passing any value is REJECTED — setting one is retired; the code is the identity now.` },
    note: { type: 'string', description: 'rebuild: task focus ≤200 chars for the rebuilt self — what to work on next (short, no history; SESSION.md holds the full history). Injected as "- Task focus: …" into the rebuild anchor.' },
    desc: { type: 'string', description: 'create: short description (any language, ≤5 words; mutually exclusive with issue). 🔴 AUTHORIZATION: create is user-intent-driven — do not create a trajectory the user did not ask for (see the tool description).' },
    id: { type: 'string', description: 'create: the trajectory CODE to assign (its stable unique identity — this is what you later pass as name/target). Omit to auto-assign S###. Allowed [A-Za-z0-9._-], starts alphanumeric, ≤64, must NOT contain Chinese or "--" (that is the dir-name separator); must not collide with an active trajectory code.' },
    issue: { type: 'string', description: 'create: ticket number (e.g. apaas-26116; dir named YYYY-MM-DD--<issue>; mutually exclusive with desc)' },
    goal: { type: 'string', description: 'create: one-sentence goal (optional)' },
    force: { type: 'boolean', description: 'use: RETIRED (2026-10-20) — switching is refused unconditionally; the flag still parses so an old call gets an explanation, never an override.' },
    dryRun: { type: 'boolean', description: 'create: preview mode (no actual changes).' },
    target: { type: 'string', description: 'send-later/send-now: target cognitive trajectory (S### or AGENT_SESSIONS directory name)' },
    at: { type: 'string', description: 'send-later: future instant (RFC3339 with timezone, or relative +30m / +2h). 🔴 For WAITING, set this to when you expect the condition to hold — then end the turn instead of polling.' },
    message: { type: 'string', description: 'send-later/send-now: the single message delivered to the target cognitive trajectory. send-now may create and bind a carrier ONLY when the target has never had one — acceptable only for a delivery the user actually wants made (user-intent-driven), never for speculatively starting work.' },
    replyRequested: {
      type: 'boolean',
      description:
        'send-now ONLY (default false). Set true when THIS message needs an answer: the delivered text then carries an explicit line asking the target to reply via send-now --target <you>. ⚠️ It makes the REQUEST visible in the target\'s carrier — it does NOT guarantee a reply, and it does NOT change delivery semantics. Leave it off for ordinary one-way notices (not every message needs an answer).',
    },
    all: { type: 'boolean', description: 'migrate: apply to every active trajectory (mutually exclusive with a <dir|code> target).' },
    // 🔴 `lookbackHours` was removed on 2026-11-15 together with the two inspection actions
    //    (`interrupted` / `continue-all-interrupted`) — it had no other consumer. Keeping the
    //    declaration would re-introduce the v1.129.0 defect in reverse: a schema that advertises
    //    a parameter the implementation silently ignores. (D310: 双向都要对.)
  },
  },
  async run(rawArgs, env): Promise<JsonValue> {
    const root = env.root
    const ctx = env.ctx
    const exec = env.exec
    const args = rawArgs as TrajectoryArgs

    switch (args.action) {
      case 'list': {
        // v1.33：原 `summary` 动作并入 list（用户裁决）——清单 + 全库统计一次给全
        return listSessions(root) + '\n' + summarize(root)
      }
      case 'show': {
        if (!args.name) throw new Error('show requires name (S### or directory name)')
        return showSession(root, args.name)
      }
      case 'create': {
        const isDryRun = args.dryRun ?? false
        // 对齐 osp：desc/issue 二选一（缺省/互斥均在 createSession 内报错）
        const result = createSession({
          root,
          desc: args.desc,
          issue: args.issue,
          id: args.id,
          goal: args.goal,
          displayName: args.name,
          dryRun: isDryRun,
        })
        const message = result.message
        if (isDryRun) return message

        // 🆕 2026-10-16（owner 令，S142）：**create 的分支语义由"有无绑定"决定**。
        //
        // 🔴 **为什么必须分开**（这是两条不同的意图，此前被同一个动作混在一起）：
        //   · **无绑定** ⇒ 调用方开着一条尚未归属任何轨迹的会话，`create` 的意图**就是**"从这里开始"。
        //     若仍只建不绑，调用方**必须再敲一次 `use`**，否则新轨迹没有任何载体
        //     ⇒ 后续 `send-now`/唤醒全部报"无绑定会话记录"（本仓已实测过同族形态）。
        //   · **已有绑定** ⇒ 调用方**正在**某条轨迹上工作，`create` 多半是"顺手记一件将来的事"。
        //     此时若夺走绑定，**当前轨迹被静默抛弃**（v1.25.11 旧行为正是如此，故 U6 收回）。
        //
        // ⇒ 判据 = `currentBoundDirName`（**持久化 bound 优先**，无则回落内存 active）。
        const scope = agentScope(exec)
        const priorBound = currentBoundDirName(exec, scope)

        if (priorBound === null) {
          // ── 路径①：无绑定 ⇒ 直接激活（等价于紧接着调了一次 `use`）──
          // 复用 `useSession` 而非自己写绑定：它同时做三件必须一起做的事
          //   （写内存激活态 / 产出 SESSION CONTEXT 文本 / 给出 dirName+mdPath），
          // 自己拼一遍就是**第二份会漂的实现**（单真相源纪律）。
          const active = useSession(root, result.dirName, scope)
          const info = getActiveSessionInfo(scope)
          const dsh = agentDshSession(exec)
          if (dsh && info) {
            appendBound(dsh, 'activate', {
              dirName: info.dirName,
              mdPath: info.mdPath,
              sessionId: info.sessionId,
              note: 'auto-activated on create (no prior binding)',
            })
          }
          return [
            message,
            `✓ Auto-activated (it had **no binding** before): ${active.dir} — subsequent work writes back to that trajectory's SESSION.md.`,
            `  (Rule: no binding before create ⇒ activate; with a binding we only create, never take over — see below.)`,
          ].join('\n')
        }

        // ── 路径②：已有绑定 ⇒ 只建不夺 ＋ 显式告知"怎么激活它"──
        return [
          message,
          `⚠ This trajectory was NOT activated — currently bound to ${priorBound}; the existing binding wins (we do not take over the one you are using).`,
          `  To activate it (and open a session under its name): run trajectory send-now ${result.dirName} <message> —`,
          `  if the target has no live dsh session, one is created and bound, with the usage prompt and your message injected together.`,
        ].join('\n')
      }
      case 'use': {
        if (!args.name) throw new Error('use requires name (S### or directory name)')
        const scope = agentScope(exec)
        // 目标目录名：findSession 定位（精确/编码/模糊——编码无关）
        const targetEntry = findSession(join(root, 'AGENT_SESSIONS'), args.name)
        if (!targetEntry) throw new Error(`Session not found: "${args.name}". Use "list" to see available sessions.`)
        const targetDirName = targetEntry.dirName
        // 🔴 G1 硬守卫（D172，owner 2026-10-20 裁「use 直接报错」）：**不许原地改宗**。
        //
        // 旧实现留了 `--force` 后门，于是"一条会话先后属于两条轨迹"在事实上可能发生。
        // owner 的要求是一条会话**终身**只属于一条轨迹 ⇒ 后门整条退役。
        //
        // ⚠️ `--force` 参数**保留解析**（不报 unknown-arg）：老调用会命中这里并拿到
        // **说明为何退役**的文案 —— 静默忽略比报错更坏（本仓 D131：错误文案不是机制的证据）。
        const currentDir = currentBoundDirName(exec, scope)
        if (currentDir !== null && targetDirName !== currentDir) {
          throw new Error(
            `这个会话已经承载认知轨迹「${currentDir}」，不能改宗到「${targetDirName}」。\n` +
            `一个会话终身只属于一条认知轨迹（2026-10-20 裁决，--force 已退役）。\n` +
            `要继续用「${currentDir}」⇒ 不用任何操作；要给「${targetDirName}」开一个载体 ⇒ 新建一条会话再 use。`,
          )
        }
        const active = useSession(root, args.name, scope)
        const info = getActiveSessionInfo(scope)
        // 持久化归属（D172）：写**轨迹目录里的自我交代**。
        //
        // 生命周期（`trajectory/bind-file.ts` 头注）：走到这里只有两种迁移 ——
        //  · 该会话此前无归属 ⇒ **acquire**
        //  · 已归属**同一条**轨迹 ⇒ **幂等重入**（不产生第二次写语义）
        // ⛔ `switch` 已由上面的硬守卫挡掉；`takeover` 只属于 rebuild 路径。
        const dsh = agentDshSession(exec)
        // 🔴 **写入结果必须进回执**（2026-10-20，由 S196 的实测逼出）：
        //    `use` 的回执此前只说"已激活"，而绑定写没写成**完全看不出来** ⇒
        //    实测里出现了「回执成功、标题已改、绑定文件逐字节未变」这种组合，
        //    使用者只能靠事后比对 mtime 才发现 ⇒ 那是把"真相源没更新"伪装成成功。
        //    ⚠️ 标题改名走的是另一条通路（它有日志），所以"标题变了"**不能**当绑定成功的证据。
        let bound: BindWriteResult | null = null
        if (dsh && info) {
          // 🔴 **`use` 无条件覆盖绑定**（owner 2026-10-20 裁决，原话：
          //    「use 只要被调用了，可以无条件覆盖绑定到当前会话（这说明当前会话肯定活着啊）」）。
          //
          // 🔴🔴 **2026-10-20 晚些时候的自我更正（由一条 skiff 轨迹的真机实测逼出）**：
          //    上一版**收窄了这条裁决** —— 传 `alive` 探针，让"活的旧载体"仍然拒绝
          //    （当时我写的理由是"那是 IMMUTABLE 2 的真实冲突"）。**那个理由是错的**：
          //    IMMUTABLE 2 要求"一条轨迹至多一个当前载体"，而**单槽位文件**在结构上已经保证
          //    了这一点 —— 覆盖后旧载体只是**不再是载体**，不变量并没有被违反。
          //
          //    收窄的真实代价（现场）：`send-now` 给一条轨迹自动建了载体（它必须写绑定，
          //    否则唤醒路径找不到载体 —— 见 `createAndBindTarget` ③），而**人**那条会话
          //    （微信 route）随后 `use` 时，被这个机器建来的活载体挡住 ⇒ 表现为
          //    「同一条轨迹的绑定反复被顶掉 / use 一直 not-written」，只能干等它退场。
          //    ⇒ 回到裁决原文：`use` 拿来的是**调用者自己的会话**，它此刻活着本身就是证明。
          //
          // ⚠️ **仍然会出声**：被顶掉的载体 id 进回执的 `bindingReplaced`
          //    （D186 同族：可以覆盖，但不许静默覆盖）。
          bound = appendBound(dsh, 'activate', {
            dirName: info.dirName,
            mdPath: info.mdPath,
            sessionId: info.sessionId,
            takeover: true,
          })
        }
        // 内联完整性检查（v1.33）：原 health/qa 因"判据＝旧模板"被淘汰，这里只留不依赖模板的两项
        // —— **提示，不阻断**（用户裁决原话："通过就静默，不通过就提示，注意不是报错"）
        const advisory = advisoryHint(targetEntry.dirName, join(targetEntry.path, 'SESSION.md'))
        const out: Record<string, JsonValue> = { dir: active.dir, mdPath: active.mdPath, context: active.context }
        if (advisory) out.advisory = advisory
        // 🔴 绑定结果**显式**回报（三态，缺一不可）：
        //  · `written`     —— 真相源已改写，`use` 真的落地了（若顶掉了旧载体 ⇒ 带出 `bindingReplaced`）
        //  · `not-written` —— 写没成 ⇒ 契约下**仍是未绑定**（绝不谎报"已激活"就是绑定完成）
        //  · 缺省不出现   —— 只在真的没走到写入分支时才没有这一格
        //
        // 🔴 **`bindingHint` 必须指名是哪一半失败**（2026-10-20；两条失败路径的读数是不同的：
        //    header 取不到 vs 槽位被别人占着。此前一律印 header 文案，把实测者带偏过一轮）。
        if (bound !== null && bound.ok) {
          out.binding = 'written'
          if (bound.replaced !== undefined) {
            out.bindingReplaced = bound.replaced
            out.bindingHint =
              `已顶掉原载体 ${bound.replaced}（owner 裁决：use 无条件覆盖到当前会话）。`
              + `若那条会话还活着，它此刻**不再**承载「${info?.dirName ?? targetEntry.dirName}」——`
              + '这是单槽位的必然结果，不是错误；需要它继续承载就再对它 `use` 一次。'
          }
        } else if (bound !== null) {
          out.binding = 'not-written'
          out.bindingCode = bound.code
          out.bindingHint =
            `绑定未写入（${bound.code}）：${bound.detail}`
            + ` ⇒ 按契约「绑定声明是唯一真相」，「${info?.dirName ?? targetEntry.dirName}」此刻仍是**未绑定**。`
            + ' 会话标题与绑定无关，**不能**当作绑定成功的证据。'
        }
        // (b)(c) 已退役（D172）：
        //  · "只留一条"不再需要 —— 轨迹的槽位是**一个文件**，写入即覆盖，没有可以退的第二条；
        //  · "悬空清理"不再需要 —— owner：「sessionId 不存在 ⇒ 视同没绑定」，过期文件自动失效。
        return out
      }
      case 'rebuild': {
        // v1.30：rebuild 并入 logbook（原独立 session_rebuild 工具）——超限重建：
        // 复用旧 dsh 会话原地清空重来（Ship of Theseus），turn-stopping 时执行真正 replace
        const dshSessionId = (exec as { agent?: { session?: { id?: string } } }).agent?.session?.id ?? ''
        if (!dshSessionId) throw new Error('Unable to determine the current dsh session id')
        // 空闲 quiet rebuild 的判据在 ACC 侧（调度器注入空闲提示时 arm）；模型传什么都不改变它
        const quiet = takeQuietRebuildIntent(dshSessionId)

        // 🔴🔴 **机械接手的执行面（2026-11-16 owner 令；2026-11-17 明确其边界）**：
        //    「rebuild 一旦被调用 就是 acc 机械接手了。此时如果整体输入不到 1000m 则正常
        //      rebuild，超过则 reconstruct。」
        //
        // ## 分工（两条令合成的完整语义，⚠️ 别只读一半）
        //   · **提醒**（`seams/cognitive-trajectory-lifecycle.ts` 的 `handoverReminderText`）：
        //     **只由上下文压力触发**，⛔ 累计量不是提醒触发源 —— owner 定第一原则是
        //     **不打扰轨迹自身的节奏**，何时交接由模型按自己节奏决定。
        //     提醒文案**只指名 `rebuild`**（owner 裁 1.A：模型只需一个动作名）。
        //   · **分流**（就是本段）：模型一旦**真的调了** `rebuild`，就是 ACC 机械接手，
        //     此刻才看累计量：不到 1000M ⇒ 正常 rebuild；≥1000M ⇒ reconstruct。
        //
        // ## 为什么分流必须在这里（而不是让模型选）
        //   对会话而言 `rebuild` 与 `reconstruct` 是**同一件事**（"把我换掉"）；
        //   走哪条是机械的账。让模型判断一次只会多一次思考、多一次选错的机会。
        //   ⚠️ 这**不是**"ACC 自行换载体"：触发权在模型（它先调了 rebuild），
        //      ACC 只决定**用哪种方式**兑现这次调用。
        //
        // ## 为什么"不改道"是个缺陷（v1.137.0 及以前）
        //   **原地清空不会让累计量回落**（换讲者，日志还是那么大）⇒ 超限会话每轮重新超限，
        //   `rebuild` 在那个量上一分钱也降不下来 —— 判据恒真、动作恒错，且无读数会说出来。
        //
        // ## 判据来源与失败方向
        //   读 `tokenUsage.totals` 四桶；**读不到 ⇒ 不路由**（fail-open 到 rebuild）。
        //   ⚠️ fail-open 的理由：路由失败若退化成"什么都不做"，一次超限会话会**彻底卡住**；
        //      而退回 rebuild 至少完成"清空"这件它就请求了的事。
        let subagentGuard: SubagentGuardResult | null = null
        {
          // ⚠️ 类型用 `number | null`：`cumulativeTokens` 不在本文件的作用域里（它是动态 import 的），
          //    写成 `ReturnType<typeof …>` 会在**类型层**引用一个运行时才存在的绑定 ⇒ TS2304。
          let totals: number | null = null
          // ⚠️ `mod` 必须声明在 try 之外：`finally` 里要写诊断，而 `finally` 看得见外层绑定。
          let mod: typeof import('../trajectory/reconstruct.js') | null = null
          try {
            mod = await import('../trajectory/reconstruct.js')
            const session = (exec as { agent?: { session?: unknown } }).agent?.session
            const read = session ? mod.readTokenTotals(ctx, session) : null
            totals = read ? mod.cumulativeTokens(read) : null
            if (totals !== null && totals >= mod.RECONSTRUCT_TOKEN_THRESHOLD) {
              // owner 2026-12-23：1000m 交接遇未完成 subagent 不硬性重建（docs/04-lifecycle.md）
              subagentGuard = await hasRunningSubagentDescendants(ctx, dshSessionId)
              if (subagentGuard.state === 'none') {
                const rerouted = mod.queueReconstruct(ctx, {
                  root,
                  note: args.note as string | undefined,
                  dshSessionId,
                })
                return {
                  ok: true,
                  queued: rerouted.queued,
                  rerouted: 'reconstruct',
                  cumulativeTokens: rerouted.cumulative,
                  threshold: mod.RECONSTRUCT_TOKEN_THRESHOLD,
                  anchor: rerouted.anchor,
                  sessionMdPath: rerouted.sessionMdPath,
                  instruction:
                    `Rebuild was rerouted to reconstruct: this session's cumulative usage is ${rerouted.cumulative} `
                    + `≥ threshold ${mod.RECONSTRUCT_TOKEN_THRESHOLD}, and clearing in place would NOT bring it down. `
                    + 'When this turn ends: a NEW dsh session is created, this cognitive trajectory is bound to it, '
                    + 'the continue anchor is injected there, and the current session is archived. '
                    + 'Resume from SESSION.md in the new conversation — do not keep working in this one.',
                }
              }
              // running / unknown ⇒ 退回原地清空（不建新载体、不归档、不 cancel 子会话），并落守卫诊断
              mod.writeReconstructGuardDiag(root, {
                sessionId: dshSessionId,
                state: subagentGuard.state,
                cumulative: totals,
                running: subagentGuard.running,
                detail: subagentGuard.detail,
              })
            }
          } catch {
            /* 路由判据异常 ⇒ fail-open 到 rebuild（见上方理由），绝不因此阻断调用 */
          } finally {
            /**
             * 🔴🔴 **观测面（2026-11-20 从已删的 `makeReconstructWhen` 搬到这里）**。
             *
             * 原处是那个条件可见工具的 `when` 回调：宿主**每步**问一次"要不要放出工具"，
             * 它顺带按会话节流 60s 落一条诊断。工具面删除后那个回调没了 ⇒ 观测会整条消失。
             *
             * **搬到这里的理由（不是"随手放一处"）**：
             *   ① 这里**本来就要读四桶、本来就要判阈值** ⇒ 多写一行诊断是**零额外成本**；
             *   ② 那个读数要回答的问题是「**机制到底读到了多少**」，
             *      而**只有当它真的要改道时，这个答案才有用** —— 平时读数再密也没人去看。
             * ⚠️ **如实登记的代价**：取样密度从"每步（节流 60s）"降到"每次调 rebuild 一次"。
             *    ⇒ 若将来要看"这条会话当前累计多少"，改用 `readTokenTotals` 现读，⛔ 别指望这个文件是仪表盘。
             * ⚠️ `isOk()` 判空是**必须**的：`finally` 在 import 失败时同样会跑，而那时 `mod` 仍是 null。
             */
            if (
              mod !== null
              && typeof mod.writeReconstructDiagForRoute === 'function'
              && (subagentGuard === null || subagentGuard.state === 'none')
            ) {
              try {
                mod.writeReconstructDiagForRoute(root, {
                  sessionId: dshSessionId,
                  cumulative: totals,
                  threshold: mod.RECONSTRUCT_TOKEN_THRESHOLD,
                  rerouted: totals !== null && totals >= mod.RECONSTRUCT_TOKEN_THRESHOLD,
                })
              } catch {
                /* 诊断写盘绝不影响主流程 */
              }
            }
          }
        }

        const { queueRebuild } = await import('../trajectory/rebuild.js')
        const result = await queueRebuild(ctx, {
          root,
          note: args.note as string | undefined,
          agentCwd: agentCwdFor(exec),
          dshSessionId,
          quiet,
        })
        return {
          ok: true,
          queued: result.queued,
          anchor: result.anchor,
          sessionMdPath: result.sessionMdPath,
          instruction: subagentGuard !== null && subagentGuard.state !== 'none'
            ? (subagentGuard.state === 'running'
              ? `Rebuild was NOT rerouted to reconstruct: ${subagentGuard.running.length} subagent(s) are still running `
                + `under this session (${subagentGuard.running.join(', ')}) — archiving this session would cancel them. `
                + 'So this turn only clears the conversation in place (the subagents keep running). '
                + 'Cumulative usage is still over the reconstruct threshold; a later rebuild will reroute to '
                + 'reconstruct once the subagents finish.'
              : `Rebuild was NOT rerouted to reconstruct: could not determine whether subagents are still running `
                + `(${subagentGuard.detail}) — ACC will not hard-reconstruct without knowing. `
                + 'So this turn only clears the conversation in place. '
                + 'Cumulative usage is still over the reconstruct threshold; a later rebuild will re-check.')
            : quiet
              ? 'Queued idle quiet rebuild: when this turn ends, the same conversation will be cleared and injected with the idle anchor; the steer will ask you to read the trajectory progress and stay idle — do not continue work.'
              : 'Queued clear-and-rebuild: when this turn ends, the same conversation will be cleared and injected with the "continue the work" anchor (fake-initial-turns protocol body included), then auto-continue — no manual input needed; resume from SESSION.md at that point.',
        }
      }
      case 'archive': {
        // 🔴 2026-10-18（owner 令）：**认知轨迹没有生命周期**，唯一的"变化"就是归档。
        // 单向（owner 裁决 A2）：不设 unarchive；恢复 = 手工 container_fs mv 移回。
        // 判据：不覆盖既有、纯 rename（目录与 SESSION.md 逐字节不动）——见 archiveSession 的注释。
        if (!args.name) throw new Error('archive requires name (S### or directory name)')
        const res = archiveSession(root, args.name, args.dryRun ?? false)
        return {
          ok: true,
          dirName: res.dirName,
          from: res.from,
          to: res.to,
          message: res.message,
          note: res.dryRun
            ? '预览：未落盘。'
            : '已从活跃清单移出（目录与 SESSION.md 逐字节未改）。恢复方式：container_fs mv 移回 AGENT_SESSIONS/。',
        }
      }
      case 'uid': {
        // 🔴 2026-10-19（owner 追加令裁 B 案）：**UID 写入已退役，读取保留**。
        //
        // 为什么退役（R↓）：UID 当初存在的唯一理由是「命名很可能由于变化而变化」——
        // 而现在的**编码本身就稳定且可指定**（`create --id <code>`）⇒ 二元性取消
        // （owner：「取消 `S###` 与 UID 的二元性 —— 编码就是唯一标识，用户可指定」）。
        //
        // 为什么**读取**仍留着：存量文件里已有设定（本仓 = S142 的 `serenity-acc-maintainer`），
        // 删掉读取侧就等于把一个仍在用的指认通道作废（能力倒退，且没有任何收益）。
        // ⇒ 本动作用来**查看**现状并指引新路径；**任何写入尝试都响亮报错**。
        if (!args.name) throw new Error('uid requires name (code / S### / dir name / existing UID)')
        const entry = findSession(join(root, 'AGENT_SESSIONS'), args.name)
        if (!entry) throw new Error(`Trajectory not found: "${args.name}"`)
        const cur = readTrajectoryUid(entry.path)
        if (args.uid !== undefined) {
          throw new Error(
            'Setting a trajectory UID has been retired (2026-10-19). ' +
            'A trajectory\'s code IS its unique identity now, and you can choose it at creation time: ' +
            'trajectory create --id <code> --desc <desc>. ' +
            'Existing TRAJECTORY-UID files are still READ (so old handles keep resolving) — they are just never written.',
          )
        }
        return {
          ok: true,
          dirName: entry.dirName,
          code: parseTrajectoryCode(entry.dirName),
          uid: cur,
          retired: true,
          note: cur === null
            ? `No legacy UID set ⇒ identify it by code (${parseTrajectoryCode(entry.dirName) ?? 'no code'}).` +
              `UID writing is retired; for a handle you can name, start a new trajectory with create --id.`
            : `Legacy UID = ${cur} (file ${UID_FILENAME}, read-only compat) — still usable to name this trajectory.` +
              `⚠️ Writing it is retired: give new trajectories a code via create --id.`,
        }
      }
      case 'send-later': {
        // v1.33：原 `wake-add` 并入本工具；**2026-09-17 由 `wake-later` 更名 `send-later`**（命名 A 案）。
        // 语义 = 一条「未来时刻 + 一条 message」；fire-and-forget：**无回执、不可回收、无面板**（用户明示接受）。
        if (!args.target || !args.at || !args.message) {
          throw new Error('send-later requires target (S### or dir name) + at (RFC3339 or +30m/+2h) + message')
        }
        const wakeScope = agentScope(exec)
        const res = addWake(root, {
          target: args.target,
          at: args.at,
          message: args.message,
          // 发起者 = **调用方自身**所属 cognitive trajectory（`resolveSessionCognitiveTrajectoryLabel` 的三级归属）
          createdBy: resolveSessionCognitiveTrajectoryLabel(exec.agent?.session, wakeScope === DEFAULT_SESSION_SCOPE ? '' : wakeScope),
          nowMs: Date.now(),
        })
        if (!res.ok) return { ok: false, error: res.error }
        return { ok: true, output: `✓ 已登记唤醒\n${renderWakeEntry(res.entry)}` }
      }
      case 'send-now': {
        // 即时投递（2026-09-16 所有者裁决；**2026-09-17 由 `send-message` 更名 `send-now`**，命名 A 案）。
        // 与 send-later **共用取用通路**（live 优先 → 冷载入），区别只在：
        //   · 时刻：**现在**（不是未来；`addWake` 硬拒 at ≤ now ⇒ 本动作**不落注册表**）
        //   · 回执：**有**（同步返回；send-later 是 fire-and-forget）
        if (!args.target || !args.message) {
          throw new Error('send-now requires target (S### or dir name) + message')
        }
        const sendScope = agentScope(exec)
        // 🔴 2026-11-29（owner 令「按 A 做成可选参数」）：只有显式 `true` 才算要求回话。
        //    ⛔ 不写 `args.replyRequested !== false` —— 那种写法会让"没传"变成"要回"，
        //    而 owner 的原话恰恰是「不是所有消息都需要回复」⇒ **默认必须是不要求**。
        const replyRequested = args.replyRequested === true
        const senderLabel = resolveSessionCognitiveTrajectoryLabel(exec.agent?.session, sendScope === DEFAULT_SESSION_SCOPE ? '' : sendScope)
        const res = await sendToCognitiveTrajectory(
          ctx,
          root,
          args.target,
          args.message,
          senderLabel,
          replyRequested,
        )
        if (!res.ok) return { ok: false, error: res.detail }
        const base = [
          '✓ 已即时投递',
          `  · ${res.detail}`,
          '  · 语义：**不排队** —— 目标正在跑轮次则**当场注入当前轮**（steer），空闲则立即起一轮（followup）。',
          '  · ⚠️ 回执只到「已注入 / 已起轮」——**不表示**目标已执行或已答复。判"目标真的动了"须看它自己的 SESSION.md（文件级判据）。',
        ]
        // 🔴 **要求回话时，回执必须如实分两句说**（⛔ 不许让人以为"要求了就一定回"）：
        //    ① 我做了什么（把要求写进了对方会读的那一面）
        //    ② 我不能保证什么（它回不回仍取决于它）
        if (replyRequested) {
          base.push(
            '  · 🔴 已在正文里写明**这条需要回话**（含回给谁）——该行随消息落进对方载体，它会读到。',
            '  · ⚠️ 但这**不保证它会回**：投递 ≠ 送达 ≠ 执行 ≠ 回复（四个读数）。要确认它动了，仍看它的 SESSION.md。',
          )
        }
        return { ok: true, output: base.join('\n') }
      }
      case 'cro-guide': {
        // CRO 编写指南（2026-09-20；owner 令「机制属 ACC / 程序属 CCC」+「指南 ACC 内置，guide 老套路」）。
        // 纯读：只是把 `cro/guide.ts` 的正文吐出来（正文含**由装配器实时生成**的样例快照，
        // 故**永不与 schema 漂移** —— 见该文件头的单真相源纪律）。
        // 为什么挂在本工具：CRO 程序放在**轨迹自己的目录**里 ⇒ 这是"逐轨迹"的知识，
        // 而管轨迹的人正是用本工具的人（设计 §9-5：既有 guide 位置，不新增域）。
        return CRO_GUIDE
      }
      case 'resident': {
        /**
         * 常驻名单（D173 兑现，owner 2026-10-20）。
         *
         * 🔴 **这个动作的存在本身就是一条判据**：v1.77.1 的手册曾承诺"通过本工具的
         * 常驻名单动作按需查询"，而**那个动作当时并不存在**（D179(a)，S196 踩到）。
         * ⇒ 现在它真的存在了。
         *
         * 🔴 **纯读**（不碰 fs 写、不碰注册表、不碰调度器）：D173 的判据是
         * 「常驻」管的是**被找到**，不是**不被销毁** —— 两件事混为一谈就会去动
         * `wake/scheduler.ts` 的载体生命周期，那正是本轨反复踩的"名字撒谎"。
         *
         * 🔴 **不进系统提示词**（owner 裁决 Q2：说明类信息按需取，不占每轮 token）。
         */
        return listResident(root)
      }
      case 'sweep': {
        // 遗留物扫除（方案稿 §3）：只删白名单一类（规则表在 trajectory/legacy.ts），
        // TRAJECTORY-UID 属 notice（有只读兼容读者）⇒ 只报告不删。
        const dryRun = args.dryRun === true
        const res = sweepLegacyTrajectories(root, { dryRun })
        const done = dryRun ? res.planned : res.deleted
        const lines: string[] = [dryRun ? '═══ 遗留物扫除（dry-run，未落盘）═══' : '═══ 遗留物扫除 ═══']
        if (done.length === 0 && res.failed.length === 0) {
          lines.push('✓ 无遗留物可删（REBUILD-TODO.md / 无 cro-rule.ts 时的 cro 残留）')
        }
        for (const it of done) {
          lines.push(`  ${dryRun ? '将删' : '已删'} ${it.dir}/${it.file} [${it.ruleId}] ${it.size}B`)
        }
        for (const n of res.notices) {
          lines.push(`  · 仅报告不删 ${n.dir}/${n.file} [${n.ruleId}]：${n.title}`)
        }
        for (const f of res.failed) {
          lines.push(`  ✗ 失败 ${f.dir}${f.file ? `/${f.file}` : ''} [${f.ruleId}]：${f.error}`)
        }
        if (dryRun) lines.push('（dry-run：未删任何文件、未写台账；去掉 --dry-run 才真删）')
        return {
          ok: true,
          dryRun,
          planned: res.planned as unknown as JsonValue,
          deleted: res.deleted as unknown as JsonValue,
          failed: res.failed as unknown as JsonValue,
          notices: res.notices as unknown as JsonValue,
          output: lines.join('\n'),
        }
      }
      case 'validate': {
        // 轨迹声明校验（yaml schema / 旧 json schema / yaml↔旧镜像 drift）
        const target = args.name
        const report = validateTrajectoryDeclarations(root, target)
        const lines: string[] = [`═══ 轨迹声明校验（${report.checked.length} 条${target !== undefined ? `；目标 ${target}` : ''}）═══`]
        if (report.issues.length === 0 && report.checked.length > 0) lines.push('✓ 全部声明合规（trajectory.yaml / 旧 json；无 drift）')
        for (const it of report.issues) {
          lines.push(`✗ ${it.dir}`)
          for (const p of it.problems) lines.push(`    - ${p}`)
        }
        return {
          ok: report.issues.length === 0,
          checked: report.checked.length,
          issues: report.issues as unknown as JsonValue,
          output: lines.join('\n'),
        }
      }
      case 'migrate': {
        // 旧 JSON 声明 → trajectory.yaml（迁移即验证；幂等；--dry-run 不落盘）
        const dryRun = args.dryRun === true
        let dirs: string[]
        if (args.all === true && args.name !== undefined) throw new Error('migrate accepts either <dir|code> or --all, not both')
        if (args.all === true) {
          dirs = activeTrajectoryDirNames(root)
        } else {
          if (args.name === undefined) throw new Error('migrate requires <dir|code> or --all')
          const resolved = resolveTrajectoryTarget(root, args.name)
          if (resolved.dirName === null) throw new Error(resolved.error ?? `trajectory not found: "${args.name}"`)
          dirs = [resolved.dirName]
        }
        const results = dirs.map((d) => migrateTrajectoryDeclaration(root, d, { dryRun }))
        const lines: string[] = [`═══ 声明迁移${dryRun ? '（dry-run，未落盘）' : ''} ═══`]
        for (const r of results) {
          const label =
            r.status === 'migrated' ? (dryRun ? '将迁移' : '已迁移')
              : r.status === 'would-migrate' ? '将迁移'
              : r.status === 'already-yaml' ? '已是 yaml（无操作）'
              : r.status === 'no-declaration' ? '无声明文件（跳过）'
              : 'BLOCKED'
          lines.push(`· ${r.dir}: ${label}`)
          for (const n of r.notes) lines.push(`    ${n}`)
          for (const i of r.issues) lines.push(`    ✗ ${i}`)
        }
        const blocked = results.filter((r) => r.status === 'blocked')
        return {
          ok: blocked.length === 0,
          dryRun,
          results: results as unknown as JsonValue,
          output: lines.join('\n'),
        }
      }
      /**
       * 🔴 **`interrupted` ／ `continue-all-interrupted` 两个动作已于 2026-11-15 移除（owner 令）。**
       *
       * 理由：ACC 的**自动兜底**（`wake/scheduler.ts` 的 60s tick）已经足够可靠，
       * 它自己扫、自己注入，不依赖任何调用方。工具上再挂一份同样能起 agent 的入口，
       * 只会制造"两条路做同一件事"的第二真相源 —— 而它的失效形态是**把一件已自动化的事
       * 重新变成人的义务**（调用方以为自己必须记得调它）。
       *
       * ⚠️ **能力没删，只删入口**：`scanInterruptedSessions` / `createResumeOne` /
       * `buildContinueText` 全部留在 `trajectory/interrupted.ts`，**scheduler 仍在用它们**。
       *
       * 恢复方式见 `trajectory/core.ts` 的 `CognitiveTrajectoryAction` 注释。
       */
      default:
        throw new Error(`Unknown action: ${args.action as string}`)
    }
  },
}

/**
 * 渲染一条唤醒条目（人读；`send-later` 的登记回执）。
 * 显式写明"不可回收"，因为这是用户明示接受的语义（D60 调整后：无 list/rm、无面板）。
 * @param e 刚登记的条目
 */
function renderWakeEntry(e: WakeEntry): string {
  return [
    '═══ cognitive trajectory 唤醒（1 条）═══',
    `  · ${e.id}  [${e.state}]  at=${e.at}  target=${e.target}  by=${e.createdBy || '?'}`,
    `      message: ${e.message.length > 120 ? `${e.message.slice(0, 120)}…` : e.message}`,
    '',
    `补跑窗口 ${WAKE_CATCH_UP_MS / 3_600_000}h：停机期间到期且迟到未超窗 → 补投；超窗 → missed 留痕。`,
    '⚠ fire-and-forget：无回执、不可回收、无面板。',
  ].join('\n')
}

/**
 * `use` 的内联检查（v1.33；🔴 **2026-10-18 起只剩一条**）。
 *
 * 为什么只剩"空壳"这一条（R↓）：另一条是「SESSION.md 已 N 天未更新」的老化告警，
 * 而 **owner 2026-10-18 裁决「认知轨迹没有生命周期」** ⇒ "旧轨迹该退休了"这个前提消失：
 * **旧不是问题**，激活一条 300 天前的轨迹与激活昨天的是同一件事。
 * ⇒ 老化告警不是在提示风险，它是在**暗示一个已不存在的规矩**，故删除。
 *
 * 剩下的这条**与模板、与年龄都无关**，它是纯粹的**事实缺失**：
 * 目录在但没有 SESSION.md ⇒ 激活必然失败（`useSession` 会阻断），提前说清比让人撞墙好。
 *
 * @param dirName 目标轨迹目录名
 * @param mdPath 目标 SESSION.md 绝对路径
 * @returns 提示文本；无异常 → null（**通过就静默**）
 */
function advisoryHint(dirName: string, mdPath: string): string | null {
  if (!existsSync(mdPath)) return `⚠ ${dirName}: directory exists but has no SESSION.md (empty shell) — activation will fail; write the body first, or use create`
  return null
}
