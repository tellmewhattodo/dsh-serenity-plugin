/**
 * host-commands.ts — 吸收进 serenity_bash 的宿主工具命令：
 * read / grep / read_image / web_fetch / glob / web_search。
 *
 * owner 2026-12-21 令：把这些宿主工具收进 serenity_bash，缩短工具面；对应宿主工具在 CCC 内
 * 由 `seams/guards.ts` 的 `absorbedHostTools` 源隐藏（不是禁用）。
 * 各条命令都走 `SerenityCapability`（`plan.ts` 标准化参数 → `native.ts` 直调 `run`）。
 */
import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, extname, relative } from 'node:path'
import { resolveInside } from '../../kernel/ccc.js'
import { hostWeb, type HostWebSearchResult } from '../../host/access.js'
import { resolveAttachmentImage } from '../attachment-image.js'
import type { CapabilityMedia, SerenityCapability } from './capability.js'

const READ_DEFAULT_LIMIT = 2000
const READ_MAX_LIMIT = 5000

const GREP_DEFAULT_MAX = 200
const GREP_MAX_LIMIT = 1000
const GREP_MAX_FILE_BYTES = 2 * 1024 * 1024
const GREP_LINE_MAX = 500
const GREP_SKIP_DIRS = new Set(['.git', 'node_modules', 'coverage', 'dist'])

const READ_IMAGE_MAX_BYTES = 20 * 1024 * 1024
const IMAGE_MEDIA_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

const WEB_FETCH_DEFAULT_TIMEOUT_S = 15
const WEB_FETCH_MAX_CHARS = 100_000

const GLOB_MAX_RESULTS = 100
const GLOB_VCS_DIRS = new Set(['.git', '.svn', '.hg', '.bzr', '.jj', '.sl'])

const WEB_SEARCH_MAX_RESULTS = 8

function relPath(root: string, abs: string): string {
  return relative(root, abs).split('\\').join('/') || '.'
}

function requirePathArg(args: Record<string, unknown>, command: string): string {
  const p = typeof args.path === 'string' ? args.path : ''
  if (p.trim() === '') throw new Error(`${command}: <path> is required`)
  return p
}

function intArg(args: Record<string, unknown>, key: string, fallback: number): number {
  const v = args[key]
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback
}

function lineNumberWidth(n: number): number {
  return String(n).length
}

/** read：读文本文件（带行号）；二进制拒绝；offset 1-based / limit 有界 */
export const READ_CAPABILITY: SerenityCapability = {
  doc: {
    details:
      'Read a text file inside this container and print it with line numbers. '
      + 'Use --offset (1-based) and --limit for large files. Binary files are refused. '
      + 'This replaces the host read tool inside CCC sessions.',
    parameters: {
      path: { type: 'string', required: true, description: 'File path (relative to the CCC root)' },
      offset: { type: 'number', description: 'First line to read (1-based; default 1)' },
      limit: { type: 'number', description: `Max lines to read (default ${READ_DEFAULT_LIMIT}, max ${READ_MAX_LIMIT})` },
    },
  },
  async run(args, env) {
    const raw = requirePathArg(args, 'read')
    const abs = resolveInside(env.root, raw)
    let st
    try {
      st = await stat(abs)
    } catch {
      throw new Error(`read: file not found: ${raw}`)
    }
    if (st.isDirectory()) throw new Error(`read: ${raw} is a directory (use ls or tree)`)
    const buf = await readFile(abs)
    if (buf.subarray(0, 8192).includes(0)) throw new Error(`read: ${raw} appears to be binary`)
    const text = buf.toString('utf8').replace(/\r\n/g, '\n')
    const lines = text === '' ? [] : (text.endsWith('\n') ? text.slice(0, -1).split('\n') : text.split('\n'))
    const total = lines.length
    if (total === 0) return `${raw} (empty file)`
    const offset = intArg(args, 'offset', 1)
    const limit = intArg(args, 'limit', READ_DEFAULT_LIMIT)
    if (!Number.isInteger(offset) || offset < 1) throw new Error('read: offset must be an integer >= 1')
    if (!Number.isInteger(limit) || limit < 1 || limit > READ_MAX_LIMIT) {
      throw new Error(`read: limit must be an integer between 1 and ${READ_MAX_LIMIT}`)
    }
    const start = offset - 1
    if (start >= total) return `${raw} (${total} lines; offset ${offset} is past the end)`
    const end = Math.min(total, start + limit)
    const w = lineNumberWidth(end)
    const out = [`${raw} (lines ${start + 1}-${end} of ${total})`]
    for (let i = start; i < end; i += 1) out.push(`${String(i + 1).padStart(w)}\t${lines[i]}`)
    if (end < total) out.push(`... (${total - end} more lines; use --offset ${end + 1})`)
    return out.join('\n')
  },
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

function clipped(line: string): string {
  return line.length > GREP_LINE_MAX ? `${line.slice(0, GREP_LINE_MAX)}…` : line
}

function globListArg(value: unknown): string[] {
  if (typeof value === 'string' && value !== '') return [value]
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string' && v !== '')
  return []
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

interface GrepState {
  readonly testRegex: RegExp
  readonly matchRegex: RegExp
  readonly include: readonly RegExp[]
  readonly exclude: readonly RegExp[]
  readonly excludeDir: readonly RegExp[]
  readonly all: boolean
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
  readonly lines: string[]
  matchedAny: boolean
  listedAny: boolean
  truncated: boolean
  skippedUnreadable: number
  stop: boolean
}

function pushLine(state: GrepState, line: string): void {
  if (state.lines.length >= state.max) {
    state.truncated = true
    state.stop = true
    return
  }
  state.lines.push(line)
}

function matchPrefix(rel: string, lineNo: number, state: GrepState): string {
  return state.noFilename ? `${lineNo}: ` : `${rel}:${lineNo}: `
}

function contextPrefix(rel: string, lineNo: number, state: GrepState): string {
  return state.noFilename ? `${lineNo}- ` : `${rel}-${lineNo}- `
}

function emitContextGroups(rel: string, lines: readonly string[], selected: readonly number[], state: GrepState): void {
  const groups: Array<[number, number]> = []
  for (const idx of selected) {
    const start = Math.max(0, idx - state.before)
    const end = Math.min(lines.length - 1, idx + state.after)
    const last = groups[groups.length - 1]
    if (last !== undefined && start <= last[1] + 1) {
      if (end > last[1]) last[1] = end
    } else {
      groups.push([start, end])
    }
  }
  const selectedSet = new Set(selected)
  for (let g = 0; g < groups.length; g += 1) {
    if (g > 0) pushLine(state, '--')
    if (state.stop) return
    const [start, end] = groups[g]!
    for (let i = start; i <= end; i += 1) {
      const prefix = selectedSet.has(i) ? matchPrefix(rel, i + 1, state) : contextPrefix(rel, i + 1, state)
      pushLine(state, `${prefix}${clipped(lines[i]!)}`)
      if (state.stop) return
    }
  }
}

async function grepFile(abs: string, rel: string, state: GrepState): Promise<void> {
  if (state.stop) return
  let st
  try {
    st = await stat(abs)
  } catch {
    state.skippedUnreadable += 1
    return
  }
  if (!st.isFile() || st.size > GREP_MAX_FILE_BYTES) return
  let buf: Buffer
  try {
    buf = await readFile(abs)
  } catch {
    state.skippedUnreadable += 1
    return
  }
  if (!state.text && buf.subarray(0, 8192).includes(0)) {
    if (state.binaryFiles === 'binary') {
      const hit = buf.toString('utf8').split('\n').some((line) => state.testRegex.test(line))
      if (hit) {
        state.matchedAny = true
        if (!state.quiet) pushLine(state, `Binary file ${rel} matches`)
      }
    }
    return
  }
  const lines = buf.toString('utf8').replace(/\r\n/g, '\n').split('\n')
  const selected: number[] = []
  for (let i = 0; i < lines.length; i += 1) {
    const hit = state.testRegex.test(lines[i]!)
    if (hit !== state.invert) selected.push(i)
    if (state.maxCount !== undefined && selected.length >= state.maxCount) break
  }
  if (selected.length > 0) state.matchedAny = true
  if (state.quiet) {
    if (state.matchedAny) state.stop = true
    return
  }
  if (state.filesWithMatches) {
    if (selected.length > 0) pushLine(state, rel)
    return
  }
  if (state.filesWithoutMatch) {
    if (selected.length === 0) {
      state.listedAny = true
      pushLine(state, rel)
    }
    return
  }
  if (state.count) {
    pushLine(state, state.noFilename ? String(selected.length) : `${rel}:${selected.length}`)
    return
  }
  if (!state.onlyMatching && (state.before > 0 || state.after > 0)) {
    emitContextGroups(rel, lines, selected, state)
    return
  }
  for (const i of selected) {
    const line = lines[i]!
    if (state.onlyMatching) {
      if (state.invert) continue
      state.matchRegex.lastIndex = 0
      for (const m of line.matchAll(state.matchRegex)) {
        if (m[0] === '') continue
        pushLine(state, `${matchPrefix(rel, i + 1, state)}${clipped(m[0])}`)
        if (state.stop) break
      }
    } else {
      pushLine(state, `${matchPrefix(rel, i + 1, state)}${clipped(line)}`)
    }
    if (state.stop) return
  }
}

async function grepDir(dirAbs: string, dirRel: string, state: GrepState): Promise<void> {
  if (state.stop) return
  let entries
  try {
    entries = (await readdir(dirAbs, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))
  } catch {
    state.skippedUnreadable += 1
    return
  }
  for (const e of entries) {
    if (state.stop) return
    if (e.isSymbolicLink()) continue
    const childAbs = `${dirAbs}/${e.name}`
    const childRel = dirRel === '' ? e.name : `${dirRel}/${e.name}`
    if (e.isDirectory()) {
      if (state.excludeDir.some((r) => r.test(e.name))) continue
      if (!state.all && GREP_SKIP_DIRS.has(e.name)) continue
      await grepDir(childAbs, childRel, state)
      continue
    }
    if (!e.isFile()) continue
    if (state.include.length > 0 && !state.include.some((r) => r.test(e.name))) continue
    if (state.exclude.some((r) => r.test(e.name))) continue
    await grepFile(childAbs, childRel, state)
  }
}

/**
 * grep：按 GNU grep 用法搜文件内容。
 * 选项对齐原生 bash 习惯（-i/-v/-c/-l/-L/-o/-w/-x/-F/-E/-e/-m/-A/-B/-C/-h/-H/-q/-r/-n 等），
 * 默认递归目录、输出 `path:line: text`；无命中退出码 1（原生 grep 语义），命中 0。
 */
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
      + 'Exit code: 0 when matched, 1 when no match. Skips .git/node_modules/coverage/dist and binary files by default. '
      + 'Quote patterns/globs that contain shell glob characters.',
    parameters: {
      pattern: { type: 'string', description: 'Regular expression (or list via -e)' },
      path: { type: 'string', description: 'File or directory to search (default: .)' },
      include: { type: 'string', description: '--include: only search files whose basename matches this glob' },
      max: { type: 'number', description: `--max: max output lines (default ${GREP_DEFAULT_MAX}, max ${GREP_MAX_LIMIT})` },
    },
  },
  async run(args, env) {
    const rawPatterns = Array.isArray(args.patterns)
      ? args.patterns.filter((p): p is string => typeof p === 'string' && p !== '')
      : typeof args.pattern === 'string' && args.pattern !== '' ? [args.pattern] : []
    if (rawPatterns.length === 0) throw new Error('grep: <pattern> is required')
    const ignoreCase = args.ignoreCase === true
    const fixed = args.fixed === true
    const word = args.word === true
    const lineRegexp = args.lineRegexp === true
    const sourceParts = rawPatterns.map((raw) => {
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
    const absoluteTargets: Array<{ abs: string; rel: string; isDir: boolean }> = []
    for (const p of paths) {
      const abs = resolveInside(env.root, p)
      let st
      try {
        st = await stat(abs)
      } catch {
        throw new Error(`grep: path not found: ${p}`)
      }
      absoluteTargets.push({ abs, rel: relPath(env.root, abs), isDir: st.isDirectory() })
    }
    const binaryFiles = args.binaryFiles === 'binary' ? 'binary' : 'without-match'
    const state: GrepState = {
      testRegex,
      matchRegex,
      include: globListArg(args.include).map(globToRegExp),
      exclude: globListArg(args.exclude).map(globToRegExp),
      excludeDir: globListArg(args.excludeDir).map(globToRegExp),
      all: args.all === true,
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
      binaryFiles,
      lines: [],
      matchedAny: false,
      listedAny: false,
      truncated: false,
      skippedUnreadable: 0,
      stop: false,
    }
    for (const t of absoluteTargets) {
      if (state.stop) break
      if (t.isDir) {
        await grepDir(t.abs, t.rel === '.' ? '' : t.rel, state)
      } else {
        const base = basename(t.abs)
        if (state.include.length > 0 && !state.include.some((r) => r.test(base))) continue
        if (state.exclude.some((r) => r.test(base))) continue
        await grepFile(t.abs, t.rel, state)
      }
    }
    const lines = [...state.lines]
    if (!state.quiet && lines.length === 0) lines.push('(no matches)')
    if (state.truncated) lines.push(`... (stopped at --max ${max}; narrow the pattern or path)`)
    if (state.skippedUnreadable > 0 && args.noMessages !== true) {
      lines.push(`(grep: skipped ${state.skippedUnreadable} unreadable paths)`)
    }
    const exitCode = state.filesWithoutMatch
      ? (state.listedAny ? 0 : 1)
      : (state.matchedAny ? 0 : 1)
    return { __exit: exitCode, text: lines.join('\n') }
  },
}

/** read_image：读图片文件并附成对话图片块（PNG/JPEG/WebP/GIF） */
export const READ_IMAGE_CAPABILITY: SerenityCapability = {
  doc: {
    details:
      'Read an image file inside this container (PNG / JPEG / WebP / GIF) and attach it to the conversation. '
      + 'This replaces the host read_image tool inside CCC sessions. '
      + 'If the current model route does not accept image input, the image is not attached and the reason is reported.',
    parameters: {
      path: { type: 'string', required: true, description: 'Image file path (relative to the CCC root)' },
    },
  },
  async run(args, env) {
    const raw = requirePathArg(args, 'read_image')
    const abs = resolveInside(env.root, raw)
    const ext = extname(abs).toLowerCase()
    const mediaType = IMAGE_MEDIA_TYPES[ext]
    if (mediaType === undefined) {
      throw new Error(`read_image: unsupported image type "${ext || '(none)'}" (supports .png .jpg .jpeg .webp .gif)`)
    }
    let st
    try {
      st = await stat(abs)
    } catch {
      throw new Error(`read_image: file not found: ${raw}`)
    }
    if (!st.isFile()) throw new Error(`read_image: ${raw} is not a file`)
    if (st.size > READ_IMAGE_MAX_BYTES) {
      throw new Error(`read_image: file too large (${st.size} bytes > ${READ_IMAGE_MAX_BYTES})`)
    }
    const bytes = await readFile(abs)
    const rel = relPath(env.root, abs)
    const res = await resolveAttachmentImage(env.ctx, env.exec, bytes, basename(abs), {
      fallbackDir: null,
      resolveRoot: () => env.root,
      mediaType,
    })
    const text = res.image === null
      ? `read_image ${rel}: image not attached (${res.imageSkip ?? 'unknown reason'})`
      : `read_image ${rel} (${mediaType}, ${bytes.length} bytes)`
    const media: CapabilityMedia = { __media: 'image', text, image: res.image }
    return media
  },
}

/** web_fetch：抓取 http(s) URL 的文本（上限 100k 字符；可设超时） */
export const WEB_FETCH_CAPABILITY: SerenityCapability = {
  doc: {
    details:
      'Fetch a http(s) URL and return its decoded text (HTML/JSON/plain). '
      + 'Output starts with final url / status / content-type, then the body (truncated at 100k characters). '
      + 'This replaces the host web_fetch tool inside CCC sessions. '
      + 'The URL is fetched directly (redirects followed); no HTML-to-text conversion is performed.',
    parameters: {
      url: { type: 'string', required: true, description: 'http(s) URL (quote it when it contains & or other shell operators)' },
      maxTime: { type: 'number', description: `Timeout in seconds (1-60; default ${WEB_FETCH_DEFAULT_TIMEOUT_S})` },
    },
  },
  async run(args) {
    const raw = typeof args.url === 'string' ? args.url.trim() : ''
    if (raw === '') throw new Error('web_fetch: <url> is required')
    let url: URL
    try {
      url = new URL(raw)
    } catch {
      throw new Error(`web_fetch: invalid URL: ${raw}`)
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error('web_fetch: only http/https URLs are supported')
    }
    const timeoutS = intArg(args, 'maxTime', WEB_FETCH_DEFAULT_TIMEOUT_S)
    if (!Number.isInteger(timeoutS) || timeoutS < 1 || timeoutS > 60) {
      throw new Error('web_fetch: maxTime must be an integer between 1 and 60 seconds')
    }
    const res = await fetch(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutS * 1000),
      headers: { 'user-agent': 'dsh-serenity-hooks/web_fetch' },
    })
    const body = await res.text()
    const clipped = body.length > WEB_FETCH_MAX_CHARS
      ? `${body.slice(0, WEB_FETCH_MAX_CHARS)}\n[truncated at ${WEB_FETCH_MAX_CHARS} characters]`
      : body
    return [
      `url: ${res.url || url.toString()}`,
      `status: ${res.status}${res.statusText === '' ? '' : ` ${res.statusText}`}`,
      `content-type: ${res.headers.get('content-type') ?? '(unknown)'}`,
      '',
      clipped,
    ].join('\n')
  },
}

/** glob 模式 → 正则：`**` 任意深度（`**` 后跟 `/` 时含零层目录）、`*` 段内任意、`?` 单字符；其余按字面量 */
function globPatternRegExp(pattern: string): RegExp {
  let out = ''
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]!
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        i += 1
        if (pattern[i + 1] === '/') {
          out += '(?:.*/)?'
          i += 1
        } else {
          out += '.*'
        }
      } else {
        out += '[^/]*'
      }
    } else if (ch === '?') {
      out += '[^/]'
    } else {
      out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    }
  }
  return new RegExp(`^${out}$`)
}

interface GlobItem {
  readonly rel: string
  readonly mtimeMs: number
}

interface GlobState {
  readonly regex: RegExp
  readonly baseOnly: boolean
  readonly items: GlobItem[]
}

/** 递归收集文件（跳过符号链接与 VCS 元数据目录；隐藏/被忽略的文件照收，对齐宿主 glob 语义） */
async function globWalk(dirAbs: string, rootRel: string, searchRel: string, state: GlobState): Promise<void> {
  let entries
  try {
    entries = await readdir(dirAbs, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    if (e.isSymbolicLink()) continue
    const childAbs = `${dirAbs}/${e.name}`
    const childRootRel = rootRel === '' ? e.name : `${rootRel}/${e.name}`
    const childSearchRel = searchRel === '' ? e.name : `${searchRel}/${e.name}`
    if (e.isDirectory()) {
      if (GLOB_VCS_DIRS.has(e.name)) continue
      await globWalk(childAbs, childRootRel, childSearchRel, state)
      continue
    }
    if (!e.isFile()) continue
    const target = state.baseOnly ? e.name : childSearchRel
    if (!state.regex.test(target)) continue
    let mtimeMs = 0
    try {
      mtimeMs = (await stat(childAbs)).mtimeMs
    } catch {
      /* 读不到 mtime 就按 0 排（仍可列出） */
    }
    state.items.push({ rel: childRootRel, mtimeMs })
  }
}

/** glob：按 glob 模式找文件（mtime 倒序、上限 100、无目录条目） */
export const GLOB_CAPABILITY: SerenityCapability = {
  doc: {
    details:
      'Find files, not directories, whose paths match a glob pattern (supports `**`, `*`, `?`). '
      + 'Paths are matched relative to the search directory (default: the CCC root); a pattern without `/` '
      + 'matches the basename at any depth. Includes hidden and ignored files, skips VCS metadata directories '
      + '(.git/.svn/.hg/.bzr/.jj/.sl), returns up to 100 paths in modification-time order (newest first), and '
      + 'reports when the list is truncated. This replaces the host glob tool inside CCC sessions.',
    parameters: {
      pattern: { type: 'string', required: true, description: 'Glob pattern (e.g. "**/*.ts" or "src/**/*.test.js"); quote it when it contains shell glob characters' },
      path: { type: 'string', description: 'Directory to search in (default: the CCC root)' },
    },
  },
  async run(args, env) {
    const pattern = typeof args.pattern === 'string' ? args.pattern.trim() : ''
    if (pattern === '') throw new Error('glob: <pattern> is required')
    const targetRaw = typeof args.path === 'string' && args.path !== '' ? args.path : '.'
    const targetAbs = resolveInside(env.root, targetRaw)
    let st
    try {
      st = await stat(targetAbs)
    } catch {
      throw new Error(`glob: path not found: ${targetRaw}`)
    }
    if (!st.isDirectory()) throw new Error(`glob: ${targetRaw} is not a directory`)
    const rootRel = relPath(env.root, targetAbs)
    const state: GlobState = {
      regex: globPatternRegExp(pattern.replaceAll('\\', '/')),
      baseOnly: !pattern.includes('/'),
      items: [],
    }
    await globWalk(targetAbs, rootRel === '.' ? '' : rootRel, '', state)
    const all = [...state.items].sort((a, b) => b.mtimeMs - a.mtimeMs || a.rel.localeCompare(b.rel))
    if (all.length === 0) return '(no matches)'
    const shown = all.slice(0, GLOB_MAX_RESULTS)
    const lines = shown.map((x) => x.rel)
    if (all.length > shown.length) {
      lines.push(`... (showing first ${GLOB_MAX_RESULTS} of ${all.length} matches; narrow the pattern or path)`)
    }
    return lines.join('\n')
  },
}

function formatWebSearchResult(result: HostWebSearchResult): string {
  const parts: string[] = []
  if (typeof result.content === 'string' && result.content.length > 0) parts.push(result.content)
  if (result.sources.length > 0) {
    const lines = result.sources.map((s) => {
      let label = s.title !== undefined && s.title.length > 0 ? s.title : s.url
      if (s.title === undefined || s.title.length === 0) {
        try { label = new URL(s.url).hostname } catch { /* keep raw url */ }
      }
      const meta: string[] = []
      if (s.snippet !== undefined && s.snippet.length > 0) meta.push(s.snippet)
      if (s.publishedAt !== undefined && s.publishedAt.length > 0) meta.push(`(${s.publishedAt})`)
      return `- [${label}](${s.url})${meta.length > 0 ? ` — ${meta.join(' ')}` : ''}`
    })
    parts.push(`Sources:\n${lines.join('\n')}`)
  } else if (!(typeof result.content === 'string' && result.content.length > 0)) {
    parts.push('No results found.')
  }
  if (result.truncated) parts.push(`(Showing the first ${result.sources.length} sources. Refine the query for more.)`)
  parts.push('Cite the relevant URLs above as markdown links in your answer.')
  return parts.join('\n\n')
}

/** web_search：走宿主 web seam（ctx.web.search）检索，格式化答案与来源 */
export const WEB_SEARCH_CAPABILITY: SerenityCapability = {
  doc: {
    details:
      'Search the web for current information through the host web provider (ctx.web). Returns an optional summary '
      + 'answer plus a markdown list of source URLs (with snippets / dates when provided). Cite the relevant URLs '
      + 'as markdown links in your answer. This replaces the host web_search tool inside CCC sessions.',
    parameters: {
      query: { type: 'string', required: true, description: 'The search query (quote it when it contains spaces)' },
    },
  },
  async run(args, env) {
    const query = typeof args.query === 'string' ? args.query.trim() : ''
    if (query === '') throw new Error('web_search: <query> is required')
    const web = hostWeb(env.ctx)
    if (typeof web?.search !== 'function') {
      throw new Error('web_search: host web service unavailable (ctx.web.search) — is a search provider configured?')
    }
    const result = await web.search({ query, maxResults: WEB_SEARCH_MAX_RESULTS }, env.exec?.signal)
    return formatWebSearchResult(result)
  },
}
