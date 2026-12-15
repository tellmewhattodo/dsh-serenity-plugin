/**
 * safe-bash 执行层：校验 → 路径守卫 → IR 落到 container_fs 的同一套实现 → bash-tool 形态输出。
 *
 * 与 bash tool 的「出入」对齐（2026-12-16 owner 令）：
 *  - 输出 = stdout ／ `[stderr]` 段 ／ `[exit code: N]` 标记；空输出 → `(no output)`；非零退出码是结果不是异常。
 *  - 只有基础设施失败（无 CCC 根、参数校验）才抛错；命令级失败一律走 stderr + 退出码。
 */

import { existsSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import { isSafeModeOn, pathInside, readBlacklist, type BlacklistRule } from '../../kernel/ccc.js'
import { trajectoryConstraintForSession, type TrajectoryConstraint } from '../../trajectory/policy/profile.js'
import { decideGuard } from '../../seams/guards.js'
import { runCcFs, type CcFsArgs } from '../fs/service.js'
import { parseSafeBash } from './parse.js'
import { translateCall, type SafeBashIr } from './translate.js'
import { safeBashHelpText } from './registry.js'

export const SAFE_BASH_MAX_SCRIPT_BYTES = 8192
/** 单个流的字符上限（超出截尾并附 bash tool 同形截断提示） */
export const SAFE_BASH_MAX_STREAM_CHARS = 32_000

export interface SafeBashOutcome {
  stdout: string
  stderr: string
  exitCode: number
}

export interface SafeBashRunOptions {
  root: string
  /** tool 的 `workdir` 参数（相对 CCC 根或根内绝对路径）；缺省 = CCC 根 */
  workdir?: string
  safeModeOn?: boolean
  blacklist?: BlacklistRule[]
  trajectoryConstraint?: TrajectoryConstraint | null
  sessionId?: string
}

/** 输出渲染：与 dsh-tool-bash 的 renderResult 同形（stdout → [stderr] 段 → 标记行） */
export function renderSafeBashOutcome(outcome: SafeBashOutcome): string {
  let body = outcome.stdout
  if (outcome.stderr.length > 0) {
    if (body.length > 0 && !body.endsWith('\n')) body += '\n'
    body += `[stderr]\n${outcome.stderr}`
  }
  if (body.length === 0) body = '(no output)'
  if (outcome.exitCode === 0) return body
  if (!body.endsWith('\n')) body += '\n'
  return `${body}[exit code: ${outcome.exitCode}]`
}

function fail(message: string, exitCode = 2): SafeBashOutcome {
  return { stdout: '', stderr: `safe_bash: ${message}`, exitCode }
}

interface PathOperand {
  value: string
  /** 给 decideGuard 的 action：写命令用 container_fs 的同名写动作，其余是只读动作名 */
  action: string
}

/** 目标（或最近已存在祖先）realpath 后必须仍在根内 —— 防 symlink 逃逸 */
function realTargetInsideRoot(root: string, abs: string): string | null {
  let probe = abs
  while (!existsSync(probe)) {
    const parent = dirname(probe)
    if (parent === probe) break
    probe = parent
  }
  try {
    const realRoot = realpathSync(root)
    const real = realpathSync(probe)
    if (!pathInside(realRoot, real)) return real
  } catch {
    /* realpath 失败（权限等）→ 交给执行层报错 */
  }
  return null
}

interface TreeEntryLite {
  name: string
  type: string
  children?: TreeEntryLite[]
}

function renderTreeEntries(entries: readonly TreeEntryLite[], indent = ''): string[] {
  const lines: string[] = []
  for (const e of entries) {
    lines.push(`${indent}${e.name}${e.type === 'dir' ? '/' : ''}`)
    if (e.children !== undefined && e.children.length > 0) lines.push(...renderTreeEntries(e.children, `${indent}  `))
  }
  return lines
}

function capStream(text: string): string {
  if (text.length <= SAFE_BASH_MAX_STREAM_CHARS) return text
  const tail = text.slice(text.length - SAFE_BASH_MAX_STREAM_CHARS)
  const notice = '[output truncated; full output: (unavailable)]'
  return tail.length === 0 ? notice : `${tail}${tail.endsWith('\n') ? '' : '\n'}${notice}`
}

function normaliseOutput(ir: SafeBashIr, value: unknown): SafeBashOutcome {
  const textOut = (text: string): SafeBashOutcome => ({
    stdout: capStream(text.length === 0 ? '' : text.endsWith('\n') ? text : `${text}\n`),
    stderr: '',
    exitCode: 0,
  })
  switch (ir.op) {
    case 'exists': {
      const exists = value === 'true'
      return { stdout: '', stderr: '', exitCode: exists ? 0 : 1 }
    }
    case 'list': {
      const entries = (value as { entries?: Array<{ name: string }> }).entries ?? []
      const names = entries.map((e) => e.name)
      return textOut(names.join('\n'))
    }
    case 'tree': {
      const entries = (value as { entries?: TreeEntryLite[] }).entries ?? []
      return textOut(['.', ...renderTreeEntries(entries)].join('\n'))
    }
    case 'find': {
      const matches = (value as { matches?: string[] }).matches ?? []
      return textOut(matches.join('\n'))
    }
    case 'rm': {
      const lines = String(value).split('\n')
      const errors = lines.filter((l) => l.startsWith('[SKIP]'))
      const okLines = lines.filter((l) => !l.startsWith('[SKIP]'))
      return {
        stdout: capStream(okLines.length > 0 ? `${okLines.join('\n')}\n` : ''),
        stderr: capStream(errors.length > 0 ? `${errors.join('\n')}\n` : ''),
        exitCode: errors.length > 0 ? 1 : 0,
      }
    }
    default:
      return textOut(typeof value === 'string' ? value : JSON.stringify(value))
  }
}

export function runSafeBash(script: string, options: SafeBashRunOptions): SafeBashOutcome {
  const root = resolve(options.root)
  if (Buffer.byteLength(script, 'utf8') > SAFE_BASH_MAX_SCRIPT_BYTES) {
    return fail(`LIMIT_EXCEEDED: script exceeds ${SAFE_BASH_MAX_SCRIPT_BYTES} bytes`, 2)
  }
  const parsed = parseSafeBash(script)
  if (!parsed.ok) {
    return fail(`${parsed.failure.code}: ${parsed.failure.message}`, 2)
  }
  const translated = translateCall(parsed.call)
  if (!translated.ok) {
    const code = translated.failure.code === 'UNSUPPORTED_COMMAND' ? 127 : 2
    return fail(`${translated.failure.code}: ${translated.failure.message}`, code)
  }
  const ir = translated.ir
  if (ir.op === 'help') return { stdout: `${safeBashHelpText()}\n`, stderr: '', exitCode: 0 }

  // workdir：绝对/相对都按「根内」校验（路径逃逸在进入解析前就拒）
  let base = root
  if (options.workdir !== undefined && options.workdir !== '') {
    const absBase = isAbsolute(options.workdir) ? resolve(options.workdir) : resolve(root, options.workdir)
    if (!pathInside(root, absBase)) return fail(`INVALID_ARGS: workdir escapes the CCC root: ${options.workdir}`, 2)
    if (!existsSync(absBase) || !statSync(absBase).isDirectory()) {
      return fail(`INVALID_ARGS: workdir is not a directory: ${options.workdir}`, 2)
    }
    base = absBase
  }

  const safeModeOn = options.safeModeOn ?? isSafeModeOn(root)
  const blacklist = options.blacklist ?? readBlacklist(root)
  const trajectoryConstraint = options.trajectoryConstraint
    ?? (options.sessionId === undefined ? null : trajectoryConstraintForSession(root, options.sessionId))

  // pwd = 虚拟 cwd（workdir 缺省时就是 CCC 根）
  if (ir.op === 'root') return { stdout: `${base}\n`, stderr: '', exitCode: 0 }
  const baseRel = relative(root, base) || '.'

  const checkPath = (operand: PathOperand): SafeBashOutcome | string => {
    if (/[*?[\]]/.test(operand.value)) {
      return fail(`UNSUPPORTED_SYNTAX: globbing is not supported in path: ${operand.value}`, 2)
    }
    const abs = isAbsolute(operand.value) ? resolve(operand.value) : resolve(base, operand.value)
    const decision = decideGuard({
      root,
      toolName: 'safe_bash',
      safeModeOn,
      blacklist,
      pathArg: abs,
      action: operand.action,
      trajectoryConstraint,
    })
    if (decision.deny !== undefined) return fail(`PATH_DENIED: ${decision.deny}`, 126)
    const escapedTo = realTargetInsideRoot(root, abs)
    if (escapedTo !== null) return fail(`PATH_DENIED: path "${operand.value}" resolves via symlink to "${escapedTo}" outside the CCC root`, 126)
    return relative(root, abs) || '.'
  }

  let ccfs: CcFsArgs
  switch (ir.op) {
    case 'resolve': {
      const rel = checkPath({ value: ir.target, action: 'resolve' })
      if (typeof rel !== 'string') return rel
      ccfs = { action: 'resolve', path: rel }
      break
    }
    case 'exists': {
      const rel = checkPath({ value: ir.target, action: 'exists' })
      if (typeof rel !== 'string') return rel
      ccfs = { action: 'exists', path: rel }
      break
    }
    case 'list': {
      if (ir.target === undefined) { ccfs = { action: 'list', path: baseRel }; break }
      const rel = checkPath({ value: ir.target, action: 'list' })
      if (typeof rel !== 'string') return rel
      ccfs = { action: 'list', path: rel }
      break
    }
    case 'tree': {
      const paths: Partial<CcFsArgs> = {}
      if (ir.target !== undefined) {
        const rel = checkPath({ value: ir.target, action: 'tree' })
        if (typeof rel !== 'string') return rel
        paths.path = rel
      } else {
        paths.path = baseRel
      }
      ccfs = {
        action: 'tree',
        ...paths,
        ...(ir.depth === undefined ? {} : { depth: ir.depth }),
        ...(ir.only === 'files' ? { filesOnly: true } : ir.only === 'dirs' ? { dirsOnly: true } : {}),
      }
      break
    }
    case 'relative': {
      const rel = checkPath({ value: ir.target, action: 'relative' })
      if (typeof rel !== 'string') return rel
      ccfs = { action: 'relative', path: rel }
      break
    }
    case 'mkdir': {
      const rels: string[] = []
      for (const target of ir.targets) {
        const rel = checkPath({ value: target, action: 'mkdir' })
        if (typeof rel !== 'string') return rel
        if (!ir.recursive) {
          const abs = resolve(root, rel)
          if (!existsSync(dirname(abs))) {
            return fail(`COMMAND_FAILED: mkdir: parent directory does not exist: ${target} (use -p)`, 1)
          }
        }
        rels.push(rel)
      }
      ccfs = { action: 'mkdir', paths: rels }
      break
    }
    case 'rm': {
      const rels: string[] = []
      for (const target of ir.targets) {
        const rel = checkPath({ value: target, action: 'rm' })
        if (typeof rel !== 'string') return rel
        rels.push(rel)
      }
      ccfs = { action: 'rm', paths: rels, recursive: ir.recursive, dryRun: ir.dryRun }
      break
    }
    case 'mv': {
      const src = checkPath({ value: ir.src, action: 'mv' })
      if (typeof src !== 'string') return src
      const dst = checkPath({ value: ir.dst, action: 'mv' })
      if (typeof dst !== 'string') return dst
      ccfs = { action: 'mv', src, dst }
      break
    }
    case 'cp': {
      const src = checkPath({ value: ir.src, action: 'cp' })
      if (typeof src !== 'string') return src
      const dst = checkPath({ value: ir.dst, action: 'cp' })
      if (typeof dst !== 'string') return dst
      ccfs = { action: 'cp', src, dst, recursive: ir.recursive }
      break
    }
    case 'touch': {
      const rel = checkPath({ value: ir.target, action: 'touch' })
      if (typeof rel !== 'string') return rel
      ccfs = { action: 'touch', path: rel }
      break
    }
    case 'reveal': {
      const rel = checkPath({ value: ir.target, action: 'reveal' })
      if (typeof rel !== 'string') return rel
      ccfs = { action: 'reveal', path: rel }
      break
    }
    case 'info': {
      const rel = checkPath({ value: ir.target, action: 'info' })
      if (typeof rel !== 'string') return rel
      ccfs = { action: 'info', path: rel }
      break
    }
    case 'find': {
      const paths: Partial<CcFsArgs> = {}
      if (ir.target !== undefined) {
        const rel = checkPath({ value: ir.target, action: 'find' })
        if (typeof rel !== 'string') return rel
        paths.path = rel
      } else {
        paths.path = baseRel
      }
      ccfs = {
        action: 'find',
        ...paths,
        pattern: ir.pattern,
        ...(ir.maxDepth === undefined ? {} : { maxDepth: ir.maxDepth }),
        absolute: ir.absolute,
      }
      break
    }
    default:
      return fail('UNSUPPORTED_COMMAND: unreachable', 127)
  }

  let value: unknown
  try {
    value = runCcFs(root, ccfs)
  } catch (error) {
    return fail(`COMMAND_FAILED: ${error instanceof Error ? error.message : String(error)}`, 1)
  }
  return normaliseOutput(ir, value)
}
