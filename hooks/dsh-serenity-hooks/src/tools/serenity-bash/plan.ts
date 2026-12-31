/**
 * serenity_bash 的命令规划器（v1.155.0 起；v1.158.0 起产出**原生命令**的参数对象）：
 * shell 字面量 → 能力 `run` 吃的参数对象。
 * 只做**语法解析与映射**（纯函数，可单测）；执行在 `native.ts`（直接调能力的 `run`，不经工具对象）。
 */

import { parseArgs } from './translate.js'
import { SERENITY_BASH_COMMAND_NAMES, serenityBashUsage } from './registry.js'
import { SLOT_ACTIONS } from '../../browser/actions.js'
import { IM_BRIDGE_ACTIONS } from '../../im/channels.js'
import { EMAIL_BRIDGE_ACTIONS } from '../../email/bridge.js'
import { SIDECAR_ACTIONS } from '../sidecar.js'
import { RELAY_ACTIONS } from '../../relay/types.js'
import { MAX_SLEEP_SECONDS, parseSleepSeconds } from '../sleep.js'
import { isAbsolute } from 'node:path'

export interface SerenityCommandPlan {
  /** 原生命令名（与 `native.ts` 的 SERENITY_CAPABILITIES 键同名） */
  readonly command: string
  readonly args: Record<string, unknown>
  /** 写动作守卫 key（`<命令> <子命令>`）；只读或没有写守卫 → undefined */
  readonly writeAction?: string
  /** 需要过写守卫的路径操作数 */
  readonly guardPaths: readonly string[]
  /** 该子命令名（用于错误提示与回执） */
  readonly subcommand: string
}

export type SerenityCommandPlanOutcome =
  | { ok: true; plan: SerenityCommandPlan }
  | { ok: false; message: string; code?: string; exitCode?: number }

function invalid(message: string, opts: { code?: string; exitCode?: number } = {}): SerenityCommandPlanOutcome {
  return { ok: false, message, ...(opts.code === undefined ? {} : { code: opts.code }), ...(opts.exitCode === undefined ? {} : { exitCode: opts.exitCode }) }
}

/** usage 提示一律取注册表（单一真相源，⛔ 不在这里手写第二份用法） */
function usageOf(name: string): string {
  return serenityBashUsage(name) ?? name
}

function strFlag(flags: Map<string, string | true>, name: string): string | undefined {
  const v = flags.get(name)
  return typeof v === 'string' ? v : undefined
}

function parseIntStrict(value: string): number | null {
  if (!/^-?\d+$/.test(value)) return null
  const n = Number(value)
  return Number.isSafeInteger(n) ? n : null
}

interface FileListProblem {
  message: string
  code: string
  exitCode: number
}

/**
 * Static checks for `container_git commit|preview --files` (the git capability repeats the
 * fs-level containment check). Exit codes follow the selective-commit contract:
 * 1 = user input (aggregate/glob entry), 3 = path escape.
 */
function validateGitFileList(files: string[], allowAbs: boolean): FileListProblem | null {
  if (files.length === 0) {
    return { message: 'container_git: --files requires a non-empty comma-separated list', code: 'INVALID_FILES', exitCode: 1 }
  }
  for (const raw of files) {
    const f = raw.trim()
    if (f === '.' || f === './' || f.startsWith('-') || /[*?[\]]/.test(f)) {
      return {
        message: `container_git: --files must be an explicit file list (rejected aggregate/glob entry: ${raw})`,
        code: 'AGGREGATE_ENTRY',
        exitCode: 1,
      }
    }
    if (f.includes('..')) {
      return { message: `container_git: path "${raw}" contains '..' (path escape rejected)`, code: 'PATH_ESCAPE', exitCode: 3 }
    }
    if (isAbsolute(f) && !allowAbs) {
      return { message: `container_git: absolute path rejected: ${raw} (pass --allow-abs if intended)`, code: 'ABSOLUTE_PATH', exitCode: 3 }
    }
  }
  return null
}

/** grep 数值选项：返回数字 / undefined（未给）/ 错误串（给了但不合法） */
function grepNumFlag(
  flags: Map<string, string | true>,
  names: readonly string[],
  label: string,
  min: number,
  max: number,
): number | undefined | string {
  let raw: string | undefined
  for (const name of names) {
    const v = strFlag(flags, name)
    if (v !== undefined) raw = v
  }
  if (raw === undefined) return undefined
  const n = parseIntStrict(raw)
  if (n === null || n < min || n > max) {
    return `${label} must be an integer between ${min} and ${max} (got: ${raw})`
  }
  return n
}

/** grep 选项表：与 GNU grep 同名的常用选项（-E/-G/-n/-r/-H/-I 等为已接受的对齐项） */
const GREP_BOOL_FLAGS = [
  '-i', '--ignore-case', '-y',
  '-v', '--invert-match',
  '-c', '--count',
  '-l', '--files-with-matches',
  '-L', '--files-without-match',
  '-n', '--line-number',
  '-r', '-R', '--recursive', '--dereference-recursive',
  '-h', '--no-filename',
  '-H', '--with-filename',
  '-q', '--quiet', '--silent',
  '-o', '--only-matching',
  '-w', '--word-regexp',
  '-x', '--line-regexp',
  '-E', '--extended-regexp',
  '-F', '--fixed-strings',
  '-G', '--basic-regexp',
  '-a', '--text',
  '-I',
  '-s', '--no-messages',
  '--all',
] as const

const GREP_VALUE_FLAGS = [
  '-m', '--max-count',
  '-A', '--after-context',
  '-B', '--before-context',
  '-C', '--context',
  '--max',
  '--binary-files',
] as const

const GREP_REPEAT_FLAGS = ['-e', '--regexp', '--include', '--exclude', '--exclude-dir'] as const

const DASHBOARD_ACTIONS = ['health', 'time', 'diag'] as const
const PRAXIS_SECTIONS = ['eap', 'neat', 'cce', 'ontology'] as const
const ONTOLOGY_COMMANDS = ['init', 'check', 'explain', 'verify', 'review', 'compliance', 'viz'] as const
const GIT_ACTIONS = ['status', 'log', 'diff', 'commit', 'preview', 'merge', 'push', 'pull'] as const
const LOCALSTORE_ACTIONS = ['list', 'get', 'set', 'unset', 'show', 'doc'] as const
const SKILL_ACTIONS = ['guide', 'create', 'check', 'review', 'index', 'status'] as const
const TRAJECTORY_ACTIONS = ['list', 'show', 'create', 'use', 'rebuild', 'archive', 'uid', 'send-now', 'send-later', 'cro-guide', 'resident', 'sweep', 'validate', 'migrate'] as const
const ADMIN_DOMAINS = ['config', 'msm'] as const
const ADMIN_CONFIG_ACTIONS = ['docs', 'view', 'guide', 'validate', 'apply', 'list'] as const
const ADMIN_MSM_ACTIONS = ['register', 'deregister', 'check', 'guide', 'catalog', 'ccc-config'] as const

// `browser <action>` 的选项表（2026-12-17，browser_slot 并入 serenity_bash）
const BROWSER_BOOL_FLAGS = ['--wait', '--visual', '--all', '--accept'] as const
const BROWSER_VALUE_FLAGS = [
  '--slot', '--reason', '--url', '--target', '--match', '--js', '--out', '--name',
  '--text', '--xy', '--script', '--ref', '--value', '--key', '--to', '--for', '--from', '--prompt',
] as const
const BROWSER_NUMBER_FLAGS = ['--hold-for', '--scale', '--max', '--timeout', '--times', '--delta', '--steps', '--limit'] as const
const BROWSER_REPEAT_FLAGS = ['--earg', '--file'] as const

/** 命令行旗标 → 能力读的参数键（只有 `--hold-for` 与旧参数键不同名） */
function browserArgKey(flag: string): string {
  return flag === '--hold-for' ? 'holdFor' : flag.slice(2)
}

/**
 * 校验 `trajectory.json` 的 `commands` 白名单条目：命令名，或原生命令的 `<命令> <子命令>`。
 * 返回 null = 合法；否则返回一句人话（调用方拼上"commands \"<条目>\""）。
 */
export function checkCommandWhitelistEntry(entry: string): string | null {
  const parts = entry.trim().split(/\s+/)
  const name = parts[0] ?? ''
  if (name === '') return 'is empty'
  if (!SERENITY_BASH_COMMAND_NAMES.includes(name)) return 'is not a serenity_bash command (see `help`)'
  if (parts.length === 1) return null
  const sub = parts.slice(1).join(' ')
  const known = knownSubcommandsOf(name)
  if (known === null) return name === 'msm' ? null : `"${name}" takes no subcommands`
  return known.includes(sub) ? null : `subcommand "${sub}" is not a valid subcommand of ${name}`
}

/** 该原生命令的合法子命令串；null = 没有固定清单（msm 任意名 / 文件命令无子命令） */
function knownSubcommandsOf(command: string): readonly string[] | null {
  switch (command) {
    case 'dashboard': return DASHBOARD_ACTIONS
    case 'praxis': return PRAXIS_SECTIONS
    case 'ontology': return ONTOLOGY_COMMANDS
    case 'container_git': return GIT_ACTIONS
    case 'localstore': return LOCALSTORE_ACTIONS
    case 'skill': return SKILL_ACTIONS
    case 'trajectory': return TRAJECTORY_ACTIONS
    case 'browser': return SLOT_ACTIONS
    case 'im-bridge': return IM_BRIDGE_ACTIONS
    case 'email-bridge': return EMAIL_BRIDGE_ACTIONS
    case 'sidecar': return SIDECAR_ACTIONS
    case 'relay':
      return [
        ...RELAY_ACTIONS.filter((a) => a !== 'peer'),
        'peer add', 'peer revoke', 'peer rotate', 'peer list',
      ]
    case 'admin':
      return [
        ...ADMIN_CONFIG_ACTIONS.map((a) => `config ${a}`),
        ...ADMIN_MSM_ACTIONS.map((a) => `msm ${a}`),
      ]
    default: return null
  }
}

/** 该 flags 里有没有未声明的选项名（未声明的拼写错误不能被静默忽略） */
function unexpectedFlag(flags: Map<string, string | true>, allowed: readonly string[]): string | null {
  for (const k of flags.keys()) if (!allowed.includes(k)) return k
  return null
}

export function planSerenityCommand(command: string, args: string[]): SerenityCommandPlanOutcome {
  switch (command) {
    // ── dashboard ────────────────────────────────────────────────────────────
    case 'dashboard': {
      const p = parseArgs(args)
      if (typeof p === 'string') return invalid(`dashboard: ${p}`)
      if (p.positional.length > 1) return invalid('dashboard: usage: dashboard [health|time|diag]')
      const action = p.positional[0] ?? 'health'
      if (!(DASHBOARD_ACTIONS as readonly string[]).includes(action)) {
        return invalid(`dashboard: unknown action: ${action} (health|time|diag)`)
      }
      return { ok: true, plan: { command: 'dashboard', args: { action }, guardPaths: [], subcommand: action } }
    }
    // ── praxis ───────────────────────────────────────────────────────────────
    case 'praxis': {
      const p = parseArgs(args)
      if (typeof p === 'string') return invalid(`praxis: ${p}`)
      if (p.positional.length > 1) return invalid('praxis: usage: praxis [eap|neat|cce|ontology]')
      const section = p.positional[0]
      if (section !== undefined && !(PRAXIS_SECTIONS as readonly string[]).includes(section)) {
        return invalid(`praxis: unknown section: ${section} (eap|neat|cce|ontology)`)
      }
      return {
        ok: true,
        plan: {
          command: 'praxis',
          args: section === undefined ? {} : { section },
          guardPaths: [],
          subcommand: section ?? '(index)',
        },
      }
    }
    // ── ontology ─────────────────────────────────────────────────────────────
    case 'ontology': {
      const p = parseArgs(args, { bool: ['--png'], value: ['--level', '--template', '--skills', '--format'] })
      if (typeof p === 'string') return invalid(`ontology: ${p}`)
      const [sub, path, ...extra] = p.positional
      if (sub === undefined) return invalid('ontology: usage: ontology <init|check|explain|verify|review|compliance|viz> <file> [flags]')
      if (!(ONTOLOGY_COMMANDS as readonly string[]).includes(sub)) {
        return invalid(`ontology: unknown subcommand: ${sub} (init|check|explain|verify|review|compliance|viz)`)
      }
      if (path === undefined) return invalid('ontology: missing <file> (a .ttl file inside the CCC)')
      if (extra.length > 0) return invalid(`ontology: unexpected extra argument: ${extra[0]!}`)
      const a: Record<string, unknown> = { command: sub, path }
      const level = strFlag(p.flags, '--level'); if (level !== undefined) a.level = level
      const template = strFlag(p.flags, '--template'); if (template !== undefined) a.template = template
      const skills = strFlag(p.flags, '--skills'); if (skills !== undefined) a.skills = skills
      const format = strFlag(p.flags, '--format'); if (format !== undefined) a.format = format
      if (p.flags.has('--png')) a.png = true
      return {
        ok: true,
        plan: {
          command: 'ontology',
          args: a,
          ...(sub === 'init' ? { writeAction: 'ontology init', guardPaths: [path] } : { guardPaths: [] }),
          subcommand: sub,
        },
      }
    }
    // ── container_git（CCC 仓库操作；原 `git` 命令；2026-12-21 owner 令改名） ──────
    case 'container_git': {
      const sub = args[0]
      if (sub === undefined) return invalid(`container_git: usage: ${usageOf('container_git')}`)
      if (!(GIT_ACTIONS as readonly string[]).includes(sub)) {
        return invalid(`container_git: unknown subcommand: ${sub} (${GIT_ACTIONS.join('|')})`)
      }
      const rest = args.slice(1)
      switch (sub) {
        case 'status': {
          const p = parseArgs(rest, { bool: ['--short'] })
          if (typeof p === 'string') return invalid(`container_git status: ${p}`)
          if (p.positional.length > 0) return invalid('container_git status: usage: container_git status [--short]')
          const a: Record<string, unknown> = { action: 'status' }
          if (p.flags.has('--short')) a.short = true
          return { ok: true, plan: { command: 'container_git', args: a, guardPaths: [], subcommand: 'status' } }
        }
        case 'log': {
          const p = parseArgs(rest, { value: ['-n'] })
          if (typeof p === 'string') return invalid(`container_git log: ${p}`)
          if (p.positional.length > 1) return invalid('container_git log: usage: container_git log [n] | container_git log -n <n>')
          let count: number | undefined
          const rawN = strFlag(p.flags, '-n') ?? p.positional[0]
          if (rawN !== undefined) {
            const n = parseIntStrict(rawN)
            if (n === null) return invalid(`container_git log: count must be an integer (got: ${rawN})`)
            count = n
          }
          return {
            ok: true,
            plan: {
              command: 'container_git',
              args: count === undefined ? { action: 'log' } : { action: 'log', count },
              guardPaths: [],
              subcommand: 'log',
            },
          }
        }
        case 'diff': {
          const p = parseArgs(rest, { bool: ['--staged'], value: ['--ref'] })
          if (typeof p === 'string') return invalid(`container_git diff: ${p}`)
          if (p.positional.length > 1) return invalid('container_git diff: usage: container_git diff [path] [--staged] [--ref R]')
          const path = p.positional[0]
          const ref = strFlag(p.flags, '--ref')
          const a: Record<string, unknown> = { action: 'diff' }
          if (path !== undefined) a.path = path
          if (p.flags.has('--staged')) a.staged = true
          if (ref !== undefined) a.ref = ref
          return { ok: true, plan: { command: 'container_git', args: a, guardPaths: [], subcommand: 'diff' } }
        }
        case 'commit': {
          const p = parseArgs(rest, {
            bool: ['--no-push', '--allow-empty', '--allow-abs', '--dry-run', '--json', '--force-ignored'],
            value: ['-m', '--message'],
            repeat: ['--files'],
          })
          if (typeof p === 'string') return invalid(`container_git commit: ${p}`)
          const message = strFlag(p.flags, '-m') ?? strFlag(p.flags, '--message')
          if (message === undefined || message.trim() === '') return invalid('container_git commit: -m <message> is required')
          const paths = p.positional
          const rawFiles = p.repeated.get('--files') ?? []
          const files = rawFiles.flatMap((v) => v.split(',')).map((s) => s.trim()).filter((s) => s !== '')
          const a: Record<string, unknown> = { action: 'commit', message }
          if (p.flags.has('--no-push')) a.noPush = true
          if (p.flags.has('--allow-empty')) a.allowEmpty = true
          if (p.flags.has('--allow-abs')) a.allowAbs = true
          if (p.flags.has('--dry-run')) a.dryRun = true
          if (p.flags.has('--json')) a.json = true
          if (p.flags.has('--force-ignored')) a.forceIgnored = true
          let guardPaths: string[] = paths
          if (rawFiles.length > 0) {
            if (paths.length > 0) {
              return invalid('container_git commit: use either --files <list> or positional paths, not both')
            }
            const problem = validateGitFileList(files, p.flags.has('--allow-abs'))
            if (problem !== null) return invalid(problem.message, { code: problem.code, exitCode: problem.exitCode })
            a.files = files
            guardPaths = files
          } else if (paths.length > 0) {
            a.paths = paths
          }
          return {
            ok: true,
            plan: { command: 'container_git', args: a, writeAction: 'container_git commit', guardPaths, subcommand: 'commit' },
          }
        }
        case 'preview': {
          const p = parseArgs(rest, { bool: ['--force-ignored', '--allow-abs', '--json'], repeat: ['--files'] })
          if (typeof p === 'string') return invalid(`container_git preview: ${p}`)
          if (p.positional.length > 0) {
            return invalid('container_git preview: takes no positional arguments (use --files <list>)')
          }
          const rawFiles = p.repeated.get('--files') ?? []
          const files = rawFiles.flatMap((v) => v.split(',')).map((s) => s.trim()).filter((s) => s !== '')
          if (rawFiles.length === 0 || files.length === 0) {
            return invalid('container_git preview: --files <list> is required', { exitCode: 1 })
          }
          const problem = validateGitFileList(files, p.flags.has('--allow-abs'))
          if (problem !== null) return invalid(problem.message, { code: problem.code, exitCode: problem.exitCode })
          const a: Record<string, unknown> = { action: 'preview', files }
          if (p.flags.has('--force-ignored')) a.forceIgnored = true
          if (p.flags.has('--allow-abs')) a.allowAbs = true
          if (p.flags.has('--json')) a.json = true
          return {
            ok: true,
            plan: { command: 'container_git', args: a, guardPaths: files, subcommand: 'preview' },
          }
        }
        case 'merge': {
          const p = parseArgs(rest, {
            bool: ['--dry-run', '--no-managed-fix', '--yes', '-y', '--json'],
            value: ['--source'],
            repeat: ['--pick'],
          })
          if (typeof p === 'string') return invalid(`container_git merge: ${p}`)
          if (p.positional.length > 0) {
            return invalid(`container_git merge: unexpected argument: ${p.positional[0]} (merge only merges origin/<source> into the CCC root current branch)`)
          }
          const a: Record<string, unknown> = { action: 'merge' }
          const source = strFlag(p.flags, '--source')
          if (source !== undefined) a.source = source
          const pick = p.repeated.get('--pick')
          if (pick !== undefined) a.pick = pick
          if (p.flags.has('--dry-run')) a.dryRun = true
          if (p.flags.has('--no-managed-fix')) a.noManagedFix = true
          if (p.flags.has('--yes') || p.flags.has('-y')) a.yes = true
          if (p.flags.has('--json')) a.json = true
          return {
            ok: true,
            plan: { command: 'container_git', args: a, writeAction: 'container_git merge', guardPaths: [], subcommand: 'merge' },
          }
        }
        case 'push':
        case 'pull': {
          if (rest.length > 0) return invalid(`container_git ${sub}: takes no arguments`)
          return {
            ok: true,
            plan: {
              command: 'container_git',
              args: { action: sub },
              writeAction: `container_git ${sub}`,
              guardPaths: [],
              subcommand: sub,
            },
          }
        }
        default:
          return invalid(`container_git: unsupported subcommand: ${sub}`)
      }
    }
    // ── msm ──────────────────────────────────────────────────────────────────
    case 'msm': {
      if (args.length === 0) return { ok: true, plan: { command: 'msm', args: {}, guardPaths: [], subcommand: '(index)' } }
      if (args[0] === '--help' || args[0] === '-h') {
        const name = args[1]
        return {
          ok: true,
          plan: {
            command: 'msm',
            args: name === undefined ? { inspect: true } : { name, inspect: true },
            guardPaths: [],
            subcommand: '(help)',
          },
        }
      }
      const [name, ...rest] = args
      return {
        ok: true,
        plan: { command: 'msm', args: { name, args: rest }, guardPaths: [], subcommand: name! },
      }
    }
    // ── localstore ───────────────────────────────────────────────────────────
    case 'localstore': {
      const p = parseArgs(args, { value: ['--scope'] })
      if (typeof p === 'string') return invalid(`localstore: ${p}`)
      const [sub, name, value, ...extra] = p.positional
      if (sub === undefined) return invalid(`localstore: usage: ${usageOf('localstore')}`)
      if (!(LOCALSTORE_ACTIONS as readonly string[]).includes(sub)) {
        return invalid(`localstore: unknown subcommand: ${sub} (list|get|set|unset|show|doc)`)
      }
      if (extra.length > 0) return invalid(`localstore: unexpected extra argument: ${extra[0]!}`)
      const scope = strFlag(p.flags, '--scope')
      if (scope !== undefined && scope !== 'credential' && scope !== 'config') {
        return invalid(`localstore: --scope must be credential|config (got: ${scope})`)
      }
      const a: Record<string, unknown> = { action: sub }
      if (name !== undefined) a.name = name
      if (value !== undefined) a.value = value
      if (scope !== undefined) a.scope = scope
      const write = sub === 'set' || sub === 'unset'
      return {
        ok: true,
        plan: {
          command: 'localstore',
          args: a,
          ...(write ? { writeAction: `localstore ${sub}`, guardPaths: [] } : { guardPaths: [] }),
          subcommand: sub,
        },
      }
    }
    // ── skill ────────────────────────────────────────────────────────────────
    case 'skill': {
      const p = parseArgs(args)
      if (typeof p === 'string') return invalid(`skill: ${p}`)
      const [sub, name, ...extra] = p.positional
      if (sub === undefined) return invalid(`skill: usage: ${usageOf('skill')}`)
      if (!(SKILL_ACTIONS as readonly string[]).includes(sub)) {
        return invalid(`skill: unknown subcommand: ${sub} (guide|create|check|review|index|status)`)
      }
      if (extra.length > 0) return invalid(`skill: unexpected extra argument: ${extra[0]!}`)
      const needName = sub === 'create' || sub === 'check' || sub === 'review' || sub === 'index'
      if (needName && name === undefined) return invalid(`skill ${sub}: <name> is required`)
      const a: Record<string, unknown> = { action: sub }
      if (name !== undefined) a.name = name
      return {
        ok: true,
        plan: {
          command: 'skill',
          args: a,
          ...(sub === 'create'
            ? { writeAction: 'skill create', guardPaths: name === undefined ? [] : [`.opencode/skills/${name}`] }
            : { guardPaths: [] }),
          subcommand: sub,
        },
      }
    }
    // ── trajectory ───────────────────────────────────────────────────────────
    case 'trajectory': {
      const sub = args[0]
      if (sub === undefined) {
        return invalid(`trajectory: usage: ${usageOf('trajectory')}`)
      }
      if (!(TRAJECTORY_ACTIONS as readonly string[]).includes(sub)) {
        return invalid(`trajectory: unknown subcommand: ${sub} (${TRAJECTORY_ACTIONS.join('|')})`)
      }
      const p = parseArgs(args.slice(1), {
        bool: ['--force', '--dry-run', '--reply-requested', '--all'],
        value: ['--name', '--id', '--desc', '--issue', '--goal', '--note', '--target', '--at', '--message'],
      })
      if (typeof p === 'string') return invalid(`trajectory ${sub}: ${p}`)
      const pos = p.positional
      const a: Record<string, unknown> = { action: sub }
      const setIf = (key: string, v: string | undefined): void => { if (v !== undefined) a[key] = v }
      setIf('name', strFlag(p.flags, '--name'))
      setIf('id', strFlag(p.flags, '--id'))
      setIf('desc', strFlag(p.flags, '--desc'))
      setIf('issue', strFlag(p.flags, '--issue'))
      setIf('goal', strFlag(p.flags, '--goal'))
      setIf('note', strFlag(p.flags, '--note'))
      setIf('target', strFlag(p.flags, '--target'))
      setIf('at', strFlag(p.flags, '--at'))
      setIf('message', strFlag(p.flags, '--message'))
      if (p.flags.has('--force')) a.force = true
      if (p.flags.has('--dry-run')) a.dryRun = true
      if (p.flags.has('--reply-requested')) a.replyRequested = true
      if (p.flags.has('--all')) a.all = true
      // 位置参数的约定（与 flags 并存；显式 flag 优先）
      if (sub === 'show' || sub === 'use' || sub === 'archive' || sub === 'validate' || sub === 'migrate') {
        if (a.name === undefined && pos[0] !== undefined) a.name = pos[0]
        if (pos.length > 1) return invalid(`trajectory ${sub}: too many positional arguments`)
      } else if (sub === 'rebuild') {
        if (a.note === undefined && pos.length > 0) a.note = pos.join(' ')
      } else if (sub === 'send-now') {
        if (a.target === undefined && pos[0] !== undefined) a.target = pos[0]
        if (a.message === undefined && pos.length > 1) a.message = pos.slice(1).join(' ')
      } else if (sub === 'send-later') {
        if (a.target === undefined && pos[0] !== undefined) a.target = pos[0]
        if (a.at === undefined && pos[1] !== undefined) a.at = pos[1]
        if (a.message === undefined && pos.length > 2) a.message = pos.slice(2).join(' ')
      } else if (sub === 'create') {
        if (pos.length > 0) return invalid('trajectory create: pass --id/--desc/--issue/--goal/--name flags (no positional arguments)')
      } else if (pos.length > 0) {
        return invalid(`trajectory ${sub}: takes no positional arguments`)
      }
      const write = sub === 'create' || sub === 'use' || sub === 'archive' || sub === 'rebuild' || sub === 'send-now' || sub === 'send-later' || sub === 'sweep' || sub === 'migrate'
      return {
        ok: true,
        plan: {
          command: 'trajectory',
          args: a,
          ...(write ? { writeAction: `trajectory ${sub}`, guardPaths: [] } : { guardPaths: [] }),
          subcommand: sub,
        },
      }
    }
    // ── admin（v1.155.0-dev.3，P2 吸收：container_admin → admin 命令） ─────────
    case 'admin': {
      if (args.length === 0) return invalid(`admin: usage: ${usageOf('admin')}`)
      const domain = args[0]
      if (domain === undefined) return invalid(`admin: usage: ${usageOf('admin')}`)
      if (!(ADMIN_DOMAINS as readonly string[]).includes(domain)) {
        return invalid(`admin: unknown domain: ${domain} (config|msm)`)
      }
      const p = parseArgs(args.slice(1), {
        value: ['--chapter', '--name', '--path', '--category', '--description', '--skill', '--flags', '--usage'],
      })
      if (typeof p === 'string') return invalid(`admin: ${p}`)
      const [rawAction, ...rest] = p.positional
      if (domain === 'config') {
        const bad = unexpectedFlag(p.flags, ['--chapter'])
        if (bad !== null) return invalid(`admin config: option ${bad} is not supported here`)
        const action = rawAction ?? 'view'
        if (!(ADMIN_CONFIG_ACTIONS as readonly string[]).includes(action)) {
          return invalid(`admin config: unknown action: ${action} (docs|view|guide|validate|apply|list)`)
        }
        const a: Record<string, unknown> = { domain: 'config', action }
        if (action === 'docs') {
          if (rest.length > 1) return invalid('admin config docs: usage: admin config docs [chapter]')
          const chapter = strFlag(p.flags, '--chapter') ?? rest[0]
          if (chapter !== undefined) a.chapter = chapter
        } else if (rest.length > 0) {
          return invalid(`admin config ${action}: takes no positional arguments`)
        }
        return {
          ok: true,
          plan: { command: 'admin', args: a, guardPaths: [], subcommand: `config ${action}` },
        }
      }
      // domain === 'msm'
      const bad = unexpectedFlag(p.flags, ['--name', '--path', '--category', '--description', '--skill', '--flags', '--usage'])
      if (bad !== null) return invalid(`admin msm: option ${bad} is not supported here`)
      const action = rawAction
      if (action === undefined) {
        return invalid('admin msm: usage: admin msm <register|deregister|check|guide|catalog|ccc-config> [name]')
      }
      if (!(ADMIN_MSM_ACTIONS as readonly string[]).includes(action)) {
        return invalid(`admin msm: unknown action: ${action} (register|deregister|check|guide|catalog|ccc-config)`)
      }
      const a: Record<string, unknown> = { domain: 'msm', action }
      const name = strFlag(p.flags, '--name') ?? rest[0]
      if (action === 'register' || action === 'deregister') {
        if (rest.length > 1) return invalid(`admin msm ${action}: too many positional arguments`)
        if (name === undefined) return invalid(`admin msm ${action}: <name> is required (or --name)`)
        a.name = name
        const setIf = (key: string, v: string | undefined): void => { if (v !== undefined) a[key] = v }
        setIf('path', strFlag(p.flags, '--path'))
        setIf('category', strFlag(p.flags, '--category'))
        setIf('description', strFlag(p.flags, '--description'))
        setIf('skill', strFlag(p.flags, '--skill'))
        setIf('flags', strFlag(p.flags, '--flags'))
        setIf('usage', strFlag(p.flags, '--usage'))
        if (action === 'register') {
          if (a.path === undefined || a.category === undefined || a.description === undefined) {
            return invalid('admin msm register: --path, --category and --description are required')
          }
          return {
            ok: true,
            plan: {
              command: 'admin',
              args: a,
              writeAction: 'admin msm register',
              guardPaths: [a.path as string],
              subcommand: 'msm register',
            },
          }
        }
        return {
          ok: true,
          plan: {
            command: 'admin',
            args: a,
            writeAction: 'admin msm deregister',
            guardPaths: [],
            subcommand: 'msm deregister',
          },
        }
      }
      if (rest.length > 0) return invalid(`admin msm ${action}: takes no positional arguments`)
      return { ok: true, plan: { command: 'admin', args: a, guardPaths: [], subcommand: `msm ${action}` } }
    }
    // ── diagram ──────────────────────────────────────────────────────────────
    case 'diagram': {
      const p = parseArgs(args, { value: ['--width', '--name'] })
      if (typeof p === 'string') return invalid(`diagram: ${p}`)
      if (p.positional.length === 0) return invalid("diagram: missing <source> (pass the tag-format source as one quoted argument)")
      if (p.positional.length > 1) return invalid('diagram: usage: diagram \'<source>\' [--width N] [--name X]')
      const source = p.positional[0]!
      const a: Record<string, unknown> = { source }
      const rawWidth = strFlag(p.flags, '--width')
      if (rawWidth !== undefined) {
        const width = parseIntStrict(rawWidth)
        if (width === null || width <= 0) return invalid(`diagram: --width must be a positive integer (got: ${rawWidth})`)
        a.width = width
      }
      const name = strFlag(p.flags, '--name')
      if (name !== undefined) a.name = name
      return { ok: true, plan: { command: 'diagram', args: a, guardPaths: [], subcommand: '(draw)' } }
    }
    // ── browser（2026-12-17：browser_slot 并入 serenity_bash 的原生命令） ───────
    case 'browser': {
      const p = parseArgs(args, {
        bool: [...BROWSER_BOOL_FLAGS],
        value: [...BROWSER_VALUE_FLAGS, ...BROWSER_NUMBER_FLAGS],
        repeat: [...BROWSER_REPEAT_FLAGS],
      })
      if (typeof p === 'string') return invalid(`browser: ${p}`)
      const [action, ...extra] = p.positional
      if (action === undefined) return invalid(`browser: missing <action> (${SLOT_ACTIONS.join('|')})`)
      if (!(SLOT_ACTIONS as readonly string[]).includes(action)) {
        return invalid(`browser: unknown action: ${action} (${SLOT_ACTIONS.join('|')})`)
      }
      if (extra.length > 0) return invalid(`browser ${action}: unexpected extra argument: ${extra[0]!}`)
      const a: Record<string, unknown> = { action }
      for (const f of BROWSER_BOOL_FLAGS) {
        if (p.flags.has(f)) a[browserArgKey(f)] = true
      }
      for (const f of BROWSER_VALUE_FLAGS) {
        const v = strFlag(p.flags, f)
        if (v !== undefined) a[browserArgKey(f)] = v
      }
      for (const f of BROWSER_NUMBER_FLAGS) {
        const raw = strFlag(p.flags, f)
        if (raw === undefined) continue
        const n = Number(raw)
        if (!Number.isFinite(n)) return invalid(`browser ${action}: ${f} must be a number (got: ${raw})`)
        a[browserArgKey(f)] = n
      }
      for (const f of BROWSER_REPEAT_FLAGS) {
        const list = p.repeated.get(f)
        if (list !== undefined && list.length > 0) a[browserArgKey(f)] = list
      }
      return { ok: true, plan: { command: 'browser', args: a, guardPaths: [], subcommand: action } }
    }
    // ── 2026-12-21 收编：read / grep / read_image / web_fetch / im-bridge ─────────
    case 'read': {
      const p = parseArgs(args, { value: ['--offset', '--limit'] })
      if (typeof p === 'string') return invalid(`read: ${p}`)
      if (p.positional.length !== 1) return invalid('read: usage: read <path> [--offset N] [--limit N]')
      const path = p.positional[0]!
      const a: Record<string, unknown> = { path }
      const rawOffset = strFlag(p.flags, '--offset')
      if (rawOffset !== undefined) {
        const n = parseIntStrict(rawOffset)
        if (n === null || n < 1) return invalid(`read: --offset must be an integer >= 1 (got: ${rawOffset})`)
        a.offset = n
      }
      const rawLimit = strFlag(p.flags, '--limit')
      if (rawLimit !== undefined) {
        const n = parseIntStrict(rawLimit)
        if (n === null || n < 1 || n > 5000) return invalid(`read: --limit must be an integer between 1 and 5000 (got: ${rawLimit})`)
        a.limit = n
      }
      return { ok: true, plan: { command: 'read', args: a, guardPaths: [path], subcommand: '(read)' } }
    }
    case 'grep': {
      const p = parseArgs(args, {
        bool: GREP_BOOL_FLAGS,
        value: GREP_VALUE_FLAGS,
        repeat: GREP_REPEAT_FLAGS,
      })
      if (typeof p === 'string') return invalid(`grep: ${p}`)
      const ePatterns = [...(p.repeated.get('-e') ?? []), ...(p.repeated.get('--regexp') ?? [])]
      let pattern: string | undefined
      let patterns: string[] | undefined
      let pathArgs: string[]
      if (ePatterns.length > 0) {
        patterns = ePatterns
        pathArgs = p.positional
      } else {
        if (p.positional.length === 0 || p.positional[0] === '') {
          return invalid("grep: usage: grep [OPTIONS] '<pattern>' [path...] (run `help grep`)")
        }
        pattern = p.positional[0]!
        pathArgs = p.positional.slice(1)
      }
      const a: Record<string, unknown> = {}
      if (patterns !== undefined) a.patterns = patterns
      else a.pattern = pattern
      if (pathArgs.length === 1) a.path = pathArgs[0]
      else if (pathArgs.length > 1) a.paths = pathArgs
      const includes = p.repeated.get('--include') ?? []
      if (includes.length === 1) a.include = includes[0]
      else if (includes.length > 1) a.include = includes
      const excludes = p.repeated.get('--exclude') ?? []
      if (excludes.length > 0) a.exclude = excludes
      const excludeDirs = p.repeated.get('--exclude-dir') ?? []
      if (excludeDirs.length > 0) a.excludeDir = excludeDirs

      const hasAny = (names: readonly string[]): boolean => names.some((n) => p.flags.has(n))
      if (hasAny(['-i', '--ignore-case', '-y'])) a.ignoreCase = true
      if (hasAny(['-v', '--invert-match'])) a.invertMatch = true
      if (hasAny(['-c', '--count'])) a.count = true
      if (hasAny(['-l', '--files-with-matches'])) a.filesWithMatches = true
      if (hasAny(['-L', '--files-without-match'])) a.filesWithoutMatch = true
      if (hasAny(['-o', '--only-matching'])) a.onlyMatching = true
      if (hasAny(['-q', '--quiet', '--silent'])) a.quiet = true
      if (hasAny(['-h', '--no-filename'])) a.noFilename = true
      if (hasAny(['-w', '--word-regexp'])) a.word = true
      if (hasAny(['-x', '--line-regexp'])) a.lineRegexp = true
      if (hasAny(['-F', '--fixed-strings'])) a.fixed = true
      if (hasAny(['-a', '--text'])) a.text = true
      if (hasAny(['-s', '--no-messages'])) a.noMessages = true
      if (p.flags.has('--all')) a.all = true

      const max = grepNumFlag(p.flags, ['--max'], '--max', 1, 1000)
      if (typeof max === 'string') return invalid(`grep: ${max}`)
      if (max !== undefined) a.max = max
      const maxCount = grepNumFlag(p.flags, ['-m', '--max-count'], '--max-count', 0, 1_000_000)
      if (typeof maxCount === 'string') return invalid(`grep: ${maxCount}`)
      if (maxCount !== undefined) a.maxCount = maxCount
      const afterContext = grepNumFlag(p.flags, ['-A', '--after-context'], '--after-context', 0, 10_000)
      if (typeof afterContext === 'string') return invalid(`grep: ${afterContext}`)
      const beforeContext = grepNumFlag(p.flags, ['-B', '--before-context'], '--before-context', 0, 10_000)
      if (typeof beforeContext === 'string') return invalid(`grep: ${beforeContext}`)
      const context = grepNumFlag(p.flags, ['-C', '--context'], '--context', 0, 10_000)
      if (typeof context === 'string') return invalid(`grep: ${context}`)
      const after = afterContext ?? context
      const before = beforeContext ?? context
      if (after !== undefined) a.afterContext = after
      if (before !== undefined) a.beforeContext = before

      const binaryFiles = strFlag(p.flags, '--binary-files')
      if (binaryFiles !== undefined) {
        if (binaryFiles !== 'binary' && binaryFiles !== 'text' && binaryFiles !== 'without-match') {
          return invalid(`grep: --binary-files must be binary|text|without-match (got: ${binaryFiles})`)
        }
        a.binaryFiles = binaryFiles
        if (binaryFiles === 'text') a.text = true
      }
      const guardPaths = pathArgs.length > 0 ? pathArgs : ['.']
      return { ok: true, plan: { command: 'grep', args: a, guardPaths, subcommand: '(grep)' } }
    }
    case 'read_image': {
      const p = parseArgs(args)
      if (typeof p === 'string') return invalid(`read_image: ${p}`)
      if (p.positional.length !== 1) return invalid('read_image: usage: read_image <path>')
      const path = p.positional[0]!
      return { ok: true, plan: { command: 'read_image', args: { path }, guardPaths: [path], subcommand: '(read_image)' } }
    }
    case 'web_fetch': {
      const p = parseArgs(args, { value: ['--max-time'] })
      if (typeof p === 'string') return invalid(`web_fetch: ${p}`)
      if (p.positional.length !== 1) return invalid('web_fetch: usage: web_fetch <url> [--max-time N]')
      const url = p.positional[0]!
      const a: Record<string, unknown> = { url }
      const rawTime = strFlag(p.flags, '--max-time')
      if (rawTime !== undefined) {
        const n = parseIntStrict(rawTime)
        if (n === null || n < 1 || n > 60) return invalid(`web_fetch: --max-time must be an integer between 1 and 60 (got: ${rawTime})`)
        a.maxTime = n
      }
      return { ok: true, plan: { command: 'web_fetch', args: a, guardPaths: [], subcommand: '(web_fetch)' } }
    }
    case 'glob': {
      const p = parseArgs(args)
      if (typeof p === 'string') return invalid(`glob: ${p}`)
      if (p.positional.length < 1 || p.positional.length > 2) return invalid('glob: usage: glob <pattern> [path]')
      const pattern = p.positional[0]!
      const path = p.positional[1]
      const a: Record<string, unknown> = { pattern }
      if (path !== undefined) a.path = path
      return { ok: true, plan: { command: 'glob', args: a, guardPaths: [path ?? '.'], subcommand: '(glob)' } }
    }
    case 'web_search': {
      const p = parseArgs(args)
      if (typeof p === 'string') return invalid(`web_search: ${p}`)
      if (p.positional.length !== 1) return invalid('web_search: usage: web_search <query>')
      return { ok: true, plan: { command: 'web_search', args: { query: p.positional[0]! }, guardPaths: [], subcommand: '(web_search)' } }
    }
    case 'im-bridge': {
      const p = parseArgs(args, {
        bool: ['--plain'],
        value: ['--user', '--text', '--text-file', '--file', '--caption', '--account', '--limit'],
      })
      if (typeof p === 'string') return invalid(`im-bridge: ${p}`)
      const [channel, action, ...extra] = p.positional
      if (channel === undefined || action === undefined) {
        return invalid(`im-bridge: usage: ${usageOf('im-bridge')}`)
      }
      if (!(IM_BRIDGE_ACTIONS as readonly string[]).includes(action)) {
        return invalid(`im-bridge: unknown action: ${action} (${IM_BRIDGE_ACTIONS.join('|')})`)
      }
      if (extra.length > 0) return invalid(`im-bridge ${action}: unexpected extra argument: ${extra[0]!}`)
      const a: Record<string, unknown> = { channel, action }
      for (const [key, flag] of [
        ['user', '--user'], ['text', '--text'], ['textFile', '--text-file'],
        ['file', '--file'], ['caption', '--caption'], ['account', '--account'],
      ] as const) {
        const v = strFlag(p.flags, flag)
        if (v !== undefined) a[key] = v
      }
      if (p.flags.has('--plain')) a.plain = true
      const rawLimit = strFlag(p.flags, '--limit')
      if (rawLimit !== undefined) {
        const n = parseIntStrict(rawLimit)
        if (n === null || n < 1 || n > 100) return invalid(`im-bridge: --limit must be an integer between 1 and 100 (got: ${rawLimit})`)
        a.limit = n
      }
      const file = typeof a.file === 'string' ? a.file : undefined
      const textFile = typeof a.textFile === 'string' ? a.textFile : undefined
      const guardPaths = [file, textFile].filter((p): p is string => p !== undefined)
      return {
        ok: true,
        plan: { command: 'im-bridge', args: a, guardPaths, subcommand: action },
      }
    }
    case 'email-bridge': {
      const p = parseArgs(args, {
        bool: ['--unread', '--json', '--full'],
        value: ['--account', '--subject', '--body', '--in-reply-to', '--folder', '--limit', '--since', '--from', '--save-attachments'],
        repeat: ['--to', '--cc', '--bcc', '--attach', '--references'],
      })
      if (typeof p === 'string') return invalid(`email-bridge: ${p}`)
      const [action, ...extra] = p.positional
      if (action === undefined) {
        return invalid(`email-bridge: usage: ${usageOf('email-bridge')}`)
      }
      if (!(EMAIL_BRIDGE_ACTIONS as readonly string[]).includes(action)) {
        return invalid(`email-bridge: unknown action: ${action} (${EMAIL_BRIDGE_ACTIONS.join('|')})`)
      }
      const a: Record<string, unknown> = { action }
      const account = strFlag(p.flags, '--account')
      if (account !== undefined) a.account = account
      const subject = strFlag(p.flags, '--subject')
      if (subject !== undefined) a.subject = subject
      const body = strFlag(p.flags, '--body')
      if (body !== undefined) a.body = body
      const inReplyTo = strFlag(p.flags, '--in-reply-to')
      if (inReplyTo !== undefined) a.inReplyTo = inReplyTo
      const folder = strFlag(p.flags, '--folder')
      if (folder !== undefined) a.folder = folder
      const since = strFlag(p.flags, '--since')
      if (since !== undefined) a.since = since
      const from = strFlag(p.flags, '--from')
      if (from !== undefined) a.from = from
      const saveAttachments = strFlag(p.flags, '--save-attachments')
      if (saveAttachments !== undefined) a.saveAttachments = saveAttachments
      const rawLimit = strFlag(p.flags, '--limit')
      if (rawLimit !== undefined) {
        const n = parseIntStrict(rawLimit)
        if (n === null || n < 1 || n > 200) return invalid(`email-bridge: --limit must be an integer between 1 and 200 (got: ${rawLimit})`)
        a.limit = n
      }
      for (const [key, flag] of [['to', '--to'], ['cc', '--cc'], ['bcc', '--bcc'], ['references', '--references'], ['attach', '--attach']] as const) {
        const list = p.repeated.get(flag)
        if (list !== undefined && list.length > 0) {
          if (key === 'references') a[key] = list.flatMap((v) => v.split(/[\s,]+/)).filter((v) => v !== '')
          else if (key === 'attach') a[key] = list
          else a[key] = list.flatMap((v) => v.split(',')).map((v) => v.trim()).filter((v) => v !== '')
        }
      }
      if (p.flags.has('--unread')) a.unread = true
      if (p.flags.has('--json')) a.json = true
      if (p.flags.has('--full')) a.full = true
      if (action === 'read') {
        if (extra.length !== 1 || !/^\d+$/.test(extra[0]!)) {
          return invalid('email-bridge read: usage: email-bridge read <uid> [--folder INBOX] [--full] [--save-attachments <relDir>] [--json]')
        }
        a.uid = Number(extra[0])
      } else if (action === 'search') {
        if (extra.length !== 1) return invalid('email-bridge search: usage: email-bridge search "<query>" [--folder INBOX]')
        a.query = extra[0]!
      } else if (extra.length > 0) {
        return invalid(`email-bridge ${action}: unexpected extra argument: ${extra[0]!}`)
      }
      const guardPaths: string[] = []
      const attach = a.attach
      if (Array.isArray(attach)) for (const f of attach) if (typeof f === 'string') guardPaths.push(f)
      if (typeof saveAttachments === 'string') guardPaths.push(saveAttachments)
      return { ok: true, plan: { command: 'email-bridge', args: a, guardPaths, subcommand: action } }
    }
    case 'sidecar': {
      const p = parseArgs(args)
      if (typeof p === 'string') return invalid(`sidecar: ${p}`)
      const [action, ...extra] = p.positional
      if (action === undefined) {
        return invalid(`sidecar: usage: ${usageOf('sidecar')}`)
      }
      if (!(SIDECAR_ACTIONS as readonly string[]).includes(action)) {
        return invalid(`sidecar: unknown action: ${action} (${SIDECAR_ACTIONS.join('|')})`)
      }
      if (action === 'status') {
        if (extra.length > 0) return invalid('sidecar status: takes no positional arguments')
        return { ok: true, plan: { command: 'sidecar', args: { action }, guardPaths: [], subcommand: action } }
      }
      if (action === 'guide') {
        if (extra.length > 0) return invalid('sidecar guide: takes no positional arguments')
        return { ok: true, plan: { command: 'sidecar', args: { action }, guardPaths: [], subcommand: action } }
      }
      const text = extra.join(' ').trim()
      if (text === '') return invalid('sidecar send: usage: sidecar send "<text>"')
      return { ok: true, plan: { command: 'sidecar', args: { action, text }, guardPaths: [], subcommand: action } }
    }
    // ── relay ────────────────────────────────────────────────────────────
    case 'relay': {
      const p = parseArgs(args, {
        value: ['--to', '--file', '--text', '--meta', '--content-type', '--item-id', '--peer', '--trajectory', '--name', '--owner'],
      })
      if (typeof p === 'string') return invalid(`relay: ${p}`)
      const [action, ...extra] = p.positional
      if (action === undefined) return invalid(`relay: usage: ${usageOf('relay')}`)
      if (!(RELAY_ACTIONS as readonly string[]).includes(action)) {
        return invalid(`relay: unknown action: ${action} (${RELAY_ACTIONS.join('|')})`)
      }
      const a: Record<string, unknown> = { action }
      if (action === 'status' || action === 'peers' || action === 'guide') {
        if (extra.length > 0) return invalid(`relay ${action}: takes no positional arguments`)
        const bad = unexpectedFlag(p.flags, [])
        if (bad !== null) return invalid(`relay ${action}: unexpected flag ${bad}`)
        return { ok: true, plan: { command: 'relay', args: a, guardPaths: [], subcommand: action } }
      }
      if (action === 'inbox') {
        if (extra.length > 0) return invalid('relay inbox: takes no positional arguments')
        const bad = unexpectedFlag(p.flags, ['--peer'])
        if (bad !== null) return invalid(`relay inbox: unexpected flag ${bad}`)
        const peer = strFlag(p.flags, '--peer')
        if (peer !== undefined) a.peer = peer
        return { ok: true, plan: { command: 'relay', args: a, guardPaths: [], subcommand: 'inbox' } }
      }
      if (action === 'send') {
        if (extra.length > 0) return invalid(`relay send: unexpected positional argument: ${extra[0]!}`)
        const bad = unexpectedFlag(p.flags, ['--to', '--file', '--text', '--meta', '--content-type', '--item-id'])
        if (bad !== null) return invalid(`relay send: unexpected flag ${bad}`)
        const to = strFlag(p.flags, '--to')
        if (to === undefined || to === '') return invalid('relay send: requires --to <peer_id>')
        a.to = to
        const file = strFlag(p.flags, '--file')
        const hasText = p.flags.has('--text')
        if ((file === undefined) === !hasText) {
          return invalid('relay send: requires exactly one of --file <path> or --text "<utf8>"')
        }
        if (file !== undefined) a.file = file
        if (hasText) a.text = strFlag(p.flags, '--text') ?? ''
        const meta = strFlag(p.flags, '--meta')
        if (meta !== undefined) a.meta = meta
        const contentType = strFlag(p.flags, '--content-type')
        if (contentType !== undefined) a.contentType = contentType
        const itemId = strFlag(p.flags, '--item-id')
        if (itemId !== undefined) a.itemId = itemId
        const guardPaths = file === undefined ? [] : [file]
        return { ok: true, plan: { command: 'relay', args: a, guardPaths, subcommand: 'send', writeAction: 'relay send' } }
      }
      if (action === 'peer') {
        const sub = extra[0] ?? 'list'
        if (!['add', 'revoke', 'rotate', 'list'].includes(sub)) {
          return invalid(`relay peer: unknown subaction: ${sub} (add|revoke|rotate|list)`)
        }
        a.subaction = sub
        if (sub === 'list') {
          if (extra.length > 1) return invalid('relay peer list: takes no positional arguments')
          const bad = unexpectedFlag(p.flags, [])
          if (bad !== null) return invalid(`relay peer list: unexpected flag ${bad}`)
          return { ok: true, plan: { command: 'relay', args: a, guardPaths: [], subcommand: 'peer list' } }
        }
        if (extra.length !== 2) return invalid(`relay peer ${sub}: usage: relay peer ${sub} <peer_id>`)
        a.peerId = extra[1]!
        const allowed = sub === 'add' ? ['--name', '--owner'] : []
        const bad = unexpectedFlag(p.flags, allowed)
        if (bad !== null) return invalid(`relay peer ${sub}: unexpected flag ${bad}`)
        const name = strFlag(p.flags, '--name')
        if (name !== undefined) a.name = name
        const owner = strFlag(p.flags, '--owner')
        if (owner !== undefined) a.owner = owner
        return { ok: true, plan: { command: 'relay', args: a, guardPaths: [], subcommand: `peer ${sub}`, writeAction: `relay peer ${sub}` } }
      }
      if (action === 'bind') {
        if (extra.length !== 1) return invalid('relay bind: usage: relay bind <peer_id> --trajectory <dir>')
        const bad = unexpectedFlag(p.flags, ['--trajectory'])
        if (bad !== null) return invalid(`relay bind: unexpected flag ${bad}`)
        const trajectory = strFlag(p.flags, '--trajectory')
        if (trajectory === undefined || trajectory === '') return invalid('relay bind: requires --trajectory <dir>')
        a.peerId = extra[0]!
        a.trajectory = trajectory
        return { ok: true, plan: { command: 'relay', args: a, guardPaths: [], subcommand: 'bind', writeAction: 'relay bind' } }
      }
      // unbind
      if (extra.length !== 1) return invalid('relay unbind: usage: relay unbind <peer_id> [--trajectory <dir>]')
      const bad = unexpectedFlag(p.flags, ['--trajectory'])
      if (bad !== null) return invalid(`relay unbind: unexpected flag ${bad}`)
      a.peerId = extra[0]!
      const trajectory = strFlag(p.flags, '--trajectory')
      if (trajectory !== undefined) a.trajectory = trajectory
      return { ok: true, plan: { command: 'relay', args: a, guardPaths: [], subcommand: 'unbind', writeAction: 'relay unbind' } }
    }
    // ── sleep ────────────────────────────────────────────────────────────
    case 'sleep': {
      const p = parseArgs(args)
      if (typeof p === 'string') return invalid(`sleep: ${p}`)
      if (p.positional.length !== 1) {
        return invalid(`sleep: usage: ${usageOf('sleep')} (seconds 0..${MAX_SLEEP_SECONDS})`)
      }
      const raw = p.positional[0]!
      const seconds = parseSleepSeconds(raw)
      if (seconds === null) {
        return invalid(`sleep: seconds must be a number between 0 and ${MAX_SLEEP_SECONDS} (got: ${raw})`)
      }
      return { ok: true, plan: { command: 'sleep', args: { seconds }, guardPaths: [], subcommand: 'sleep' } }
    }
    default:
      return invalid(`unknown native command: ${command}`)
  }
}
