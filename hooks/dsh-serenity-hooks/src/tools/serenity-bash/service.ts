/**
 * serenity-bash 执行层：校验 → 命令级白名单 → 路径守卫（单一咽喉）→ IR 落到 container_fs 的同一套实现 → bash-tool 形态输出。
 *
 * 与 bash tool 的「出入」对齐（2026-12-16 owner 令）：
 *  - 输出 = stdout ／ `[stderr]` 段 ／ `[exit code: N]` 标记；空输出 → `(no output)`；非零退出码是结果不是异常。
 *  - 只有基础设施失败（无 CCC 根、参数校验）才抛错；命令级失败一律走 stderr + 退出码。
 */

import { existsSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve } from 'node:path'
import { isSafeModeOn, pathInside, readBlacklist, type BlacklistRule } from '../../kernel/ccc.js'
import { trajectoryConstraintForSession, type TrajectoryConstraint } from '../../trajectory/policy/profile.js'
import { decideGuard } from '../../seams/guards.js'
import { runCcFs, type CcFsArgs } from '../fs/service.js'
import { parseSerenityBash } from './parse.js'
import { pathOperandsOf, translateCall, type SerenityBashIr } from './translate.js'
import { serenityBashHelpFor, serenityBashHelpText } from './registry.js'

export const SERENITY_BASH_MAX_SCRIPT_BYTES = 8192
/** 单个流的字符上限（超出截尾并附 bash tool 同形截断提示） */
export const SERENITY_BASH_MAX_STREAM_CHARS = 32_000

export interface SerenityBashOutcome {
  stdout: string
  stderr: string
  exitCode: number
}

export interface SerenityBashRunOptions {
  root: string
  safeModeOn?: boolean
  blacklist?: BlacklistRule[]
  trajectoryConstraint?: TrajectoryConstraint | null
  sessionId?: string
}

/** 输出渲染：与 dsh-tool-bash 的 renderResult 同形（stdout → [stderr] 段 → 标记行） */
export function renderSerenityBashOutcome(outcome: SerenityBashOutcome): string {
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

function fail(message: string, exitCode = 2): SerenityBashOutcome {
  return { stdout: '', stderr: `serenity_bash: ${message}`, exitCode }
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
  if (text.length <= SERENITY_BASH_MAX_STREAM_CHARS) return text
  const tail = text.slice(text.length - SERENITY_BASH_MAX_STREAM_CHARS)
  const notice = '[output truncated; full output: (unavailable)]'
  return tail.length === 0 ? notice : `${tail}${tail.endsWith('\n') ? '' : '\n'}${notice}`
}

function normaliseOutput(ir: SerenityBashIr, value: unknown): SerenityBashOutcome {
  const textOut = (text: string): SerenityBashOutcome => ({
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

/** 内置 help（单条命令详情或总表）；`help` 恒可用、不经 commands 白名单 */
function helpOutcome(target: string | undefined): SerenityBashOutcome {
  if (target === undefined) return { stdout: `${serenityBashHelpText()}\n`, stderr: '', exitCode: 0 }
  const text = serenityBashHelpFor(target)
  if (text === null) return fail(`UNSUPPORTED_COMMAND: unknown command: ${target}`, 127)
  return { stdout: `${text}\n`, stderr: '', exitCode: 0 }
}

export function runSerenityBash(script: string, options: SerenityBashRunOptions): SerenityBashOutcome {
  const root = resolve(options.root)
  if (Buffer.byteLength(script, 'utf8') > SERENITY_BASH_MAX_SCRIPT_BYTES) {
    return fail(`LIMIT_EXCEEDED: script exceeds ${SERENITY_BASH_MAX_SCRIPT_BYTES} bytes`, 2)
  }
  const parsed = parseSerenityBash(script)
  if (!parsed.ok) {
    return fail(`${parsed.failure.code}: ${parsed.failure.message}`, 2)
  }
  const translated = translateCall(parsed.call)
  if (!translated.ok) {
    const code = translated.failure.code === 'UNSUPPORTED_COMMAND' ? 127 : 2
    return fail(`${translated.failure.code}: ${translated.failure.message}`, code)
  }
  const ir = translated.ir
  if (ir.op === 'help') return helpOutcome(ir.target)

  // v1.152.0（owner 2026-12-16 令）：cwd 固定为 CCC 根（不接 workdir 参数）
  const base = root
  const safeModeOn = options.safeModeOn ?? isSafeModeOn(root)
  const blacklist = options.blacklist ?? readBlacklist(root)
  const trajectoryConstraint = options.trajectoryConstraint
    ?? (options.sessionId === undefined ? null : trajectoryConstraintForSession(root, options.sessionId))

  // v1.154.0（owner Q2）：轨迹命令级白名单（`commands`）—— 字段缺省 = 不收窄；显式 [] = 除 help 外全拒。
  const commandName = parsed.call.name
  const allowedCommands = trajectoryConstraint?.commands
  if (allowedCommands !== undefined && !allowedCommands.includes(commandName)) {
    return fail(`COMMAND_DENIED: command "${commandName}" is not in this trajectory's commands whitelist`, 126)
  }

  // pwd = 虚拟 cwd（固定 = CCC 根）
  if (ir.op === 'root') return { stdout: `${base}\n`, stderr: '', exitCode: 0 }
  const baseRel = relative(root, base) || '.'

  const checkPath = (value: string): SerenityBashOutcome | string => {
    if (/[*?[\]]/.test(value)) {
      return fail(`UNSUPPORTED_SYNTAX: globbing is not supported in path: ${value}`, 2)
    }
    const abs = isAbsolute(value) ? resolve(value) : resolve(base, value)
    const decision = decideGuard({
      root,
      toolName: 'serenity_bash',
      safeModeOn,
      blacklist,
      pathArg: abs,
      action: commandName,
      trajectoryConstraint,
    })
    if (decision.deny !== undefined) return fail(`PATH_DENIED: ${decision.deny}`, 126)
    const escapedTo = realTargetInsideRoot(root, abs)
    if (escapedTo !== null) return fail(`PATH_DENIED: path "${value}" resolves via symlink to "${escapedTo}" outside the CCC root`, 126)
    return relative(root, abs) || '.'
  }

  // 单一咽喉：该命令的所有路径操作数都在这里逐条过守卫，再按原值取回归一后的相对路径。
  const checked = new Map<string, string>()
  for (const operand of pathOperandsOf(ir)) {
    const relOrFail = checkPath(operand)
    if (typeof relOrFail !== 'string') return relOrFail
    checked.set(operand, relOrFail)
  }
  const rel = (value: string): string => checked.get(value)!

  let ccfs: CcFsArgs
  switch (ir.op) {
    case 'resolve':
      ccfs = { action: 'resolve', path: rel(ir.target) }
      break
    case 'exists':
      ccfs = { action: 'exists', path: rel(ir.target) }
      break
    case 'list':
      ccfs = { action: 'list', path: ir.target === undefined ? baseRel : rel(ir.target) }
      break
    case 'tree':
      ccfs = {
        action: 'tree',
        path: ir.target === undefined ? baseRel : rel(ir.target),
        ...(ir.depth === undefined ? {} : { depth: ir.depth }),
        ...(ir.only === 'files' ? { filesOnly: true } : ir.only === 'dirs' ? { dirsOnly: true } : {}),
      }
      break
    case 'relative':
      ccfs = { action: 'relative', path: rel(ir.target) }
      break
    case 'mkdir': {
      const rels = ir.targets.map((t) => rel(t))
      if (!ir.recursive) {
        for (let i = 0; i < rels.length; i += 1) {
          const abs = resolve(root, rels[i]!)
          if (!existsSync(dirname(abs))) {
            return fail(`COMMAND_FAILED: mkdir: parent directory does not exist: ${ir.targets[i]!} (use -p)`, 1)
          }
        }
      }
      ccfs = { action: 'mkdir', paths: rels }
      break
    }
    case 'rm':
      ccfs = { action: 'rm', paths: ir.targets.map((t) => rel(t)), recursive: ir.recursive, dryRun: ir.dryRun }
      break
    case 'mv':
      ccfs = { action: 'mv', src: rel(ir.src), dst: rel(ir.dst) }
      break
    case 'cp':
      ccfs = { action: 'cp', src: rel(ir.src), dst: rel(ir.dst), recursive: ir.recursive }
      break
    case 'touch':
      ccfs = { action: 'touch', path: rel(ir.target) }
      break
    case 'reveal':
      ccfs = { action: 'reveal', path: rel(ir.target) }
      break
    case 'info':
      ccfs = { action: 'info', path: rel(ir.target) }
      break
    case 'find':
      ccfs = {
        action: 'find',
        path: ir.target === undefined ? baseRel : rel(ir.target),
        pattern: ir.pattern,
        ...(ir.maxDepth === undefined ? {} : { maxDepth: ir.maxDepth }),
        absolute: ir.absolute,
      }
      break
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
