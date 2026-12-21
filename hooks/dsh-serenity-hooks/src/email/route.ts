/**
 * email/route.ts — CCC 级 email 配置读取与收件路由（机器级 subscriptions 优先 → CCC routes 特异度）。
 *
 * 匹配规则见设计稿 §4.3：所有指定字段 AND；from 支持精确 / *@domain / *；
 * 最高分多目标不同 ⇒ conflict（不投递、不推进游标）；无命中 ⇒ unrouted。
 */

import { loadSerenityConfig, DEFAULT_SERENITY_CONFIG_PATHS } from '../kernel/ccc.js'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { isAccountAllowedForCcc } from './accounts.js'
import { readAccountBindings, lookupAccountBinding } from '../trajectory/account-binding.js'
import type { EmailAccountSettings, EmailCccSettings, EmailRouteConfig, EmailSettings, EmailSubscriptionSettings } from './types.js'

export interface EmailRouteTarget {
  ccc: string
  trajectory: string
}

export interface EmailRouteMatchInput {
  accountId: string
  account: EmailAccountSettings
  from: string
  to: string[]
  cc: string[]
  deliveredTo: string[]
  subject: string
  subscriptions: EmailSubscriptionSettings[]
  cccs: Array<{ name: string; root: string; settings: EmailCccSettings }>
}

export interface EmailRouteHit {
  target: EmailRouteTarget
  score: number
  source: 'binding' | 'machine' | 'ccc'
  ccc?: string
  rowIndex: number
}

export type EmailRouteDecision =
  | { kind: 'binding'; target: EmailRouteTarget; hits: EmailRouteHit[]; defects: string[] }
  | { kind: 'machine'; target: EmailRouteTarget; hits: EmailRouteHit[]; defects: string[] }
  | { kind: 'ccc'; target: EmailRouteTarget; hits: EmailRouteHit[]; defects: string[] }
  | { kind: 'conflict'; hits: EmailRouteHit[]; defects: string[] }
  | { kind: 'none'; hits: EmailRouteHit[]; defects: string[] }

export function readCccEmailSettings(root: string, paths: string[] = DEFAULT_SERENITY_CONFIG_PATHS): EmailCccSettings {
  const raw = loadSerenityConfig(root, paths).email as unknown
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { enabled: false, routes: [] }
  const obj = raw as { enabled?: unknown; routes?: unknown; hook?: unknown }
  const routes: EmailRouteConfig[] = []
  if (Array.isArray(obj.routes)) {
    for (const row of obj.routes) {
      if (!row || typeof row !== 'object') continue
      const r = row as Record<string, unknown>
      const trajectory = typeof r.trajectory === 'string' ? r.trajectory.trim() : ''
      if (trajectory === '') continue
      const route: EmailRouteConfig = { trajectory }
      for (const key of ['account', 'from', 'to', 'subject'] as const) {
        if (typeof r[key] === 'string' && (r[key] as string).trim() !== '') route[key] = (r[key] as string).trim()
      }
      routes.push(route)
    }
  }
  const hook = typeof obj.hook === 'string' && obj.hook.trim() !== '' ? obj.hook.trim() : undefined
  return { enabled: obj.enabled === true, routes, ...(hook ? { hook } : {}) }
}

export function matchFromPattern(pattern: string, from: string): boolean {
  const p = pattern.trim().toLowerCase()
  const f = from.trim().toLowerCase()
  if (p === '' || f === '') return false
  if (p === '*') return true
  if (p.startsWith('*@')) return f.endsWith(p.slice(1)) && f.indexOf('@') > 0
  return p === f
}

function matchesTo(pattern: string, addresses: string[]): boolean {
  const p = pattern.trim().toLowerCase()
  if (p === '') return true
  return addresses.some((a) => a.trim().toLowerCase() === p)
}

function matchesSubject(pattern: string, subject: string): boolean {
  if (pattern.trim() === '') return true
  return subject.toLowerCase().includes(pattern.trim().toLowerCase())
}

function fromScore(pattern: string | undefined): number {
  if (pattern === undefined) return 0
  const p = pattern.trim()
  if (p === '*') return 1
  if (p.startsWith('*@')) return 2
  return 4
}

export function rowMatches(
  row: { account?: string; from?: string; to?: string; subject?: string },
  input: { accountId: string; from: string; to: string[]; cc: string[]; deliveredTo: string[]; subject: string },
): boolean {
  if (row.account !== undefined && row.account.trim() !== '' && row.account.trim() !== input.accountId) return false
  if (row.from !== undefined && row.from.trim() !== '' && !matchFromPattern(row.from, input.from)) return false
  if (row.to !== undefined && row.to.trim() !== '' && !matchesTo(row.to, [...input.to, ...input.cc, ...input.deliveredTo])) return false
  if (row.subject !== undefined && row.subject.trim() !== '' && !matchesSubject(row.subject, input.subject)) return false
  return true
}

export function routeScore(row: { account?: string; from?: string; to?: string; subject?: string }): number {
  let score = fromScore(row.from)
  if (row.account !== undefined && row.account.trim() !== '') score += 1
  if (row.to !== undefined && row.to.trim() !== '') score += 1
  if (row.subject !== undefined && row.subject.trim() !== '') score += 1
  return score
}

function sameTarget(a: EmailRouteTarget, b: EmailRouteTarget): boolean {
  return a.ccc === b.ccc && a.trajectory === b.trajectory
}

export function decideEmailRoute(input: EmailRouteMatchInput): EmailRouteDecision {
  const defects: string[] = []
  const base = {
    accountId: input.accountId,
    from: input.from,
    to: input.to,
    cc: input.cc,
    deliveredTo: input.deliveredTo,
    subject: input.subject,
  }

  // ① 新形态优先：轨迹目录里的 `email-account` 绑定文件（账号 1:1 ↔ 轨迹）。
  //    任何 ccc（其 email 开关打开且账号对它 allowed）里出现该账号的绑定，就由绑定决定目标；
  //    多轨迹绑同一账号 ⇒ conflict（不投递、不推进游标）。
  const bindingHits: EmailRouteHit[] = []
  for (const ccc of input.cccs) {
    if (!ccc.settings.enabled) continue
    if (!isAccountAllowedForCcc(input.account, ccc.name, ccc.root)) continue
    const scan = readAccountBindings(ccc.root, 'email')
    for (const d of scan.defects) defects.push(`ccc ${ccc.name}: ${d}`)
    const lookup = lookupAccountBinding(scan.bindings, input.accountId)
    if (lookup.kind === 'conflict') {
      defects.push(`ccc ${ccc.name}: account ${input.accountId} is bound by multiple trajectories: ${lookup.bindings.map((b) => b.dirName).join(', ')}`)
      for (const b of lookup.bindings) {
        bindingHits.push({ target: { ccc: ccc.name, trajectory: b.code }, score: 100, source: 'binding', ccc: ccc.name, rowIndex: -1 })
      }
      continue
    }
    if (lookup.kind === 'unique') {
      const b = lookup.binding
      bindingHits.push({ target: { ccc: ccc.name, trajectory: b.code }, score: 100, source: 'binding', ccc: ccc.name, rowIndex: -1 })
    }
  }
  if (bindingHits.length > 0) {
    const first = bindingHits[0]!
    if (bindingHits.some((h) => !sameTarget(h.target, first.target))) {
      return { kind: 'conflict', hits: bindingHits, defects }
    }
    return { kind: 'binding', target: first.target, hits: bindingHits, defects }
  }

  const machineHits: EmailRouteHit[] = []
  input.subscriptions.forEach((row, rowIndex) => {
    const ccc = typeof row.ccc === 'string' ? row.ccc.trim() : ''
    const trajectory = typeof row.trajectory === 'string' ? row.trajectory.trim() : ''
    if (ccc === '' || trajectory === '') {
      defects.push(`subscriptions[${rowIndex}]: ccc/trajectory missing`)
      return
    }
    if (!rowMatches(row, base)) return
    const target = { ccc, trajectory }
    if (!isAccountAllowedForCcc(input.account, target.ccc, target.ccc)) return
    machineHits.push({ target, score: routeScore(row), source: 'machine', rowIndex })
  })
  if (machineHits.length > 0) {
    const first = machineHits[0]!
    return { kind: 'machine', target: first.target, hits: [first], defects }
  }

  const cccHits: EmailRouteHit[] = []
  for (const ccc of input.cccs) {
    if (!ccc.settings.enabled) continue
    if (!isAccountAllowedForCcc(input.account, ccc.name, ccc.root)) continue
    ccc.settings.routes.forEach((row, rowIndex) => {
      const hasCondition = row.account !== undefined || row.from !== undefined || row.to !== undefined || row.subject !== undefined
      if (!hasCondition) {
        defects.push(`ccc ${ccc.name} routes[${rowIndex}]: no match condition (account/from/to/subject)`)
        return
      }
      if (!rowMatches(row, base)) return
      cccHits.push({
        target: { ccc: ccc.name, trajectory: row.trajectory },
        score: routeScore(row),
        source: 'ccc',
        ccc: ccc.name,
        rowIndex,
      })
    })
  }
  if (cccHits.length === 0) return { kind: 'none', hits: [], defects }
  const max = Math.max(...cccHits.map((h) => h.score))
  const top = cccHits.filter((h) => h.score === max)
  const first = top[0]!
  if (top.some((h) => !sameTarget(h.target, first.target))) {
    return { kind: 'conflict', hits: top, defects }
  }
  return { kind: 'ccc', target: first.target, hits: top, defects }
}

export function emailRouteForTrajectory(root: string, trajectory: string, paths?: string[]): EmailRouteConfig | null {
  const settings = readCccEmailSettings(root, paths)
  return settings.routes.find((r) => r.trajectory === trajectory) ?? null
}

/** 写入 CCC 的 email 段（保留同文件其它键；面板保存用） */
export function saveCccEmailSettings(
  root: string,
  settings: EmailCccSettings,
  paths: string[] = DEFAULT_SERENITY_CONFIG_PATHS,
): EmailCccSettings {
  const target = resolve(root, paths[0] ?? '.opencode/serenity.json')
  let raw: Record<string, unknown> = {}
  if (existsSync(target)) {
    try {
      const parsed = JSON.parse(readFileSync(target, 'utf-8').replace(/^\uFEFF/, '')) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) raw = parsed as Record<string, unknown>
    } catch {
      raw = {}
    }
  }
  const next: EmailCccSettings = {
    enabled: settings.enabled,
    routes: settings.routes,
    ...(settings.hook && settings.hook.trim() !== '' ? { hook: settings.hook.trim() } : {}),
  }
  raw.email = next
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, `${JSON.stringify(raw, null, 2)}\n`, 'utf-8')
  return next
}

/** 机器级 subscriptions 的 ccc 别名/路径 → 根（调用方给枚举表） */
export function resolveCccByAlias(alias: string, cccs: Array<{ name: string; root: string }>): { name: string; root: string } | null {
  const v = alias.trim()
  if (v === '') return null
  return cccs.find((c) => c.name === v || c.root === v) ?? null
}
