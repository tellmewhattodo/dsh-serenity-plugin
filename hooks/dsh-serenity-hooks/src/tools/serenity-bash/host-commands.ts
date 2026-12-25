/**
 * host-commands.ts — 吸收进 serenity_bash 的宿主工具命令：
 * read / grep / read_image / web_fetch / glob / web_search。
 *
 * owner 2026-12-21 令：把这些宿主工具收进 serenity_bash，缩短工具面；对应宿主工具在 CCC 内
 * 由 `seams/guards.ts` 的 `absorbedHostTools` 源隐藏（不是禁用）。
 * 各条命令都走 `SerenityCapability`（`plan.ts` 标准化参数 → `native.ts` 直调 `run`）。
 */
import { spawn } from 'node:child_process'
import { lstat, readdir, readFile, stat } from 'node:fs/promises'
import { basename, extname, relative } from 'node:path'
import { resolveInside } from '../../kernel/ccc.js'
import { hostWeb, type HostWebSearchResult } from '../../host/access.js'
import { resolveAttachmentImage } from '../attachment-image.js'
import type { CapabilityMedia, SerenityCapability, SerenityCapabilityEnv } from './capability.js'
import { GREP_CAPABILITY } from './grep-command.js'
import { resolveRipgrepPath } from './grep-rg.js'
import { SearchAbortedError, assertNotAborted, withSearchBudget, type StopCheck } from './search-timeout.js'

export { GREP_CAPABILITY }

const READ_DEFAULT_LIMIT = 2000
const READ_MAX_LIMIT = 5000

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
async function globWalk(
  dirAbs: string,
  rootRel: string,
  searchRel: string,
  state: GlobState,
  stop?: StopCheck,
): Promise<void> {
  let entries
  try {
    entries = await readdir(dirAbs, { withFileTypes: true })
  } catch {
    return
  }
  for (const e of entries) {
    assertNotAborted('glob', stop)
    if (e.isSymbolicLink()) continue
    const childAbs = `${dirAbs}/${e.name}`
    const childRootRel = rootRel === '' ? e.name : `${rootRel}/${e.name}`
    const childSearchRel = searchRel === '' ? e.name : `${searchRel}/${e.name}`
    if (e.isDirectory()) {
      if (GLOB_VCS_DIRS.has(e.name)) continue
      // Windows 的目录联接在 Dirent 上可能仍报目录；lstat 兜底避免递归进链接环。
      try {
        if ((await lstat(childAbs)).isSymbolicLink()) continue
      } catch {
        continue
      }
      await globWalk(childAbs, childRootRel, childSearchRel, state, stop)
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

export interface GlobRunOptions {
  /** 超时毫秒覆盖（测试用）；缺省 SEARCH_TIMEOUT_MS */
  readonly timeoutMs?: number
  /** null = 强制 JS walk；string = 指定 rg 路径；缺省 = 按 PATH 查找 */
  readonly rgPath?: string | null
}

const GLOB_STAT_CONCURRENCY = 64

/** rg --files 只做目录遍历（原生并行）；模式匹配与 mtime 排序仍在本文件按同一 JS 规则做 */
function ripgrepGlobArgv(targetRel: string): string[] {
  const args = ['--no-config', '--files', '--null', '--no-ignore', '--hidden']
  for (const name of GLOB_VCS_DIRS) args.push(`--glob=!**/${name}`, `--glob=!**/${name}/**`)
  args.push('--', targetRel)
  return args
}

interface GlobPathHit {
  readonly rel: string
  readonly abs: string
}

/**
 * rg 路径候选枚举：rg 只负责快速走目录，候选是否命中仍由 JS 正则判、mtime 由 JS 侧 stat 取。
 * rg 起不来 / 非零退出 ⇒ null（调用方回落 JS walk）；到点或外部取消 ⇒ SearchAbortedError。
 */
function globViaRipgrep(
  rgPath: string,
  root: string,
  targetRel: string,
  rootRel: string,
  regex: RegExp,
  baseOnly: boolean,
  signal: AbortSignal,
): Promise<GlobItem[] | null> {
  const hits: GlobPathHit[] = []
  const outcome = new Promise<{ code: number | null; error: boolean; aborted: boolean }>((resolvePromise) => {
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(rgPath, ripgrepGlobArgv(targetRel), {
        cwd: root,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, LC_ALL: 'C' },
      })
    } catch {
      resolvePromise({ code: null, error: true, aborted: false })
      return
    }
    let settled = false
    let aborted = false
    let error = false
    let pending = ''
    const settle = (value: { code: number | null; error: boolean; aborted: boolean }): void => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      resolvePromise(value)
    }
    const onAbort = (): void => {
      aborted = true
      try {
        child.kill('SIGKILL')
      } catch {
        /* 已退出 */
      }
    }
    const consume = (chunk: string): void => {
      pending += chunk
      let idx = pending.indexOf('\0')
      while (idx >= 0) {
        const raw = pending.slice(0, idx)
        pending = pending.slice(idx + 1)
        idx = pending.indexOf('\0')
        if (raw === '') continue
        const rel = raw.replaceAll('\\', '/').replace(/^\.\//, '')
        const searchRel = rootRel === ''
          ? rel
          : (rel.startsWith(`${rootRel}/`) ? rel.slice(rootRel.length + 1) : '')
        if (searchRel === '') continue
        const target = baseOnly ? basename(rel) : searchRel
        if (regex.test(target)) hits.push({ rel, abs: `${root}/${rel}` })
      }
    }
    child.stdout?.setEncoding('utf8')
    child.stdout?.on('data', consume)
    child.stderr?.on('data', () => {
      /* 失败只体现在退出码上 */
    })
    child.on('error', () => {
      error = true
    })
    child.on('close', (code) => {
      if (pending !== '') {
        const rest = pending
        pending = ''
        consume(`${rest}\0`)
      }
      settle({ code, error, aborted })
    })
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
  })
  return (async () => {
    const result = await outcome
    if (result.aborted || signal.aborted) throw new SearchAbortedError('glob')
    if (result.error || (result.code !== 0 && result.code !== 1)) return null
    const items: GlobItem[] = new Array(hits.length)
    let next = 0
    const workers = Array.from({ length: Math.min(GLOB_STAT_CONCURRENCY, Math.max(1, hits.length)) }, async () => {
      for (;;) {
        const i = next++
        if (i >= hits.length) return
        assertNotAborted('glob', signal)
        let mtimeMs = 0
        try {
          mtimeMs = (await stat(hits[i]!.abs)).mtimeMs
        } catch {
          /* 读不到 mtime 就按 0 排（与 JS walk 同口径） */
        }
        items[i] = { rel: hits[i]!.rel, mtimeMs }
      }
    })
    await Promise.all(workers)
    return items
  })()
}

/** glob 实作：按 glob 模式找文件（mtime 倒序、上限 100、无目录条目） */
export async function runGlob(
  args: Record<string, unknown>,
  env: SerenityCapabilityEnv,
  options: GlobRunOptions = {},
): Promise<string> {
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
  const rootRelNorm = rootRel === '.' ? '' : rootRel
  const patternNorm = pattern.replaceAll('\\', '/')
  const regex = globPatternRegExp(patternNorm)
  const baseOnly = !patternNorm.includes('/')
  let collected: GlobItem[] = []
  await withSearchBudget(
    'glob',
    { caller: env.exec?.signal, timeoutMs: options.timeoutMs },
    async (signal) => {
      const rgPath = options.rgPath === null ? null : options.rgPath ?? await resolveRipgrepPath()
      if (rgPath !== null) {
        const viaRg = await globViaRipgrep(
          rgPath,
          env.root,
          rootRelNorm === '' ? '.' : rootRelNorm,
          rootRelNorm,
          regex,
          baseOnly,
          signal,
        )
        if (viaRg !== null) {
          collected = viaRg
          return
        }
      }
      const state: GlobState = { regex, baseOnly, items: [] }
      await globWalk(targetAbs, rootRelNorm, '', state, signal)
      collected = state.items
    },
  )
  const all = [...collected].sort((a, b) => b.mtimeMs - a.mtimeMs || a.rel.localeCompare(b.rel))
  if (all.length === 0) return '(no matches)'
  const shown = all.slice(0, GLOB_MAX_RESULTS)
  const lines = shown.map((x) => x.rel)
  if (all.length > shown.length) {
    lines.push(`... (showing first ${GLOB_MAX_RESULTS} of ${all.length} matches; narrow the pattern or path)`)
  }
  return lines.join('\n')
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
  run(args, env) {
    return runGlob(args, env)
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
