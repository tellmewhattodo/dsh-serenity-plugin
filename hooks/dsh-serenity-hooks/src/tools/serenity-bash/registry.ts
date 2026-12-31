import { isSearchCommand, searchTimeoutNote } from './search-timeout.js'

/**
 * serenity-bash 命令元数据表 —— 单一真相源（v1.154.0 起带 `pathArgs`；v1.158.0 起 `native` 命令）。
 * 工具 description ／ `help` 输出 ／ 错误消息里的可支持命令列表 ／ 写守卫的 write 判定都从这张表生成，别处不再手写第二份。
 */

/** 路径操作数在字面量参数里的位置（供守卫与测试对读；不是第二条解析器） */
export type SerenityBashPathArg =
  | { readonly kind: 'positional'; readonly index: number | 'all' }
  | { readonly kind: 'flag'; readonly flag: string }

export type SerenityBashCommandKind = 'fs' | 'native'

export interface SerenityBashCommandSpec {
  readonly name: string
  readonly usage: string
  readonly summary: string
  /** 写类命令（safe-mode 黑名单／轨迹写白名单／治理文件保护走同一套守卫）；native 命令看 writeSubcommands */
  readonly write: boolean
  /** 该命令的路径操作数（顺序与 translator 产出的 paths 一致） */
  readonly pathArgs: readonly SerenityBashPathArg[]
  /** 缺省 'fs'（内建文件命令）；'native' = ACC 能力的原生命令（`native.ts` 直接调它的 `run`） */
  readonly kind?: SerenityBashCommandKind
  /** native 命令里哪些子命令是写类（写守卫的 action = `<命令> <子命令>`） */
  readonly writeSubcommands?: readonly string[]
  /** 输出不走 32k 截断（内部方法文档要读全；owner 2026-12-16「对于我们内部的方法不要 truncated」） */
  readonly uncapped?: boolean
  /** 2026-12-21 收编来源：`host` = 宿主工具收进命令（宿主同名工具在 CCC 内隐藏）；`acc-tool` = 原独立 ACC 工具 */
  readonly absorbedFrom?: 'host' | 'acc-tool'
}

export const SERENITY_BASH_COMMANDS: readonly SerenityBashCommandSpec[] = [
  { name: 'pwd', usage: 'pwd', summary: 'print the working directory (the CCC root)', write: false, pathArgs: [] },
  { name: 'realpath', usage: 'realpath <path>', summary: 'resolve a path inside the CCC root', write: false, pathArgs: [{ kind: 'positional', index: 0 }] },
  { name: 'test', usage: 'test -e|-f|-d <path>', summary: 'exit 0 if the path exists (-f file / -d directory), 1 otherwise', write: false, pathArgs: [{ kind: 'positional', index: 1 }] },
  { name: 'ls', usage: 'ls [-l] [-a|-A] [-1] [-h] [path]...', summary: 'list directory entries or stat the named files (one per line; -l adds type/size/mtime; -a/--all always included)', write: false, pathArgs: [{ kind: 'positional', index: 'all' }] },
  { name: 'tree', usage: 'tree [-L <n>] [--files-only|--dirs-only] [path]', summary: 'print a directory tree (depth 1..10, default 3)', write: false, pathArgs: [{ kind: 'positional', index: 0 }] },
  { name: 'relpath', usage: 'relpath <path>', summary: 'print a path relative to the CCC root', write: false, pathArgs: [{ kind: 'positional', index: 0 }] },
  { name: 'mkdir', usage: 'mkdir [-p] <dir>...', summary: 'create directories (-p creates missing parents)', write: true, pathArgs: [{ kind: 'positional', index: 'all' }] },
  { name: 'rm', usage: 'rm [-r] [--dry-run] <path>...', summary: 'remove files (directories require -r)', write: true, pathArgs: [{ kind: 'positional', index: 'all' }] },
  { name: 'mv', usage: 'mv <src> <dst>', summary: 'move or rename (dst must not exist)', write: true, pathArgs: [{ kind: 'positional', index: 0 }, { kind: 'positional', index: 1 }] },
  { name: 'cp', usage: 'cp [-r] <src> <dst>', summary: 'copy (directories require -r; dst must not exist)', write: true, pathArgs: [{ kind: 'positional', index: 0 }, { kind: 'positional', index: 1 }] },
  { name: 'touch', usage: 'touch <path>', summary: 'create an empty file or update its mtime', write: true, pathArgs: [{ kind: 'positional', index: 0 }] },
  { name: 'reveal', usage: 'reveal <path>', summary: 'open the path in the OS file manager', write: false, pathArgs: [{ kind: 'positional', index: 0 }] },
  { name: 'info', usage: 'info <path>', summary: 'print file metadata', write: false, pathArgs: [{ kind: 'positional', index: 0 }] },
  { name: 'find', usage: 'find [path] -name|-iname <pattern> [-type f|d] [-maxdepth <n>] [--absolute]', summary: 'search entries by name (glob or substring)', write: false, pathArgs: [{ kind: 'positional', index: 0 }] },
  // ── v1.158.0：ACC 能力的原生命令（`native.ts` 直接调各能力的 `run`；写判定看 writeSubcommands） ──
  { name: 'dashboard', usage: 'dashboard [health|time|diag]', summary: 'container instruments (health / time / diag; default health)', write: false, pathArgs: [], kind: 'native' },
  { name: 'praxis', usage: 'praxis [eap|neat|cce|ontology]', summary: 'load a cognitive framework (omitted = the index)', write: false, pathArgs: [], kind: 'native', uncapped: true },
  { name: 'ontology', usage: 'ontology <init|check|explain|verify|review|compliance|viz> <file> [--level L] [--template T] [--skills dir] [--format F] [--png]', summary: 'ontology engine (Turtle judgement sets)', write: false, pathArgs: [], kind: 'native', writeSubcommands: ['init'] },
  { name: 'container_git', usage: 'container_git status [--short] | log [n] | diff [path] [--staged] [--ref R] | preview --files <list> [--force-ignored] [--allow-abs] [--json] | commit -m <msg> [--files <list>] [paths...] [--no-push] [--allow-empty] [--force-ignored] [--allow-abs] [--dry-run] [--json] | merge [--source <branch>] [--pick "<file:ours|theirs>"] [--dry-run] [--no-managed-fix] [--json] | push | pull', summary: 'CCC repository operations (status/commit/preview/merge/push/pull/log/diff; the CCC repo only)', write: false, pathArgs: [], kind: 'native', writeSubcommands: ['commit', 'merge', 'push', 'pull'] },
  { name: 'msm', usage: 'msm [--help <name>] | msm <name> [args...]', summary: 'run a registered CCC MSM (no name = index; --help <name> = its usage)', write: false, pathArgs: [], kind: 'native' },
  { name: 'localstore', usage: 'localstore <list|get|set|unset|show|doc> [name] [value] [--scope credential|config]', summary: 'credential / config store (localstore.json)', write: false, pathArgs: [], kind: 'native', writeSubcommands: ['set', 'unset'] },
  { name: 'skill', usage: 'skill <guide|create|check|review|index|status> [name]', summary: 'serenity-skill creator', write: false, pathArgs: [], kind: 'native', writeSubcommands: ['create'] },
  { name: 'trajectory', usage: 'trajectory list | show <code|dir> | create --id <code> [--desc <d>|--issue <t>] [--name <n>] [--goal <g>] [--dry-run] | use <code> | rebuild [--note <text>] | archive <code> [--dry-run] | uid | cro-guide | resident | send-now --target <S###|dir> --message "<text>" [--reply-requested] | send-later --target <S###|dir> --at <RFC3339|+30m> --message "<text>" | sweep [--dry-run] | validate [<dir|code>] | migrate [<dir|code>] [--all] [--dry-run]', summary: 'cognitive trajectory lifecycle and delivery', write: false, pathArgs: [], kind: 'native', writeSubcommands: ['create', 'use', 'archive', 'rebuild', 'send-now', 'send-later', 'sweep', 'migrate'] },
  { name: 'admin', usage: 'admin config <docs|view|guide|validate|apply|list> [--chapter C] [--name N] [--path P] | admin msm <register|deregister|check|guide|catalog|ccc-config> [name] [--description D] [--skill S] [--usage U] [--flags JSON]', summary: 'CCC administration: config (docs/view/guide/validate/apply/list) / msm registry (register/deregister/check/guide/catalog/ccc-config)', write: false, pathArgs: [], kind: 'native', writeSubcommands: ['msm register', 'msm deregister'] },
  { name: 'diagram', usage: "diagram '<source>' [--width N] [--name X]", summary: 'draw a diagram (tag-format source) and show it in the conversation', write: false, pathArgs: [], kind: 'native' },
  { name: 'browser', usage: 'browser <action> [--slot b1] [--flag value] ...', summary: 'browser slot manager and page control (30 actions: slots / pages / extensions; run `help browser`)', write: false, pathArgs: [], kind: 'native' },
  // ── v1.166.0（owner 2026-12-21 令）：收编宿主工具 + im-bridge 工具 → 原生命令 ──
  { name: 'read', usage: 'read <path> [--offset N] [--limit N]', summary: 'read a text file with line numbers (default 2000 lines; binary refused)', write: false, pathArgs: [], kind: 'native', absorbedFrom: 'host' },
  { name: 'grep', usage: "grep [OPTIONS] '<pattern>' [path...] [--include G] [--exclude G] [--exclude-dir D] [--max N] [--all]", summary: 'search file contents (GNU grep-like options; run `help grep` for all flags)', write: false, pathArgs: [], kind: 'native', absorbedFrom: 'host' },
  { name: 'read_image', usage: 'read_image <path>', summary: 'read an image (PNG/JPEG/WebP/GIF) and attach it to the conversation', write: false, pathArgs: [], kind: 'native', absorbedFrom: 'host' },
  { name: 'web_fetch', usage: 'web_fetch <url> [--max-time N]', summary: 'fetch a http(s) URL and return its text (max 100k chars)', write: false, pathArgs: [], kind: 'native', absorbedFrom: 'host' },
  { name: 'glob', usage: 'glob \'<pattern>\' [path]', summary: 'find files whose paths match a glob pattern (mtime order, max 100; skips VCS dirs)', write: false, pathArgs: [], kind: 'native', absorbedFrom: 'host' },
  { name: 'web_search', usage: 'web_search <query>', summary: 'search the web via the host web provider (answer + source URLs)', write: false, pathArgs: [], kind: 'native', absorbedFrom: 'host' },
  { name: 'im-bridge', usage: 'im-bridge <channel> <action> [--user U] [--text T] [--text-file F] [--file F] [--caption C] [--account A] [--plain] [--limit N]', summary: 'send IM messages / inspect channel state / read recent QQ group messages (recent) for this container (IM-wired trajectories only; per-channel form: WeChat plain single line, QQ Markdown, Feishu plain text with line breaks — --text-file for long/multiline text, --plain to force plain text)', write: false, pathArgs: [], kind: 'native', absorbedFrom: 'acc-tool' },
  { name: 'email-bridge', usage: 'email-bridge <send|list|read|search|folders|status|contacts> [--account A] [flags...]', summary: 'standard email for this container via ACC global accounts (email-wired trajectories only)', write: false, pathArgs: [], kind: 'native' },
  { name: 'sidecar', usage: 'sidecar status | sidecar send <text> | sidecar guide', summary: 'mechanical sidecar for THIS trajectory (resident bidirectional channel over stdin/stdout NDJSON; opt-in via sidecar.ts in the trajectory directory; `sidecar guide` prints the authoring guide)', write: false, pathArgs: [], kind: 'native' },
  { name: 'relay', usage: 'relay status | relay peers | relay inbox [--peer <id>] | relay send --to <peer_id> (--file <path> | --text "<utf8>") [--meta <json>] [--content-type <t>] [--item-id <id>] | relay peer <add|revoke|rotate|list> [--name <display>] [--owner <o>] | relay bind <peer_id> --trajectory <dir> | relay unbind <peer_id> [--trajectory <dir>] | relay guide', summary: 'ACC data relay (HTTP /relay/v1/* items + same-port WebSocket /relay/v1/stream; peer keys in localstore; binding via trajectory.yaml relay.peers — legacy trajectory.json mirror still read; sidecar.ts is the trajectory-side processor)', write: false, pathArgs: [], kind: 'native', writeSubcommands: ['send', 'peer add', 'peer revoke', 'peer rotate', 'bind', 'unbind'] },
  { name: 'sleep', usage: 'sleep <seconds>', summary: 'wait without blocking the event loop (seconds 0..600; over 600 rejected)', write: false, pathArgs: [], kind: 'native' },
  { name: 'help', usage: 'help [command]', summary: 'list the supported commands, or show one command', write: false, pathArgs: [] },
]

export const SERENITY_BASH_COMMAND_NAMES: readonly string[] = SERENITY_BASH_COMMANDS.map((c) => c.name)

/** 原生命令名（v1.158.0；`native.ts` 的 SERENITY_CAPABILITIES 键一等一对应） */
export const SERENITY_BASH_NATIVE_COMMAND_NAMES: readonly string[] = SERENITY_BASH_COMMANDS
  .filter((c) => c.kind === 'native')
  .map((c) => c.name)

/** 收编自宿主工具的命令名（宿主同名工具在 CCC 内隐藏；见 guards.ts 的 absorbedHostTools 源） */
export const ABSORBED_HOST_COMMAND_NAMES: readonly string[] = SERENITY_BASH_COMMANDS
  .filter((c) => c.absorbedFrom === 'host')
  .map((c) => c.name)

/** 收编自 ACC 独立工具的命令名（供系统提示词说明块列出） */
export const ABSORBED_ACC_TOOL_COMMAND_NAMES: readonly string[] = SERENITY_BASH_COMMANDS
  .filter((c) => c.absorbedFrom === 'acc-tool')
  .map((c) => c.name)

/** 输出不走 32k 截断的命令（由元数据 `uncapped` 派生；⛔ 别在 service 里再写一份名单） */
export function isUncappedCommand(name: string): boolean {
  return SERENITY_BASH_COMMANDS.some((c) => c.name === name && c.uncapped === true)
}

/** 写类内建命令名（由元数据 `write` 派生） */
export const SERENITY_BASH_WRITE_COMMAND_NAMES: ReadonlySet<string> = new Set(
  SERENITY_BASH_COMMANDS.filter((c) => c.kind !== 'native' && c.write).map((c) => c.name),
)

/** 写动作全集：内建写命令名 ＋ native 命令的 `<命令> <子命令>`（写守卫用同一个 action 串） */
export const SERENITY_BASH_WRITE_ACTIONS: ReadonlySet<string> = new Set([
  ...SERENITY_BASH_WRITE_COMMAND_NAMES,
  ...SERENITY_BASH_COMMANDS
    .filter((c) => c.kind === 'native')
    .flatMap((c) => (c.writeSubcommands ?? []).map((s) => `${c.name} ${s}`)),
])

export function isSerenityBashWriteCommand(action: string): boolean {
  return SERENITY_BASH_WRITE_ACTIONS.has(action)
}

/** 某条命令的 usage（错误消息与提示块共用；不存在 ⇒ undefined） */
export function serenityBashUsage(name: string): string | undefined {
  return SERENITY_BASH_COMMANDS.find((c) => c.name === name)?.usage
}

/** `help` 输出 = 一行一条「用法 — 说明」 */
export function serenityBashHelpText(): string {
  return SERENITY_BASH_COMMANDS.map((c) => `${c.usage} — ${c.summary}`).join('\n')
}

/** `help <command>` 详情（v1.154.0 两层 help） */
export function serenityBashHelpFor(name: string): string | null {
  const spec = SERENITY_BASH_COMMANDS.find((c) => c.name === name)
  if (spec === undefined) return null
  const writeText = spec.kind === 'native'
    ? (spec.writeSubcommands !== undefined && spec.writeSubcommands.length > 0
        ? `write subcommands: ${spec.writeSubcommands.join(', ')}`
        : 'read-only command')
    : (spec.write ? 'write command (takes the write guard)' : 'read-only command')
  const timeout = isSearchCommand(name) ? `\n${searchTimeoutNote()}` : ''
  return `${spec.usage} — ${spec.summary}\n${writeText}${timeout}`
}

/**
 * 工具 description：声明支持的命令范围（生成，不手写）；v1.154.0 起只列命令名，用法交给 `help <command>`。
 * v1.158.0（owner 2026-12-16 19:28 令）：ACC 的工具面**只有 serenity_bash** —— 文件命令内建，
 * 其余命令（dashboard/praxis/ontology/container_git/msm/localstore/skill/trajectory/admin）都是它自己的原生命令。
 */
export function serenityBashToolDescription(): string {
  return 'Run one or more commands in a sandboxed bash-like shell confined to the CCC root (the single ACC entry point). '
    + '`commands` is an array of simple commands: each entry runs serially in order, every output kept. '
    + 'A failing command does not stop the rest. '
    + 'No pipes, redirections, substitution, variables, globbing, assignments, control flow, or `;`/`&&`/`||` lists. '
    + 'Paths resolve against the CCC root (the only cwd); escaping it is blocked. '
    + 'All commands are native; no other ACC tool exists. '
    + 'A non-zero exit is reported as `[exit code: N]`. '
    + 'Write each command itself — do not prefix `serenity_bash`. '
    + 'Quote arguments that contain spaces or shell glob characters (`*` `?` `[`), e.g. read "a b.md" or glob \'*.md\'. '
    + `Commands: ${SERENITY_BASH_COMMANDS.map((c) => c.name).join(', ')} (run \`help <command>\` for usage).`
}

/**
 * 系统提示词「核心工具」块（owner 2026-12-21 15:47 令：「我们核心工具的使用说明 还是要
 * 在系统提示词有个块 简洁完整的说明，避免LLM使用起来这么挣扎」）。
 * 从注册表派生（usage + summary），不另写第二份命令表；收编来源（宿主命令 / im-bridge）在引言里点名。
 */
export function coreToolsPromptBlock(): string {
  return [
    '=== Serenity Core Tools ===',
    '',
    'All ACC operations are commands of the single `serenity_bash` tool: pass `commands` as an array of simple command strings, executed serially in order with every output kept; a failing command reports its exit code without stopping the rest. No pipes, redirections, substitution, variables, globbing, assignments, or control flow. Paths resolve against the CCC root; quote arguments that contain spaces or shell glob characters. Run `help <command>` for full details and flags. The absorbed host commands (read / grep / read_image / web_fetch / glob / web_search) and im-bridge are commands here too — their standalone tools are not registered.',
    '',
    'Commands:',
    ...SERENITY_BASH_COMMANDS.map((c) => `- ${c.usage} — ${c.summary}`),
  ].join('\n')
}
