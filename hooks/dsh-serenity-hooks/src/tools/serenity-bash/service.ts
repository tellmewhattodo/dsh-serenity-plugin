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
import { trajectoryConstraintForSession, trajectoryCodeForSession, type TrajectoryConstraint } from '../../trajectory/policy/profile.js'
import { isImWiredTrajectory } from '../../im/channels.js'
import { isEmailWiredTrajectory } from '../../email/bridge.js'
import { trajectoryMkdirRefusal } from '../../trajectory/core.js'
import { decideGuard } from '../../seams/guards.js'
import { runCcFs, runCcFsAsync, type CcFsArgs } from '../fs/service.js'
import { parseSerenityBash } from './parse.js'
import { pathOperandsOf, translateCall, type SerenityBashIr } from './translate.js'
import { planSerenityCommand, type SerenityCommandPlan } from './plan.js'
import { isUncappedCommand, serenityBashHelpFor, serenityBashHelpText } from './registry.js'
import { SEARCH_TIMEOUT_EXIT_CODE, SearchTimeoutError } from './search-timeout.js'
import { capabilityHelpText } from './native.js'
import type { AttachmentImage } from '../attachment-image.js'

export const SERENITY_BASH_MAX_SCRIPT_BYTES = 8192
/** 单个流的字符上限（超出截尾并附 bash tool 同形截断提示） */
export const SERENITY_BASH_MAX_STREAM_CHARS = 32_000
/** 截断后完整输出的落点（相对 CCC 根；_tmp/ 按约定不进 git） */
export const SERENITY_BASH_OUTPUT_DIR = '_tmp/serenity-bash-out'
/** 一次调用最多带回的图片张数（diagram / browser shot 每条至多一张） */
export const SERENITY_BASH_MAX_IMAGES = 8

/** 单条命令的结果 */
export interface SerenityBashCommandOutcome {
  command: string
  stdout: string
  stderr: string
  exitCode: number
}

export interface SerenityBashOutcome {
  stdout: string
  stderr: string
  exitCode: number
  /** 带图的命令（diagram / browser shot）附上的可取图片引用；无图省略该字段 */
  image?: AttachmentImage | null
  /** 多命令（commands.length > 1）时逐条结果，按执行顺序；单命令不出现该字段（保持旧形状） */
  results?: SerenityBashCommandOutcome[]
  /** 多命令出图时收集到的全部图片（按执行顺序，最多 SERENITY_BASH_MAX_IMAGES 张） */
  images?: AttachmentImage[]
  /** 超出上限被省略的图片张数（仅多命令） */
  imagesOmitted?: number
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
) => Promise<string | { text: string; image?: AttachmentImage | null; exitCode?: number }>

/** 单条命令的输出渲染：与 dsh-tool-bash 的 renderResult 同形（stdout → [stderr] 段 → 标记行） */
function renderSingleOutcome(outcome: { stdout: string; stderr: string; exitCode: number }): string {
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

/**
 * 整次调用的渲染：单条命令与旧格式逐字一致；多条命令按输入顺序，每条带 `$ <命令>` 段头
 * 并保留它的全部输出（stdout / [stderr] / [exit code]）。
 */
export function renderSerenityBashOutcome(outcome: SerenityBashOutcome): string {
  const results = outcome.results
  if (results === undefined) return renderSingleOutcome(outcome)
  const blocks = results.map((r) => {
    const body = renderSingleOutcome(r)
    return `$ ${r.command}\n${body.endsWith('\n') ? body : `${body}\n`}`
  })
  if (outcome.imagesOmitted !== undefined && outcome.imagesOmitted > 0) {
    blocks.push(`[${outcome.imagesOmitted} more image(s) omitted]\n`)
  }
  return blocks.join('')
}

function fail(message: string, exitCode = 2): SerenityBashOutcome {
  return { stdout: '', stderr: `serenity_bash: ${message}`, exitCode }
}

/** 文件命令失败 → 超时单独给 124 ＋ TIMEOUT 文案，其余保持 COMMAND_FAILED */
function fsFailure(error: unknown): SerenityBashOutcome {
  if (error instanceof SearchTimeoutError) return fail(error.message, SEARCH_TIMEOUT_EXIT_CODE)
  return fail(`COMMAND_FAILED: ${error instanceof Error ? error.message : String(error)}`, 1)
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
  /** fs 命令：preflight 阶段已过守卫的操作数 → 相对路径（executeFs 不再二次判） */
  checked?: Map<string, string>
}

type PreparedStep =
  | { kind: 'result'; command: string; outcome: SerenityBashOutcome }
  | { kind: 'fs'; command: string; run: PreparedRun }
  | { kind: 'native'; command: string; run: PreparedRun; plan: SerenityCommandPlan }

/** 原生命令规划出的子命令串（`commands` 白名单细粒度匹配用）；不可规划或无子命令 ⇒ undefined */
function plannedSubcommand(ir: SerenityBashIr): string | undefined {
  if (ir.op !== 'command') return undefined
  const planned = planSerenityCommand(ir.command, ir.args)
  return planned.ok ? planned.plan.subcommand : undefined
}

/**
 * 校验、白名单与守卫闭包（同步与异步两个入口共用；无副作用）。
 * 逐条预检：某一条不过 ⇒ 该条以错误 outcome 返回，其余条照常执行（单条失败不影响整体）。
 * 只有调用级参数（空数组 / 非字符串条目 / 总字节超限）才整次拒绝。
 */
function preflight(
  commands: readonly string[],
  options: SerenityBashRunOptions,
): { refused: SerenityBashOutcome } | { prepared: PreparedStep[] } {
  const root = resolve(options.root)
  const total = commands.length
  if (total === 0) return { refused: fail('INVALID_ARGS: expected at least one command', 2) }
  let totalBytes = 0
  for (const command of commands) {
    if (typeof command !== 'string' || command.trim().length === 0) {
      return { refused: fail('INVALID_ARGS: expected a non-empty command string', 2) }
    }
    totalBytes += Buffer.byteLength(command, 'utf8')
  }
  if (totalBytes > SERENITY_BASH_MAX_SCRIPT_BYTES) {
    return { refused: fail(`LIMIT_EXCEEDED: commands exceed ${SERENITY_BASH_MAX_SCRIPT_BYTES} bytes`, 2) }
  }

  // v1.152.0（owner 2026-12-16 令）：cwd 固定为 CCC 根（不接 workdir 参数）
  const base = root
  const safeModeOn = options.safeModeOn ?? isSafeModeOn(root)
  const blacklist = options.blacklist ?? readBlacklist(root)
  const trajectoryConstraint = options.trajectoryConstraint
    ?? (options.sessionId === undefined ? null : trajectoryConstraintForSession(root, options.sessionId))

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

  const prepared: PreparedStep[] = []
  for (let index = 0; index < total; index += 1) {
    const command = commands[index]!
    // 多命令时给被拒消息标出是哪一条（单命令保持旧文案）
    const indexed = (outcome: SerenityBashOutcome): SerenityBashOutcome => {
      if (total <= 1) return outcome
      const prefix = 'serenity_bash: '
      if (!outcome.stderr.startsWith(prefix)) return outcome
      return { ...outcome, stderr: `${prefix}commands[${index}]: ${outcome.stderr.slice(prefix.length)}` }
    }

    const parsed = parseSerenityBash(command)
    if (!parsed.ok) {
      prepared.push({ kind: 'result', command, outcome: indexed(fail(`${parsed.failure.code}: ${parsed.failure.message}`, 2)) })
      continue
    }
    const call = parsed.call
    if (call.name === 'serenity_bash') {
      prepared.push({
        kind: 'result',
        command,
        outcome: indexed(fail(
          'UNSUPPORTED_COMMAND: do not prefix the command with the tool name "serenity_bash" — write the command itself, e.g. `msm <name>`',
          127,
        )),
      })
      continue
    }
    const translated = translateCall(call)
    if (!translated.ok) {
      const code = translated.failure.code === 'UNSUPPORTED_COMMAND' ? 127 : 2
      prepared.push({ kind: 'result', command, outcome: indexed(fail(`${translated.failure.code}: ${translated.failure.message}`, code)) })
      continue
    }
    const ir = translated.ir
    if (ir.op === 'help') {
      prepared.push({ kind: 'result', command, outcome: helpOutcome(ir.target) })
      continue
    }

    // v1.154.0（owner Q2）：轨迹命令级白名单（`commands`）—— 字段缺省 = 不收窄；显式 [] = 除 help 外全拒。
    // 2026-12-17 owner 令「轨迹权限控制要支持按 commands 控制」：条目可细到子动作（如 `browser shot`），
    // 命中任一即可 —— 整条命令名，或 `${call.name} ${规划出的 subcommand}`。
    const commandName = call.name
    const allowedCommands = trajectoryConstraint?.commands
    if (allowedCommands !== undefined && !allowedCommands.includes(commandName)) {
      const sub = plannedSubcommand(ir)
      if (sub === undefined || !allowedCommands.includes(`${commandName} ${sub}`)) {
        prepared.push({ kind: 'result', command, outcome: indexed(fail(`COMMAND_DENIED: command "${commandName}" is not in this trajectory's commands whitelist`, 126)) })
        continue
      }
    }

    // 2026-12-16（owner 令，subagent 能力定义 §6）：subagent 不得代表轨迹做任何事 ——
    // trajectory 整条命令对它禁用（含读动词：它用不上，少一条口径少一处漂）。
    if (options.subagent === true && commandName === 'trajectory') {
      prepared.push({
        kind: 'result',
        command,
        outcome: indexed(fail(
          'COMMAND_DENIED: a subagent cannot use the trajectory command — trajectory lifecycle and cross-trajectory messages belong to the parent trajectory',
          126,
        )),
      })
      continue
    }

    // 2026-12-18 owner 令：轨迹目录只能由 trajectory create 建，mkdir 不得在 AGENT_SESSIONS/ 下新建轨迹目录。
    if (ir.op === 'mkdir') {
      let refused: SerenityBashOutcome | null = null
      for (const target of ir.targets) {
        const refusal = trajectoryMkdirRefusal(root, target)
        if (refusal !== null) {
          refused = indexed(fail(`COMMAND_DENIED: ${refusal}`, 126))
          break
        }
      }
      if (refused !== null) {
        prepared.push({ kind: 'result', command, outcome: refused })
        continue
      }
    }

    // pwd = 虚拟 cwd（固定 = CCC 根）
    if (ir.op === 'root') {
      prepared.push({ kind: 'result', command, outcome: { stdout: `${base}\n`, stderr: '', exitCode: 0 } })
      continue
    }

    const run: PreparedRun = { root, baseRel: relative(root, base) || '.', ir, commandName, checkPath }

    if (ir.op === 'command') {
      const planned = planSerenityCommand(ir.command, ir.args)
      if (!planned.ok) {
        prepared.push({
          kind: 'result',
          command,
          outcome: indexed(fail(`${planned.code ?? 'INVALID_ARGS'}: ${planned.message}`, planned.exitCode ?? 2)),
        })
        continue
      }
      const plan = planned.plan
      // 2026-12-21：im-bridge 并入原生命令后，保留「只有 IM 接线轨迹能用」的判据（原独立工具的可见性门）。
      if (ir.command === 'im-bridge') {
        const wired = options.sessionId !== undefined
          && isImWiredTrajectory(root, trajectoryCodeForSession(root, options.sessionId))
        if (!wired) {
          prepared.push({
            kind: 'result',
            command,
            outcome: indexed(fail(
              'COMMAND_DENIED: im-bridge is only available to IM-wired trajectories (declare im.account in trajectory.yaml in the trajectory directory — legacy im-account file still read — or add this trajectory to legacy im.routes)',
              126,
            )),
          })
          continue
        }
      }
      if (ir.command === 'email-bridge') {
        const wired = options.sessionId !== undefined
          && isEmailWiredTrajectory(root, trajectoryCodeForSession(root, options.sessionId))
        if (!wired) {
          prepared.push({
            kind: 'result',
            command,
            outcome: indexed(fail(
              'COMMAND_DENIED: email-bridge is only available to email-wired trajectories (declare email.account in trajectory.yaml in the trajectory directory — legacy email-account file still read — or add this trajectory to legacy email.routes)',
              126,
            )),
          })
          continue
        }
      }
      // 2026-12-21：只读原生命令（read / grep / read_image / im-bridge 的 file）也走同一路径守卫；
      // 写动作仍按 writeAction 判写类语义，只读按命令名判（decideGuard 的 isWriteTool 会分开）。
      if (plan.guardPaths.length > 0) {
        const action = plan.writeAction ?? plan.command
        let blocked: SerenityBashOutcome | null = null
        for (const path of plan.guardPaths) {
          const relOrFail = checkPath(path, action)
          if (typeof relOrFail !== 'string') { blocked = relOrFail; break }
        }
        if (blocked !== null) {
          prepared.push({ kind: 'result', command, outcome: indexed(blocked) })
          continue
        }
      }
      prepared.push({ kind: 'native', command, run, plan })
      continue
    }

    // fs 命令的路径操作数在预检阶段全部过守卫（执行阶段不再能因路径被拒半路停下）
    const checked = new Map<string, string>()
    let blocked: SerenityBashOutcome | null = null
    for (const operand of pathOperandsOf(ir)) {
      const relOrFail = checkPath(operand, commandName)
      if (typeof relOrFail !== 'string') { blocked = relOrFail; break }
      checked.set(operand, relOrFail)
    }
    if (blocked !== null) {
      prepared.push({ kind: 'result', command, outcome: indexed(blocked) })
      continue
    }
    run.checked = checked
    prepared.push({ kind: 'fs', command, run })
  }
  return { prepared }
}

type FsPlan =
  | { outcome: SerenityBashOutcome }
  | { ccfs: CcFsArgs; root: string; ir: SerenityBashIr }

/** 内建文件命令的参数装配（路径操作数已在 preflight 过守卫）；同步/异步执行器共用 */
function planFs(run: PreparedRun): FsPlan {
  const { root, baseRel, ir, checked } = run
  if (checked === undefined) return { outcome: fail('UNSUPPORTED_COMMAND: unreachable', 127) }
  const rel = (value: string): string => checked.get(value)!

  if (ir.op === 'list') return { outcome: executeList(run, rel) }

  let ccfs: CcFsArgs
  switch (ir.op) {
    case 'resolve':
      ccfs = { action: 'resolve', path: rel(ir.target) }
      break
    case 'exists': {
      const abs = resolve(root, rel(ir.target))
      let ok = existsSync(abs)
      if (ok && ir.kind === 'f') ok = statSync(abs).isFile()
      if (ok && ir.kind === 'd') ok = statSync(abs).isDirectory()
      return { outcome: normaliseOutput(ir, ok ? 'true' : 'false', root) }
    }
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
            return { outcome: fail(`COMMAND_FAILED: mkdir: parent directory does not exist: ${ir.targets[i]!} (use -p)`, 1) }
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
        ...(ir.type === undefined ? {} : { type: ir.type }),
        ...(ir.caseInsensitive === true ? { caseInsensitive: true } : {}),
        absolute: ir.absolute,
      }
      break
    default:
      return { outcome: fail('UNSUPPORTED_COMMAND: unreachable', 127) }
  }
  return { ccfs, root, ir }
}

/** 内建文件命令（同步入口）：路径操作数已在 preflight 过守卫（`run.checked`），这里只落 `runCcFs` */
function executeFs(run: PreparedRun): SerenityBashOutcome {
  const p = planFs(run)
  if ('outcome' in p) return p.outcome
  let value: unknown
  try {
    value = runCcFs(p.root, p.ccfs)
  } catch (error) {
    return fsFailure(error)
  }
  return normaliseOutput(p.ir, value, p.root)
}

/** 内建文件命令（异步入口，真实工具路径）：重 IO 动作走 runCcFsAsync，不阻塞宿主事件循环 */
async function executeFsAsync(run: PreparedRun): Promise<SerenityBashOutcome> {
  const p = planFs(run)
  if ('outcome' in p) return p.outcome
  let value: unknown
  try {
    value = await runCcFsAsync(p.root, p.ccfs)
  } catch (error) {
    return fsFailure(error)
  }
  return normaliseOutput(p.ir, value, p.root)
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

/** 逐条结果 → 整次调用的 outcome；单条命令原样返回（旧形状零回归） */
function aggregateOutcomes(
  entries: ReadonlyArray<{ command: string; outcome: SerenityBashOutcome }>,
): SerenityBashOutcome {
  if (entries.length === 1) return entries[0]!.outcome
  const results: SerenityBashCommandOutcome[] = entries.map(({ command, outcome }) => ({
    command,
    stdout: outcome.stdout,
    stderr: outcome.stderr,
    exitCode: outcome.exitCode,
  }))
  const images: AttachmentImage[] = []
  let imagesOmitted = 0
  for (const { outcome } of entries) {
    const image = outcome.image
    if (image === undefined || image === null) continue
    if (images.length < SERENITY_BASH_MAX_IMAGES) images.push(image)
    else imagesOmitted += 1
  }
  return {
    stdout: '',
    stderr: '',
    exitCode: entries[entries.length - 1]!.outcome.exitCode,
    results,
    ...(images.length > 0 ? { images } : {}),
    ...(imagesOmitted > 0 ? { imagesOmitted } : {}),
  }
}

/** 同步入口（内建文件命令；原生命令需走 `runSerenityBashAsync`） */
export function runSerenityBash(commands: readonly string[], options: SerenityBashRunOptions): SerenityBashOutcome {
  const pre = preflight(commands, options)
  if ('refused' in pre) return pre.refused
  for (const step of pre.prepared) {
    if (step.kind === 'native') {
      return fail(`COMMAND_FAILED: "${step.command}" is a native command and needs the async tool entry`, 1)
    }
  }
  const entries: Array<{ command: string; outcome: SerenityBashOutcome }> = []
  for (const step of pre.prepared) {
    if (step.kind === 'result') entries.push({ command: step.command, outcome: step.outcome })
    else if (step.kind === 'fs') entries.push({ command: step.command, outcome: executeFs(step.run) })
    else return fail(`COMMAND_FAILED: "${step.command}" is a native command and needs the async tool entry`, 1)
  }
  return aggregateOutcomes(entries)
}

/** 异步入口（文件命令 ＋ 原生命令）：原生命令的写动作已在 preflight 按 action=`<命令> <子命令>` 逐路径过守卫 */
export async function runSerenityBashAsync(
  commands: readonly string[],
  options: SerenityBashRunOptions,
  runCommand: SerenityBashCommandRunner,
): Promise<SerenityBashOutcome> {
  const pre = preflight(commands, options)
  if ('refused' in pre) return pre.refused
  const entries: Array<{ command: string; outcome: SerenityBashOutcome }> = []
  for (const step of pre.prepared) {
    if (step.kind === 'result') {
      entries.push({ command: step.command, outcome: step.outcome })
      continue
    }
    if (step.kind === 'fs') {
      entries.push({ command: step.command, outcome: await executeFsAsync(step.run) })
      continue
    }
    let outcome: SerenityBashOutcome
    try {
      const result = await runCommand(step.plan)
      const text = typeof result === 'string' ? result : result.text
      const image = typeof result === 'string' ? null : (result.image ?? null)
      const exitCode = typeof result === 'string' ? 0 : (result.exitCode ?? 0)
      const body = text.length === 0 || text.endsWith('\n') ? text : `${text}\n`
      outcome = {
        // 内部方法文档（praxis）不截断：截了就只能读尾部，EAP 这类整篇方法要读全（owner 2026-12-16）
        stdout: isUncappedCommand(step.plan.command) ? body : capStream(body, step.run.root, 'stdout'),
        stderr: '',
        exitCode,
        ...(image === null ? {} : { image }),
      }
    } catch (error) {
      outcome = error instanceof SearchTimeoutError
        ? fail(error.message, SEARCH_TIMEOUT_EXIT_CODE)
        : fail(`COMMAND_FAILED: ${error instanceof Error ? error.message : String(error)}`, 1)
    }
    entries.push({ command: step.command, outcome })
  }
  return aggregateOutcomes(entries)
}
