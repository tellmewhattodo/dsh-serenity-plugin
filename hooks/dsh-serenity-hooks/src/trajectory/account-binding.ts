/**
 * trajectory/account-binding.ts — 「文件即配置」的账号绑定：轨迹目录里的单行绑定文件。
 *
 * 形态（与 `cro-host-binding` 同族，逐行扫）：
 *   `<CCC>/AGENT_SESSIONS/<轨迹目录>/im-account`     → 一行 `wechat-1`
 *   `<CCC>/AGENT_SESSIONS/<轨迹目录>/email-account`  → 一行 `qq-main`
 * 空行与 `#` 开头的行跳过；第一条有效行是账号 id。
 *
 * 语义（owner 2026-12-22 令：路由表太复杂，账号与轨迹 1:1，放个文件到轨迹目录即可）：
 * - 一条轨迹至多绑一个账号（文件里多出来的有效行 = 缺陷，要出声，不悄悄取第一条）；
 * - 一个账号至多绑一条轨迹（多条轨迹绑同一账号 ⇒ conflict，调用方必须响亮报错且不投递）；
 * - 与旧的 `.opencode/serenity.json` 路由表并存：**新绑定优先，旧表回退**（调用方负责拼顺序）。
 */

import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { parseTrajectoryCode, sessionsRoot } from './core.js'
import { declaredAccount, readDeclaration } from './declaration.js'

export const ACCOUNT_BINDING_FILENAMES = {
  im: 'im-account',
  email: 'email-account',
} as const

export type AccountBindingKind = keyof typeof ACCOUNT_BINDING_FILENAMES

export interface ParsedAccountBinding {
  /** 第一条有效行（裁首尾空白）；无有效行 ⇒ null */
  accountId: string | null
  /** 第一条有效行之后仍出现的有效行（1:1 绑定只该有一行；多出来的必须被报出来） */
  extra: string[]
}

/** 纯函数：解析绑定文件正文。 */
export function parseAccountBinding(raw: string): ParsedAccountBinding {
  const lines: string[] = []
  for (const line of String(raw ?? '').split(/\r?\n/)) {
    const t = line.trim()
    if (t === '' || t.startsWith('#')) continue
    lines.push(t)
  }
  return { accountId: lines[0] ?? null, extra: lines.slice(1) }
}

export interface AccountBinding {
  dirName: string
  /** 轨迹编码（`parseTrajectoryCode(dirName)`；解析不到时退回 dirName） */
  code: string
  accountId: string
  /** 该绑定文件自身的问题（多余有效行等）；空数组 = 干净 */
  defects: string[]
}

export interface AccountBindingScan {
  bindings: AccountBinding[]
  /** 扫描级缺陷（读失败/文件内多余行），调用方负责响亮报出 */
  defects: string[]
}

/**
 * 扫全部活跃轨迹的绑定文件（跳过 `_` / `.` 前缀目录——它们不是轨迹，判据同 `activeTrajectoryDirNames`）。
 * 绝不抛错：读不到的目录按"没有绑定"处理并把问题写进 defects。
 */
export function readAccountBindings(root: string, kind: AccountBindingKind): AccountBindingScan {
  const file = ACCOUNT_BINDING_FILENAMES[kind]
  const dir = sessionsRoot(root)
  let entries: Array<{ name: string; dir: boolean }> = []
  try {
    entries = readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('_') && !e.name.startsWith('.'))
      .map((e) => ({ name: e.name, dir: true }))
      .sort((a, b) => a.name.localeCompare(b.name))
  } catch {
    return { bindings: [], defects: [] } // 没有 AGENT_SESSIONS/ = 没有轨迹（常态）
  }
  const bindings: AccountBinding[] = []
  const defects: string[] = []
  for (const e of entries) {
    const dirAbs = join(dir, e.name)
    // ① yaml 声明的 `im.account` / `email.account` 优先（2026-12-31 起吸收这两个单值文件）
    const declared = declaredAccount(readDeclaration(dirAbs).data, kind)
    if (declared !== null) {
      bindings.push({ dirName: e.name, code: parseTrajectoryCode(e.name) ?? e.name, accountId: declared, defects: [] })
      continue
    }
    const path = join(dirAbs, file)
    if (!existsSync(path)) continue
    let raw: string
    try {
      raw = readFileSync(path, 'utf-8')
    } catch (err) {
      defects.push(`${e.name}/${file}: read failed (${err instanceof Error ? err.message : String(err)})`)
      continue
    }
    const parsed = parseAccountBinding(raw)
    if (parsed.accountId === null) {
      defects.push(`${e.name}/${file}: file exists but has no account id (only blank/comment lines)`)
      continue
    }
    const ownDefects: string[] = []
    if (parsed.extra.length > 0) {
      ownDefects.push(`${e.name}/${file}: extra active line(s) ignored (1:1 binding allows one account id): ${parsed.extra.join(', ')}`)
      defects.push(ownDefects[0]!)
    }
    bindings.push({
      dirName: e.name,
      code: parseTrajectoryCode(e.name) ?? e.name,
      accountId: parsed.accountId,
      defects: ownDefects,
    })
  }
  return { bindings, defects }
}

export type AccountBindingLookup =
  | { kind: 'none' }
  | { kind: 'unique'; binding: AccountBinding }
  | { kind: 'conflict'; bindings: AccountBinding[] }

/** 账号 → 绑定轨迹（唯一/无/冲突三态；冲突不替调用方任选其一）。 */
export function lookupAccountBinding(bindings: readonly AccountBinding[], accountId: string): AccountBindingLookup {
  const hits = bindings.filter((b) => b.accountId === accountId)
  if (hits.length === 0) return { kind: 'none' }
  if (hits.length === 1) return { kind: 'unique', binding: hits[0]! }
  return { kind: 'conflict', bindings: hits }
}

/** 某条轨迹（按编码）绑定的账号；没有绑定文件 ⇒ null。 */
export function bindingForTrajectoryCode(root: string, code: string, kind: AccountBindingKind): AccountBinding | null {
  const wanted = code.trim()
  if (wanted === '') return null
  const { bindings } = readAccountBindings(root, kind)
  return bindings.find((b) => b.code === wanted) ?? null
}

/** 全部绑定（按账号 id 分组视角方便调用方判冲突；返回原表 + 每账号的绑定数）。 */
export function accountBindingCounts(bindings: readonly AccountBinding[]): Map<string, AccountBinding[]> {
  const map = new Map<string, AccountBinding[]>()
  for (const b of bindings) {
    const list = map.get(b.accountId) ?? []
    list.push(b)
    map.set(b.accountId, list)
  }
  return map
}
