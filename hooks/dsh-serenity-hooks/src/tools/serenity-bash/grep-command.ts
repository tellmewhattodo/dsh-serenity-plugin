/** grep 原生命令：系统有 ripgrep 时走异步子进程，否则回退到 JS 扫描器；两者共用同一输出契约。 */
import { stat } from 'node:fs/promises'
import { basename, relative } from 'node:path'
import { resolveInside } from '../../kernel/ccc.js'
import type { SerenityCapability, SerenityCapabilityEnv } from './capability.js'
import { runGrepJs } from './grep-js.js'
import { resolveRipgrepPath, runRipgrep } from './grep-rg.js'
import { withGrepSlot } from './grep-slot.js'
import {
  GREP_SCOPE_EXIT_CODE,
  GREP_SCOPE_MAX_BYTES,
  GREP_SCOPE_MAX_FILES,
  checkGrepScope,
  formatBytes,
  formatGrepScopeReport,
  type GrepScopeLimits,
} from './grep-scope.js'
import { withSearchBudget } from './search-timeout.js'
import {
  GREP_DEFAULT_MAX,
  GREP_MAX_LIMIT,
  type GrepQuery,
  type GrepState,
  type GrepTarget,
} from './grep-types.js'

function relPath(root: string, abs: string): string {
  return relative(root, abs).split('\\').join('/') || '.'
}

function intArg(args: Record<string, unknown>, key: string, fallback: number): number {
  const v = args[key]
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

function globListArg(value: unknown): string[] {
  if (typeof value === 'string' && value !== '') return [value]
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string' && v !== '')
  return []
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 极简 glob → RegExp（只支持 * 与 ?；其余字符按字面量） */
function globToRegExp(pattern: string): RegExp {
  let out = ''
  for (const ch of pattern) {
    if (ch === '*') out += '.*'
    else if (ch === '?') out += '.'
    else out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${out}$`)
}

function makeState(q: GrepQuery): GrepState {
  return {
    q,
    lines: [],
    matchedAny: false,
    listedAny: false,
    truncated: false,
    stop: false,
    skippedUnreadable: 0,
  }
}

function finalize(state: GrepState): { __exit: number; text: string } {
  const q = state.q
  const lines = [...state.lines]
  if (!q.quiet && lines.length === 0) lines.push('(no matches)')
  if (state.truncated) lines.push(`... (stopped at --max ${q.max}; narrow the pattern or path)`)
  if (state.skippedUnreadable > 0 && !q.noMessages) {
    lines.push(`(grep: skipped ${state.skippedUnreadable} unreadable paths)`)
  }
  const exitCode = q.filesWithoutMatch
    ? (state.listedAny ? 0 : 1)
    : (state.matchedAny ? 0 : 1)
  return { __exit: exitCode, text: lines.join('\n') }
}

/** ripgrep 引擎能逐字复现当前契约的前提；不满足就回退 JS 扫描器。 */
function ripgrepEligible(q: GrepQuery): boolean {
  if (q.maxCount === 0) return false
  // rg 在 -m 到数后仍把后续命中行按 context 处理，与“到数即停选行”的写法不一致 ⇒ 该组合走 JS。
  if (q.maxCount !== undefined && (q.before > 0 || q.after > 0)) return false
  if (q.quiet && q.filesWithoutMatch) return false
  if (!q.text && q.binaryFiles !== 'without-match') return false
  // 空匹配正则在行尾/空行上的语义与 rg 有细差，直接走 JS。
  if (q.testRegex.test('')) return false
  const globs = [...q.includeRaw, ...q.excludeRaw, ...q.excludeDirRaw]
  if (globs.some((g) => /[/\\[\]{}!]/.test(g))) return false
  return true
}

export interface GrepRunOptions {
  /** null = 强制 JS 扫描器；string = 指定 rg 可执行文件；缺省 = 按 PATH 查找。 */
  readonly rgPath?: string | null
  /** 超时毫秒覆盖（测试用）；缺省 SEARCH_TIMEOUT_MS */
  readonly timeoutMs?: number
  /** 范围闸上限覆盖（测试用）；缺省 GREP_SCOPE_DEFAULT_LIMITS */
  readonly scopeLimits?: Partial<GrepScopeLimits>
}

export async function runGrep(
  args: Record<string, unknown>,
  env: SerenityCapabilityEnv,
  options?: GrepRunOptions,
): Promise<{ __exit: number; text: string }> {
  const rawPatterns = Array.isArray(args.patterns)
    ? args.patterns.filter((p): p is string => typeof p === 'string' && p !== '')
    : typeof args.pattern === 'string' && args.pattern !== '' ? [args.pattern] : []
  if (rawPatterns.length === 0) throw new Error('grep: <pattern> is required')
  const ignoreCase = args.ignoreCase === true
  const fixed = args.fixed === true
  const word = args.word === true
  const lineRegexp = args.lineRegexp === true
  // GNU grep 习惯写 `a\|b` 表示或；JS 正则语义会把 `\|` 当字面竖线导致恒不命中。
  // 非 -F 时把 `\|` 归一成 `|`，两条引擎一致。
  const normalizedPatterns = rawPatterns.map((raw) => (fixed ? raw : raw.replace(/\\\|/g, '|')))
  const sourceParts = normalizedPatterns.map((raw) => {
    let src = fixed ? escapeRegExp(raw) : raw
    if (word) src = `(?<![A-Za-z0-9_])(?:${src})(?![A-Za-z0-9_])`
    if (lineRegexp) src = `^(?:${src})$`
    return src
  })
  const source = sourceParts.length === 1 ? sourceParts[0]! : sourceParts.map((p) => `(?:${p})`).join('|')
  const flags = ignoreCase ? 'i' : ''
  let testRegex: RegExp
  let matchRegex: RegExp
  try {
    testRegex = new RegExp(source, flags)
    matchRegex = new RegExp(source, `${flags}g`)
  } catch (err) {
    throw new Error(`grep: invalid regex: ${err instanceof Error ? err.message : String(err)}`)
  }
  const max = intArg(args, 'max', GREP_DEFAULT_MAX)
  if (!Number.isInteger(max) || max < 1 || max > GREP_MAX_LIMIT) {
    throw new Error(`grep: max must be an integer between 1 and ${GREP_MAX_LIMIT}`)
  }
  const maxCountRaw = args.maxCount
  if (maxCountRaw !== undefined && (typeof maxCountRaw !== 'number' || !Number.isInteger(maxCountRaw) || maxCountRaw < 0)) {
    throw new Error('grep: maxCount must be a non-negative integer')
  }
  const before = intArg(args, 'beforeContext', 0)
  const after = intArg(args, 'afterContext', 0)
  if (!Number.isInteger(before) || before < 0 || !Number.isInteger(after) || after < 0) {
    throw new Error('grep: context counts must be non-negative integers')
  }
  const rawPaths = Array.isArray(args.paths)
    ? args.paths.filter((p): p is string => typeof p === 'string' && p !== '')
    : typeof args.path === 'string' && args.path !== '' ? [args.path] : []
  const paths = rawPaths.length > 0 ? rawPaths : ['.']
  const targets: GrepTarget[] = []
  for (const p of paths) {
    const abs = resolveInside(env.root, p)
    let st
    try {
      st = await stat(abs)
    } catch {
      throw new Error(`grep: path not found: ${p}`)
    }
    targets.push({ abs, rel: relPath(env.root, abs), isDir: st.isDirectory() })
  }
  const includeRaw = globListArg(args.include)
  const excludeRaw = globListArg(args.exclude)
  const excludeDirRaw = globListArg(args.excludeDir)
  const q: GrepQuery = {
    patterns: normalizedPatterns,
    ignoreCase,
    fixed,
    word,
    lineRegexp,
    invert: args.invertMatch === true,
    count: args.count === true,
    filesWithMatches: args.filesWithMatches === true,
    filesWithoutMatch: args.filesWithoutMatch === true,
    onlyMatching: args.onlyMatching === true,
    quiet: args.quiet === true,
    noFilename: args.noFilename === true,
    maxCount: typeof maxCountRaw === 'number' ? maxCountRaw : undefined,
    before,
    after,
    max,
    text: args.text === true,
    binaryFiles: args.binaryFiles === 'binary' ? 'binary' : 'without-match',
    all: args.all === true,
    noMessages: args.noMessages === true,
    includeRaw,
    excludeRaw,
    excludeDirRaw,
    include: includeRaw.map(globToRegExp),
    exclude: excludeRaw.map(globToRegExp),
    excludeDir: excludeDirRaw.map(globToRegExp),
    testRegex,
    matchRegex,
  }
  const state = makeState(q)
  // ripgrep 的 --glob 不作用于显式文件名参数；显式文件目标在这边按同一套 include/exclude 预筛。
  const effectiveTargets = targets.filter(
    (t) => t.isDir || (
      (q.include.length === 0 || q.include.some((r) => r.test(basename(t.abs))))
      && !q.exclude.some((r) => r.test(basename(t.abs)))
    ),
  )
  // 跨调用 1 槽 FIFO：CPU 并发预算 4 = 同时只跑 1 个 grep（其 rg 固定 --threads 4）。
  return await withGrepSlot(
    () => withSearchBudget(
      'grep',
      { caller: env.exec?.signal, timeoutMs: options?.timeoutMs },
      async (signal) => {
        const scope = await checkGrepScope({
          root: env.root,
          targets: effectiveTargets,
          q,
          stop: signal,
          ...(options?.scopeLimits === undefined ? {} : { limits: options.scopeLimits }),
        })
        if (scope !== null) {
          return { __exit: GREP_SCOPE_EXIT_CODE, text: formatGrepScopeReport(scope) }
        }
        const rgPath = options?.rgPath === null
          ? null
          : options?.rgPath ?? await resolveRipgrepPath()
        if (rgPath !== null && ripgrepEligible(q)) {
          const handled = await runRipgrep(rgPath, state, effectiveTargets, { root: env.root, signal })
          if (handled) return finalize(state)
        }
        const jsState = makeState(q)
        await runGrepJs(jsState, effectiveTargets, signal)
        return finalize(jsState)
      },
    ),
    env.exec?.signal,
  )
}

export const GREP_CAPABILITY: SerenityCapability = {
  doc: {
    details:
      'Search file contents (GNU grep-like usage). Recurses into directories by default and prints `path:line: text`. '
      + 'Options: -i/--ignore-case, -v/--invert-match, -c/--count, -l/--files-with-matches, -L/--files-without-match, '
      + '-o/--only-matching, -w/--word-regexp, -x/--line-regexp, -F/--fixed-strings, -E/-G (accepted; JS regex), '
      + '-e/--regexp (repeatable; then all positionals are paths), -m/--max-count N (per file), '
      + '-A/-B/-C N (context), -h/--no-filename, -H/--with-filename, -q/--quiet, -n/-r/-R/-I/-a/-s/-y accepted, '
      + '--include G, --exclude G, --exclude-dir D (repeatable), --binary-files=binary|text|without-match, '
      + '--max N (output cap, default 200), --all (also search .git/node_modules/coverage/dist). '
      + 'A GNU-grep-style `\\|` in a non-fixed pattern means alternation (same as `|`). '
      + 'Exit code: 0 when matched, 1 when no match. Skips .git/node_modules/coverage/dist and binary files by default. '
      + `Directory targets are counted before searching: if candidates exceed ${GREP_SCOPE_MAX_FILES} files or ${formatBytes(GREP_SCOPE_MAX_BYTES)}, `
      + 'grep refuses without scanning — exit code 2 plus the candidate file distribution under the target, so you narrow the path '
      + '(--include / --exclude also cut the candidate set). '
      + 'Quote patterns/globs that contain shell glob characters.',
    parameters: {
      pattern: { type: 'string', description: 'Regular expression (or list via -e)' },
      path: { type: 'string', description: 'File or directory to search (default: .)' },
      include: { type: 'string', description: '--include: only search files whose basename matches this glob' },
      max: { type: 'number', description: `--max: max output lines (default ${GREP_DEFAULT_MAX}, max ${GREP_MAX_LIMIT})` },
    },
  },
  run(args, env) {
    return runGrep(args, env)
  },
}
