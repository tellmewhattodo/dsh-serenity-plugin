/** grep 命令的共享状态与输出契约（JS 扫描器与可选的 ripgrep 引擎共用，输出必须逐字一致）。 */

export const GREP_DEFAULT_MAX = 200
export const GREP_MAX_LIMIT = 1000
export const GREP_MAX_FILE_BYTES = 2 * 1024 * 1024
export const GREP_LINE_MAX = 500
export const GREP_SKIP_DIRS = ['.git', 'node_modules', 'coverage', 'dist'] as const

/**
 * rg 线程数：CPU 并发预算 4（owner 2026-12-31 令）——每槽一个 grep 用 4 线程，
 * 跨调用并发由 grep-slot.ts 的 1 槽 FIFO 收紧到 4 线程/总。
 */
export const GREP_RG_THREADS = 4

export interface GrepQuery {
  readonly patterns: readonly string[]
  readonly ignoreCase: boolean
  readonly fixed: boolean
  readonly word: boolean
  readonly lineRegexp: boolean
  readonly invert: boolean
  readonly count: boolean
  readonly filesWithMatches: boolean
  readonly filesWithoutMatch: boolean
  readonly onlyMatching: boolean
  readonly quiet: boolean
  readonly noFilename: boolean
  readonly maxCount: number | undefined
  readonly before: number
  readonly after: number
  readonly max: number
  readonly text: boolean
  readonly binaryFiles: 'binary' | 'without-match'
  readonly all: boolean
  readonly noMessages: boolean
  readonly includeRaw: readonly string[]
  readonly excludeRaw: readonly string[]
  readonly excludeDirRaw: readonly string[]
  readonly include: readonly RegExp[]
  readonly exclude: readonly RegExp[]
  readonly excludeDir: readonly RegExp[]
  readonly testRegex: RegExp
  readonly matchRegex: RegExp
}

export interface GrepTarget {
  readonly abs: string
  readonly rel: string
  readonly isDir: boolean
}

export interface GrepState {
  readonly q: GrepQuery
  readonly lines: string[]
  matchedAny: boolean
  listedAny: boolean
  truncated: boolean
  stop: boolean
  skippedUnreadable: number
}

export function clipGrepLine(line: string): string {
  return line.length > GREP_LINE_MAX ? `${line.slice(0, GREP_LINE_MAX)}…` : line
}

/** 与原先实现一致：达到 max 后，下一条输出触发截断标志并停止，不再追加。 */
export function pushGrepLine(state: GrepState, line: string): void {
  if (state.lines.length >= state.q.max) {
    state.truncated = true
    state.stop = true
    return
  }
  state.lines.push(line)
}

export function grepMatchPrefix(q: GrepQuery, rel: string, lineNo: number): string {
  return q.noFilename ? `${lineNo}: ` : `${rel}:${lineNo}: `
}

export function grepContextPrefix(q: GrepQuery, rel: string, lineNo: number): string {
  return q.noFilename ? `${lineNo}- ` : `${rel}-${lineNo}- `
}
