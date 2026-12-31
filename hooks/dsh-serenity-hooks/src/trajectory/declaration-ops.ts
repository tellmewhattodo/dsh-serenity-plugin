/**
 * trajectory/declaration-ops.ts — 声明面的管理动作：validate（查）与 migrate（旧 JSON → yaml）。
 *
 * 与 `declaration.ts` 分工：那边是纯读写/schema 门面（不 import core），这里是需要 core 的编排层。
 */

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseAccountBinding } from './account-binding.js'
import { parseCroHostBinding } from './cro-host.js'
import {
  DECLARATION_MIRROR_FILES,
  DECLARATION_YAML_FILENAME,
  declaredAccount,
  declaredCroHost,
  declaredName,
  declarationMirrorJson,
  findDeclarationFile,
  parseDeclarationText,
  readDeclaration,
  validateDeclaration,
  writeDeclaration,
} from './declaration.js'
import { activeTrajectoryDirNames } from './legacy.js'
import { TRAJECTORY_FILENAME_FAMILY } from './policy/files.js'
import {
  normalizeTrajectoryConstraint,
  readTrajectoryConstraintAt,
  type TrajectoryConstraint,
} from './policy/profile.js'
import { parseTrajectoryCode, readTrajectoryNameFile, sessionsRoot } from './core.js'

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

/** 目标参数（目录名或轨迹编码）→ 活跃轨迹目录名 */
export function resolveTrajectoryTarget(root: string, target: string): { dirName: string | null; error: string | null } {
  const wanted = String(target ?? '').trim()
  if (wanted === '') return { dirName: null, error: 'target is empty (pass a trajectory dir name or its code)' }
  const dirs = activeTrajectoryDirNames(root)
  if (dirs.includes(wanted)) return { dirName: wanted, error: null }
  const hits = dirs.filter((d) => parseTrajectoryCode(d) === wanted)
  if (hits.length === 0) return { dirName: null, error: `trajectory not found: "${wanted}"` }
  if (hits.length > 1) return { dirName: null, error: `ambiguous code "${wanted}": ${hits.join(', ')}` }
  return { dirName: hits[0]!, error: null }
}

export interface DeclarationValidationReport {
  checked: string[]
  issues: Array<{ dir: string; problems: string[] }>
}

/** 旧 JSON 声明文件（yaml 之外，族内第一个存在的） */
function findLegacyJsonFile(dirAbs: string): string | null {
  for (const name of TRAJECTORY_FILENAME_FAMILY) {
    const file = join(dirAbs, name)
    if (existsSync(file)) return file
  }
  return null
}

function readBindingFileAccount(file: string): string | null {
  try {
    return parseAccountBinding(readFileSync(file, 'utf-8')).accountId
  } catch {
    return null
  }
}

function readBindingFileHost(file: string): string | null {
  try {
    return parseCroHostBinding(readFileSync(file, 'utf-8'))
  } catch {
    return null
  }
}

function differingMirrorKeys(yamlData: Record<string, unknown>, jsonData: Record<string, unknown>): string[] {
  const a = declarationMirrorJson(yamlData)
  const b = declarationMirrorJson(jsonData)
  const keys = new Set([...Object.keys(a), ...Object.keys(b)])
  const diff: string[] = []
  for (const key of keys) {
    if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) diff.push(key)
  }
  return diff.sort()
}

/** 校验声明（yaml / 旧 json）与双轨漂移；target 省略 = 全部活跃轨迹 */
export function validateTrajectoryDeclarations(root: string, target?: string): DeclarationValidationReport {
  let dirs: string[]
  if (target !== undefined) {
    const resolved = resolveTrajectoryTarget(root, target)
    if (resolved.dirName === null) return { checked: [], issues: [{ dir: target, problems: [resolved.error ?? 'target not found'] }] }
    dirs = [resolved.dirName]
  } else {
    dirs = activeTrajectoryDirNames(root)
  }
  const report: DeclarationValidationReport = { checked: [], issues: [] }
  for (const dirName of dirs) {
    report.checked.push(dirName)
    const dirAbs = join(sessionsRoot(root), dirName)
    const problems: string[] = []
    const decl = readDeclaration(dirAbs, { root })
    if (decl.parseError !== null && decl.file !== null) problems.push(`${decl.file.split('/').pop()}: ${decl.parseError}`)
    for (const issue of decl.issues) problems.push(issue)
    if (decl.format === 'yaml' && decl.data !== null) {
      const legacyFile = findLegacyJsonFile(dirAbs)
      if (legacyFile !== null) {
        let legacyData: Record<string, unknown> | null = null
        try {
          legacyData = parseDeclarationText(readFileSync(legacyFile, 'utf-8'), 'json').data
        } catch {
          legacyData = null
        }
        if (legacyData === null) {
          problems.push(`drift: 旧镜像 ${legacyFile.split('/').pop()} 解析失败`)
        } else {
          const diff = differingMirrorKeys(decl.data, legacyData)
          if (diff.length > 0) {
            problems.push(`drift: trajectory.yaml 与 ${legacyFile.split('/').pop()} 不一致（字段：${diff.join(', ')}）— 读按 yaml 优先`)
          }
        }
      }
      const yamlName = declaredName(decl.data)
      const nameMd = readTrajectoryNameFile(root, dirName)
      if (yamlName !== null && nameMd !== null && yamlName !== nameMd) {
        problems.push(`drift: trajectory.yaml 的 name（"${yamlName}"）与 name.md（"${nameMd}"）不一致`)
      }
      for (const kind of ['im', 'email'] as const) {
        const yamlAccount = declaredAccount(decl.data, kind)
        const file = join(dirAbs, DECLARATION_MIRROR_FILES[kind])
        if (yamlAccount !== null && existsSync(file)) {
          const fileAccount = readBindingFileAccount(file)
          if (fileAccount !== null && fileAccount !== yamlAccount) {
            problems.push(`drift: trajectory.yaml 的 ${kind}.account（"${yamlAccount}"）与 ${DECLARATION_MIRROR_FILES[kind]}（"${fileAccount}"）不一致`)
          }
        }
      }
      const yamlHost = declaredCroHost(decl.data)
      const hostFile = join(dirAbs, DECLARATION_MIRROR_FILES.croHost)
      if (yamlHost !== null && existsSync(hostFile)) {
        const fileHost = readBindingFileHost(hostFile)
        if (fileHost !== null && fileHost !== yamlHost) {
          problems.push(`drift: trajectory.yaml 的 cro.host（"${yamlHost}"）与 cro-host-binding（"${fileHost}"）不一致`)
        }
      }
    }
    if (problems.length > 0) report.issues.push({ dir: dirName, problems })
  }
  return report
}

function profileFingerprint(p: TrajectoryConstraint | null): string {
  if (p === null) return 'null'
  const { path: _ignoredPath, ...rest } = p
  return JSON.stringify(rest)
}

export interface MigrationResult {
  dir: string
  status: 'no-declaration' | 'already-yaml' | 'would-migrate' | 'migrated' | 'blocked'
  notes: string[]
  issues: string[]
}

/** 把一条轨迹的旧 JSON 声明迁成 trajectory.yaml（幂等；迁移即验证：normalize 前后相等才落盘） */
export function migrateTrajectoryDeclaration(root: string, dirName: string, opts: { dryRun?: boolean } = {}): MigrationResult {
  const notes: string[] = []
  const issues: string[] = []
  const result = (status: MigrationResult['status']): MigrationResult => ({ dir: dirName, status, notes, issues })
  const dirAbs = join(sessionsRoot(root), dirName)
  const found = findDeclarationFile(dirAbs)
  if (found === null) return result('no-declaration')
  if (found.format === 'yaml') {
    const decl = readDeclaration(dirAbs, { root })
    if (decl.parseError !== null) issues.push(`trajectory.yaml: ${decl.parseError}`)
    issues.push(...decl.issues)
    return result('already-yaml')
  }
  const decl = readDeclaration(dirAbs, { root })
  const jsonName = found.file.split('/').pop() ?? found.file
  if (decl.data === null) {
    issues.push(`${jsonName}: ${decl.parseError ?? '解析失败'}`)
    return result('blocked')
  }
  const code = parseTrajectoryCode(dirName)
  if (code === null) {
    issues.push(`目录名无法解析轨迹编码：${dirName}`)
    return result('blocked')
  }
  const base: Record<string, unknown> = { ...decl.data }

  if ('cognitiveTrajectory' in base) {
    const ct = base.cognitiveTrajectory
    const falses = isPlainObject(ct)
      ? (['session', 'keeper', 'rebuild'] as const).filter((k) => ct[k] === false)
      : []
    if (falses.length > 0) {
      issues.push(`cognitiveTrajectory 含 false（${falses.join(', ')}）—— 该能力已退役（行为恒为 true）；请确认后删掉该键再迁移`)
      return result('blocked')
    }
    delete base.cognitiveTrajectory
    notes.push('丢弃退役键 cognitiveTrajectory（全 true ≡ 缺省）')
  }
  if ('model' in base) {
    const m = base.model
    if (typeof m === 'string' && m.trim() !== '') {
      issues.push(`model 非空（"${m.trim()}"）—— 指定轨迹模型能力已退役（载体恒用宿主默认模型）；请确认后删掉该键再迁移`)
      return result('blocked')
    }
    delete base.model
    notes.push('丢弃退役键 model（空串 ≡ 未声明）')
  }
  if ('uid' in base) {
    issues.push('uid 字段不在 yaml schema（旧标识走 TRAJECTORY-UID 文件）；请确认后删除该键再迁移')
    return result('blocked')
  }

  if (typeof base.name !== 'string' || base.name.trim() === '') {
    const name = readTrajectoryNameFile(root, dirName)
    if (name !== null) {
      base.name = name
      notes.push('吸收 name.md → name')
    }
  }
  if (declaredAccount(base, 'im') === null) {
    const account = readBindingFileAccount(join(dirAbs, DECLARATION_MIRROR_FILES.im))
    if (account !== null) {
      base.im = { ...(isPlainObject(base.im) ? base.im : {}), account }
      notes.push('吸收 im-account → im.account')
    }
  }
  if (declaredAccount(base, 'email') === null) {
    const account = readBindingFileAccount(join(dirAbs, DECLARATION_MIRROR_FILES.email))
    if (account !== null) {
      base.email = { ...(isPlainObject(base.email) ? base.email : {}), account }
      notes.push('吸收 email-account → email.account')
    }
  }
  if (declaredCroHost(base) === null) {
    const host = readBindingFileHost(join(dirAbs, DECLARATION_MIRROR_FILES.croHost))
    if (host !== null) {
      base.cro = { ...(isPlainObject(base.cro) ? base.cro : {}), host }
      notes.push('吸收 cro-host-binding → cro.host')
    }
  }

  const schemaIssues = validateDeclaration(base, { root })
  if (schemaIssues.length > 0) {
    issues.push(...schemaIssues)
    return result('blocked')
  }

  const before = readTrajectoryConstraintAt(dirAbs, root)
  const expected = normalizeTrajectoryConstraint(dirName, code, root, join(dirAbs, DECLARATION_YAML_FILENAME), base)
  if (profileFingerprint(before) !== profileFingerprint(expected)) {
    issues.push('迁移前后约束面不等（normalize 对比不一致）⇒ 不落盘')
    return result('blocked')
  }
  if (opts.dryRun === true) return result('would-migrate')
  try {
    writeDeclaration(dirAbs, base, { root })
  } catch (err) {
    issues.push(`写入 trajectory.yaml 失败：${String((err as Error)?.message ?? err)}`)
    return result('blocked')
  }
  const after = readTrajectoryConstraintAt(dirAbs, root)
  if (profileFingerprint(after) !== profileFingerprint(before)) {
    issues.push('迁移回验失败：写入后读回的约束面与迁移前不一致')
  }
  return result('migrated')
}
