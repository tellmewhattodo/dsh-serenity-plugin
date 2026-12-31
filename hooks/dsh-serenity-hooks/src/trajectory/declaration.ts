/**
 * trajectory/declaration.ts — 轨迹声明门面：`trajectory.yaml` 优先，旧 JSON 族回落
 *
 * 读优先级：`trajectory.yaml` → `trajectory.json` → `trajectory-constraint.json` → `skiff.json`。
 * 双轨期写在 yaml（正本）；镜像写入 `trajectory.json` ＋ name.md / im-account / email-account 等旧文件。
 * 本模块不 import core.ts（core 要读它）——所有入口收的是**轨迹目录绝对路径**。
 */

import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { readFile, access } from 'node:fs/promises'
import { join } from 'node:path'
import { parseDocument, stringify } from 'yaml'
import { resolveInside } from '../kernel/ccc.js'
import { TRAJECTORY_FILENAME, TRAJECTORY_FILENAME_FAMILY } from './policy/files.js'
import { PROMPT_INJECTION_MODES, REPLACEABLE_PROMPT_BLOCKS } from './prompt-injection.js'

export const DECLARATION_YAML_FILENAME = 'trajectory.yaml'

/** 声明文件族（顺序即读优先级） */
export const DECLARATION_FAMILY = [DECLARATION_YAML_FILENAME, ...TRAJECTORY_FILENAME_FAMILY] as const

export type DeclarationFormat = 'yaml' | 'json'

export interface DeclarationFile {
  file: string
  format: DeclarationFormat
}

export interface DeclarationReadOptions {
  /** CCC 根；给了才做 writes 路径越界校验 */
  root?: string
}

export interface DeclarationRead {
  /** 命中的声明文件绝对路径；目录里没有任何声明文件 ⇒ null（常态，不是错误） */
  file: string | null
  format: DeclarationFormat | null
  /** 解析后的顶层对象；缺文件或解析失败 ⇒ null */
  data: Record<string, unknown> | null
  /** 解析失败 / 顶层非对象 的人读错误；没有 ⇒ null */
  parseError: string | null
  /** schema 问题（空 = 合规）；解析失败时为空数组 */
  issues: string[]
}

/** 当前仍有效的顶层键（schema 白名单） */
export const DECLARATION_KEYS = [
  'name', 'tools', 'msms', 'commands', 'writes', 'resident', 'prompt', 'cro', 'relay', 'im', 'email',
  'systemPrompt', 'systemPromptFile',
] as const

/** 已退役的顶层键（写进文件也不读出；validate 会报并指名） */
export const RETIRED_DECLARATION_KEYS: Record<string, string> = {
  model: '「指定轨迹模型」能力已于 2026-12-31 退役（载体恒用宿主默认模型）',
  cognitiveTrajectory: 'cognitiveTrajectory 三键已于 2026-12-31 退役（行为恒等于三项全 true）',
}

/** 旧件的镜像文件（yaml 正本写时同步刷新） */
export const DECLARATION_MIRROR_FILES = {
  json: TRAJECTORY_FILENAME,
  name: 'name.md',
  im: 'im-account',
  email: 'email-account',
  croHost: 'cro-host-binding',
} as const

/** yaml 正本规范键序（写盘时按此排，读入不受影响） */
const CANONICAL_KEY_ORDER: readonly string[] = [
  'name', 'tools', 'msms', 'commands', 'writes', 'resident', 'prompt', 'cro', 'relay', 'im', 'email',
  'systemPrompt', 'systemPromptFile',
]

const MAX_NAME_LENGTH = 80 // 同 core.ts MAX_TRAJECTORY_NAME_LENGTH（不 import core 免成环）
const PEER_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

/** 目录里第一个存在的声明文件（yaml 优先） */
export function findDeclarationFile(dirAbs: string): DeclarationFile | null {
  for (const name of DECLARATION_FAMILY) {
    const file = join(dirAbs, name)
    try {
      if (existsSync(file)) return { file, format: name.endsWith('.yaml') ? 'yaml' : 'json' }
    } catch {
      /* 试下一个 */
    }
  }
  return null
}

export async function findDeclarationFileAsync(dirAbs: string): Promise<DeclarationFile | null> {
  for (const name of DECLARATION_FAMILY) {
    const file = join(dirAbs, name)
    try {
      await access(file)
      return { file, format: name.endsWith('.yaml') ? 'yaml' : 'json' }
    } catch {
      /* 试下一个 */
    }
  }
  return null
}

/** 解析声明正文 ⇒ 对象或人读错误（永不抛） */
export function parseDeclarationText(text: string, format: DeclarationFormat): { data: Record<string, unknown> | null; error: string | null } {
  if (format === 'yaml') {
    try {
      const doc = parseDocument(text, { uniqueKeys: true })
      if (doc.errors.length > 0) {
        return { data: null, error: `YAML 解析失败（${doc.errors[0]!.message}）` }
      }
      const val: unknown = doc.toJS()
      if (!isPlainObject(val)) return { data: null, error: '顶层不是对象' }
      return { data: val, error: null }
    } catch (err) {
      return { data: null, error: `YAML 解析失败（${String((err as Error)?.message ?? err)}）` }
    }
  }
  try {
    const raw: unknown = JSON.parse(text)
    if (!isPlainObject(raw)) return { data: null, error: '顶层不是对象' }
    return { data: raw, error: null }
  } catch (err) {
    return { data: null, error: `JSON 解析失败（${String((err as Error)?.message ?? err)}）` }
  }
}

/** schema 校验：返回问题清单（空数组 = 合规） */
export function validateDeclaration(data: Record<string, unknown>, opts: DeclarationReadOptions = {}): string[] {
  const issues: string[] = []
  const allowed = new Set<string>(DECLARATION_KEYS)
  for (const key of Object.keys(data)) {
    if (allowed.has(key)) continue
    const retired = RETIRED_DECLARATION_KEYS[key]
    if (retired !== undefined) {
      issues.push(`"${key}"：${retired} — 请删除该键`)
    } else {
      issues.push(`未知键 "${key}"（允许：${DECLARATION_KEYS.join(', ')}）`)
    }
  }

  const badString = (key: string, v: unknown, allowEmpty = false): string | null => {
    if (typeof v !== 'string') return `"${key}" 必须是字符串`
    if (!allowEmpty && v.trim() === '') return `"${key}" 不能为空串`
    return null
  }
  const checkStringArray = (key: string, v: unknown, check?: (item: string) => string | null): void => {
    if (!Array.isArray(v)) {
      issues.push(`"${key}" 必须是字符串数组`)
      return
    }
    v.forEach((item, i) => {
      const bad = badString(`${key}[${i}]`, item)
      if (bad !== null) {
        issues.push(bad)
        return
      }
      const extra = check?.(item as string)
      if (extra) issues.push(`"${key}[${i}]"：${extra}`)
    })
  }
  const checkObject = (key: string, v: unknown, subKeys: string[]): Record<string, unknown> | null => {
    if (!isPlainObject(v)) {
      issues.push(`"${key}" 必须是对象`)
      return null
    }
    for (const k of Object.keys(v)) {
      if (!subKeys.includes(k)) issues.push(`"${key}.${k}" 是未知键（允许：${subKeys.join(', ')}）`)
    }
    return v
  }

  if (data.name !== undefined) {
    const bad = badString('name', data.name)
    if (bad !== null) issues.push(bad)
    else {
      const name = (data.name as string).trim()
      if (/[\r\n]/.test(name)) issues.push('"name" 必须是单行')
      if (name.length > MAX_NAME_LENGTH) issues.push(`"name" 超长（上限 ${MAX_NAME_LENGTH} 字符）`)
    }
  }
  for (const key of ['tools', 'msms', 'commands']) {
    if (data[key] !== undefined) checkStringArray(key, data[key])
  }
  if (data.writes !== undefined) {
    checkStringArray('writes', data.writes, (entry) => {
      if (opts.root === undefined) return null
      try {
        resolveInside(opts.root, entry)
        return null
      } catch {
        return '不在 CCC 根内（写路径白名单条目必须落在容器内）'
      }
    })
  }
  if (data.resident !== undefined) {
    const resident = checkObject('resident', data.resident, ['serves'])
    if (resident !== null && resident.serves !== undefined) {
      const bad = badString('resident.serves', resident.serves)
      if (bad !== null) issues.push(bad)
    }
  }
  if (data.prompt !== undefined) {
    const prompt = checkObject('prompt', data.prompt, ['injection', 'replaces'])
    if (prompt !== null) {
      if (prompt.injection !== undefined) {
        const bad = badString('prompt.injection', prompt.injection)
        if (bad !== null) issues.push(bad)
        else if (!(PROMPT_INJECTION_MODES as readonly string[]).includes((prompt.injection as string).trim())) {
          issues.push(`"prompt.injection" 取值「${String(prompt.injection)}」不合法（只有 ${PROMPT_INJECTION_MODES.join(' / ')}）`)
        }
      }
      if (prompt.replaces !== undefined) {
        checkStringArray('prompt.replaces', prompt.replaces, (item) =>
          (REPLACEABLE_PROMPT_BLOCKS as readonly string[]).includes(item)
            ? null
            : `不在可替换块清单（${REPLACEABLE_PROMPT_BLOCKS.join(' / ')}）`,
        )
      }
    }
  }
  if (data.cro !== undefined) {
    const cro = checkObject('cro', data.cro, ['host'])
    if (cro !== null && cro.host !== undefined) {
      const bad = badString('cro.host', cro.host)
      if (bad !== null) issues.push(bad)
    }
  }
  if (data.relay !== undefined) {
    const relay = checkObject('relay', data.relay, ['peers'])
    if (relay !== null && relay.peers !== undefined) {
      checkStringArray('relay.peers', relay.peers, (item) =>
        PEER_ID_RE.test(item) ? null : '不是合法 peer id（^[a-z0-9][a-z0-9-]{0,63}$）',
      )
    }
  }
  for (const key of ['im', 'email'] as const) {
    if (data[key] === undefined) continue
    const section = checkObject(key, data[key], ['account'])
    if (section !== null && section.account !== undefined) {
      const bad = badString(`${key}.account`, section.account)
      if (bad !== null) issues.push(bad)
    }
  }
  if (data.systemPrompt !== undefined && typeof data.systemPrompt !== 'string') {
    issues.push('"systemPrompt" 必须是字符串')
  }
  if (data.systemPromptFile !== undefined) {
    const bad = badString('systemPromptFile', data.systemPromptFile)
    if (bad !== null) issues.push(bad)
  }
  return issues
}

function readDeclarationFromFile(dirAbs: string, opts: DeclarationReadOptions): DeclarationRead {
  const found = findDeclarationFile(dirAbs)
  if (found === null) return { file: null, format: null, data: null, parseError: null, issues: [] }
  let text: string
  try {
    text = readFileSync(found.file, 'utf-8').replace(/^\uFEFF/, '')
  } catch (err) {
    return { file: found.file, format: found.format, data: null, parseError: `读取失败（${String((err as Error)?.message ?? err)}）`, issues: [] }
  }
  const parsed = parseDeclarationText(text, found.format)
  if (parsed.data === null) {
    return { file: found.file, format: found.format, data: null, parseError: parsed.error, issues: [] }
  }
  return { file: found.file, format: found.format, data: parsed.data, parseError: null, issues: validateDeclaration(parsed.data, opts) }
}

/** 读一条轨迹目录的声明（yaml 优先；永不抛） */
export function readDeclaration(dirAbs: string, opts: DeclarationReadOptions = {}): DeclarationRead {
  try {
    return readDeclarationFromFile(dirAbs, opts)
  } catch (err) {
    return { file: null, format: null, data: null, parseError: `读取异常（${String((err as Error)?.message ?? err)}）`, issues: [] }
  }
}

export async function readDeclarationAsync(dirAbs: string, opts: DeclarationReadOptions = {}): Promise<DeclarationRead> {
  let found: DeclarationFile | null
  try {
    found = await findDeclarationFileAsync(dirAbs)
  } catch (err) {
    return { file: null, format: null, data: null, parseError: `读取异常（${String((err as Error)?.message ?? err)}）`, issues: [] }
  }
  if (found === null) return { file: null, format: null, data: null, parseError: null, issues: [] }
  let text: string
  try {
    text = (await readFile(found.file, 'utf-8')).replace(/^\uFEFF/, '')
  } catch (err) {
    return { file: found.file, format: found.format, data: null, parseError: `读取失败（${String((err as Error)?.message ?? err)}）`, issues: [] }
  }
  const parsed = parseDeclarationText(text, found.format)
  if (parsed.data === null) {
    return { file: found.file, format: found.format, data: null, parseError: parsed.error, issues: [] }
  }
  return { file: found.file, format: found.format, data: parsed.data, parseError: null, issues: validateDeclaration(parsed.data, opts) }
}

/** 顶层 yaml 里的 `name`（不存在/空白 ⇒ null） */
export function declaredName(data: Record<string, unknown> | null): string | null {
  const v = data?.name
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : null
}

/** 顶层 yaml 里 `im.account` / `email.account`（不存在/空白 ⇒ null） */
export function declaredAccount(data: Record<string, unknown> | null, kind: 'im' | 'email'): string | null {
  const section = data?.[kind]
  if (!isPlainObject(section)) return null
  const v = section.account
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : null
}

/** 顶层 yaml 里 `cro.host`（不存在/空白 ⇒ null） */
export function declaredCroHost(data: Record<string, unknown> | null): string | null {
  const section = data?.cro
  if (!isPlainObject(section)) return null
  const v = section.host
  return typeof v === 'string' && v.trim() !== '' ? v.trim() : null
}

/** 去掉已退役键的副本（写路径合并旧数据时用：旧 json 里可能还留着它们，写 yaml 前清掉） */
export function stripRetiredDeclarationKeys(data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(data)) {
    if (key in RETIRED_DECLARATION_KEYS) continue
    out[key] = value
  }
  return out
}

/** 规范键序的声明副本（不可变） */
export function canonicalDeclaration(data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const key of CANONICAL_KEY_ORDER) {
    if (data[key] !== undefined) out[key] = data[key]
  }
  for (const key of Object.keys(data)) {
    if (out[key] === undefined && data[key] !== undefined) out[key] = data[key]
  }
  return out
}

export function stringifyDeclaration(data: Record<string, unknown>): string {
  return stringify(canonicalDeclaration(data), { lineWidth: 0, indent: 2, blockQuote: 'literal' })
}

/**
 * 旧版 `trajectory.json` 镜像的内容：yaml 声明去掉只存在于单值文件/name.md 的键。
 * 旧版 ACC 只读 json 族里的约束面字段 —— 镜像必须保持旧读法可用。
 */
export function declarationMirrorJson(data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const key of ['tools', 'msms', 'commands', 'writes', 'resident', 'prompt', 'cro', 'relay', 'systemPrompt', 'systemPromptFile']) {
    if (data[key] !== undefined) out[key] = data[key]
  }
  return out
}

function atomicWrite(file: string, content: string): void {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  writeFileSync(tmp, content, 'utf-8')
  renameSync(tmp, file)
}

/**
 * 写旧文件镜像（双轨期「两边都能跑」）：trajectory.json ＋ 按需刷新 name.md / im-account / email-account / cro-host-binding。
 * `cro-host-binding` 只在它本就存在时才刷新（不给没这个文件的轨迹平白添一份）。
 */
export function writeDeclarationMirrors(dirAbs: string, data: Record<string, unknown>): void {
  atomicWrite(join(dirAbs, DECLARATION_MIRROR_FILES.json), `${JSON.stringify(declarationMirrorJson(data), null, 2)}\n`)
  const name = declaredName(data)
  if (name !== null) atomicWrite(join(dirAbs, DECLARATION_MIRROR_FILES.name), `${name}\n`)
  const im = declaredAccount(data, 'im')
  if (im !== null) atomicWrite(join(dirAbs, DECLARATION_MIRROR_FILES.im), `${im}\n`)
  const email = declaredAccount(data, 'email')
  if (email !== null) atomicWrite(join(dirAbs, DECLARATION_MIRROR_FILES.email), `${email}\n`)
  const croHost = declaredCroHost(data)
  if (croHost !== null && existsSync(join(dirAbs, DECLARATION_MIRROR_FILES.croHost))) {
    atomicWrite(join(dirAbs, DECLARATION_MIRROR_FILES.croHost), `${croHost}\n`)
  }
}

/**
 * 写一份轨迹声明：yaml 正本（原子写）＋ 旧文件镜像。
 * 写前必须经 schema 校验；不合规即抛错（不写半份）。
 */
export function writeDeclaration(
  dirAbs: string,
  data: Record<string, unknown>,
  opts: DeclarationReadOptions & { mirrors?: boolean } = {},
): void {
  const issues = validateDeclaration(data, opts)
  if (issues.length > 0) throw new Error(`trajectory declaration invalid: ${issues.join('; ')}`)
  const canonical = canonicalDeclaration(data)
  atomicWrite(join(dirAbs, DECLARATION_YAML_FILENAME), stringifyDeclaration(canonical))
  if (opts.mirrors !== false) writeDeclarationMirrors(dirAbs, canonical)
}
