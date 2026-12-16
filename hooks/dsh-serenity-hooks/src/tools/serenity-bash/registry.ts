/**
 * serenity-bash 命令表 —— 单一真相源。
 * 工具 description ／ `help` 输出 ／ 错误消息里的可支持命令列表都从这张表生成，别处不再手写第二份。
 */

export interface SerenityBashCommandSpec {
  readonly name: string
  readonly usage: string
  readonly summary: string
  /** 写类命令（safe-mode 黑名单／轨迹写白名单／治理文件保护走同一套守卫） */
  readonly write: boolean
}

export const SERENITY_BASH_COMMANDS: readonly SerenityBashCommandSpec[] = [
  { name: 'pwd', usage: 'pwd', summary: 'print the working directory (the CCC root)', write: false },
  { name: 'realpath', usage: 'realpath <path>', summary: 'resolve a path inside the CCC root', write: false },
  { name: 'test', usage: 'test -e <path>', summary: 'exit 0 if the path exists, 1 otherwise', write: false },
  { name: 'ls', usage: 'ls [path]', summary: 'list directory entry names (one per line)', write: false },
  { name: 'tree', usage: 'tree [-L <n>] [--files-only|--dirs-only] [path]', summary: 'print a directory tree (depth 1..10, default 3)', write: false },
  { name: 'relpath', usage: 'relpath <path>', summary: 'print a path relative to the CCC root', write: false },
  { name: 'mkdir', usage: 'mkdir [-p] <dir>...', summary: 'create directories (-p creates missing parents)', write: true },
  { name: 'rm', usage: 'rm [-r] [--dry-run] <path>...', summary: 'remove files (directories require -r)', write: true },
  { name: 'mv', usage: 'mv <src> <dst>', summary: 'move or rename (dst must not exist)', write: true },
  { name: 'cp', usage: 'cp [-r] <src> <dst>', summary: 'copy (directories require -r; dst must not exist)', write: true },
  { name: 'touch', usage: 'touch <path>', summary: 'create an empty file or update its mtime', write: true },
  { name: 'reveal', usage: 'reveal <path>', summary: 'open the path in the OS file manager', write: false },
  { name: 'info', usage: 'info <path>', summary: 'print file metadata', write: false },
  { name: 'find', usage: 'find [path] -name <pattern> [--maxdepth <n>] [--absolute]', summary: 'search entries by name (glob or substring)', write: false },
  { name: 'help', usage: 'help', summary: 'list the supported commands', write: false },
]

export const SERENITY_BASH_COMMAND_NAMES: readonly string[] = SERENITY_BASH_COMMANDS.map((c) => c.name)

/** `help` 输出 = 一行一条「用法 — 说明」 */
export function serenityBashHelpText(): string {
  return SERENITY_BASH_COMMANDS.map((c) => `${c.usage} — ${c.summary}`).join('\n')
}

/** 工具 description：声明支持的命令范围（生成，不手写） */
export function serenityBashToolDescription(): string {
  const list = SERENITY_BASH_COMMANDS.map((c) => `- ${c.usage}`).join('\n')
  return 'Run one command in a limited, sandboxed bash-like shell confined to the CCC root. '
    + 'Only the declared command set is supported: no pipes, redirections, command/process substitution, variables, '
    + 'globbing, assignments, control flow, or multiple commands — anything outside the set is rejected. '
    + 'Relative paths resolve against the CCC root (the only cwd); escaping the root is blocked. '
    + 'Returns stdout/stderr text like the bash tool; a non-zero exit is reported as `[exit code: N]`. '
    + 'Provide `description` before `command` in the arguments. '
    + 'Supported commands (run `help` for the same list):\n' + list
}
