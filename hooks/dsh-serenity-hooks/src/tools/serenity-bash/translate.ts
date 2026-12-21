/**
 * serenity-bash 翻译层：字面量命令 → 与平台无关的标准指令集（IR）。
 * 每条命令只接受声明过的参数形态；未知选项/参数个数不对 ⇒ 整条拒绝（INVALID_ARGS）。
 */

import { SERENITY_BASH_COMMAND_NAMES, SERENITY_BASH_NATIVE_COMMAND_NAMES } from './registry.js'
import type { SerenityBashCall, SerenityBashFailure } from './parse.js'

export type SerenityBashIr =
  | { op: 'root' }
  | { op: 'resolve'; target: string }
  | { op: 'exists'; target: string; kind?: 'f' | 'd' }
  | { op: 'list'; targets: string[]; long?: boolean }
  | { op: 'tree'; target?: string; depth?: number; only?: 'files' | 'dirs' }
  | { op: 'relative'; target: string }
  | { op: 'mkdir'; targets: string[]; recursive: boolean }
  | { op: 'rm'; targets: string[]; recursive: boolean; dryRun: boolean }
  | { op: 'mv'; src: string; dst: string }
  | { op: 'cp'; src: string; dst: string; recursive: boolean }
  | { op: 'touch'; target: string }
  | { op: 'reveal'; target: string }
  | { op: 'info'; target: string }
  | { op: 'find'; target?: string; pattern: string; maxDepth?: number; type?: 'file' | 'dir'; caseInsensitive?: boolean; absolute: boolean }
  | { op: 'command'; command: string; args: string[] }
  | { op: 'help'; target?: string }

/** 该 IR 携带的路径操作数（顺序 = 元数据 `pathArgs` 声明顺序；service 用这一个咽喉逐条过守卫） */
export function pathOperandsOf(ir: SerenityBashIr): string[] {
  switch (ir.op) {
    case 'root':
    case 'help':
    case 'command':
      return []
    case 'list':
      return ir.targets.length === 0 ? ['.'] : [...ir.targets]
    case 'tree':
    case 'find':
      return ir.target === undefined ? [] : [ir.target]
    case 'mkdir':
    case 'rm':
      return [...ir.targets]
    case 'mv':
    case 'cp':
      return [ir.src, ir.dst]
    default:
      return [ir.target]
  }
}

export type TranslateOutcome =
  | { ok: true; ir: SerenityBashIr }
  | { ok: false; failure: SerenityBashFailure }

interface ParsedArgs {
  flags: Map<string, string | true>
  positional: string[]
  /** 可重复选项的全部取值（按出现顺序；`--k v` 与 `--k=v` 都收） */
  repeated: Map<string, string[]>
}

interface FlagSpec {
  bool?: readonly string[]
  value?: readonly string[]
  /** 可重复取值（同 value，但每次出现累加；不进 bool） */
  repeat?: readonly string[]
}

/** 解析选项与位置参数：支持 `--` 终止符、`--k=v`、以及单横线短 bool 的合并（`-rf`） */
export function parseArgs(args: string[], spec: FlagSpec = {}): ParsedArgs | string {
  const boolFlags = spec.bool ?? []
  const valueFlags = spec.value ?? []
  const repeatFlags = spec.repeat ?? []
  const flags = new Map<string, string | true>()
  const repeated = new Map<string, string[]>()
  const positional: string[] = []
  let ended = false
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i]!
    if (!ended && a === '--') { ended = true; continue }
    if (!ended && a.length > 1 && a.startsWith('-')) {
      // 精确命中长/短选项名（含 -name 这类多字母短选项）
      let name = a
      let inline: string | undefined
      if (a.startsWith('--')) {
        const eq = a.indexOf('=')
        if (eq > 1) { name = a.slice(0, eq); inline = a.slice(eq + 1) }
      }
      if (boolFlags.includes(name)) {
        if (inline !== undefined) return `option ${name} takes no value`
        flags.set(name, true)
        continue
      }
      if (valueFlags.includes(name)) {
        if (inline !== undefined) { flags.set(name, inline); continue }
        const value = args[i + 1]
        if (value === undefined) return `option ${name} requires a value`
        flags.set(name, value)
        i += 1
        continue
      }
      if (repeatFlags.includes(name)) {
        let value: string
        if (inline !== undefined) {
          value = inline
        } else {
          const next = args[i + 1]
          if (next === undefined) return `option ${name} requires a value`
          value = next
          i += 1
        }
        const list = repeated.get(name) ?? []
        list.push(value)
        repeated.set(name, list)
        flags.set(name, value)
        continue
      }
      // 短选项簇：-rf ⇒ -r -f；遇取值选项时簇尾即值（-A2 / -m40 / -ePAT / -rnA2）
      if (!a.startsWith('--') && a.length > 2) {
        const chars = [...a.slice(1)]
        let unknown: string | null = null
        for (let j = 0; j < chars.length; j += 1) {
          const flag = `-${chars[j]!}`
          if (boolFlags.includes(flag)) {
            flags.set(flag, true)
            continue
          }
          if (valueFlags.includes(flag) || repeatFlags.includes(flag)) {
            const rest = chars.slice(j + 1).join('')
            let value: string
            if (rest !== '') {
              value = rest
            } else {
              const next = args[i + 1]
              if (next === undefined) return `option ${flag} requires a value`
              value = next
              i += 1
            }
            if (repeatFlags.includes(flag)) {
              const list = repeated.get(flag) ?? []
              list.push(value)
              repeated.set(flag, list)
            }
            flags.set(flag, value)
            break
          }
          unknown = flag
          break
        }
        if (unknown !== null) return `unsupported option: ${a}`
        continue
      }
      return `unsupported option: ${a}`
    }
    positional.push(a)
  }
  return { flags, positional, repeated }
}

function badArgs(message: string): TranslateOutcome {
  return { ok: false, failure: { code: 'INVALID_ARGS', message } }
}

function integerFlag(value: string | true | undefined): number | null {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null
  const n = Number(value)
  return Number.isSafeInteger(n) ? n : null
}

function singlePath(args: string[], command: string): string | TranslateOutcome {
  const parsed = parseArgs(args)
  if (typeof parsed === 'string') return badArgs(`${command}: ${parsed}`)
  if (parsed.positional.length !== 1) return badArgs(`${command}: usage: ${command} <path>`)
  return parsed.positional[0]!
}

export function translateCall(call: SerenityBashCall): TranslateOutcome {
  const { name, args } = call
  if (!SERENITY_BASH_COMMAND_NAMES.includes(name)) {
    return {
      ok: false,
      failure: {
        code: 'UNSUPPORTED_COMMAND',
        message: `unknown command: ${name}. Supported: ${SERENITY_BASH_COMMAND_NAMES.join(', ')}`,
      },
    }
  }
  // 原生命令的参数合法性由 `planSerenityCommand`（service 调用时）判定 —— 这里只交出原始字面量
  if (SERENITY_BASH_NATIVE_COMMAND_NAMES.includes(name)) {
    return { ok: true, ir: { op: 'command', command: name, args: [...args] } }
  }
  switch (name) {
    case 'pwd': {
      if (args.length !== 0) return badArgs('pwd: takes no arguments')
      return { ok: true, ir: { op: 'root' } }
    }
    case 'realpath': {
      const p = singlePath(args, 'realpath')
      if (typeof p !== 'string') return p
      return { ok: true, ir: { op: 'resolve', target: p } }
    }
    case 'test': {
      const kind = args[0]
      if (args.length !== 2 || (kind !== '-e' && kind !== '-f' && kind !== '-d')) {
        return badArgs('test: usage: test -e|-f|-d <path>')
      }
      return { ok: true, ir: { op: 'exists', target: args[1]!, ...(kind === '-e' ? {} : { kind: kind === '-f' ? 'f' : 'd' }) } }
    }
    case 'ls': {
      const parsed = parseArgs(args, { bool: ['-l', '-a', '-A', '--all', '-1', '-h', '--human-readable'] })
      if (typeof parsed === 'string') return badArgs(`ls: ${parsed}`)
      const long = parsed.flags.has('-l')
      return {
        ok: true,
        ir: {
          op: 'list',
          targets: parsed.positional,
          ...(long ? { long: true } : {}),
        },
      }
    }
    case 'tree': {
      const parsed = parseArgs(args, { bool: ['--files-only', '--dirs-only'], value: ['-L'] })
      if (typeof parsed === 'string') return badArgs(`tree: ${parsed}`)
      if (parsed.positional.length > 1) return badArgs('tree: usage: tree [-L <n>] [--files-only|--dirs-only] [path]')
      const onlyFiles = parsed.flags.has('--files-only')
      const onlyDirs = parsed.flags.has('--dirs-only')
      if (onlyFiles && onlyDirs) return badArgs('tree: --files-only and --dirs-only are mutually exclusive')
      let depth: number | undefined
      const rawDepth = parsed.flags.get('-L')
      if (rawDepth !== undefined) {
        const n = integerFlag(rawDepth)
        if (n === null || n < 1 || n > 10) return badArgs(`tree: -L must be an integer between 1 and 10, got ${String(rawDepth)}`)
        depth = n
      }
      const target = parsed.positional[0]
      return {
        ok: true,
        ir: {
          op: 'tree',
          ...(target === undefined ? {} : { target }),
          ...(depth === undefined ? {} : { depth }),
          ...(onlyFiles ? { only: 'files' as const } : onlyDirs ? { only: 'dirs' as const } : {}),
        },
      }
    }
    case 'relpath': {
      const p = singlePath(args, 'relpath')
      if (typeof p !== 'string') return p
      return { ok: true, ir: { op: 'relative', target: p } }
    }
    case 'mkdir': {
      const parsed = parseArgs(args, { bool: ['-p'] })
      if (typeof parsed === 'string') return badArgs(`mkdir: ${parsed}`)
      if (parsed.positional.length === 0) return badArgs('mkdir: usage: mkdir [-p] <dir>...')
      return { ok: true, ir: { op: 'mkdir', targets: parsed.positional, recursive: parsed.flags.has('-p') } }
    }
    case 'rm': {
      const parsed = parseArgs(args, { bool: ['-r', '-R', '-f', '--recursive', '--force', '--dry-run'] })
      if (typeof parsed === 'string') return badArgs(`rm: ${parsed}`)
      if (parsed.positional.length === 0) return badArgs('rm: usage: rm [-r] [--dry-run] <path>...')
      const recursive = parsed.flags.has('-r') || parsed.flags.has('-R') || parsed.flags.has('--recursive')
      return { ok: true, ir: { op: 'rm', targets: parsed.positional, recursive, dryRun: parsed.flags.has('--dry-run') } }
    }
    case 'mv': {
      const parsed = parseArgs(args)
      if (typeof parsed === 'string') return badArgs(`mv: ${parsed}`)
      if (parsed.positional.length !== 2) return badArgs('mv: usage: mv <src> <dst>')
      return { ok: true, ir: { op: 'mv', src: parsed.positional[0]!, dst: parsed.positional[1]! } }
    }
    case 'cp': {
      const parsed = parseArgs(args, { bool: ['-r', '-R', '--recursive'] })
      if (typeof parsed === 'string') return badArgs(`cp: ${parsed}`)
      if (parsed.positional.length !== 2) return badArgs('cp: usage: cp [-r] <src> <dst>')
      const recursive = parsed.flags.has('-r') || parsed.flags.has('-R') || parsed.flags.has('--recursive')
      return { ok: true, ir: { op: 'cp', src: parsed.positional[0]!, dst: parsed.positional[1]!, recursive } }
    }
    case 'touch': {
      const p = singlePath(args, 'touch')
      if (typeof p !== 'string') return p
      return { ok: true, ir: { op: 'touch', target: p } }
    }
    case 'reveal': {
      const p = singlePath(args, 'reveal')
      if (typeof p !== 'string') return p
      return { ok: true, ir: { op: 'reveal', target: p } }
    }
    case 'info': {
      const p = singlePath(args, 'info')
      if (typeof p !== 'string') return p
      return { ok: true, ir: { op: 'info', target: p } }
    }
    case 'find': {
      const parsed = parseArgs(args, {
        bool: ['--absolute'],
        value: ['-name', '-iname', '-type', '-maxdepth', '--maxdepth'],
      })
      if (typeof parsed === 'string') return badArgs(`find: ${parsed}`)
      if (parsed.positional.length > 1) return badArgs('find: usage: find [path] -name <pattern> [--maxdepth <n>] [--absolute]')
      const rawType = parsed.flags.get('-type')
      let type: 'file' | 'dir' | undefined
      if (rawType !== undefined) {
        if (rawType === 'f') type = 'file'
        else if (rawType === 'd') type = 'dir'
        else return badArgs(`find: -type must be f or d (got: ${String(rawType)})`)
      }
      const rawPattern = parsed.flags.get('-name') ?? parsed.flags.get('-iname')
      let pattern: string
      if (typeof rawPattern === 'string' && rawPattern !== '') {
        pattern = rawPattern
      } else if (type !== undefined || parsed.positional.length > 0) {
        pattern = '*'
      } else {
        return badArgs('find: -name <pattern> is required (or -type f|d with a path)')
      }
      let maxDepth: number | undefined
      const rawDepth = parsed.flags.get('-maxdepth') ?? parsed.flags.get('--maxdepth')
      if (rawDepth !== undefined) {
        const n = integerFlag(rawDepth)
        if (n === null || n > 50) return badArgs(`find: --maxdepth must be an integer between 0 and 50, got ${String(rawDepth)}`)
        maxDepth = n
      }
      const target = parsed.positional[0]
      return {
        ok: true,
        ir: {
          op: 'find',
          ...(target === undefined ? {} : { target }),
          pattern,
          ...(maxDepth === undefined ? {} : { maxDepth }),
          ...(type === undefined ? {} : { type }),
          ...(parsed.flags.has('-iname') ? { caseInsensitive: true } : {}),
          absolute: parsed.flags.has('--absolute'),
        },
      }
    }
    case 'help': {
      if (args.length > 1) return badArgs('help: usage: help [command]')
      if (args.length === 0) return { ok: true, ir: { op: 'help' } }
      const target = args[0]!
      if (!SERENITY_BASH_COMMAND_NAMES.includes(target)) {
        return badArgs(`help: unknown command: ${target}. Supported: ${SERENITY_BASH_COMMAND_NAMES.join(', ')}`)
      }
      return { ok: true, ir: { op: 'help', target } }
    }
    default:
      return { ok: false, failure: { code: 'UNSUPPORTED_COMMAND', message: `unknown command: ${name}` } }
  }
}
