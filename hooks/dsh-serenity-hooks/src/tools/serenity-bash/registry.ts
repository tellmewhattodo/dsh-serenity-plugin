/**
 * serenity-bash 命令元数据表 —— 单一真相源（v1.154.0 起带 `pathArgs`；v1.155.0 起 delegate 命令）。
 * 工具 description ／ `help` 输出 ／ 错误消息里的可支持命令列表 ／ 写守卫的 write 判定都从这张表生成，别处不再手写第二份。
 */

/** 路径操作数在字面量参数里的位置（供守卫与测试对读；不是第二条解析器） */
export type SerenityBashPathArg =
  | { readonly kind: 'positional'; readonly index: number | 'all' }
  | { readonly kind: 'flag'; readonly flag: string }

export type SerenityBashCommandKind = 'fs' | 'delegate'

export interface SerenityBashCommandSpec {
  readonly name: string
  readonly usage: string
  readonly summary: string
  /** 写类命令（safe-mode 黑名单／轨迹写白名单／治理文件保护走同一套守卫）；delegate 命令看 writeSubcommands */
  readonly write: boolean
  /** 该命令的路径操作数（顺序与 translator 产出的 paths 一致） */
  readonly pathArgs: readonly SerenityBashPathArg[]
  /** 缺省 'fs'（内建文件命令）；'delegate' = 委托给其它 ACC 工具执行 */
  readonly kind?: SerenityBashCommandKind
  /** delegate 命令里哪些子命令是写类（写守卫的 action = `<命令> <子命令>`） */
  readonly writeSubcommands?: readonly string[]
}

export const SERENITY_BASH_COMMANDS: readonly SerenityBashCommandSpec[] = [
  { name: 'pwd', usage: 'pwd', summary: 'print the working directory (the CCC root)', write: false, pathArgs: [] },
  { name: 'realpath', usage: 'realpath <path>', summary: 'resolve a path inside the CCC root', write: false, pathArgs: [{ kind: 'positional', index: 0 }] },
  { name: 'test', usage: 'test -e <path>', summary: 'exit 0 if the path exists, 1 otherwise', write: false, pathArgs: [{ kind: 'positional', index: 1 }] },
  { name: 'ls', usage: 'ls [-l] [path]...', summary: 'list directory entries or stat the named files (one per line; -l adds type/size/mtime)', write: false, pathArgs: [{ kind: 'positional', index: 'all' }] },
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
  // ── v1.155.0 起：P1 吸收的 delegate 命令（委托给其它 ACC 工具；写判定看 writeSubcommands） ──
  { name: 'dashboard', usage: 'dashboard [health|time|diag]', summary: 'container instruments (health / time / diag; default health)', write: false, pathArgs: [], kind: 'delegate' },
  { name: 'praxis', usage: 'praxis [eap|neat|cce|ontology]', summary: 'load a cognitive framework (omitted = the index)', write: false, pathArgs: [], kind: 'delegate' },
  { name: 'ontology', usage: 'ontology <init|check|explain|verify|review|compliance|viz> <file> [--level L] [--template T] [--skills dir] [--format F] [--png]', summary: 'ontology engine (Turtle judgement sets)', write: false, pathArgs: [], kind: 'delegate', writeSubcommands: ['init'] },
  { name: 'git', usage: 'git <status [--short]|log [n]|diff [path] [--staged] [--ref R]|commit -m msg [paths...] [--no-push]|push|pull>', summary: 'CCC git operations', write: false, pathArgs: [], kind: 'delegate', writeSubcommands: ['commit', 'push', 'pull'] },
  { name: 'msm', usage: 'msm [--help <name>] [name] [args...]', summary: 'run a registered CCC MSM (no name = index; --help = usage)', write: false, pathArgs: [], kind: 'delegate' },
  { name: 'localstore', usage: 'localstore <list|get|set|unset|show|doc> [name] [value] [--scope credential|config]', summary: 'credential / config store (localstore.json)', write: false, pathArgs: [], kind: 'delegate', writeSubcommands: ['set', 'unset'] },
  { name: 'skill', usage: 'skill <guide|create|check|review|index|status> [name]', summary: 'serenity-skill creator', write: false, pathArgs: [], kind: 'delegate', writeSubcommands: ['create'] },
  { name: 'trajectory', usage: 'trajectory <list|show|create|use|rebuild|archive|uid|send-now|send-later|cro-guide|resident> [...]', summary: 'cognitive trajectory lifecycle and delivery', write: false, pathArgs: [], kind: 'delegate', writeSubcommands: ['create', 'use', 'archive', 'rebuild', 'send-now', 'send-later'] },
  // ── v1.155.0-dev.3 起：P2 吸收（container_admin → admin 命令；msm/im-bridge 不在此轮） ──
  { name: 'admin', usage: 'admin <config|msm> <action> [args...] [--chapter C] [--name N] [--path P] [--category C] [--description D] [--skill S] [--flags JSON] [--usage U]', summary: 'CCC administration: config (docs/view/guide/validate/apply/list) / msm registry (register/deregister/check/guide/catalog/ccc-config)', write: false, pathArgs: [], kind: 'delegate', writeSubcommands: ['msm register', 'msm deregister'] },
  { name: 'help', usage: 'help [command]', summary: 'list the supported commands, or show one command', write: false, pathArgs: [] },
]

export const SERENITY_BASH_COMMAND_NAMES: readonly string[] = SERENITY_BASH_COMMANDS.map((c) => c.name)

/** delegate 命令名（v1.155.0） */
export const SERENITY_BASH_DELEGATE_COMMAND_NAMES: readonly string[] = SERENITY_BASH_COMMANDS
  .filter((c) => c.kind === 'delegate')
  .map((c) => c.name)

/** 写类内建命令名（由元数据 `write` 派生） */
export const SERENITY_BASH_WRITE_COMMAND_NAMES: ReadonlySet<string> = new Set(
  SERENITY_BASH_COMMANDS.filter((c) => c.kind !== 'delegate' && c.write).map((c) => c.name),
)

/** 写动作全集：内建写命令名 ＋ delegate 的 `<命令> <子命令>`（写守卫用同一个 action 串） */
export const SERENITY_BASH_WRITE_ACTIONS: ReadonlySet<string> = new Set([
  ...SERENITY_BASH_WRITE_COMMAND_NAMES,
  ...SERENITY_BASH_COMMANDS
    .filter((c) => c.kind === 'delegate')
    .flatMap((c) => (c.writeSubcommands ?? []).map((s) => `${c.name} ${s}`)),
])

export function isSerenityBashWriteCommand(action: string): boolean {
  return SERENITY_BASH_WRITE_ACTIONS.has(action)
}

/** `help` 输出 = 一行一条「用法 — 说明」 */
export function serenityBashHelpText(): string {
  return SERENITY_BASH_COMMANDS.map((c) => `${c.usage} — ${c.summary}`).join('\n')
}

/** `help <command>` 详情（v1.154.0 两层 help） */
export function serenityBashHelpFor(name: string): string | null {
  const spec = SERENITY_BASH_COMMANDS.find((c) => c.name === name)
  if (spec === undefined) return null
  const writeText = spec.kind === 'delegate'
    ? (spec.writeSubcommands !== undefined && spec.writeSubcommands.length > 0
        ? `write subcommands: ${spec.writeSubcommands.join(', ')}`
        : 'read-only command')
    : (spec.write ? 'write command (takes the write guard)' : 'read-only command')
  return `${spec.usage} — ${spec.summary}\n${writeText}`
}

/**
 * 工具 description：声明支持的命令范围（生成，不手写）；v1.154.0 起只列命令名，用法交给 `help <command>`。
 * v1.155.0（P1＋P2 吸收）：ACC 的工具面收敛到这一个入口 —— 文件命令映射 container_fs，
 * 其余命令 delegate 到 ACC 工具（dashboard/praxis/ontology/git/msm/localstore/skill/trajectory/admin）。
 */
export function serenityBashToolDescription(): string {
  return 'Run one command in a limited, sandboxed bash-like shell confined to the CCC root — the single entry point for ACC operations. '
    + 'Only the declared command set is supported: no pipes, redirections, substitution, variables, '
    + 'globbing, assignments, control flow, or multiple commands. '
    + 'Relative paths resolve against the CCC root (the only cwd); escaping the root is blocked. '
    + 'File commands map onto container_fs; the other commands delegate to ACC tools. '
    + 'Returns stdout/stderr text like bash; a non-zero exit is reported as `[exit code: N]`. '
    + `Commands: ${SERENITY_BASH_COMMANDS.map((c) => c.name).join(', ')} (run \`help <command>\` for usage).`
}
