/**
 * serenity-bash 执行层：校验 → 命令级白名单 → 路径守卫（单一咽喉）→ IR 落到容器文件实现（`runCcFs`）
 * 或调本工具自己的原生命令（`native.ts`）→ bash-tool 形态输出。
 *
 * 与 bash tool 的「出入」对齐（2026-12-16 owner 令）：
 *  - 输出 = stdout ／ `[stderr]` 段 ／ `[exit code: N]` 标记；空输出 → `(no output)`；非零退出码是结果不是异常。
 *  - 只有基础设施失败（无 CCC 根、参数校验）才抛错；命令级失败一律走 stderr + 退出码。
 *  - 文件命令走同步 `runSerenityBash`；原生命令（v1.158.0）必须走异步 `runSerenityBashAsync`。
 */

import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, relative, resolve } from 'node:path'
import { isSafeModeOn, pathInside, readBlacklist, type BlacklistRule } from '../../kernel/ccc.js'
import { trajectoryConstraintForSession, type TrajectoryConstraint } from '../../trajectory/policy/profile.js'
import { trajectoryMkdirRefusal } from '../../trajectory/core.js'
import { decideGuard } from '../../seams/guards.js'
import { runCcFs, type CcFsArgs } from '../fs/service.js'
import { parseSerenityBash } from './parse.js'
import { pathOperandsOf, translateCall, type SerenityBashIr } from './translate.js'
import { planSerenityCommand, type SerenityCommandPlan } from './plan.js'
import { isUncappedCommand, serenityBashHelpFor, serenityBashHelpText } from './registry.js'
import { capabilityHelpText } from './native.js'
import type { AttachmentImage } from '../attachment-image.js'

export const SERENITY_BASH_MAX_SCRIPT_BYTES = 8192
/** 单个流的字符上限（超出截尾并附 bash tool 同形截断提示） */
export const SERENITY_BASH_MAX_STREAM_CHARS = 32_000
/** 截断后完整输出的落点（相对 CCC 根；_tmp/ 按约定不进 git） */
export const SERENITY_BASH_OUTPUT_DIR = '_tmp/serenity-bash-out'

export interface SerenityBashOutcome {
  stdout: string
  stderr: string
  exitCode: number
  /** 带图的命令（当前是 diagram）附上的可取图片引用；无图省略该字段 */
  image?: AttachmentImage | null
}

export interface SerenityBashRunOptions {
  root: string
  safeModeOn?: boolean
  blacklist?: BlacklistRule[]
  trajectoryConstraint?: TrajectoryConstraint | null
  sessionId?: string
  /** 调用会话是 subagent 子会话（owner 2026-12-16：subagent 不得碰 trajectory 命令） */
  subagent?: boolean
}

/** 原生命令执行器：把一条已规划好的命令交给能力执行，返回给模型看的文本与可选图片（index.ts 注入） */
export type SerenityBashCommandRunner = (
  plan: SerenityCommandPlan,
) => Promise<string | { text: string; image?: AttachmentImage | null }>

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

interface ListEntryLite {
  name: string
  type?: string
  sizeHuman?: string
  mtime?: string
}

function renderTreeEntries(entries: readonly TreeEntryLite[], indent = ''): string[] {
  const lines: string[] = []
  for (const e of entries) {
    lines.push(`${indent}${e.name}${e.type === 'dir' ? '/' : ''}`)
    if (e.children !== undefined && e.children.length > 0) lines.push(...renderTreeEntries(e.children, `${indent}  `))
  }
  return lines
}

/** `ls -l` 一行：类型位 ＋ 大小（右对齐）＋ mtime（到分钟）＋ 名字；数据全部来自 `runCcFs('list')` 的 FileInfo */
function formatLongListEntry(e: ListEntryLite): string {
  const typeChar = e.type === 'dir' ? 'd' : e.type === 'symlink' ? 'l' : e.type === 'file' ? '-' : '?'
  const size = (e.sizeHuman ?? '?').padStart(8)
  const mtime = typeof e.mtime === 'string' && e.mtime.length >= 16
    ? e.mtime.slice(0, 16).replace('T', ' ')
    : '?'
  return `${typeChar} ${size} ${mtime} ${e.name}`
}

function outputStamp(): string {
  const d = new Date()
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}T${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

/**
 * 把完整流写到 CCC 内的临时文件，返回相对路径；写失败返回 null。
 * 落盘失败只让提示回落 `(unavailable)`，绝不让它盖住命令本身的结果。
 */
function spillFullOutput(root: string, text: string, stream: 'stdout' | 'stderr'): string | null {
  const relDir = SERENITY_BASH_OUTPUT_DIR
  try {
    mkdirSync(resolve(root, relDir), { recursive: true })
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const rel = `${relDir}/${outputStamp()}-${randomBytes(3).toString('hex')}-${stream}.txt`
      try {
        writeFileSync(resolve(root, rel), text, { encoding: 'utf-8', flag: 'wx' })
        return rel
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue
        return null
      }
    }
  } catch {
    /* 目录建不出来（磁盘/权限）→ 调用方回落 (unavailable) */
  }
  return null
}

/** 超 32 000 字符：保留尾部（不劈代理对），全文落盘并在提示里给出路径（与宿主 bash tool 同形） */
export function capStream(text: string, root: string, stream: 'stdout' | 'stderr' = 'stdout'): string {
  if (text.length <= SERENITY_BASH_MAX_STREAM_CHARS) return text
  const spill = spillFullOutput(root, text, stream)
  let tail = text.slice(text.length - SERENITY_BASH_MAX_STREAM_CHARS)
  const first = tail.charCodeAt(0)
  if (first >= 0xdc00 && first <= 0xdfff) tail = tail.slice(1)
  const notice = `[output truncated; full output: ${spill ?? '(unavailable)'}]`
  return tail.length === 0 ? notice : `${tail}${tail.endsWith('\n') ? '' : '\n'}${notice}`
}

function textOutcome(text: string, root: string): SerenityBashOutcome {
  return {
    stdout: capStream(text.length === 0 ? '' : text.endsWith('\n') ? text : `${text}\n`, root),
    stderr: '',
    exitCode: 0,
  }
}

function normaliseOutput(ir: SerenityBashIr, value: unknown, root: string): SerenityBashOutcome {
  switch (ir.op) {
    case 'exists': {
      const exists = value === 'true'
      return { stdout: '', stderr: '', exitCode: exists ? 0 : 1 }
    }
    case 'tree': {
      const entries = (value as { entries?: TreeEntryLite[] }).entries ?? []
      return textOutcome(['.', ...renderTreeEntries(entries)].join('\n'), root)
    }
    case 'find': {
      const matches = (value as { matches?: string[] }).matches ?? []
      return textOutcome(matches.join('\n'), root)
    }
    case 'rm': {
      const lines = String(value).split('\n')
      const errors = lines.filter((l) => l.startsWith('[SKIP]'))
      const okLines = lines.filter((l) => !l.startsWith('[SKIP]'))
      return {
        stdout: capStream(okLines.length > 0 ? `${okLines.join('\n')}\n` : '', root, 'stdout'),
        stderr: capStream(errors.length > 0 ? `${errors.join('\n')}\n` : '', root, 'stderr'),
        exitCode: errors.length > 0 ? 1 : 0,
      }
    }
    default:
      return textOutcome(typeof value === 'string' ? value : JSON.stringify(value), root)
  }
}

/** 内置 help（单条命令详情或总表）；`help` 恒可用、不经 commands 白名单；原生命令附能力文档（v1.158.0） */
function helpOutcome(target: string | undefined): SerenityBashOutcome {
  if (target === undefined) return { stdout: `${serenityBashHelpText()}\n`, stderr: '', exitCode: 0 }
  const text = serenityBashHelpFor(target)
  if (text === null) return fail(`UNSUPPORTED_COMMAND: unknown command: ${target}`, 127)
  const details = capabilityHelpText(target)
  return { stdout: `${text}${details === null ? '' : `\n\n${details}`}\n`, stderr: '', exitCode: 0 }
}

interface PreparedRun {
  root: string
  baseRel: string
  ir: SerenityBashIr
  commandName: string
  /** 路径守卫的单一咽喉：越界/凭据硬名单/治理文件/黑名单/写白名单 + symlink 逃逸；通过则回归一后的相对路径 */
  checkPath: (value: string, action: string) => SerenityBashOutcome | string
}

/** 原生命令规划出的子命令串（`commands` 白名单细粒度匹配用）；不可规划或无子命令 ⇒ undefined */
function plannedSubcommand(ir: SerenityBashIr): string | undefined {
  if (ir.op !== 'command') return undefined
  const planned = planSerenityCommand(ir.command, ir.args)
  return planned.ok ? planned.plan.subcommand : undefined
}

/** 校验、白名单与守卫闭包（同步与异步两个入口共用；无副作用） */
function preflight(
  script: string,
  options: SerenityBashRunOptions,
): { refused: SerenityBashOutcome } | { prepared: PreparedRun } {
  const root = resolve(options.root)
  if (Buffer.byteLength(script, 'utf8') > SERENITY_BASH_MAX_SCRIPT_BYTES) {
    return { refused: fail(`LIMIT_EXCEEDED: script exceeds ${SERENITY_BASH_MAX_SCRIPT_BYTES} bytes`, 2) }
  }
  const parsed = parseSerenityBash(script)
  if (!parsed.ok) {
    return { refused: fail(`${parsed.failure.code}: ${parsed.failure.message}`, 2) }
  }
  const call = parsed.call
  if (call.name === 'serenity_bash') {
    return {
      refused: fail(
        'UNSUPPORTED_COMMAND: do not prefix the command with the tool name "serenity_bash" — write the command itself, e.g. `msm <name>`',
        127,
      ),
    }
  }
  const translated = translateCall(call)
  if (!translated.ok) {
    const code = translated.failure.code === 'UNSUPPORTED_COMMAND' ? 127 : 2
    return { refused: fail(`${translated.failure.code}: ${translated.failure.message}`, code) }
  }
  const ir = translated.ir
  if (ir.op === 'help') return { refused: helpOutcome(ir.target) }

  // v1.152.0（owner 2026-12-16 令）：cwd 固定为 CCC 根（不接 workdir 参数）
  const base = root
  const safeModeOn = options.safeModeOn ?? isSafeModeOn(root)
  const blacklist = options.blacklist ?? readBlacklist(root)
  const trajectoryConstraint = options.trajectoryConstraint
    ?? (options.sessionId === undefined ? null : trajectoryConstraintForSession(root, options.sessionId))

  // v1.154.0（owner Q2）：轨迹命令级白名单（`commands`）—— 字段缺省 = 不收窄；显式 [] = 除 help 外全拒。
  // 2026-12-17 owner 令「轨迹权限控制要支持按 commands 控制」：条目可细到子动作（如 `browser shot`），
  // 命中任一即可 —— 整条命令名，或 `${call.name} ${规划出的 subcommand}`。
  const commandName = call.name
  const allowedCommands = trajectoryConstraint?.commands
  if (allowedCommands !== undefined && !allowedCommands.includes(commandName)) {
    const sub = plannedSubcommand(ir)
    if (sub === undefined || !allowedCommands.includes(`${commandName} ${sub}`)) {
      return { refused: fail(`COMMAND_DENIED: command "${commandName}" is not in this trajectory's commands whitelist`, 126) }
    }
  }

  // 2026-12-16（owner 令，subagent 能力定义 §6）：subagent 不得代表轨迹做任何事 ——
  // trajectory 整条命令对它禁用（含读动词：它用不上，少一条口径少一处漂）。
  if (options.subagent === true && commandName === 'trajectory') {
    return {
      refused: fail(
        'COMMAND_DENIED: a subagent cannot use the trajectory command — trajectory lifecycle and cross-trajectory messages belong to the parent trajectory',
        126,
      ),
    }
  }

  // 2026-12-18 owner 令：轨迹目录只能由 trajectory create 建，mkdir 不得在 AGENT_SESSIONS/ 下新建轨迹目录。
  if (ir.op === 'mkdir') {
    for (const target of ir.targets) {
      const refusal = trajectoryMkdirRefusal(root, target)
      if (refusal !== null) return { refused: fail(`COMMAND_DENIED: ${refusal}`, 126) }
    }
  }

  // pwd = 虚拟 cwd（固定 = CCC 根）
  if (ir.op === 'root') return { refused: { stdout: `${base}\n`, stderr: '', exitCode: 0 } }

  const checkPath = (value: string, action: string): SerenityBashOutcome | string => {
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
      action,
      trajectoryConstraint,
    })
    if (decision.deny !== undefined) return fail(`PATH_DENIED: ${decision.deny}`, 126)
    const escapedTo = realTargetInsideRoot(root, abs)
    if (escapedTo !== null) return fail(`PATH_DENIED: path "${value}" resolves via symlink to "${escapedTo}" outside the CCC root`, 126)
    return relative(root, abs) || '.'
  }

  return { prepared: { root, baseRel: relative(root, base) || '.', ir, commandName, checkPath } }
}

/** 内建文件命令：路径操作数在进入执行前逐条过守卫（单一咽喉），再落 `runCcFs` */
function executeFs(run: PreparedRun): SerenityBashOutcome {
  const { root, baseRel, ir, commandName, checkPath } = run
  const checked = new Map<string, string>()
  const operands = pathOperandsOf(ir)
  for (const operand of operands) {
    const relOrFail = checkPath(operand, commandName)
    if (typeof relOrFail !== 'string') return relOrFail
    checked.set(operand, relOrFail)
  }
  const rel = (value: string): string => checked.get(value)!

  if (ir.op === 'list') return executeList(run, rel)

  let ccfs: CcFsArgs
  switch (ir.op) {
    case 'resolve':
      ccfs = { action: 'resolve', path: rel(ir.target) }
      break
    case 'exists':
      ccfs = { action: 'exists', path: rel(ir.target) }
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
  return normaliseOutput(ir, value, root)
}

function listEntries(root: string, relPath: string): ListEntryLite[] {
  const value = runCcFs(root, { action: 'list', path: relPath })
  return (value as { entries?: ListEntryLite[] }).entries ?? []
}

/**
 * `ls [-l] [path]...`：目录列条目，文件登记它自己；多个操作数且其中含目录时给块头 `<operand>:`。
 * 条目元数据一律从 `runCcFs('list')` 取（本文件不另算大小/mtime，免得两份格式漂）。
 */
function executeList(run: PreparedRun, rel: (value: string) => string): SerenityBashOutcome {
  const { root, ir } = run
  if (ir.op !== 'list') return fail('UNSUPPORTED_COMMAND: unreachable', 127)
  const listed = ir.targets.length === 0 ? ['.'] : ir.targets
  const blocks: string[] = []
  for (const operand of listed) {
    const relPath = rel(operand)
    const absPath = resolve(root, relPath)
    let isDir: boolean
    try {
      isDir = statSync(absPath).isDirectory()
    } catch {
      return fail(`COMMAND_FAILED: ls: path "${operand}" does not exist`, 1)
    }
    try {
      let lines: string[]
      if (isDir) {
        lines = listEntries(root, relPath).map((e) => (ir.long === true ? formatLongListEntry(e) : e.name))
      } else {
        const found = listEntries(root, dirname(relPath) || '.').find((e) => e.name === basename(absPath))
        const entry: ListEntryLite = { ...(found ?? {}), name: operand }
        lines = [ir.long === true ? formatLongListEntry(entry) : operand]
      }
      const head = listed.length > 1 && isDir ? `${operand}:\n` : ''
      blocks.push(`${head}${lines.join('\n')}`)
    } catch (error) {
      return fail(`COMMAND_FAILED: ${error instanceof Error ? error.message : String(error)}`, 1)
    }
  }
  return textOutcome(blocks.join('\n'), root)
}

/** 同步入口（内建文件命令；原生命令需走 `runSerenityBashAsync`） */
export function runSerenityBash(script: string, options: SerenityBashRunOptions): SerenityBashOutcome {
  const pre = preflight(script, options)
  if ('refused' in pre) return pre.refused
  if (pre.prepared.ir.op === 'command') {
    return fail(`COMMAND_FAILED: "${pre.prepared.ir.command}" is a native command and needs the async tool entry`, 1)
  }
  return executeFs(pre.prepared)
}

/** 异步入口（文件命令 ＋ 原生命令）：原生命令的写动作先按 action=`<命令> <子命令>` 逐路径过守卫，再交给注入的执行器 */
export async function runSerenityBashAsync(
  script: string,
  options: SerenityBashRunOptions,
  runCommand: SerenityBashCommandRunner,
): Promise<SerenityBashOutcome> {
  const pre = preflight(script, options)
  if ('refused' in pre) return pre.refused
  const run = pre.prepared
  if (run.ir.op !== 'command') return executeFs(run)

  const planned = planSerenityCommand(run.ir.command, run.ir.args)
  if (!planned.ok) return fail(`INVALID_ARGS: ${planned.message}`, 2)
  const plan = planned.plan
  const writeAction = plan.writeAction
  if (writeAction !== undefined) {
    for (const path of plan.guardPaths) {
      const relOrFail = run.checkPath(path, writeAction)
      if (typeof relOrFail !== 'string') return relOrFail
    }
  }
  let result: string | { text: string; image?: AttachmentImage | null }
  try {
    result = await runCommand(plan)
  } catch (error) {
    return fail(`COMMAND_FAILED: ${error instanceof Error ? error.message : String(error)}`, 1)
  }
  const text = typeof result === 'string' ? result : result.text
  const image = typeof result === 'string' ? null : (result.image ?? null)
  const body = text.length === 0 || text.endsWith('\n') ? text : `${text}\n`
  return {
    // 内部方法文档（praxis）不截断：截了就只能读尾部，EAP 这类整篇方法要读全（owner 2026-12-16）
    stdout: isUncappedCommand(run.ir.command) ? body : capStream(body, run.root, 'stdout'),
    stderr: '',
    exitCode: 0,
    ...(image === null ? {} : { image }),
  }
}
