/**
 * grep 的范围闸：目录目标先只走目录元数据枚举候选文件（不读内容）；候选数或候选字节超上限就不扫，
 * 以 exit 2 报错并给出顶层入口的候选分布，让调用方自己缩窄路径（成本是真实的，调用方该看见）。
 * 为什么不靠索引/内存缓存（owner 2026-12-24 裁）：内容每轮都在变，内容索引对抗不了变更；内存缓存代价太大。
 * 枚举成本实测（热缓存）：AGENT_SESSIONS 36k 文件 readdir 132ms（带 stat 246ms）；整仓 179k 文件 0.8s / 1.8s。
 */
import { lstat, readdir } from 'node:fs/promises'
import { relative } from 'node:path'
import { GREP_MAX_FILE_BYTES, GREP_SKIP_DIRS, type GrepQuery, type GrepTarget } from './grep-types.js'
import { assertNotAborted, type StopCheck } from './search-timeout.js'

/** 候选文件数上限（枚举到的、过 skip / include / exclude 的文件条数；2026-12-25 owner 裁 5000→20000） */
export const GREP_SCOPE_MAX_FILES = 20000
/** 候选字节上限（只计 ≤ GREP_MAX_FILE_BYTES 的文件，即扫描器真正会读的那些） */
export const GREP_SCOPE_MAX_BYTES = 64 * 1024 * 1024
/** 范围闸拒绝时的退出码（与 GNU grep 的错误码同号 2；区别于 0 命中 / 1 无命中） */
export const GREP_SCOPE_EXIT_CODE = 2
/** 报错里最多列出的分布条目数 */
export const GREP_SCOPE_REPORT_TOP = 12
const STAT_CONCURRENCY = 64

export interface GrepScopeLimits {
  readonly maxFiles: number
  readonly maxBytes: number
}

export const GREP_SCOPE_DEFAULT_LIMITS: GrepScopeLimits = {
  maxFiles: GREP_SCOPE_MAX_FILES,
  maxBytes: GREP_SCOPE_MAX_BYTES,
}

export interface GrepScopeEntry {
  /** 顶层入口（相对 CCC 根；直接位于目标目录下的文件归入 `<target>/*`） */
  readonly name: string
  readonly files: number
  /** 只在字节超限的报告里量过 */
  readonly bytes?: number
}

export interface GrepScopeReport {
  readonly exceeded: 'files' | 'bytes'
  readonly files: number
  readonly bytes?: number
  readonly limits: GrepScopeLimits
  readonly targets: readonly string[]
  readonly entries: readonly GrepScopeEntry[]
  readonly omitted: number
}

export interface GrepScopeCheck {
  readonly root: string
  readonly targets: readonly GrepTarget[]
  readonly q: GrepQuery
  readonly stop?: StopCheck
  /** 测试覆盖上限用；缺省 GREP_SCOPE_DEFAULT_LIMITS */
  readonly limits?: Partial<GrepScopeLimits>
}

export function formatBytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} GB`
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`
  if (n >= 1024) return `${Math.round(n / 1024)} KB`
  return `${n} B`
}

/** 同 JS 扫描器（grep-js.ts collectDir）的文件选区：跳符号链接、跳目录、include / exclude 按 basename */
async function collectDirFiles(
  abs: string,
  q: GrepQuery,
  stop: StopCheck | undefined,
  out: string[],
): Promise<void> {
  let entries
  try {
    entries = await readdir(abs, { withFileTypes: true })
  } catch {
    return
  }
  assertNotAborted('grep', stop)
  for (const e of entries) {
    assertNotAborted('grep', stop)
    if (e.isSymbolicLink()) continue
    const child = `${abs}/${e.name}`
    if (e.isDirectory()) {
      if (q.excludeDir.some((r) => r.test(e.name))) continue
      if (!q.all && (GREP_SKIP_DIRS as readonly string[]).includes(e.name)) continue
      await collectDirFiles(child, q, stop, out)
      continue
    }
    if (!e.isFile()) continue
    if (q.include.length > 0 && !q.include.some((r) => r.test(e.name))) continue
    if (q.exclude.some((r) => r.test(e.name))) continue
    out.push(child)
  }
}

/** 把绝对路径归到目标目录的顶层入口名（相对 CCC 根；直接位于目标下的文件 → `<target>/*`） */
function bucketOf(root: string, targetRel: string, abs: string): string {
  const rel = relative(root, abs).split('\\').join('/')
  const base = targetRel === '.' ? '' : `${targetRel}/`
  const rest = base !== '' && rel.startsWith(base) ? rel.slice(base.length) : rel
  const slash = rest.indexOf('/')
  if (slash < 0) return `${base === '' ? './' : base}*`
  return `${base}${rest.slice(0, slash)}`
}

async function statSizes(paths: readonly string[], stop: StopCheck | undefined): Promise<Map<string, number>> {
  const sizes = new Map<string, number>()
  let next = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      assertNotAborted('grep', stop)
      const i = next
      next += 1
      if (i >= paths.length) return
      const p = paths[i]!
      try {
        const st = await lstat(p)
        if (st.isFile()) sizes.set(p, st.size)
      } catch {
        /* vanished between walk and stat: the scan would skip it too */
      }
    }
  }
  const workers = Array.from(
    { length: Math.min(STAT_CONCURRENCY, Math.max(1, paths.length)) },
    () => worker(),
  )
  await Promise.all(workers)
  return sizes
}

function topEntries(
  buckets: ReadonlyMap<string, { files: number; bytes: number }>,
  exceeded: 'files' | 'bytes',
): { entries: GrepScopeEntry[]; omitted: number } {
  const all: GrepScopeEntry[] = [...buckets.entries()].map(([name, v]) => ({
    name,
    files: v.files,
    bytes: v.bytes,
  }))
  all.sort((a, b) => {
    const primary = exceeded === 'bytes' ? (b.bytes ?? 0) - (a.bytes ?? 0) : b.files - a.files
    if (primary !== 0) return primary
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
  })
  return {
    entries: all.slice(0, GREP_SCOPE_REPORT_TOP),
    omitted: Math.max(0, all.length - GREP_SCOPE_REPORT_TOP),
  }
}

/**
 * 检查目录目标是否超过范围上限：null = 在限内可扫；非 null = 报告（调用方据此拒绝，不读任何内容）。
 * 两段：先按目录条目计数（不 stat）；只有计数在限内才 stat 量字节（含 ≤2MB 过滤）。
 */
export async function checkGrepScope(check: GrepScopeCheck): Promise<GrepScopeReport | null> {
  const limits: GrepScopeLimits = {
    maxFiles: check.limits?.maxFiles ?? GREP_SCOPE_MAX_FILES,
    maxBytes: check.limits?.maxBytes ?? GREP_SCOPE_MAX_BYTES,
  }
  const dirTargets = check.targets.filter((t) => t.isDir)
  if (dirTargets.length === 0) return null
  const candidates: Array<{ abs: string; bucket: string }> = []
  const countBuckets = new Map<string, { files: number; bytes: number }>()
  for (const target of dirTargets) {
    const found: string[] = []
    await collectDirFiles(target.abs, check.q, check.stop, found)
    for (const abs of found) {
      const bucket = bucketOf(check.root, target.rel, abs)
      candidates.push({ abs, bucket })
      const cur = countBuckets.get(bucket) ?? { files: 0, bytes: 0 }
      cur.files += 1
      countBuckets.set(bucket, cur)
    }
  }
  const targetNames = dirTargets.map((t) => t.rel)
  if (candidates.length > limits.maxFiles) {
    const top = topEntries(countBuckets, 'files')
    return {
      exceeded: 'files',
      files: candidates.length,
      limits,
      targets: targetNames,
      entries: top.entries,
      omitted: top.omitted,
    }
  }
  const sizes = await statSizes(candidates.map((c) => c.abs), check.stop)
  let files = 0
  let bytes = 0
  const byteBuckets = new Map<string, { files: number; bytes: number }>()
  for (const c of candidates) {
    const size = sizes.get(c.abs)
    if (size === undefined || size > GREP_MAX_FILE_BYTES) continue
    files += 1
    bytes += size
    const cur = byteBuckets.get(c.bucket) ?? { files: 0, bytes: 0 }
    cur.files += 1
    cur.bytes += size
    byteBuckets.set(c.bucket, cur)
  }
  if (bytes <= limits.maxBytes) return null
  const top = topEntries(byteBuckets, 'bytes')
  return {
    exceeded: 'bytes',
    files,
    bytes,
    limits,
    targets: targetNames,
    entries: top.entries,
    omitted: top.omitted,
  }
}

/** 给模型看的拒绝回执：说清未搜索、超了多少、分布如何、下一步怎么做 */
export function formatGrepScopeReport(report: GrepScopeReport): string {
  const scope = report.targets.length === 0 ? '.' : report.targets.join(', ')
  const limits = `${report.limits.maxFiles} files / ${formatBytes(report.limits.maxBytes)}`
  const head = report.exceeded === 'files'
    ? `grep: SCOPE_LIMIT: NOT searched — ${report.files} candidate files under ${scope} exceed the limit (${limits}).`
    : `grep: SCOPE_LIMIT: NOT searched — ${report.files} candidate files, ${formatBytes(report.bytes ?? 0)} under ${scope} exceed the limit (${limits}).`
  const lines: string[] = [head]
  lines.push(report.exceeded === 'files'
    ? 'distribution by top entry (files):'
    : 'distribution by top entry (files / bytes):')
  const width = report.entries.reduce((m, e) => Math.max(m, String(e.files).length), 1)
  for (const e of report.entries) {
    const count = String(e.files).padStart(width)
    lines.push(report.exceeded === 'bytes'
      ? `  ${count}  ${formatBytes(e.bytes ?? 0).padStart(9)}  ${e.name}`
      : `  ${count}  ${e.name}`)
  }
  if (report.omitted > 0) lines.push(`  (+${report.omitted} more entries)`)
  lines.push('The scan would read every candidate file from disk — narrow the path to one of the entries above, or add --include / --exclude.')
  return lines.join('\n')
}
