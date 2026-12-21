/**
 * tools/git/managed.ts — ACC-managed registry conflict resolution for `container_git merge`.
 *
 * The ACC-managed registry is `.opencode/skills/<ccc>/references/mech-registry.json`
 * (resolved via the same readCccName derivation as protectedRegistryTargets). On a merge
 * conflict both sides are unioned by entry `name`, serialized in the ACC writeRegistry shape,
 * and self-checked with JSON.parse before writing; every non-trivial resolution leaves a
 * recovery file under `<gitdir>/acc-managed-recover/`.
 */

import { mkdir, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { isManagedRegistryRelPath } from '../../kernel/ccc.js'
import { git } from './run.js'

export function isAccManagedRelPath(root: string, rel: string): boolean {
  return isManagedRegistryRelPath(root, rel)
}

export interface UnionResult {
  ok: boolean
  text?: string
  sourceOnly: string[]
  oursOnly: string[]
  conflicting: string[]
  reason?: string
}

/**
 * Union two registry JSON documents by entry `name`.
 * Order: ours entries first, then source-only entries appended in name order.
 * Same-name differing content keeps ours and reports the name in `conflicting`.
 */
export function unionRegistryJson(oursText: string, theirsText: string): UnionResult {
  const parse = (t: string): { version?: unknown; description?: unknown; entries: any[] } | null => {
    try {
      const o = JSON.parse(t)
      if (Array.isArray(o)) return { entries: o }
      if (o && Array.isArray(o.entries)) return o
      return null
    } catch {
      return null
    }
  }
  const ours = parse(oursText)
  const theirs = parse(theirsText)
  if (!ours) return { ok: false, sourceOnly: [], oursOnly: [], conflicting: [], reason: 'ours 侧不是合法 JSON（可能有历史冲突残留）' }
  if (!theirs) return { ok: false, sourceOnly: [], oursOnly: [], conflicting: [], reason: '源分支侧不是合法 JSON' }

  const keyOf = (e: any): string | null => (e && typeof e.name === 'string' ? e.name : null)
  const oursNames = new Set(ours.entries.map(keyOf).filter((n): n is string => n !== null))
  const theirsNames = new Set(theirs.entries.map(keyOf).filter((n): n is string => n !== null))
  const oursOnly = [...oursNames].filter((n) => !theirsNames.has(n)).sort()

  const sourceOnly: string[] = []
  const conflicting: string[] = []
  const appended: any[] = []
  for (const e of theirs.entries) {
    const n = keyOf(e)
    if (n === null) {
      appended.push(e)
      continue
    }
    if (!oursNames.has(n)) {
      sourceOnly.push(n)
      appended.push(e)
      continue
    }
    const mine = ours.entries.find((x) => keyOf(x) === n)
    if (JSON.stringify(mine) !== JSON.stringify(e)) conflicting.push(n)
  }
  appended.sort((a, b) => String(keyOf(a) ?? '').localeCompare(String(keyOf(b) ?? '')))

  const text = JSON.stringify({
    version: ours.version ?? theirs.version ?? 1,
    description: ours.description ?? theirs.description ?? 'MSM registry (managed by acc-msm / dsh-serenity-hooks)',
    entries: [...ours.entries, ...appended],
  }, null, 2) + '\n'

  try {
    JSON.parse(text)
  } catch {
    return { ok: false, sourceOnly, oursOnly, conflicting, reason: '并集结果未通过 JSON 自检' }
  }
  return { ok: true, text, sourceOnly, oursOnly, conflicting }
}

async function unmergedStages(rel: string, root: string): Promise<Set<number>> {
  const stages = new Set<number>()
  const r = await git(root, ['ls-files', '-u', '--', rel])
  for (const line of r.stdout.split('\n').filter(Boolean)) {
    const meta = line.split('\t')[0]!.trim().split(/\s+/)
    const st = Number(meta[2])
    if (!Number.isNaN(st)) stages.add(st)
  }
  return stages
}

async function blobAtStage(stage: number, rel: string, root: string): Promise<string | null> {
  const r = await git(root, ['show', `:${stage}:${rel}`])
  return r.ok ? r.stdout : null
}

async function writeRecovery(slug: string, payload: Record<string, unknown>, root: string): Promise<string | null> {
  try {
    const gitDirRaw = (await git(root, ['rev-parse', '--git-dir'])).stdout.trim() || '.git'
    const gitDir = isAbsolute(gitDirRaw) ? gitDirRaw : resolve(root, gitDirRaw)
    const dir = join(gitDir, 'acc-managed-recover')
    await mkdir(dir, { recursive: true })
    const p = join(dir, `${slug}.${Date.now()}.json`)
    await writeFile(p, JSON.stringify(payload, null, 2) + '\n', 'utf-8')
    return p
  } catch {
    return null
  }
}

export interface ManagedFileResolution {
  /** union = JSON union; fallback-ours / fallback-theirs = adopt one side */
  outcome: 'union' | 'fallback-ours' | 'fallback-theirs'
  resolved: boolean
  needsReview: boolean
  sourceOnly: string[]
  oursOnly: string[]
  conflicting: string[]
  reports: string[]
  /** recovery files written for this resolution (absolute paths) */
  recoveryFiles: string[]
}

/** Resolve one managed file conflict (precondition: the repo is in a conflicted merge state). */
export async function resolveAccManagedFile(
  rel: string,
  root: string,
  source: string,
  currentBranch: string,
): Promise<ManagedFileResolution> {
  const r: ManagedFileResolution = {
    outcome: 'union',
    resolved: false,
    needsReview: false,
    sourceOnly: [],
    oursOnly: [],
    conflicting: [],
    reports: [],
    recoveryFiles: [],
  }

  const stages = await unmergedStages(rel, root)
  const oursText = stages.has(2) ? await blobAtStage(2, rel, root) : null
  const theirsText = stages.has(3) ? await blobAtStage(3, rel, root) : null

  let union: UnionResult | null = null
  let fallbackReason = ''
  if (oursText !== null && theirsText !== null) {
    union = unionRegistryJson(oursText, theirsText)
    if (!union.ok) fallbackReason = union.reason ?? '并集失败'
  } else {
    fallbackReason = `stage 缺失（ours=${stages.has(2)} / theirs=${stages.has(3)}）——删除或重命名类冲突`
  }

  if (union?.ok && union.text) {
    r.sourceOnly = union.sourceOnly
    r.oursOnly = union.oursOnly
    r.conflicting = union.conflicting
    await writeFile(resolve(root, rel), union.text, 'utf-8')
    const added = await git(root, ['add', '--', rel])
    if (!added.ok) {
      r.needsReview = true
      r.reports.push(`  ❌ ${rel} 并集已写入但 git add 失败: ${added.stderr.slice(0, 160)}`)
      return r
    }
    r.resolved = true
    r.reports.push(`  ✅ ${rel} —— 并集解析完成（ours 序在前 + 源分支独有条目 ${union.sourceOnly.length} 条）`)
    if (union.sourceOnly.length > 0) r.reports.push(`     并入: ${union.sourceOnly.join(', ')}`)
    r.reports.push(
      union.oursOnly.length > 0
        ? `     ⚠️  本侧独有（源侧没有；含本侧已删除的条目 ⇒ 请核对是否为有意删除，勿盲目接受复活）: ${union.oursOnly.join(', ')}`
        : `     本侧独有条目: 0（已核对——非「未检查」）`,
    )
    if (union.conflicting.length > 0) {
      r.needsReview = true
      r.reports.push(`     ⚠️  同名条目两侧内容不同（已保留 ours，源侧版本落 recovery）需人工核对: ${union.conflicting.join(', ')}`)
    }
    const rec = await writeRecovery(basename(rel), {
      file: rel,
      source: `origin/${source}`,
      currentBranch,
      resolution: 'union',
      sourceOnly: union.sourceOnly,
      oursOnly: union.oursOnly,
      conflicting: union.conflicting,
      ours: oursText,
      theirs: theirsText,
      union: union.text,
    }, root)
    if (rec) {
      r.reports.push(`     📄 证据(incl. 双方原文与并集): ${rec}`)
      r.recoveryFiles.push(rec)
    }
    if (union.conflicting.length > 0) {
      const rec2 = await writeRecovery(`CONFLICT-${basename(rel)}`, {
        file: rel,
        note: '同名条目两侧内容不同；以下为源分支侧原文，人工裁决后经 admin msm register 修正',
        conflicting: union.conflicting,
        theirsText,
      }, root)
      if (rec2) {
        r.reports.push(`     📄 源侧原文: ${rec2}`)
        r.recoveryFiles.push(rec2)
      }
    }
    return r
  }

  // Union unavailable → adopt whichever side parses (prefer theirs when ours is broken)
  const parseEntries = (t: string | null): any[] | null => {
    if (t === null) return null
    try {
      const o = JSON.parse(t)
      if (Array.isArray(o)) return o
      if (o && Array.isArray(o.entries)) return o.entries
      return null
    } catch {
      return null
    }
  }
  const oursEntries = parseEntries(oursText)
  const theirsEntries = parseEntries(theirsText)
  const adoptTheirs = oursEntries === null && theirsEntries !== null
  const side: 'ours' | 'theirs' = adoptTheirs ? 'theirs' : 'ours'
  r.outcome = adoptTheirs ? 'fallback-theirs' : 'fallback-ours'
  r.needsReview = true

  const co = await git(root, ['checkout', `--${side}`, '--', rel])
  const ad = co.ok ? await git(root, ['add', '--', rel]) : { ok: false, stderr: co.stderr }
  r.resolved = ad.ok
  r.reports.push(`  ⚠️  ${rel} 并集不可用（${fallbackReason}）→ 采用 ${side === 'theirs' ? '源分支' : 'ours'} 版本`)
  if (adoptTheirs) {
    r.reports.push(`     取 theirs 而非 ours：ours 侧不可解析，取其会令注册表继续非法（= 死锁不解除）`)
    r.reports.push(`     🔻 本侧（${currentBranch}）条目不在此版本中，且无法自动枚举——原文见下方 recovery`)
  }
  const rec = await writeRecovery(`FALLBACK-${basename(rel)}`, {
    file: rel,
    source: `origin/${source}`,
    currentBranch,
    resolution: r.outcome,
    reason: fallbackReason,
    ours: oursText,
    theirs: theirsText,
  }, root)
  if (rec) {
    r.reports.push(`     📄 双方原文: ${rec}`)
    r.recoveryFiles.push(rec)
  }
  if (!ad.ok) {
    r.reports.push(`     ❌ 选边失败，仍需手工解决: ${String((ad as any).stderr ?? '').slice(0, 160)}`)
  }

  if (theirsEntries === null) {
    r.reports.push(`     🔻 源侧不可解析或缺失，原文已存 recovery 文件，请人工比对`)
    r.reports.push(`     修复指引: 人工比对双方原文后，用 admin msm register 补回源侧条目（或从 recovery 文件恢复）`)
  } else if (adoptTheirs) {
    r.reports.push(`     ℹ️  源侧条目已全部保留（采用源侧版本）`)
  } else {
    const oursNames = new Set((oursEntries ?? []).map((e: any) => e?.name).filter(Boolean))
    const lost = theirsEntries.filter((e: any) => e?.name && !oursNames.has(e.name))
    r.sourceOnly = lost.map((e: any) => e.name)
    if (lost.length > 0) {
      r.reports.push(`     🔻 源分支独有条目 ${lost.length} 个 —— 回退 ours 后不在注册表中，需补注册:`)
      for (const e of lost) {
        r.reports.push(`        admin msm register name="${e.name}" path="${e.path ?? ''}" skill="${e.skill ?? ''}" category="${e.category ?? 'mech'}"`)
      }
      r.reports.push(`        条目 JSON: ${JSON.stringify(lost)}`)
    } else {
      r.reports.push(`     ℹ️  源侧无独有条目（ours 已覆盖源侧全部条目）`)
    }
  }
  return r
}

export interface ManagedFixResult {
  resolved: string[]
  needsReview: string[]
  blockCommit: boolean
  reports: string[]
  recoveryFiles: string[]
}

/** Resolve all ACC-managed files among the conflicted files. */
export async function fixAccManagedConflicts(
  conflictFiles: string[],
  root: string,
  source: string,
  currentBranch: string,
): Promise<ManagedFixResult> {
  const result: ManagedFixResult = { resolved: [], needsReview: [], blockCommit: false, reports: [], recoveryFiles: [] }
  const targets = conflictFiles.filter((f) => isAccManagedRelPath(root, f))
  if (targets.length === 0) return result
  result.reports.push('')
  result.reports.push('━━━━ 🛡️  ACC 受管文件并集解析 (M-A) ━━━━━━━━━━━━━━━━━━')
  result.reports.push(`  受管冲突文件: ${targets.length} 个（非受管冲突仍需人工 / --pick 处理）`)
  result.reports.push(`  选边语义: ours=当前分支(${currentBranch}) / theirs=origin/${source}`)

  for (const rel of targets) {
    const one = await resolveAccManagedFile(rel, root, source, currentBranch)
    for (const line of one.reports) result.reports.push(line)
    for (const f of one.recoveryFiles) result.recoveryFiles.push(f)
    if (one.resolved) result.resolved.push(rel)
    if (one.needsReview || !one.resolved) {
      result.needsReview.push(rel)
      result.blockCommit = true
    }
  }

  result.reports.push(`  结果: 自动解析 ${result.resolved.length} / 受管冲突 ${targets.length}`
    + (result.needsReview.length ? `，需人工核对 ${result.needsReview.length}` : ''))
  result.reports.push('  ℹ️  并集写入前经 JSON 自检 ⇒ 注册表不会因本次合并变为非法（死锁根因已消除）')
  result.reports.push('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━')
  return result
}
