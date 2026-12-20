/**
 * host-commands.ts — 吸收进 serenity_bash 的宿主工具命令：read / grep / read_image / web_fetch。
 *
 * owner 2026-12-21 令：把这些宿主工具收进 serenity_bash，缩短工具面；对应宿主工具在 CCC 内
 * 由 `seams/guards.ts` 的 `absorbedHostTools` 源隐藏（不是禁用）。
 * 四条命令都走 `SerenityCapability`（`plan.ts` 标准化参数 → `native.ts` 直调 `run`）。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, extname, relative } from 'node:path'
import { resolveInside } from '../../kernel/ccc.js'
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
  run(args, env) {
    const raw = requirePathArg(args, 'read')
    const abs = resolveInside(env.root, raw)
    let st
    try {
      st = statSync(abs)
    } catch {
      throw new Error(`read: file not found: ${raw}`)
    }
    if (st.isDirectory()) throw new Error(`read: ${raw} is a directory (use ls or tree)`)
    const buf = readFileSync(abs)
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

interface GrepState {
  readonly pattern: RegExp
  readonly include: RegExp | undefined
  readonly all: boolean
  readonly max: number
  readonly lines: string[]
  truncated: boolean
  skippedUnreadable: number
}

function grepFile(abs: string, rel: string, state: GrepState): boolean {
  let st
  try {
    st = statSync(abs)
  } catch {
    state.skippedUnreadable += 1
    return false
  }
  if (!st.isFile() || st.size > GREP_MAX_FILE_BYTES) return false
  let buf: Buffer
  try {
    buf = readFileSync(abs)
  } catch {
    state.skippedUnreadable += 1
    return false
  }
  if (buf.subarray(0, 8192).includes(0)) return false
  const lines = buf.toString('utf8').replace(/\r\n/g, '\n').split('\n')
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!
    if (!state.pattern.test(line)) continue
    if (state.lines.length >= state.max) {
      state.truncated = true
      return true
    }
    state.lines.push(`${rel}:${i + 1}: ${clipped(line)}`)
  }
  return false
}

function grepDir(dirAbs: string, dirRel: string, state: GrepState): boolean {
  let entries
  try {
    entries = readdirSync(dirAbs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
  } catch {
    state.skippedUnreadable += 1
    return false
  }
  for (const e of entries) {
    if (e.isSymbolicLink()) continue
    const childAbs = `${dirAbs}/${e.name}`
    const childRel = dirRel === '' ? e.name : `${dirRel}/${e.name}`
    if (e.isDirectory()) {
      if (!state.all && GREP_SKIP_DIRS.has(e.name)) continue
      if (grepDir(childAbs, childRel, state)) return true
      continue
    }
    if (!e.isFile()) continue
    if (state.include !== undefined && !state.include.test(e.name)) continue
    if (grepFile(childAbs, childRel, state)) return true
  }
  return false
}

/** grep：按正则搜文件内容（路径:行号: 行）；默认跳过 .git/node_modules/coverage/dist 与二进制 */
export const GREP_CAPABILITY: SerenityCapability = {
  doc: {
    details:
      'Search file contents under a path (default: the CCC root) with a JavaScript regular expression. '
      + 'Output lines are `path:line: text`. Skips `.git`, `node_modules`, `coverage`, `dist` and binary files '
      + 'unless `--all` is given. Pattern is a regex — quote it when it contains shell glob characters. '
      + 'This replaces the host grep tool inside CCC sessions.',
    parameters: {
      pattern: { type: 'string', required: true, description: 'Regular expression (quote special characters)' },
      path: { type: 'string', description: 'File or directory to search (default: .)' },
      include: { type: 'string', description: 'Only search files whose basename matches this glob (e.g. *.ts)' },
      ignoreCase: { type: 'boolean', description: '-i: case-insensitive match' },
      max: { type: 'number', description: `Max matches to print (default ${GREP_DEFAULT_MAX}, max ${GREP_MAX_LIMIT})` },
      all: { type: 'boolean', description: '--all: do not skip .git/node_modules/coverage/dist' },
    },
  },
  run(args, env) {
    const rawPattern = typeof args.pattern === 'string' ? args.pattern : ''
    if (rawPattern === '') throw new Error('grep: <pattern> is required')
    let pattern: RegExp
    try {
      pattern = new RegExp(rawPattern, args.ignoreCase === true ? 'i' : '')
    } catch (err) {
      throw new Error(`grep: invalid regex: ${err instanceof Error ? err.message : String(err)}`)
    }
    const includeRaw = typeof args.include === 'string' && args.include !== '' ? globToRegExp(args.include) : undefined
    const max = intArg(args, 'max', GREP_DEFAULT_MAX)
    if (!Number.isInteger(max) || max < 1 || max > GREP_MAX_LIMIT) {
      throw new Error(`grep: max must be an integer between 1 and ${GREP_MAX_LIMIT}`)
    }
    const targetRaw = typeof args.path === 'string' && args.path !== '' ? args.path : '.'
    const targetAbs = resolveInside(env.root, targetRaw)
    let st
    try {
      st = statSync(targetAbs)
    } catch {
      throw new Error(`grep: path not found: ${targetRaw}`)
    }
    const state: GrepState = {
      pattern,
      include: includeRaw,
      all: args.all === true,
      max,
      lines: [],
      truncated: false,
      skippedUnreadable: 0,
    }
    if (st.isDirectory()) {
      grepDir(targetAbs, relPath(env.root, targetAbs) === '.' ? '' : relPath(env.root, targetAbs), state)
    } else if (includeRaw === undefined || includeRaw.test(basename(targetAbs))) {
      grepFile(targetAbs, relPath(env.root, targetAbs), state)
    }
    const out = state.lines.length > 0 ? [...state.lines] : ['(no matches)']
    if (state.truncated) out.push(`... (stopped at --max ${max}; narrow the pattern or path)`)
    if (state.skippedUnreadable > 0) out.push(`(grep: skipped ${state.skippedUnreadable} unreadable paths)`)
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
      st = statSync(abs)
    } catch {
      throw new Error(`read_image: file not found: ${raw}`)
    }
    if (!st.isFile()) throw new Error(`read_image: ${raw} is not a file`)
    if (st.size > READ_IMAGE_MAX_BYTES) {
      throw new Error(`read_image: file too large (${st.size} bytes > ${READ_IMAGE_MAX_BYTES})`)
    }
    const bytes = readFileSync(abs)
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
