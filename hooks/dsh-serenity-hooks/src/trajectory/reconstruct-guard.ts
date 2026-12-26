/**
 * trajectory/reconstruct-guard.ts — 交接（reconstruct）遇未完成 subagent 的守卫
 *
 * owner 2026-12-23 令：轨迹到 1000m 触发 reconstruct 时，若仍有 subagent 在跑，
 * 不硬性重建 —— 归档旧会话会 cancel 并封死仍在跑的后代子会话（宿主 archive-admission）。
 *
 * 三态（纯判定，不抛错）：
 *   none    无 running 后代 ⇒ 照旧
 *   running 有 running 后代 ⇒ 退回原地清空
 *   unknown 服务缺失 / 读失败 / 诊断项 / 超时 ⇒ 同样退回原地（不知道时只有原地不杀东西）
 *
 * 2026-12-26（owner 截图：89 个后代 ⇒ 守卫在 3000ms 内判不出，却 list_agents 全 inactive）：
 *   `listDescendants` 对每个后代目录逐个 stat／读盘投影，树一大必超时。快路径改用宿主
 *   进程内 live 会话表（`ctx.sessions.list()`；live 会话 ≡ 原判据 `activity: 'running'`），
 *   沿 `header.parentSession` 链判血缘——零磁盘；sessions 服务不可用才退回目录遍历。
 */

import { hostService } from '../host/access.js'

export type SubagentGuardState = 'none' | 'running' | 'unknown'

export interface SubagentGuardResult {
  state: SubagentGuardState
  /** 仍在跑的 descendant session id（unknown 时能读到的也列出） */
  running: readonly string[]
  /** unknown 的原因 */
  detail: string
}

/** listDescendants 慢路径的等待上限（≤3s；卡住不能拖住 rebuild 调用） */
export const SUBAGENT_GUARD_TIMEOUT_MS = 3_000

interface SubagentListRow {
  kind?: unknown
  id?: unknown
  activity?: unknown
}

interface HostSubagentsLike {
  listDescendants?: (rootSessionId: string, signal?: AbortSignal) => Promise<SubagentListRow[]>
}

interface LiveSessionRow {
  id?: unknown
  header?: { origin?: unknown; parentSession?: unknown }
}

interface HostSessionsLike {
  list?: () => unknown
}

const MAX_ANCESTRY_HOPS = 64

/**
 * 快路径：只读宿主进程内 live 会话表 ＋ header 血缘链（零磁盘、不遍历后代目录）。
 *
 * 判据与 `listDescendants` 的 `activity` 同义：会话 live（`ctx.sessions.get(id)` 有）
 * ⇒ running。返回 null 表示 sessions 服务不可用／形状不符，交由慢路径再判。
 */
export function liveSubagentDescendants(ctx: unknown, sessionId: string): SubagentGuardResult | null {
  const sessions = hostService<HostSessionsLike>(ctx, 'sessions')
  if (typeof sessions?.list !== 'function') return null
  let rows: unknown
  try {
    rows = sessions.list()
  } catch {
    return null
  }
  if (!Array.isArray(rows)) return null
  const byId = new Map<string, { origin?: unknown; parentSession?: unknown }>()
  for (const row of rows) {
    const s = row as LiveSessionRow | undefined
    if (typeof s?.id !== 'string' || typeof s.header !== 'object' || s.header === null) continue
    byId.set(s.id, s.header)
  }
  const running: string[] = []
  const unresolved: string[] = []
  for (const [id, header] of byId) {
    if (id === sessionId || header.origin !== 'subagent') continue
    let parentId = typeof header.parentSession === 'string' && header.parentSession !== ''
      ? header.parentSession
      : undefined
    let hops = 0
    let verdict: 'descendant' | 'unrelated' | 'unresolved' = parentId === undefined ? 'unrelated' : 'unresolved'
    while (parentId !== undefined && hops < MAX_ANCESTRY_HOPS) {
      if (parentId === sessionId) {
        verdict = 'descendant'
        break
      }
      const parentHeader = byId.get(parentId)
      if (parentHeader === undefined) {
        verdict = 'unresolved'
        break
      }
      if (parentHeader.origin !== 'subagent') {
        verdict = 'unrelated'
        break
      }
      parentId = typeof parentHeader.parentSession === 'string' && parentHeader.parentSession !== ''
        ? parentHeader.parentSession
        : undefined
      hops += 1
      if (parentId === undefined) verdict = 'unrelated'
    }
    if (verdict === 'descendant') running.push(id)
    else if (verdict === 'unresolved') unresolved.push(id)
  }
  if (running.length > 0) return { state: 'running', running, detail: '' }
  if (unresolved.length > 0) {
    return {
      state: 'unknown',
      running: [],
      detail: `ancestry unresolved for live session(s): ${unresolved.join(', ')}`,
    }
  }
  return { state: 'none', running: [], detail: '' }
}

export async function hasRunningSubagentDescendants(
  ctx: unknown,
  sessionId: string,
): Promise<SubagentGuardResult> {
  if (typeof sessionId !== 'string' || sessionId === '') {
    return { state: 'unknown', running: [], detail: 'empty session id' }
  }
  const fast = liveSubagentDescendants(ctx, sessionId)
  if (fast !== null) return fast
  const subagents = hostService<HostSubagentsLike>(ctx, 'subagents')
  if (typeof subagents?.listDescendants !== 'function') {
    return { state: 'unknown', running: [], detail: 'subagents.listDescendants unavailable' }
  }
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<{ timedOut: true }>((resolve) => {
    timer = setTimeout(() => {
      controller.abort()
      resolve({ timedOut: true })
    }, SUBAGENT_GUARD_TIMEOUT_MS)
  })
  try {
    const listed = await Promise.race([
      subagents.listDescendants(sessionId, controller.signal).then((rows) => ({ rows })),
      timedOut,
    ])
    if ('timedOut' in listed) {
      return { state: 'unknown', running: [], detail: `timeout > ${SUBAGENT_GUARD_TIMEOUT_MS}ms` }
    }
    const rows = listed.rows
    if (!Array.isArray(rows)) {
      return { state: 'unknown', running: [], detail: 'listDescendants returned non-array' }
    }
    const running: string[] = []
    let diagnostics = 0
    for (const row of rows) {
      if (row?.kind === 'diagnostic') diagnostics += 1
      else if (row?.kind === 'child' && row.activity === 'running') {
        running.push(typeof row.id === 'string' ? row.id : String(row.id ?? ''))
      }
    }
    // 诊断项 = 有分支没读通（树可能不完整）⇒ unknown，即使同时读到了 running 也照列
    if (diagnostics > 0) return { state: 'unknown', running, detail: `diagnostic=${diagnostics}` }
    if (running.length > 0) return { state: 'running', running, detail: '' }
    return { state: 'none', running: [], detail: '' }
  } catch (err) {
    return { state: 'unknown', running: [], detail: String((err as Error)?.message ?? err) }
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}
