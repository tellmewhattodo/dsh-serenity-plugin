# Serenity ACC — a cognitive container for DeepSeek Harness

Version `1.166.11-dev.1` · host DSH `0.4.0-rc.1` (the only supported line) · MIT license · npm `@shgroup/dsh-serenity-hooks`

`@shgroup/dsh-serenity-hooks` is a runtime ACC plugin for DeepSeek Harness (DSH). It turns an ordinary directory into an AI **cognitive container (CCC)**: trajectory identity, long-term memory, action boundaries and outbound channels all live in files you can inspect, back up and move; a session is only a replaceable carrier.

## 1 Positioning

AI work stops depending on the memory of one conversation or the self-discipline of one model: goals, decisions and progress are written into the trajectory's `SESSION.md`, every action goes through the single tool `serenity_bash`, boundaries are enforced by interceptor code, and after a model swap, a rebuilt session or a restart the next carrier picks up without guessing.

## 2 What this is and why

Long-running AI work usually breaks in the same place: the context fills up and the rules and progress agreed earlier vanish; you switch models and both memory and boundaries reset; you tell it in the prompt "remember this" or "don't touch my config" and the moment it gets busy it forgets — silently.

This plugin moves those concerns out of the prompt and into mechanisms:

| What you care about | Where it lives |
|---|---|
| Who we are and how far we got | `AGENT_SESSIONS/<trajectory>/SESSION.md` — the body of the trajectory |
| Why it was allowed to do this step | the single pre-check of `serenity_bash` (path wall, blacklist, governance-file protection, write whitelist, credential guard) |
| Which carriers it has used | the binding file between trajectory and current carrier; a rebuild swaps the carrier in place, the trajectory stays |
| Who it is in touch with | cross-trajectory delivery (`send-now` / `send-later` / CRO / sidecar / subscriptions), IM / email / relay |
| Who can see it and when | settings panel, status capsule, trajectory-centric sidebar, `dashboard diag` |

A few terms (used consistently below):

- **ACC (Abstract Cognitive Container)**: this mechanism itself — tool surface, guards, injection, trajectory and delivery protocol.
- **CCC (Concrete Cognitive Container)**: one concrete directory. Its root carries a `.serenity` marker file; without the marker the plugin does not intervene at all.
- **Cognitive trajectory**: one long-running endeavor living in `AGENT_SESSIONS/<date>--<code>--<name>/`, with `SESSION.md` as its body; its only state change is a one-way archive.
- **Carrier**: one DSH session. Models change, contexts fill up, processes restart; replacing the carrier leaves the trajectory untouched. One trajectory holds at most one carrier.
- **Delivery**: getting a message (or an event) to a trajectory at its next wake-up — `send-now`, `send-later`, CRO, sidecar and trajectory subscriptions all use the same wake chain.

## 3 Capability overview

- **One tool**: `serenity_bash` is the only registered ACC tool; 37 native commands cover files, instruments, git, MSM, credentials, skills, trajectories, container administration, browser, ontology, diagrams, IM, email and relay (§5).
- **Trajectory lifecycle**: `trajectory create / use / rebuild / archive`; `rebuild` swaps the carrier in place and freezes the work log; `quiet rebuild` injects one quiet rebuild prompt when a bound trajectory has been idle for 10 minutes and its context reaches the threshold (configured per CCC, off by default). Declaration management: `trajectory validate` (schema/drift), `migrate` (legacy JSON → `trajectory.yaml`), `sweep` (automatic legacy-file sweep, also on the 60-second wake tick).
- **Delivery and wake-ups**: `send-now` / `send-later` write the wake registry and a 60-second clock collects them; CRO is judged each tick by the trajectory's own `cro-rule.ts`; sidecar is a resident subprocess channel; trajectory subscriptions notify a watcher when a member finishes a turn.
- **Outbound communication**: IM bridge (WeChat / QQ / Feishu, `im-bridge`), email bridge (IMAP / SMTP, `email-bridge`), data relay (HTTP item surface `/relay/v1/*` plus a WebSocket stream on the same port, port 3083, off by default).
- **Browser slots**: up to 20 slots, each an independent Chrome profile, with ownership; a watchdog reminds the owning session when it forgets to release one.
- **Ontology and diagrams**: `ontology` (Turtle judgement-set engine: init / check / explain / verify / review / compliance / viz), `diagram` (tag-format source → in-process raster image → attached to the conversation).
- **Safe mode and guards**: path wall, read/write blacklist, governance-file protection, credential guard, per-trajectory write whitelist, symlink-escape refusal, outbound output guard, per-trajectory tool allocation; safe mode only decides whether the host's native `bash` is hidden.
- **Panel and settings**: session status capsule (SAFE switch), trajectory-centric sidebar, settings section, in-container `dashboard` readings, and the local `/serenity/*` HTTP surface.

## 4 Install and enable

### 4.1 One tool

After installation the model sees exactly one more registered tool: `serenity_bash`. File operations, instruments, git, MSM, credentials, skills, trajectories, container administration, browser, ontology and diagrams — plus the absorbed `read` / `grep` / `read_image` / `web_fetch` / `glob` / `web_search` and `im-bridge` — are all its native commands (37 in total). There is no second ACC tool and no intermediate layer that registers tools, hides them, and proxies through this one. It stays visible whether safe mode is on or off; safe mode only decides whether the host's native `bash` is removed from the model's tool list.

### 4.2 Installation

```bash
# add to the DSH web profile
dsh plugin --profile web add @shgroup/dsh-serenity-hooks

# or install as a regular dependency and then declare it in the profile entry
npm i @shgroup/dsh-serenity-hooks
```

From source (when changing code):

```bash
git clone https://github.com/tellmewhattodo/dsh-serenity-plugin.git /path/to/dsh-serenity-plugin
dsh plugin --profile web add link:/path/to/dsh-serenity-plugin/hooks/dsh-serenity-hooks
```

The DSH profile lives under `$DSH_HOME` (default `~/.dsh`); this plugin's profile entry id is `serenity-hooks`. The deployment layer (`cordis.patch.yml` / the profile entry's `config`) can toggle `tools`, `guards`, `keeper`, `context`, `api`, `env`, `opencodeSkills` and set `serenityConfigPaths`. Restart `dsh web` after installing so both plugin and web client pick it up.

### 4.3 The CCC side

Put a `.serenity` file (the marker) at the root of the directory you want to hand to the AI; only then does the plugin take over. A typical CCC looks like this:

```
my-container/
├── .serenity                  # marker: without it the plugin does nothing
├── .opencode/serenity.json    # CCC configuration (§6.1)
├── .opencode/skills/          # domain skills
├── AGENT_SESSIONS/            # trajectory store; _archived/ is the read-only archive area
│   └── 2026-01-01--S001--example/
│       ├── SESSION.md         # the body of the trajectory
│       ├── trajectory.yaml    # trajectory declaration (primary; legacy trajectory.json mirror still read)
│       └── PROMPT.md          # trajectory charter
├── _tmp/                      # temporary artifacts and spilled long output
└── localstore.json            # credentials and local configuration (§6.4)
```

### 4.4 Enabling and self-check

1. Start a session inside a directory with `.serenity` — the system prompt carries the ACC container identity, the skill directory and the core-tools block;
2. Ask the model to run `dashboard health` and confirm the checks pass;
3. Use `trajectory list` to see existing trajectories and `trajectory create --id S002 --desc <description>` to create one;
4. The status capsule and the sidebar show container state and trajectory rows (§6.5).

## 5 Tools and commands

### 5.1 Input and receipts

The only argument of `serenity_bash` is `commands`: an array of strings, one simple command per entry. Entries run serially in order; each gets its own pre-check and keeps its own stdout / stderr / exit code; one failing entry does not stop the rest.

```json
{"commands": ["ls docs", "info docs/a.md"]}
```

- No shell is invoked: no pipes, redirection, variables, globbing, assignments or control flow, and no `;`, `&&`, `||`; express order with the array.
- The working directory is fixed to the CCC root; path escapes, symlink escapes, the blacklist, governance-file write protection, the credential hard list and the per-trajectory write whitelist are all refused at the same pre-check point.
- Exit codes: `0` success; `1` command failed or answered no (`test` false, `grep` no match); `2` syntax / usage / limit; `126` path or command refused; `127` unknown command.
- A stream over 32,000 characters keeps its tail and appends `[output truncated; full output: <path>]`; the full output lands in `_tmp/serenity-bash-out/`.
- Two-level help: `help` lists the table, `help <command>` gives usage, read/write class and description. The system prompt also carries the `=== Serenity Core Tools ===` block derived from the command table.
- The single source of truth for command metadata is `src/tools/serenity-bash/registry.ts`; help, the tool description and the write guard's decision are all derived from it.

### 5.2 File commands

| Command | Purpose |
|---|---|
| `pwd` | print the working directory (the CCC root) |
| `realpath <path>` | resolve a path inside the CCC root |
| `test -e\|-f\|-d <path>` | existence / file / directory test |
| `ls [-l] [-a\|-A] [-1] [-h] [path]...` | list directory entries or stat named files |
| `tree [-L <n>] [--files-only\|--dirs-only] [path]` | print a directory tree (depth 1–10, default 3) |
| `relpath <path>` | print the path relative to the CCC root |
| `mkdir [-p] <dir>...` | create directories (`-p` creates missing parents) |
| `rm [-r] [--dry-run] <path>...` | remove files (directories need `-r`) |
| `mv <src> <dst>` | move or rename (destination must not exist) |
| `cp [-r] <src> <dst>` | copy (directories need `-r`; destination must not exist) |
| `touch <path>` | create an empty file or update mtime |
| `reveal <path>` | open the path in the OS file manager |
| `info <path>` | print file metadata |
| `find [path] -name\|-iname <pattern> [-type f\|d] [-maxdepth <n>] [--absolute]` | find entries by name (glob or substring) |

### 5.3 ACC native commands

| Command | Purpose |
|---|---|
| `dashboard [health\|time\|diag]` | container instruments: health self-check / clock / runtime diagnostics |
| `praxis [eap\|neat\|cce\|ontology]` | load a cognitive framework on demand (omitted = index) |
| `ontology <init\|check\|explain\|verify\|review\|compliance\|viz> <file> [...]` | ontology engine (Turtle judgement sets) |
| `container_git status\|log\|diff\|preview\|commit\|merge\|push\|pull` | CCC repository operations (CCC repo only) |
| `msm [--help <name>]` / `msm <name> [args...]` | run a registered CCC MSM (no name = index) |
| `localstore <list\|get\|set\|unset\|show\|doc>` | credential / config store (`localstore.json`) |
| `skill <guide\|create\|check\|review\|index\|status> [name]` | skill creation and checks |
| `trajectory <list\|show\|create\|use\|rebuild\|archive\|uid\|cro-guide\|resident\|send-now\|send-later>` | trajectory lifecycle and delivery |
| `admin config ...` / `admin msm ...` | CCC administration: config inspection and MSM registry |
| `diagram '<source>' [--width N] [--name X]` | tag-format source → diagram, shown in the conversation |
| `browser <action> [--slot b1] [--flag value]` | browser slot manager and page control (30 actions, `help browser` lists all) |
| `read <path> [--offset N] [--limit N]` | read a text file with line numbers (default 2000 lines) |
| `grep [OPTIONS] '<pattern>' [path...]` | regex content search (GNU grep style) |
| `read_image <path>` | read an image and attach it to the conversation |
| `web_fetch <url> [--max-time N]` | fetch http(s) text (up to 100k characters) |
| `glob '<pattern>' [path]` | find files by glob (mtime order, max 100) |
| `web_search <query>` | search the web via the host web provider |
| `im-bridge <channel> <action> [...]` | IM send/receive and status (WeChat / QQ / Feishu) |
| `email-bridge <send\|list\|read\|search\|folders\|status\|contacts>` | standard email (IMAP / SMTP) |
| `sidecar status` / `sidecar send <text>` / `sidecar guide` | mechanical sidecar for this trajectory (stdin/stdout NDJSON) |
| `relay status\|peers\|inbox\|send\|peer ...\|bind\|unbind\|guide` | data relay (HTTP item + WebSocket stream) |
| `sleep <seconds>` | wait (0–600 seconds, without blocking the event loop) |
| `help [command]` | list commands or show one command's usage |

### 5.4 Absorbed host tools

Inside a CCC session the host tools `read`, `grep`, `read_image`, `web_fetch`, `glob` and `web_search` are hidden; their capability is served by the same-named `serenity_bash` commands. `write`, `edit`, `apply_patch`, skill loading, subagent, goal and timeline remain host-provided. Full parameters and boundaries: [docs/03-tools-and-commands.md](docs/03-tools-and-commands.md).

## 6 Configuration

### 6.1 CCC configuration (`.opencode/serenity.json`)

| Key | Purpose |
|---|---|
| `safeMode.blacklist` | write blacklist (path substrings); governance files (`.serenity` and friends) are additionally protected in code |
| `im` | CCC-level IM channel: `accounts` (account rows, credentials in localstore), `routes` (channel user id → trajectory code, `*` fallback), `hook` (recording script) |
| `email` | CCC-level email routing and recording hook; accounts and credentials live in the machine-level `email` section |
| `trajectorySubscriptions` | trajectory message subscriptions: a watcher watches a set of members and is notified when any member finishes a turn (notification only, not control) |
| `toolAllocation` | per-trajectory exclusive tool allocation: `{ "<trajectory>": ["<tool name>"] }` |
| `cognitiveTrajectory.skills` | CCC-level skill supply, unioned with the trajectory's own `SESSION.md` declaration |
| `localstore.gitTrack` | whether `localstore.json` is committed to the container repo (`allow` / `deny`, default `deny`) |
| `containerGit.preCommitHook` | pre-commit script for `container_git commit` (relative to the CCC root) |
| `userQuotes.enabled` | user-quote ledger switch (off by default, must be explicit `true`) |

### 6.2 Trajectory declaration (inside the trajectory directory)

- `trajectory.yaml` — the trajectory declaration **primary** (every field optional; unset means unrestricted): `name`, `tools` / `msms` / `commands` whitelists (`serenity_bash` command level, entries may narrow to sub-actions such as `"browser shot"`), `writes`, `resident.serves`, `prompt: { injection, replaces }`, `cro.host`, `relay.peers`, `im.account`, `email.account`; in the compatibility period `systemPrompt` / `systemPromptFile` are still read. **Unknown keys are reported as errors**; read precedence `trajectory.yaml` → `trajectory.json` → `trajectory-constraint.json` → `skiff.json` (the last three are the legacy family, still read); writes go to the yaml primary and refresh the legacy mirrors (`trajectory.json`, `name.md`, `im-account`, `email-account`, `cro-host-binding`).
- **Retired (2026-12-31)**: `model` (a trajectory can no longer choose its model; the carrier always uses the host default model) and trajectory-level `cognitiveTrajectory: { session, keeper, rebuild }` (the three disciplines always participate); writing them into a file is ignored. The CCC-level `.opencode/serenity.json` `cognitiveTrajectory.skills` is a different key (CCC-level skill supply) and remains valid.
- `PROMPT.md` — the trajectory charter (append / replace closed set), appended after the container layer and the quality layer.
- `SESSION.md` — the trajectory body: goal, boundaries, decisions with reasons, milestones, current state, open questions.
- `cro-rule.ts` present enables CRO; `sidecar.ts` present enables the sidecar; `name.md` / `im-account` / `email-account` / `cro-host-binding` are legacy single-value files that are still read (the yaml fields `name` / `im.account` / `email.account` / `cro.host` take precedence).

### 6.3 Machine-level configuration and settings panel

- `~/.dsh/serenity-hooks.json` (mode 0600): the gateway (port 3081, passwords stored only as scrypt hashes, optional TOTP), relay, the active-send entry `weixinApi` (port 3082, loopback only), `persona` and the work register `workRegister`.
- The `serenity-hooks` entry `config` in the DSH profile: `serenityConfigPaths`, `tools` / `guards` / `keeper` / `context` / `api` / `env` / `opencodeSkills`, `keeperThreshold`, `humanChannel` (machine-level human-channel accounts and subscriptions), `email` (ACC global email accounts), `hostToolAllocation` (host-level per-trajectory tool allocation), `cccLifecycle` (per-CCC lifecycle), and the panel-writable volatile keys `gatewayEnabled`, `rebuildThresholdK`, `croEnabled`.
- Read precedence: panel layer > deployment layer > built-in default; simple settings have a single read entry, `readSimpleSettings()`.
- `cccLifecycle` overrides the rebuild threshold per CCC name (first line of `.serenity`) and can turn on quiet rebuild (off by default, threshold defaults to 200k; the idle window is 10 minutes):

```yaml
cccLifecycle:
  my-container:
    rebuildThresholdK: 400
    quietRebuild:
      enabled: false
      thresholdK: 200
```

### 6.4 Credentials (`localstore.json`)

Every secret lives only in the CCC's `localstore.json`: `localstore list / get / set / unset / show / doc` is the only access path, the panel and receipts report only whether a value exists and never echo it, and direct reads of the file are refused for all read/write tools. Whether it is committed with the container repo is decided by `localstore.gitTrack` (default `deny`). Relay peer keys live under `RELAY_KEY_<PEER_ID>`.

### 6.5 Panel and interaction surface

- The status capsule beside the session title: a green dot and the SAFE slider; the safe-mode switch is on the human side. When it is on, native `bash` disappears from the model's tool list while `serenity_bash` stays available.
- The sidebar is trajectory-centric: the first line of a trajectory row is the display name, the second is the code and next wake-up; right-click offers trajectory lifecycle actions (details, pin, rename, copy id, archive); an ordinary session row offers "create and bind trajectory".
- Pins go to `AGENT_SESSIONS/.trajectory-pins.json` (trajectory-level, survive carrier swaps); renaming writes the declaration `name` (with a `trajectory.yaml` present it also refreshes `name.md`; an ordinary trajectory writes only `name.md`); archiving moves the directory one way into `AGENT_SESSIONS/_archived/` with no restore entry in the UI.
- The local HTTP write surface lives under `/serenity/*` and accepts only requests carrying the `x-serenity-ui: 1` header.

## 7 Documentation index

| Document | Contents |
|---|---|
| [docs/README.md](docs/README.md) | document index and layering rules (which one counts) |
| [docs/01-architecture.md](docs/01-architecture.md) | architecture: domain split, dependency direction, main paths, invariants |
| [docs/02-host.md](docs/02-host.md) | host contract: service list, version line, contact points |
| [docs/03-tools-and-commands.md](docs/03-tools-and-commands.md) | full reference of the single tool and its 37 commands |
| [docs/04-lifecycle.md](docs/04-lifecycle.md) | trajectory lifecycle, carrier, rebuild, delivery and wake-ups |
| [docs/05-operations.md](docs/05-operations.md) | operations, gates, releases, troubleshooting |
| [CHANGELOG.md](CHANGELOG.md) | changelog and version history |
| [LICENSE](LICENSE) | MIT license |

## 8 Development and gates

One command runs the whole release gate: `msm dsp-develop gate` (version → lockfile → readme-sync → typecheck → typecheck-scripts → test → coverage → build → pack-check → typecheck-host). Day to day: `msm dsp-develop test --filter <pattern>`, `msm dsp-develop build`, `msm dsp-develop deploy` and `msm dsp-develop publish`. The in-package `hooks/dsh-serenity-hooks/README.md` is generated: `msm dsp-develop readme-sync` copies the repository-root `README.md` and rewrites relative links to absolute GitHub URLs; do not edit it by hand. The host version is pinned at `0.4.0-rc.1`. Details: [docs/05-operations.md](docs/05-operations.md).

## 9 License

MIT; see [LICENSE](LICENSE).
