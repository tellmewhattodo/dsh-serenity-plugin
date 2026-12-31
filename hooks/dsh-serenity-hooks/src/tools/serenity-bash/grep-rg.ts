/** grep 的 ripgrep 引擎：把选项映射成 rg 参数，流式解析 JSON/纯文本输出，保持输出契约不变。 */
import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { delimiter, relative, resolve } from 'node:path'
import { grepOneFileJs } from './grep-js.js'
import { assertNotAborted } from './search-timeout.js'
import {
  GREP_MAX_FILE_BYTES,
  GREP_RG_THREADS,
  GREP_SKIP_DIRS,
  clipGrepLine,
  grepContextPrefix,
  grepMatchPrefix,
  pushGrepLine,
  type GrepQuery,
  type GrepState,
  type GrepTarget,
} from './grep-types.js'

interface GrepEnv {
  readonly root: string
  readonly signal?: AbortSignal
}

function relOf(root: string, abs: string): string {
  const rel = relative(root, abs).split('\\').join('/')
  return rel === '' ? '.' : rel
}

/** 按 PATH 找可执行的 rg；找不到（或不是普通文件）返回 null。 */
export async function resolveRipgrepPath(): Promise<string | null> {
  const dirs = (process.env.PATH ?? '/usr/bin:/bin').split(delimiter).filter((d) => d !== '')
  for (const dir of dirs) {
    const candidate = resolve(dir, 'rg')
    try {
      const info = await stat(candidate)
      if (!info.isFile()) continue
      await access(candidate, constants.X_OK)
      return candidate
    } catch {
      /* 试下一个目录 */
    }
  }
  return null
}

function baseArgs(q: GrepQuery): string[] {
  // 不给 `--sort path`：它会让 rg 退化成单线程，冷盘遍历 1 万+ 文件时慢一个量级。
  // 并行产出后，由本文件按 rel 码元序排序再提交（输出契约仍与 JS 引擎逐字一致）。
  const args = ['--no-config', '--no-ignore', '--hidden', '--color', 'never', '--no-unicode', '--crlf',
    '--threads', String(GREP_RG_THREADS)]
  if (!q.all) {
    for (const dir of GREP_SKIP_DIRS) args.push('--glob', `!${dir}/`)
  }
  for (const g of q.includeRaw) args.push('--glob', g)
  for (const g of q.excludeRaw) args.push('--glob', `!${g}`)
  for (const g of q.excludeDirRaw) args.push('--glob', `!${g}/`)
  args.push('--max-filesize', `${GREP_MAX_FILE_BYTES / (1024 * 1024)}M`)
  if (q.text) args.push('-a')
  return args
}

function patternArgs(q: GrepQuery, matchMode = false): string[] {
  const args: string[] = []
  if (q.ignoreCase) args.push('-i')
  if (q.fixed) args.push('-F')
  if (q.word) args.push('-w')
  if (q.lineRegexp) args.push('-x')
  if (q.invert) args.push('-v')
  if (matchMode) {
    // 输出上限是全局的，单文件最多只可能进入前 max+1 行；提前停能少收事件并跳过该文件剩余内容。
    const limit = q.maxCount !== undefined ? Math.min(q.maxCount, q.max + 1) : q.max + 1
    args.push('-m', String(limit))
  } else if (q.maxCount !== undefined) {
    args.push('-m', String(q.maxCount))
  }
  const useContext = !q.quiet && !q.onlyMatching && !q.count && !q.filesWithMatches && !q.filesWithoutMatch
  if (useContext && q.after > 0) args.push('-A', String(q.after))
  if (useContext && q.before > 0) args.push('-B', String(q.before))
  for (const p of q.patterns) args.push('-e', p)
  return args
}

interface ChildOutcome {
  readonly code: number | null
  readonly error?: unknown
  readonly stoppedByUs: boolean
  readonly aborted: boolean
}

/** 跑一个 rg 子进程，逐行把 stdout 交给 onLine；onLine 返回 false 即 SIGKILL 子进程。 */
function runChild(
  rgPath: string,
  args: string[],
  cwd: string,
  signal: AbortSignal | undefined,
  onLine: (line: string) => boolean,
): Promise<ChildOutcome> {
  return new Promise<ChildOutcome>((resolvePromise) => {
    let child
    try {
      child = spawn(rgPath, args, {
        cwd,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, LC_ALL: 'C' },
      })
    } catch (error) {
      resolvePromise({ code: null, error, stoppedByUs: false, aborted: false })
      return
    }
    let settled = false
    let stoppedByUs = false
    let aborted = false
    let pending = ''
    let failure: unknown
    const settle = (outcome: ChildOutcome): void => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', abortChild)
      resolvePromise(outcome)
    }
    const killChild = (): void => {
      stoppedByUs = true
      try {
        child.kill('SIGKILL')
      } catch {
        /* 已退出 */
      }
    }
    const abortChild = (): void => {
      aborted = true
      try {
        child.kill('SIGKILL')
      } catch {
        /* 已退出 */
      }
    }
    const feed = (lines: readonly string[]): void => {
      for (const raw of lines) {
        if (stoppedByUs || aborted || failure !== undefined) return
        const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
        try {
          if (onLine(line) === false) {
            killChild()
            return
          }
        } catch (error) {
          if (failure === undefined) failure = error
          killChild()
          return
        }
      }
    }
    const stdout = child.stdout
    const stderr = child.stderr
    stdout.setEncoding('utf8')
    stdout.on('data', (chunk: string) => {
      pending += chunk
      const parts = pending.split('\n')
      pending = parts.pop() ?? ''
      feed(parts)
    })
    stderr.setEncoding('utf8')
    stderr.on('data', () => {
      /* 错误只体现在退出码上；stderr 的内容不进入输出 */
    })
    child.on('error', (error) => {
      settle({ code: null, error, stoppedByUs, aborted })
    })
    child.on('close', (code) => {
      if (pending !== '') {
        const rest = pending
        pending = ''
        feed([rest])
      }
      settle({ code, error: failure, stoppedByUs, aborted })
    })
    if (signal !== undefined) {
      if (signal.aborted) abortChild()
      else signal.addEventListener('abort', abortChild, { once: true })
    }
  })
}

/** 子进程结论 → 是否算作成功（true 继续 / false 表示需要回退 JS）；被调用方取消时抛错。 */
function acceptOutcome(outcome: ChildOutcome, signal: AbortSignal | undefined): boolean {
  if (outcome.aborted || signal?.aborted === true) throw new Error('grep: aborted')
  if (outcome.error !== undefined) return false
  if (outcome.stoppedByUs) return true
  return outcome.code === 0 || outcome.code === 1
}

function stripEol(text: string): string {
  let out = text
  if (out.endsWith('\n')) out = out.slice(0, -1)
  if (out.endsWith('\r')) out = out.slice(0, -1)
  return out
}

interface FileBuf {
  readonly abs: string
  readonly rel: string
  readonly buf: string[]
  hadMatch: boolean
  /** true = 提交时改用 JS 单文件实现（仅二进制探测需要） */
  recompute: boolean
  /** true = 已保留前 max+1 行；后续行不可能再进入全局截断后的输出 */
  capped: boolean
  lastLine: number | undefined
}

function hasContext(q: GrepQuery): boolean {
  return !q.quiet && !q.onlyMatching && !q.count && !q.filesWithMatches && !q.filesWithoutMatch
    && (q.before > 0 || q.after > 0)
}

function createMatchCollector(state: GrepState, env: GrepEnv, useContext: boolean) {
  const q = state.q
  const files = new Map<string, FileBuf>()
  const ensure = (raw: string): FileBuf => {
    let entry = files.get(raw)
    if (entry === undefined) {
      const abs = resolve(env.root, raw)
      entry = {
        abs,
        rel: relOf(env.root, abs),
        buf: [],
        hadMatch: false,
        recompute: false,
        capped: false,
        lastLine: undefined,
      }
      files.set(raw, entry)
    }
    return entry
  }

  const append = (file: FileBuf, lineNo: number, text: string): void => {
    if (file.capped) return
    if (useContext && file.lastLine !== undefined && lineNo > file.lastLine + 1) file.buf.push('--')
    file.buf.push(text)
    file.lastLine = lineNo
    if (file.buf.length > q.max) {
      file.buf.length = q.max + 1
      file.capped = true
    }
  }

  const commit = async (file: FileBuf): Promise<void> => {
    if (file.recompute) {
      const outcome = await grepOneFileJs(file.abs, file.rel, q, env.signal)
      if (outcome.skipped) state.skippedUnreadable += 1
      if (outcome.matched) state.matchedAny = true
      if (outcome.listed) state.listedAny = true
      if (!q.quiet) {
        for (const line of outcome.lines) {
          pushGrepLine(state, line)
          if (state.stop) break
        }
      }
      if (q.quiet && outcome.matched) state.stop = true
      return
    }
    if (q.quiet) {
      if (file.hadMatch) {
        state.matchedAny = true
        state.stop = true
      }
      return
    }
    if (file.hadMatch) state.matchedAny = true
    for (const line of file.buf) {
      pushGrepLine(state, line)
      if (state.stop) break
    }
  }

  const commitAll = async (): Promise<void> => {
    const sorted = [...files.values()].sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
    for (const file of sorted) {
      if (state.stop) break
      assertNotAborted('grep', env.signal)
      await commit(file)
    }
  }
  return { files, ensure, append, commitAll }
}

async function runJsonTarget(rgPath: string, state: GrepState, target: GrepTarget, env: GrepEnv): Promise<boolean> {
  const q = state.q
  const args = [...baseArgs(q), ...patternArgs(q), '--json', '--', target.rel === '.' ? '.' : target.rel]
  const collector = createMatchCollector(state, env, hasContext(q))

  const onLine = (line: string): boolean => {
    if (line === '') return true
    let event: { type?: unknown; data?: Record<string, unknown> }
    try {
      event = JSON.parse(line) as { type?: unknown; data?: Record<string, unknown> }
    } catch {
      throw new Error('grep: unreadable ripgrep json output')
    }
    const type = event.type
    const data = event.data ?? {}
    const pathText = typeof (data.path as { text?: unknown } | undefined)?.text === 'string'
      ? (data.path as { text: string }).text
      : ''
    if (type === 'begin') return true
    if (type === 'match' || type === 'context') {
      if (pathText === '') return true
      const file = collector.ensure(pathText)
      if (type === 'match' && q.quiet) {
        state.matchedAny = true
        state.stop = true
        return false
      }
      if (file.recompute || file.capped) return true
      const lineNo = Number(data.line_number)
      const rawText = typeof (data.lines as { text?: unknown } | undefined)?.text === 'string'
        ? (data.lines as { text: string }).text
        : ''
      const text = stripEol(rawText)
      if (type === 'match') {
        file.hadMatch = true
        if (q.onlyMatching) {
          if (!q.invert) {
            const submatches = Array.isArray(data.submatches) ? data.submatches : []
            for (const sm of submatches) {
              const matched = typeof (sm as { match?: { text?: unknown } })?.match?.text === 'string'
                ? (sm as { match: { text: string } }).match.text
                : ''
              if (matched === '') continue
              collector.append(file, lineNo, `${grepMatchPrefix(q, file.rel, lineNo)}${clipGrepLine(matched)}`)
            }
          }
        } else {
          collector.append(file, lineNo, `${grepMatchPrefix(q, file.rel, lineNo)}${clipGrepLine(text)}`)
        }
      } else if (!q.onlyMatching) {
        collector.append(file, lineNo, `${grepContextPrefix(q, file.rel, lineNo)}${clipGrepLine(text)}`)
      }
      return !state.stop
    }
    if (type === 'end') {
      if (pathText === '') return !state.stop
      const file = collector.files.get(pathText)
      if (file !== undefined) {
        const binaryOffset = data.binary_offset
        if (binaryOffset !== null && binaryOffset !== undefined && !q.text) {
          file.recompute = true
          file.buf.length = 0
        }
      }
      return !state.stop
    }
    return true
  }

  const outcome = await runChild(rgPath, args, env.root, env.signal, onLine)
  if (!acceptOutcome(outcome, env.signal)) return false
  await collector.commitAll()
  return true
}

const BINARY_NOTICE = /^(.*): binary file matches \(found "\\0" byte around offset \d+\)$/

/**
 * 纯文本输出模式（非 quiet 的匹配查询）：路径以 NUL 分隔，省掉每条事件的 JSON 编解码。
 * 解析不了的行（例如路径含换行）直接抛错，由调用方回退 JS 扫描器。
 */
async function runTextTarget(rgPath: string, state: GrepState, target: GrepTarget, env: GrepEnv): Promise<boolean> {
  const q = state.q
  const args = [
    ...baseArgs(q),
    ...patternArgs(q, true),
    ...(q.onlyMatching ? ['--only-matching'] : []),
    '--null',
    '--with-filename',
    '--line-number',
    '--no-heading',
    '--',
    target.rel === '.' ? '.' : target.rel,
  ]
  const collector = createMatchCollector(state, env, hasContext(q))
  const onLine = (line: string): boolean => {
    if (line === '') return true
    if (line === '--') return true
    const nul = line.indexOf('\u0000')
    if (nul < 0) {
      const notice = BINARY_NOTICE.exec(line)
      if (notice === null) throw new Error('grep: unreadable ripgrep text output')
      const file = collector.ensure(notice[1]!)
      file.recompute = true
      file.buf.length = 0
      return true
    }
    const file = collector.ensure(line.slice(0, nul))
    if (file.recompute || file.capped) return true
    const match = /^(\d+)([:-])([\s\S]*)$/.exec(line.slice(nul + 1))
    if (match === null) throw new Error('grep: unreadable ripgrep text output')
    const lineNo = Number(match[1])
    const marker = match[2]
    const text = match[3]!
    if (marker === ':') {
      file.hadMatch = true
      if (!(q.onlyMatching && q.invert)) {
        collector.append(file, lineNo, `${grepMatchPrefix(q, file.rel, lineNo)}${clipGrepLine(text)}`)
      }
    } else if (!q.onlyMatching) {
      collector.append(file, lineNo, `${grepContextPrefix(q, file.rel, lineNo)}${clipGrepLine(text)}`)
    }
    return true
  }
  const outcome = await runChild(rgPath, args, env.root, env.signal, onLine)
  if (!acceptOutcome(outcome, env.signal)) return false
  await collector.commitAll()
  return true
}

type PlainMode = 'count' | 'list' | 'listWithout'

async function runPlainTarget(
  rgPath: string,
  state: GrepState,
  target: GrepTarget,
  env: GrepEnv,
  mode: PlainMode,
): Promise<boolean> {
  const q = state.q
  const modeArgs = mode === 'count'
    ? ['-c', '-H', '--include-zero']
    : mode === 'list' ? ['-l'] : ['--files-without-match']
  const args = [...baseArgs(q), ...patternArgs(q), ...modeArgs, '--', target.rel === '.' ? '.' : target.rel]
  interface Row { rel: string; line: string; count: number; matched: boolean; listed: boolean }
  const rows: Row[] = []
  const onLine = (line: string): boolean => {
    if (line === '') return true
    if (mode === 'count') {
      const colon = line.lastIndexOf(':')
      if (colon < 0) throw new Error('grep: unreadable ripgrep count output')
      const count = Number(line.slice(colon + 1))
      if (!Number.isInteger(count) || count < 0) throw new Error('grep: unreadable ripgrep count output')
      const rel = relOf(env.root, resolve(env.root, line.slice(0, colon)))
      rows.push({ rel, line: q.noFilename ? String(count) : `${rel}:${count}`, count, matched: count > 0, listed: false })
      return true
    }
    const rel = relOf(env.root, resolve(env.root, line))
    rows.push({ rel, line: rel, count: 0, matched: mode === 'list', listed: mode !== 'list' })
    return true
  }
  const outcome = await runChild(rgPath, args, env.root, env.signal, onLine)
  if (!acceptOutcome(outcome, env.signal)) return false
  rows.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))
  for (const row of rows) {
    if (row.matched) state.matchedAny = true
    if (row.listed) state.listedAny = true
    pushGrepLine(state, row.line)
    if (state.stop) break
  }
  return true
}

/** 返回 true 表示已用 ripgrep 完成；返回 false 表示需要回退 JS 扫描器（state 里已有半成品则丢弃）。 */
export async function runRipgrep(
  rgPath: string,
  state: GrepState,
  targets: readonly GrepTarget[],
  env: GrepEnv,
): Promise<boolean> {
  const q = state.q
  const mode: 'json' | 'text' | PlainMode = q.quiet
    ? 'json'
    : q.filesWithMatches
      ? 'list'
      : q.filesWithoutMatch
        ? 'listWithout'
        : q.count ? 'count' : 'text'
  for (const target of targets) {
    if (state.stop) break
    assertNotAborted('grep', env.signal)
    const ok = mode === 'json'
      ? await runJsonTarget(rgPath, state, target, env)
      : mode === 'text'
        ? await runTextTarget(rgPath, state, target, env)
        : await runPlainTarget(rgPath, state, target, env, mode)
    if (!ok) return false
  }
  return true
}
