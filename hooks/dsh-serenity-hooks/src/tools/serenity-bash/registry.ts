/**
 * serenity-bash 命令元数据表 —— 单一真相源（v1.154.0 起带 `pathArgs`）。
 * 工具 description ／ `help` 输出 ／ 错误消息里的可支持命令列表 ／ 写守卫的 write 判定都从这张表生成，别处不再手写第二份。
 */

/** 路径操作数在字面量参数里的位置（供守卫与测试对读；不是第二条解析器） */
export type SerenityBashPathArg =
  | { readonly kind: 'positional'; readonly index: number | 'all' }
  | { readonly kind: 'flag'; readonly flag: string }

export interface SerenityBashCommandSpec {
  readonly name: string
  readonly usage: string
  readonly summary: string
  /** 写类命令（safe-mode 黑名单／轨迹写白名单／治理文件保护走同一套守卫） */
  readonly write: boolean
  /** 该命令的路径操作数（顺序与 translator 产出的 paths 一致） */
  readonly pathArgs: readonly SerenityBashPathArg[]
}

export const SERENITY_BASH_COMMANDS: readonly SerenityBashCommandSpec[] = [
  { name: 'pwd', usage: 'pwd', summary: 'print the working directory (the CCC root)', write: false, pathArgs: [] },
  { name: 'realpath', usage: 'realpath <path>', summary: 'resolve a path inside the CCC root', write: false, pathArgs: [{ kind: 'positional', index: 0 }] },
  { name: 'test', usage: 'test -e <path>', summary: 'exit 0 if the path exists, 1 otherwise', write: false, pathArgs: [{ kind: 'positional', index: 1 }] },
  { name: 'ls', usage: 'ls [path]', summary: 'list directory entry names (one per line)', write: false, pathArgs: [{ kind: 'positional', index: 0 }] },
  { name: 'tree', usage: 'tree [-L <n>] [--files-only|--dirs-only] [path]', summary: 'print a directory tree (depth 1..10, default 3)', write: false, pathArgs: [{ kind: 'positional', index: 0 }] },
  { name: 'relpath', usage: 'relpath <path>', summary: 'print a path relative to the CCC root', write: false, pathArgs: [{ kind: 'positional', index: 0 }] },
  { name: 'mkdir', usage: 'mkdir [-p] <dir>...', summary: 'create directories (-p creates missing parents)', write: true, pathArgs: [{ kind: 'positional', index: 'all' }] },
  { name: 'rm', usage: 'rm [-r] [--dry-run] <path>...', summary: 'remove files (directories require -r)', write: true, pathArgs: [{ kind: 'positional', index: 'all' }] },
  { name: 'mv', usage: 'mv <src> <dst>', summary: 'move or rename (dst must not exist)', write: true, pathArgs: [{ kind: 'positional', index: 0 }, { kind: 'positional', index: 1 }] },
  { name: 'cp', usage: 'cp [-r] <src> <dst>', summary: 'copy (directories require -r; dst must not exist)', write: true, pathArgs: [{ kind: 'positional', index: 0 }, { kind: 'positional', index: 1 }] },
  { name: 'touch', usage: 'touch <path>', summary: 'create an empty file or update its mtime', write: true, pathArgs: [{ kind: 'positional', index: 0 }] },
  { name: 'reveal', usage: 'reveal <path>', summary: 'open the path in the OS file manager', write: false, pathArgs: [{ kind: 'positional', index: 0 }] },
  { name: 'info', usage: 'info <path>', summary: 'print file metadata', write: false, pathArgs: [{ kind: 'positional', index: 0 }] },
  { name: 'find', usage: 'find [path] -name <pattern> [--maxdepth <n>] [--absolute]', summary: 'search entries by name (glob or substring)', write: false, pathArgs: [{ kind: 'positional', index: 0 }] },
  { name: 'help', usage: 'help [command]', summary: 'list the supported commands, or show one command', write: false, pathArgs: [] },
]

export const SERENITY_BASH_COMMAND_NAMES: readonly string[] = SERENITY_BASH_COMMANDS.map((c) => c.name)

/** 写类命令名（由元数据 `write` 派生；guards.ts 的 isWriteTool 直接消费本集合） */
export const SERENITY_BASH_WRITE_COMMAND_NAMES: ReadonlySet<string> = new Set(
  SERENITY_BASH_COMMANDS.filter((c) => c.write).map((c) => c.name),
)

export function isSerenityBashWriteCommand(name: string): boolean {
  return SERENITY_BASH_WRITE_COMMAND_NAMES.has(name)
}

/** `help` 输出 = 一行一条「用法 — 说明」 */
export function serenityBashHelpText(): string {
  return SERENITY_BASH_COMMANDS.map((c) => `${c.usage} — ${c.summary}`).join('\n')
}

/** `help <command>` 详情（v1.154.0 两层 help） */
export function serenityBashHelpFor(name: string): string | null {
  const spec = SERENITY_BASH_COMMANDS.find((c) => c.name === name)
  if (spec === undefined) return null
  return `${spec.usage} — ${spec.summary}\n${spec.write ? 'write command (takes the write guard)' : 'read-only command'}`
}

/** 工具 description：声明支持的命令范围（生成，不手写）；v1.154.0 起只列命令名，用法交给 `help <command>` */
export function serenityBashToolDescription(): string {
  return 'Run one command in a limited, sandboxed bash-like shell confined to the CCC root. '
    + 'Only the declared command set is supported: no pipes, redirections, command/process substitution, variables, '
    + 'globbing, assignments, control flow, or multiple commands — anything outside the set is rejected. '
    + 'Relative paths resolve against the CCC root (the only cwd); escaping the root is blocked. '
    + 'Returns stdout/stderr text like the bash tool; a non-zero exit is reported as `[exit code: N]`. '
    + 'Provide `description` before `command` in the arguments. '
    + `Commands: ${SERENITY_BASH_COMMANDS.map((c) => c.name).join(', ')} (run \`help <command>\` for usage).`
}
