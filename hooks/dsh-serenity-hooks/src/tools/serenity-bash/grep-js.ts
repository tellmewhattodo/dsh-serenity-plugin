/** grep 的 JS 扫描引擎（无 ripgrep 时的兜底，也是二进制文件与真实行为的参照实现）。 */
import { lstat, readdir, readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import {
  GREP_MAX_FILE_BYTES,
  GREP_SKIP_DIRS,
  clipGrepLine,
  grepContextPrefix,
  grepMatchPrefix,
  pushGrepLine,
  type GrepQuery,
  type GrepState,
  type GrepTarget,
} from './grep-types.js'
import { assertNotAborted, type StopCheck } from './search-timeout.js'

export interface FileOutcome {
  readonly lines: readonly string[]
  readonly matched: boolean
  readonly listed: boolean
  readonly skipped: boolean
}

const EMPTY: FileOutcome = { lines: [], matched: false, listed: false, skipped: false }

/** 单文件扫不命中但有副作用的模式（-L / -c）仍要输出该文件的结论。 */
function zeroOutcome(q: GrepQuery, rel: string): FileOutcome {
  if (q.filesWithoutMatch) return { lines: [rel], matched: false, listed: true, skipped: false }
  if (q.count) {
    return { lines: [q.noFilename ? '0' : `${rel}:0`], matched: false, listed: false, skipped: false }
  }
  return EMPTY
}

function emitContextGroups(q: GrepQuery, rel: string, lines: readonly string[], selected: readonly number[]): string[] {
  const groups: Array<[number, number]> = []
  for (const idx of selected) {
    const start = Math.max(0, idx - q.before)
    const end = Math.min(lines.length - 1, idx + q.after)
    const last = groups[groups.length - 1]
    if (last !== undefined && start <= last[1] + 1) {
      if (end > last[1]) last[1] = end
    } else {
      groups.push([start, end])
    }
  }
  const selectedSet = new Set(selected)
  const out: string[] = []
  for (let g = 0; g < groups.length; g += 1) {
    if (g > 0) out.push('--')
    const [start, end] = groups[g]!
    for (let i = start; i <= end; i += 1) {
      const prefix = selectedSet.has(i) ? grepMatchPrefix(q, rel, i + 1) : grepContextPrefix(q, rel, i + 1)
      out.push(`${prefix}${clipGrepLine(lines[i]!)}`)
    }
  }
  return out
}

/** 与旧实现逐字一致的单文件扫描：返回该文件应产出的行与匹配标志。 */
export async function grepOneFileJs(
  abs: string,
  rel: string,
  q: GrepQuery,
  stop?: StopCheck,
): Promise<FileOutcome> {
  let st
  try {
    st = await stat(abs)
  } catch {
    return { ...EMPTY, skipped: true }
  }
  if (!st.isFile() || st.size > GREP_MAX_FILE_BYTES) return EMPTY
  let buf: Buffer
  try {
    buf = await readFile(abs)
  } catch {
    return { ...EMPTY, skipped: true }
  }
  if (!q.text && buf.subarray(0, 8192).includes(0)) {
    if (q.binaryFiles === 'binary') {
      const hit = buf.toString('utf8').split('\n').some((line) => q.testRegex.test(line))
      if (!hit) return EMPTY
      return { lines: [`Binary file ${rel} matches`], matched: true, listed: false, skipped: false }
    }
    return EMPTY
  }
  const text = buf.toString('utf8').replace(/\r\n/g, '\n')
  // -F 且无忽略大小写/词/整行/反转：先在整份文本里做一次子串存在性快速判定，未命中就不必按行拆分。
  if (q.fixed && !q.ignoreCase && !q.word && !q.lineRegexp && !q.invert) {
    if (!q.patterns.some((p) => text.includes(p))) return zeroOutcome(q, rel)
  }
  // 与 read / GNU grep / ripgrep 一致：文件末尾换行不产生一条空行。
  const lines = text === '' ? [] : (text.endsWith('\n') ? text.slice(0, -1).split('\n') : text.split('\n'))
  const selected: number[] = []
  for (let i = 0; i < lines.length; i += 1) {
    if ((i & 511) === 0) assertNotAborted('grep', stop)
    const hit = q.testRegex.test(lines[i]!)
    if (hit !== q.invert) selected.push(i)
    if (q.filesWithMatches && selected.length > 0) break
    if (q.filesWithoutMatch && selected.length > 0) break
    if (q.quiet && selected.length > 0) break
    if (q.maxCount !== undefined && selected.length >= q.maxCount) break
  }
  const matched = selected.length > 0
  if (q.quiet) return { lines: [], matched, listed: false, skipped: false }
  if (q.filesWithMatches) return { lines: matched ? [rel] : [], matched, listed: false, skipped: false }
  if (q.filesWithoutMatch) return { lines: matched ? [] : [rel], matched, listed: !matched, skipped: false }
  if (q.count) {
    const count = String(selected.length)
    return { lines: [q.noFilename ? count : `${rel}:${count}`], matched, listed: false, skipped: false }
  }
  if (!q.onlyMatching && (q.before > 0 || q.after > 0)) {
    return { lines: emitContextGroups(q, rel, lines, selected), matched, listed: false, skipped: false }
  }
  const out: string[] = []
  for (const i of selected) {
    const line = lines[i]!
    if (q.onlyMatching) {
      if (q.invert) continue
      for (const m of line.matchAll(q.matchRegex)) {
        if (m[0] === '') continue
        out.push(`${grepMatchPrefix(q, rel, i + 1)}${clipGrepLine(m[0])}`)
      }
    } else {
      out.push(`${grepMatchPrefix(q, rel, i + 1)}${clipGrepLine(line)}`)
    }
  }
  return { lines: out, matched, listed: false, skipped: false }
}

export interface FileRef {
  readonly abs: string
  readonly rel: string
}

async function collectDir(
  dirAbs: string,
  dirRel: string,
  q: GrepQuery,
  state: GrepState,
  out: FileRef[],
  stop?: StopCheck,
): Promise<void> {
  let entries
  try {
    entries = await readdir(dirAbs, { withFileTypes: true })
  } catch {
    state.skippedUnreadable += 1
    return
  }
  assertNotAborted('grep', stop)
  for (const e of entries) {
    assertNotAborted('grep', stop)
    if (e.isSymbolicLink()) continue
    const childAbs = `${dirAbs}/${e.name}`
    const childRel = dirRel === '' ? e.name : `${dirRel}/${e.name}`
    if (e.isDirectory()) {
      if (q.excludeDir.some((r) => r.test(e.name))) continue
      if (!q.all && (GREP_SKIP_DIRS as readonly string[]).includes(e.name)) continue
      try {
        if ((await lstat(childAbs)).isSymbolicLink()) continue
      } catch {
        continue
      }
      await collectDir(childAbs, childRel, q, state, out, stop)
      continue
    }
    if (!e.isFile()) continue
    if (q.include.length > 0 && !q.include.some((r) => r.test(e.name))) continue
    if (q.exclude.some((r) => r.test(e.name))) continue
    out.push({ abs: childAbs, rel: childRel })
  }
}

function applyOutcome(state: GrepState, outcome: FileOutcome): void {
  if (outcome.skipped) state.skippedUnreadable += 1
  if (outcome.matched) state.matchedAny = true
  if (outcome.listed) state.listedAny = true
  for (const line of outcome.lines) {
    pushGrepLine(state, line)
    if (state.stop) break
  }
  if (state.q.quiet && outcome.matched) state.stop = true
}

/** 单个并发 promise 的结果快照：创建时即挂 handler，未轮到 await 时拒绝也不会成为 unhandledRejection。 */
type Settled<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: unknown }

function settle<T>(promise: Promise<T>): Promise<Settled<T>> {
  return promise.then(
    (value): Settled<T> => ({ ok: true, value }),
    (error: unknown): Settled<T> => ({ ok: false, error }),
  )
}

export interface ProcessFilesOptions {
  /** 测试用：替换单文件扫描器（缺省 grepOneFileJs） */
  readonly worker?: (file: FileRef) => Promise<FileOutcome>
}

/**
 * 有序并发（4–8 并发；输出仍按文件顺序提交），到 --max / -q / -l 命中即停。
 * 🔴 每个 in-flight promise 从创建起就被 settle 包装：abort 时未轮到 await 的那条拒绝仍有人接——
 *    裸 promise 只按序 await 会让非队首拒绝成为 unhandledRejection，宿主对 unhandledRejection 是退出 1。
 */
export async function processFiles(
  files: readonly FileRef[],
  state: GrepState,
  stop?: StopCheck,
  options?: ProcessFilesOptions,
): Promise<void> {
  const concurrency = 6
  const worker = options?.worker ?? ((file: FileRef) => grepOneFileJs(file.abs, file.rel, state.q, stop))
  let next = 0
  const inflight = new Map<number, Promise<Settled<FileOutcome>>>()
  const startMore = (): void => {
    while (!state.stop && inflight.size < concurrency && next < files.length) {
      const index = next
      next += 1
      inflight.set(index, settle(worker(files[index]!)))
    }
  }
  try {
    assertNotAborted('grep', stop)
    startMore()
    while (!state.stop && inflight.size > 0) {
      const head = Math.min(...inflight.keys())
      const settled = await inflight.get(head)!
      inflight.delete(head)
      if (!settled.ok) throw settled.error
      applyOutcome(state, settled.value)
      if (state.stop) break
      assertNotAborted('grep', stop)
      startMore()
    }
  } finally {
    // 提前抛错时仍有在途文件：等它们落地（它们已被 settle 接收，不会再产生拒绝）
    if (inflight.size > 0) await Promise.allSettled([...inflight.values()])
  }
}

export async function runGrepJs(
  state: GrepState,
  targets: readonly GrepTarget[],
  stop?: StopCheck,
): Promise<void> {
  for (const t of targets) {
    assertNotAborted('grep', stop)
    if (state.stop) break
    if (t.isDir) {
      const files: FileRef[] = []
      await collectDir(t.abs, t.rel === '.' ? '' : t.rel, state.q, state, files, stop)
      // 输出顺序对齐 ripgrep --sort path（逐码元比较；不用 localeCompare）。
      files.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
      await processFiles(files, state, stop)
    } else {
      const base = basename(t.abs)
      if (state.q.include.length > 0 && !state.q.include.some((r) => r.test(base))) continue
      if (state.q.exclude.some((r) => r.test(base))) continue
      await processFiles([{ abs: t.abs, rel: t.rel }], state, stop)
    }
  }
}
