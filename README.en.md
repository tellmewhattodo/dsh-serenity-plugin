# Serenity ACC — turn AI work into a long-running endeavor

> Have you ever felt this? You are working with an AI on a project, the context fills up halfway, and it
> forgets everything you agreed on; you switch models and all the rules stop counting; you tell it
> "don't touch my config" and it changes it anyway; and when something goes wrong, you cannot trace
> from the chat history what it actually did.
>
> Serenity ACC is built for exactly this. It turns an ordinary directory into an AI **cognitive
> container**: the agent's work lives in files you can see, keep, and hand over, instead of depending
> on one conversation's memory or one model's self-discipline.

## 1 What you are here for

If you want the following, this system is for you:

- **Work on one thing over the long run** (a project, a research line, a business thread) and keep
  going when the model changes, the machine restarts, or the context is compacted;
- **Let the AI actually act** (edit files, run tools, record progress, commit code) while always being
  held inside clear boundaries — what it may change, what it must not touch, with refusals when it
  crosses the line;
- **Swap models like parts**: memory and rules do not live inside a model, so whoever takes over
  continues the same work;
- **Trace every step**: what it knew, decided, and touched at which moment can be found in files,
  rather than reduced to a final conclusion;
- **Write rules as mechanisms**: instead of asking in the prompt "please remember" or "try not to",
  which fails the moment it gets busy — silently.

Once inside, you can expect roughly this:

| What you expect | What Serenity ACC gives you |
|---|---|
| It remembers what we did | The body of long-running work is `SESSION.md` plus the dialogue/log archive beside it; sessions can be rebuilt, the archive does not vanish |
| It will not run wild | Path wall, read/write blacklist, governance-file protection and credential guard are enforced by code; refused actions leave explicit error codes |
| I can always see and take over | All state is files in the directory; the left sidebar lists trajectories; the safe-mode switch is on the human side |
| I am not locked to one model | A trajectory belongs to the directory, not a model; change the model or the carrier session and the trajectory continues unchanged |
| Rules can evolve | Rules are files; editing the file takes effect; every decision carries its reason so the next handover rebuilds it without guessing |

It is equally worth saying what **this is not for**:

- You only want a ready-to-use chat window — the host alone is enough; what is added here is a whole
  body of long-term archives and boundaries;
- You want an agent framework, workflow orchestrator or model gateway — this plugin defines no agent
  loop, picks no model, proxies no requests; those belong to the host;
- You have no intention of letting AI touch file directories or version control — Serenity uses
  directories and files as its substrate, and that is its root;
- You want a fully automatic agent that makes every decision for you — Serenity keeps important
  switches on the human side; what it offers is inspectable, pausable collaboration.

### 1.1 A real example: the household assistant

Inside Serenity there is a household assistant trajectory (split into two independent trajectories by
the person it serves). It has no dedicated "assistant framework": it is an ordinary trajectory in the
container — one `SESSION.md`, one `trajectory.json`, a whitelist of tools and write paths, plus a
WeChat send/receive channel assigned to it. The mechanisms it uses are exactly what this document
describes.

Where it sits now used to run an entire standalone family AI platform (OpenClaw): its own gateway,
fourteen built-in skills, a three-layer memory system and two dedicated virtual machines. The
platform was retired as a whole and the assistant moved into Serenity with only the WeChat channel kept;
its old memory was first condensed into an archive of five hundred-odd lines, and the platform's
processes, skill packages and VMs were then torn down. Today it goes further than
that platform on three fronts:

- **Action**: it does not merely answer questions. It can look things up and call the household's
  small service tools (mail, downloads, subscription lookup); when something is not its domain, it
  hands the message verbatim to the line responsible (instant delivery), waits for the reply, and
  brings the conclusion back verbatim. Its write permission is mechanically limited to its own
  directory and `_tmp/`; crossing that line is refused by a guard.
- **Memory**: its long-term memory is a readable, back-up-able `SESSION.md` plus the decision and
  evidence archive beside it — who said what, which rule came from whose sentence, what is done,
  what is still waiting for whom, each pointing back to the original text. When context fills it
  compresses structurally: details move into dated archives and the body keeps conclusions and
  pointers; change the model or rebuild the session and the memory stays put. Its archive already
  holds five hundred-odd numbered decisions and criteria, day-by-day milestones, and more than
  thirty generations of frozen logs.
- **Planning**: it writes "things to do later" into files — reminders due at a given time, a wake
  schedule, questions waiting for your ruling (each with a recommendation and the consequence of not
  deciding), and its own code of conduct; it also grows rules out of every correction and writes them
  into that code, so the next occupant obeys them too. When you mention something that should happen
  every year from now on, for example, it writes it into its own reminder list, hands execution to
  the line responsible for household logistics, relays the reply back when it arrives, and never
  nags when no reply comes.

Why it surpasses that dedicated platform: **its capability grows on the container, not in a
framework custom-built for one assistant.** The same container mechanisms serve every trajectory —
files as memory, tools as action, cross-trajectory delivery as collaboration, guards as boundaries,
rebuild as continuity — so an ordinary trajectory given a WeChat channel becomes a long-running
assistant with action, memory and planning all online, without keeping a platform that bloats,
breaks on its own, and needs a separate place to preserve its memory.

### 1.2 A real example: the trajectory that develops this container

The document you are reading was written by one such trajectory. It has no special status — it lives
in the same container, its body is a `SESSION.md`, its charter is a `PROMPT.md`, and its write
permission is mechanically limited to its own directory and `_tmp/`. Its job is just one thing:
**developing Serenity ACC itself**.

An ordinary working day looks like this:

- **Read its own body first**: `SESSION.md` (goal, boundaries, decision index, current state, open
  questions for you) plus the handover note the previous carrier left at the top of the log — what was
  done, what was left unfinished. The conversation is only a rebuildable carrier; after the context
  is cleared, these two files let it pick up with zero guessing (the trajectory has crossed dozens
  of rebuilds).
- **Write decisions so they can be reconstructed**: for every trade-off it records what was decided,
  why, and which routes were rejected. For example, "`serenity_bash` is Serenity's only ACC operation
  tool; every other capability is one of its native commands, not a separately registered tool that
  gets hidden" — the reason and the cost are both in the record, so any later carrier can rebuild the
  conclusion from it.
- **Change code and pass the gates**: typecheck, host type reconciliation, full test suite, coverage,
  build, packed-file audit.
- **Dev track**: bump `x.y.z-dev.N` → deploy to the local profile → restart `dsh web` → verify with
  real readings (`accVersion` from `dashboard health`, content check of the installed
  copy, one real command and its receipt) — "tests are green" is not the same as "the running process
  is new".
- **Release track**: only after a topic closes — finalize the version, write the changelog, run every
  gate, verify installation in a clean docker environment, commit, annotated tag, push to both
  remotes, `npm publish`, confirm the public install path with `npm install`, restart, accept on the
  real machine.
- **Leave a trace**: milestones go into `SESSION.md` (one line plus an evidence pointer), execution
  details go into the commit message, attempts and failures stay in the process log — whoever takes
  over can re-take every piece of evidence by following the pointers.

It shows the container is not only for a household assistant: **long-running engineering is itself the
strictest sample of this container's usage** — what has to survive model swaps, rebuilds and releases
is not only the task list but judgement itself.

## 2 Quick start (2 minutes)

Needs Node ≥ 20 (or bun) and a supported DSH release line.

```bash
# 1 install (joins the DSH web profile automatically)
dsh plugin --profile web add @shgroup/dsh-serenity-hooks

# 2 restart dsh web (plugin and web UI take effect together)
dsh web

# 3 verify: open a session inside a directory that has a .serenity marker
#   · the session starts with the container identity and the skill catalog
#   · a status capsule appears next to the session title (green dot + SAFE slider)
#   · have it run dashboard health: all three self-checks pass
```

Uninstall: `dsh plugin --profile web remove @shgroup/dsh-serenity-hooks`

From source (when you change the code):

```bash
git clone https://github.com/tellmewhattodo/dsh-serenity-plugin.git
cd dsh-serenity-plugin
dsh plugin --profile web add link:$(pwd)/hooks/dsh-serenity-hooks
```

Do **not** use `dsh plugin add github:…` — that URL points at the repository root, not at the plugin
package, so nothing loads.

After installing, a first session can go like this:

1. Open a session inside the container directory and tell it to read `SESSION.md` (or create a new
   trajectory);
2. Have it run `dashboard health` and confirm all three self-checks pass;
3. Tell it directly what you want to work on over the long term — it will first write the goal,
   boundaries and open questions into the trajectory, then start;
4. You can right-click the trajectory row in the left sidebar to name it, pin it, or view details.

## 3 Core concepts

### 3.1 Concrete Cognitive Container (CCC)

**A directory plus a `.serenity` marker file.** Without the marker the plugin does nothing at all;
with it, the directory is the AI's field of work.

A container typically looks like this:

```
my-container/
├── .serenity            ← marker: this directory is a container (without it the plugin does nothing)
├── .opencode/skills/    ← domain skills: one body of knowledge per domain, may carry small tools (MSM)
├── AGENT_SESSIONS/      ← the vault: one directory per cognitive trajectory, SESSION.md is its body; _archived/ is the archive
├── _tmp/                ← images, files and temporary artifacts pasted into the conversation land here
└── localstore.json      ← credentials and local preferences (not committed by default; a private repo may set gitTrack)
```

Why a directory: because a directory is memory you can see, back up, manage with git and carry with
you. What the agent remembers lands in files instead of inside some model service — that is the
precondition for the whole system to be inspectable, migratable and handover-able.

### 3.2 Cognitive trajectory

A piece of **long-running engineering**, not a one-off chat. It lives in
`AGENT_SESSIONS/<date>--<code>--<name>/`, and `SESSION.md` is its body: goals, identity and
boundaries, decisions and reasons, milestones, current state, and questions waiting for you. It has
no lifecycle — it never completes, closes or expires; the only state change is **archive** (one-way
move into `_archived/`, directory and `SESSION.md` kept byte-identical).

A trajectory also has a few stable small parts: the first line of `name.md` is its display name;
`AGENT_SESSIONS/.trajectory-pins.json` records trajectory-level pins; `trajectory.json` can narrow
its permissions when needed; `wake-registry.json` records scheduled wakes it set for itself or you.

### 3.3 Session

The trajectory's **rebuildable carrier**. The model changes, context fills, processes restart —
replace the carrier and the trajectory stays put. At any moment a trajectory has one current carrier;
a rebuild clears that session in place (or opens a new one as needed), while the trajectory's files
lose nothing.

### 3.4 Why split them this way

- **Identity belongs to the trajectory, not to any session.** Changing models, reopening a window or
  rebuilding context never replaces "who we are and where we got to".
- **Memory lives in files, not in the model.** So you can read, edit, audit and take it with you; and
  changing models does not cause amnesia.
- **The carrier is disposable; the archive is not.** Context is bounded — admit it, and make rebuild
  a first-class action instead of waiting for random loss.
- The name "Serenity" draws on the Ship of Theseus: planks are replaced one by one and it is still
  the same ship; the voyage does not start over at the last replacement.

## 4 Tools and command reference

### 4.1 One tool

Only **1 tool** is registered: the always-on `serenity_bash` (as of 2026-12-21 `im-bridge` is also a
native command of it).

Every ACC capability is a **native command of `serenity_bash`** — file operations, instruments, git,
MSMs, credentials, skills, trajectories, container administration, the browser, and the absorbed host
tools (`read`/`grep`/`read_image`/`web_fetch`/`glob`/`web_search`) plus `im-bridge`/`email-bridge` all go through one command entry
(§4.3). There is no layer of "hidden old tools": nothing else is registered, hidden from the model and
then proxied by `serenity_bash`. Each command's full documentation is exactly what
`help <command>` prints.

### 4.2 What `serenity_bash` is

**A limited entry that borrows bash syntax — not real bash.**

- One call passes `commands: string[]`: each entry is one simple command, executed serially in
  order with every output kept (multiple commands get a `$ <command>` header each); **no shell, no
  command string assembly**: no pipes / redirections / variables / globs / control flow /
  assignments, and no shell command lists (`;` / `&&` / `||`) — use the array for multiple commands
- Working directory is **fixed to the CCC root** (no `workdir` parameter)
- Path guard: outside the container / blacklist / governance files (`.serenity` etc. are
  write-protected) / credential hard list (`localstore.json` is always refused) / trajectory write
  allow-list / symlink escape — every one checked in a **single throat**
- Exit codes: `0` success / `1` command failed / `2` syntax·usage·limit / `126` path refused or
  command refused / `127` unknown command
- A stream over 32,000 chars keeps its tail and appends `[output truncated; full output: <path>]`
  — the full output lands under `<CCC>/_tmp/serenity-bash-out/`; read that path to recover the
  dropped head
- Whether safe mode is **on** or **off**, `serenity_bash` stays visible and usable; safe mode only
  decides whether native `bash` is hidden

**One call can pass several commands** (the `commands` array; each entry is still one simple
command — the array expresses order, not a shell list operator):

```
{"commands": ["ls docs", "info docs/a.md"]}
```

- Each entry is preflighted independently (parse / command allow-list / path guard / mkdir gate, …):
  a failing entry returns its own error block and exit code; the other entries still run
- Entries run **serially** in array order; a failure in one (preflight or runtime) does not stop the next
- Each entry collects its own stdout / stderr / exit code and **every output is kept**: a single
  command keeps the old format verbatim; multiple commands get a `$ <command>` header each —

```
$ ls docs
a.md
sub
$ info docs/a.md
type: file
…
```

- The call's exit code is the last command's exit code; all entries together are capped at 8 KiB
- If any entry is an uncapped command such as `praxis`, the whole result is exempt from the host's
  token folding; image-producing commands attach their images in order as `images[]` (up to 8 per call)

Two-layer help: `help` lists the full table, `help <command>` gives one
command's usage, read/write status and full documentation. The system prompt also carries a
`=== Serenity Core Tools ===` block derived from the registry (one line of usage + summary per
`serenity_bash` command), so discovery does not depend on the model remembering to call `help`.

### 4.3 Command table

**File commands** (operate directly on the container directory; no shell):

```
pwd  realpath  test  ls [-l] [path]...  tree [-L n]  relpath
mkdir [-p]  rm [-r] [--dry-run]  mv  cp [-r]  touch  reveal  info  find
```

**ACC commands** (native commands of `serenity_bash`):

| Command | What it does |
|---|---|
| `dashboard [health\|time\|diag]` | always-on instruments: three self-checks / clock / runtime diagnosis (live sessions, wake clock, CRO, wake registry) |
| `praxis [eap\|neat\|cce\|ontology]` | on-demand method injection: EAP / Neat / CCE / ontology engineering |
| `ontology <init\|check\|explain\|verify\|review\|compliance\|viz> <file>` | ontology engineering engine (Turtle criteria sets); `init` writes a template |
| `container_git <status\|log\|diff\|commit\|preview\|merge\|push\|pull>` | the container's git: `status [--short]`, `commit -m msg [paths...] [--no-push]` (no paths = whole-repo `add -A`); **`commit --files a.md,b.ts`** explicit list (ignored-file partition, empty-commit refusal, pom version-line gate, warn-only pre-commit hook), **`preview --files`** read-only preview, **`merge [--source S] [--pick file:ours\|theirs] [--dry-run] [--no-managed-fix]`** merges `origin/<source>` into the current branch (ACC-managed registry conflicts are JSON-unioned); unknown flags / `--worktree` rejected; **never force-pushes** |
| `msm [--help <name>] [name] [args...]` | run a registered small tool (no args = catalog, `--help` = usage) |
| `localstore <list\|get\|set\|unset\|show\|doc>` | credentials and local preferences (`localstore.json`) |
| `skill <guide\|create\|check\|review\|index\|status>` | creator for enhanced skills |
| `trajectory <list\|show\|create\|use\|rebuild\|archive\|uid\|send-now\|send-later\|cro-guide\|resident>` | cognitive trajectory: create / show / switch / in-place rebuild / archive / **wake at a future instant** (`send-later`) / **deliver right now** (`send-now`) |
| `admin <config\|msm> <action>` | the maintenance bay: `config` (manual index / trajectory constraint / current values) + `msm` (registry management) |
| `diagram '<source>' [--width N] [--name X]` | tag source → diagram, rasterized in-process and shown in the conversation (no browser, no file) |
| `browser <action> [--slot b1] [--flag value]` | browser slot manager (up to 20 independent Chromes) + page control + extensions: slot actions (`acquire`/`release`/`list`…) and page actions (`open`/`goto`/`ax`/`shot`/`click`…); `help browser` lists all 30 actions. Slots carry ownership and state; if you forget to release one, the watchman nudges the session holding it |
| `read <path> [--offset N] [--limit N]` | read a text file with line numbers (default 2000 lines; binary refused) — the former host `read` tool |
| `grep [OPTIONS] <pattern> [path...]` | search file contents with a regex (GNU grep style: `-i -v -c -l -L -o -w -x -F -E -e PAT -m N -A/-B/-C N -h -q -r -n --include G --exclude G --exclude-dir D --max N --all`; `path:line:text`; exit 1 on no match; directory targets above 20000 files / 64 MB are not scanned — exit 2 plus the candidate distribution by top entry so you narrow the path) — the former host `grep` tool |
| `read_image <path>` | read an image (PNG/JPEG/WebP/GIF) and attach it to the conversation — the former host `read_image` tool |
| `web_fetch <url> [--max-time N]` | fetch a http(s) URL and return its text (up to 100k chars) — the former host `web_fetch` tool |
| `glob <pattern> [path]` | find files whose paths match a glob pattern (`**`/`*`/`?`): mtime order, up to 100 results, skips VCS metadata dirs, includes hidden/ignored files — the former host `glob` tool |
| `web_search <query>` | search the web via the host web provider: optional summary answer plus a list of source URLs (with snippet/date) — the former host `web_search` tool |
| `im-bridge <channel> <action> [--user U] [--text T] [--text-file F] [--file F] [--caption C] [--account A] [--plain] [--limit N]` | send messages to contacts (WeChat / QQ / Feishu): `send`/`send-file`/`users`/`status`/`contacts`/`recent` (recent QQ group messages for group context — captured from the official gateway event stream; the official platform has no history API; `--limit` defaults to 20, 1..100); use `--text-file <path inside this CCC>` for long or multi-line Markdown (mutually exclusive with `--text`), and `--plain` to force plain text on QQ; Feishu works with just an App ID + App Secret (no `send-file`); only trajectories with an `im-account` binding file (or named in legacy `im.routes`) may run it (the former standalone `im-bridge` tool) |
| `email-bridge <send\|list\|read\|search\|folders\|status\|contacts> [--account A] [flags...]` | standard email (IMAP/SMTP) via ACC-global accounts: `send`/`list`/`read`/`search`/`folders`/`status`/`contacts`; only trajectories with an `email-account` binding file (or named in legacy `email.routes`) may run it; see `admin config docs email-bridge` |
| `sidecar status \| sidecar send <text> \| sidecar guide` | mechanical sidecar (opt-in: `sidecar.ts` in the trajectory directory enables it; the machine binding must allow this host; no port, no token, no LLM): a resident child talks both ways with the trajectory over stdin/stdout NDJSON; `status` reports file/host/running/pid/restarts/lastError; `send` writes one message frame (no connection ⇒ `SIDECAR_NOT_CONNECTED`); `guide` prints the authoring guide (also `admin config docs sidecar`); Sidecar injections default to wake-now (steer into the running turn, start a turn at once when idle); subscribe to streamed assistant text with channel.onDelta (delta frames + a same-id final message; unsubscribed sidecars get no new frames); design: `docs/sidecar-design.md` in the plugin repo |
| `sleep <seconds>` | wait N seconds (0..600, integer or decimal) without blocking the event loop; invalid or over 600 ⇒ `INVALID_ARGS` exit code 2; `sleep 0` returns at once; prints `slept <seconds>s`; a cancelled turn (exec.signal abort) ends it at once with `sleep: aborted` |

**Read-only note**: `sort`/`awk` do not exist; `grep` / `glob` are now native commands, and `find` still finds files by name.

### 4.4 Absorbed host tools and old tools

Only 1 tool is registered: the always-on `serenity_bash` (`im-bridge` became a native command on 2026-12-21).

These host tools are hidden in CCC sessions (their capabilities are the same-named `serenity_bash`
commands, see §4.3): `read`, `grep`, `read_image`, `web_fetch`, `glob`, `web_search`.

Still provided by the host and not in `serenity_bash`: `write`/`edit`/`apply_patch` (multiline or
structured payloads), `skill` loading, the `subagent` family, `timeline_*`, the goal tools, etc.

`browser_slot` was merged into `serenity_bash` as the `browser` command; that tool name is no longer registered.

### 4.5 Trajectory-level constraint actions

`trajectory.json` can narrow a trajectory's permissions: `tools` (tool allow-list) and the
**command-level** `commands` (the `serenity_bash` command allow-list; same three states as `tools`:
absent = no narrowing / `[]` = refuse everything except `help` / non-empty = only those listed;
an entry may also narrow a native command to one sub-action, e.g. `"browser shot"`, while a bare
`"browser"` allows all of its actions).
Out-of-bounds calls ⇒ `COMMAND_DENIED` (exit code 126); `help` is always available.
`admin config validate` checks unknown command names, and
`admin config list` includes a `commands` column in its summary.

### 4.5.1 Per-trajectory tool allocation (toolAllocation, CCC level)

Some tools should be available only to specific trajectories (for example desktop control tools only
to the desktop-operator trajectory). This is **not** in `trajectory.json` (which can only narrow a
trajectory's own tool surface); allocation is a container-level decision in `.opencode/serenity.json`'s
`toolAllocation`:

```json
{
  "toolAllocation": {
    "desktop-operator": ["computer_screenshot", "computer_windows", "computer_click"]
  }
}
```

Allocation = exclusive: tools listed there are visible and callable only by the trajectories listed;
all other trajectories (and sessions not bound to a trajectory) cannot see or call them; tools not in
the table are unaffected. Several trajectories listing the same tool share it. Keys may be a
trajectory code or directory name; any tool name works (including host or third-party tools such as
`computer_*`). Changes take effect immediately (read on every step), no restart. `admin config validate`
validates the shape and whether keys match an active trajectory (fail-closed: a typo hides the tool
from everyone); `admin config view` shows the current table.

### 4.5.2 Host-level allocation (hostToolAllocation, plugin config)

CCC-level `toolAllocation` only governs **this CCC**: another CCC has no such table and tools
registered by third-party plugins (e.g. `computer_*`) stay visible there. To manage "a tool is only for
these trajectories" once for the whole dsh host, put `hostToolAllocation` in the plugin config
(profile `cordis.patch.yml` → `serenity-hooks` entry `config`):

```yaml
hostToolAllocation:
  "home-serenity/desktop-operator": ["computer_screenshot", "computer_windows", "computer_click"]
```

Same semantics as CCC-level (allocation = exclusive: only matching sessions see and call the listed
tools; everything else is hidden and refused; tools not listed are unaffected). Keys are
`"<cccName>/<trajectory code or dir>"` (recommended) or a bare `"<trajectory>"` (any CCC); the CCC
name is the first line of `.serenity`. Non-CCC sessions, unbound sessions and other CCCs are hidden
and refused too (fail-closed). It is **machine-level** (one per dsh process, not per CCC) and applies
when the process restarts. When both levels exist, visibility is the intersection (both must allow).

### 4.6 Runtime diagnosis

`dashboard diag` (always visible, no declaration needed): live sessions / wake
scheduler clock / CRO-enabled trajectories / wake registry (future vs overdue).

### 4.7 Trajectory lifecycle settings (per-CCC rebuild threshold and quiet rebuild)

The Settings "Trajectory Lifecycle" block is set per **CCC** (key = CCC name, the first line of
`.serenity`), in the plugin config (profile `cordis.patch.yml` → `serenity-hooks` entry `config`)
under `cccLifecycle`:

```yaml
cccLifecycle:
  home-serenity:
    rebuildThresholdK: 400      # advisory rebuild threshold for this CCC (K tokens); falls back to global rebuildThresholdK
    quietRebuild:
      enabled: true             # quiet rebuild switch (default off, experimental)
      thresholdK: 200           # trigger only when projected context reaches this (K tokens)
```

- **CCC override > global fallback**: if a CCC sets `rebuildThresholdK`, only its value is used;
  otherwise the global rebuild threshold from the Settings panel applies.
- **quiet rebuild (experimental)**: when a bound trajectory in a CCC has been **idle for 10 minutes**
  (measured: request cache hit stays ~86% at 20-30m but drops to ~26% at 30-60m; the old 27m window
  left only 3 minutes of margin before the ~30m cache wall) and projected context is ≥ that CCC's
  quiet threshold (default 200k), the scheduler injects one hint telling the model to record progress
  and call `trajectory rebuild`. On successful injection the scheduler arms a quiet intent for that
  session; the next rebuild consumes it as quiet, and no flag from the model can change that — an
  active rebuild always resumes work. **Not-loaded (cold) sessions are included too**: idle time
  and prompt pressure are estimated from the session-log tail; when matching, the session is loaded
  through the host and re-checked with exact context; at most 1 injection per 60s tick (most recently
  active first, hottest cache cleared first). After rebuild **one steer is still sent**, but its text
  is "read trajectory progress and stay idle" — it does not resume work automatically; one injection
  per idle period, no retry, switch defaults off.

### 4.8 Host goal auto-continuation and recreate-on-rebuild

The host DSH goal (`ctx.goals`, `create_goal` / `update_goal` tools) is stored per session.
Serenity preserves it on two paths (design: [`docs/host-goal-continuity.md`](./docs/host-goal-continuity.md)):

- **Interrupted-safety-net auto-continuation**: after successfully resuming an interrupted session, if that session has an `active` and `disarmed` goal (the host disarms it on process restart) with remaining round budget, ACC rearms it via `ctx.goals.resume` so the host goal-round driver keeps queueing rounds. `paused` / `blocked` / `complete` are left alone (a human pause or policy block is not overridden); one log line records the result.
- **Recreate the goal in a reconstruct (1000m) new session**: when cumulative input tokens ≥ 1e9, `trajectory rebuild` reroutes to a fresh session (the old one is archived); the old session's `active` goal objective (verbatim, JSON-quoted) and `max_goal_rounds` are written into the new session's continuation anchor, and the new session calls `create_goal` itself in its first turn (the carrier opening in that turn satisfies the host direct-human authority check). Non-active goals are not carried.
- Without a host goal service both paths degrade silently (never blocking continuation or reconstruction).

## 5 What you will see in the interface

### 5.1 Status capsule and safe mode

Next to the session title is a status capsule: the green dot shows container state, the SAFE slider
controls safe mode. **The switch is on the human side only.** With safe mode on, native `bash`/`pwsh`
is removed from the agent's tool list and the agent can only use the guarded `serenity_bash`; when
it is off, native `bash` comes back and `serenity_bash` is still there.

### 5.2 Left sidebar: trajectories first

Inside a container workspace, every row of the left session list is a session; a session that **has a
trajectory** carries a trajectory field on the same row, and a session without one is listed as usual:

| What you see | Meaning |
|---|---|
| One row = one session | A session with a trajectory takes two lines: line 1 is the trajectory name (first line of the trajectory's `name.md`, falling back to the directory name); line 2 carries the code, the next wake time, or the host title (when there is nothing to say, the row drops back to one line). Ordinary sessions stay single-line |
| Every session is listed | Non-trajectory sessions render as ordinary sessions (they are no longer hidden); a trajectory without a carrier takes no slot; the blank new-session row stays |
| Two kinds of right-click | Trajectory row: trajectory lifecycle actions — View trajectory details / Pin trajectory / Rename trajectory / Copy trajectory ID (the code, e.g. `S142`) / Archive trajectory (also archives its carrier session); host session actions do not appear there. Ordinary session row: host session actions (pin, rename, mark unread, fork, copy Session ID, open in app, archive) plus **Create and bind trajectory** (creates `AGENT_SESSIONS/<date>--<code>--<desc>/` and writes the carrier binding, so the same row turns into a trajectory row at once; a session already held by an archived trajectory is refused with 409) |
| Pinning is trajectory-level | Stored in `AGENT_SESSIONS/.trajectory-pins.json`, not the host session pin — it survives a carrier replacement (rebuild opens a new session) |
| Rename changes the display name only | Writes the first line of the trajectory's `name.md`; the directory name is untouched (it is the key and the date order) |
| Archive is the only irreversible change | One-way move into `AGENT_SESSIONS/_archived/` (directory and `SESSION.md` stay byte-identical) and the pin record is cleared; no in-UI unarchive (restore = move the directory back by hand) |

The list data is pushed to the UI over the `serenityTrajectory/catalog` stream (a typert remote
stream: one baseline frame per workspace, then one ready frame, then updates only when something
changes). The first paint shows skeleton rows until the stream is ready — never "sessions first,
trajectory fields second". Rename / pin / archive / create-and-bind show up at once instead of
waiting for a 30-second poll.

The write side lives in `POST /serenity/trajectory-action` (accepts WebUI clients only:
`x-serenity-ui: 1`; `root` must resolve back to the same CCC root and `dirName` must be an active
trajectory directory under `AGENT_SESSIONS/`; the action set is closed: `pin` / `unpin` / `rename` /
`archive` / `createAndBind`). The read-only listing `GET /serenity/trajectory-catalog?workspace=<path>`
is kept for diagnostics; the UI uses the stream above.

## 6 Mechanisms and promises (the agent cannot talk its way past these)

None of the following relies on prompting — it relies on mechanism, and every item is observable
from your side.

| Constraint | What you will see |
|---|---|
| Container wall | usable inside, refused outside — the path is not even resolved |
| Safe mode | native `bash` disappears from the tool list (re-synced every step); `serenity_bash` stays available; a forced call is still refused by the backstop |
| Governance files and blacklist | `.serenity` and other governance files are write-protected for the agent; other paths can be blacklisted |
| Credential guard | `localstore.json` is refused to every tool (including read / grep / glob) ⇒ secret values cannot structurally leave |
| Outbound output guard | on outward-facing sessions, an answer containing a sensitive term is sent back for a rewrite, naming the term and the direction to change |
| Progress reminder | after long work the agent is told to write progress back into the work log and must answer with an ack code — the reminder is mechanism, not self-discipline |
| Log size governance | when `SESSION.md` exceeds the threshold the agent is prompted to rewrite it (keep the skeleton / move detail out / merge what can merge). Threshold `sessionKeeper.sessionMdMaxKB`, 0 = off |
| Automatic log rotation | on context rebuild, the fine-grained log `LOG/LOG.md` is frozen whole into `LOG-<timestamp>.md` and a new generation begins. Name collisions auto-avoid, it never overwrites, and the frozen file's byte count is read back for verification |
| Trajectory-level pin and name | pin and display name are trajectory-side files (`.trajectory-pins.json` / `name.md`) and survive a carrier replacement; rename, archive and create-and-bind go through `POST /serenity/trajectory-action`, the UI offers no bypass |

Why the last one deserves its own line: reminders depend on self-discipline, and the failure mode of
self-discipline is that the agent forgets, nothing signals it, and the log grows without bound. On the
rebuild path, forgetting no longer matters.

## 7 Design principles and trade-offs (why it is built this way)

**Why use directories and files as memory instead of stuffing everything into the system prompt?**
Files can be read, edited, backed up, managed with git and moved across models; memory in a prompt
evaporates with compaction and you cannot say which rule is still in force. Serenity turns
"remembering" into "writing it down".

**Why adopt bash syntax instead of a brand-new tool-call format?**
Models already learned bash from massive corpora. Borrowing that existing syntax avoids the cost of
teaching the model a new interface: one `serenity_bash` command entry replaces a dozen tool schemas
with their own parameter descriptions, leaving attention for the work itself. And we borrow **only
the syntax**: the semantics are our own finite set; commands are parsed and mapped onto deterministic
implementations, with no shell started, so every action can be analyzed, blocked and reproduced.

**Why a single `serenity_bash`, and why keep it in both safe modes?**
With one tool per capability, the model has to choose among a dozen names and parameters; converging
on one entry means files, trajectories, git, credentials and instruments all share one command
vocabulary and one set of exit codes. Keeping it always visible means the safe path is not a
temporary stand-in but a stable workbench: the model walks the same road in either mode. And these
capabilities are its native commands — not other tools registered, hidden, and then proxied by it:
there is no proxy layer, and one call travels one road.

**Why concentrate all path checks in a "single throat"?**
Checks scattered across tools always leave one missed. Every command first passes through one parser
and one path-decision point, so the blacklist, governance files, credential hard list, write
allow-list and symlink escapes cannot be bypassed.

**Why emphasize "mechanism" instead of prompting?**
A prompt is a request, not a constraint; when the model forgets there is no signal. Serenity puts the
key constraints in interceptor code: a refusal comes with an explicit error code instead of relying
on the model's good memory. Only rules you can observe are trustworthy.

**Why need a "cognitive trajectory" layer instead of giving a chat a nice name?**
A session is a replaceable carrier that comes and goes with the model, context and process lifecycle;
a long-running piece of work needs an identity that does not vanish when the carrier changes. Writing
goals, decisions, progress and open questions in `SESSION.md` lets the next occupant pick up with zero
guessing after a model switch or context rebuild.

**Why actively manage context and output?**
Bounded context is a fact. Rather than waiting for random loss, make "rebuild" a first-class action,
freeze old logs whole, and spill oversized output to a file with its path left in the notice — data is
never unrecoverable just because a stream was truncated.

**Why keep credentials only in `localstore.json`, and refused by default?**
A single home means one place to protect, one place to migrate, one place to see expiry. All tools
refuse to read it directly and retrieving a value goes through a dedicated channel, so secrets need
not be scattered across configs and scripts.

**Why is archive one-way?**
Archiving protects the truth of history: directory and `SESSION.md` are moved as-is, neither deleted
nor changed. One-way makes "already archived" a trustworthy signal; to restore it you move the
directory back by hand — a small cost, but a mistaken archive never silently erases a piece of history.

**Why does the plugin never modify the host?**
The host provides the agent loop, model selection and UI; Serenity adds text, interceptor seams and
tools on top of it. Not modifying the host means it can follow the host's upgrade cadence and your way
of working is not locked to one version.

## 8 Outward-facing endpoints (optional)

| Endpoint | Default | Purpose |
|---|---|---|
| DSH main UI | 3080 | local use. The plugin does not touch this port and does not start this listener |
| Web login entry | 3081 (off by default) | reach the full UI from a phone or the internet: password or a 6-digit TOTP, per-account failure lockout, reverse-proxied to 3080 after login |
| WeChat proactive send | 3082 (`127.0.0.1` only) | scripts outside the container use it to send WeChat messages; the agent inside does not — it uses `im-bridge` directly |
| WeChat bridge | no port (outbound long poll) | family members talk to the agent directly in WeChat: QR binding, accepts text / voice / image / file |
| QQ bridge | no port (outbound WebSocket gateway) | family members talk to the agent directly in QQ: add an account under Settings → IM bridge → QQ with the AppID + AppSecret of the QQ Open Platform bot; receives private chats and group @-mentions; outbound messages are proactive (the user must allow proactive messages, the group owner must allow the bot to speak) |
| Feishu bridge | no port (official SDK long connection) | family members talk to the agent directly in Feishu: add an account under Settings → IM bridge → Feishu with the App ID + App Secret of the Feishu Open Platform app (required permissions are checked on add and reported right away; each account row has a Check Permissions button); receives private and group messages (group peer id `group:<chat_id>`); outbound messages are proactive |
| Email bridge | no port (IMAP polling) | standard mailbox send/receive: accounts and credentials live in the ACC-global plugin Config `email` section (Settings → Global → 邮箱桥（ACC 全局） configures global accounts directly); inbound routing = an `email-account` binding file in the trajectory directory (one line with the account id; legacy `email.routes` stays compatible); Settings → Per CCC → 邮箱桥（本 CCC） edits the switch, hook and tests connections; see `admin config docs email-bridge` |

- **Sessions hang off trajectories**: the same trajectory keeps the same session, history survives a
  restart.
- **Routing = channel peer id → trajectory code** (WeChat looks like `xxx@im.wechat`; QQ is `c2c:<openid>` or `group:<group_openid>`; Feishu is `ou_<open_id>` or `group:<chat_id>`; exact match first, `*` as fallback). QQ usage details: `admin config docs im-bridge`.
- **QQ outbound Markdown**: QQ renders native Markdown in private and group chats (`msg_type=2`, open to all bots since 2026-04) — `text` is sent as Markdown and the tool fills in QQ's list-spacing and 4-space nested-list rules before sending; an invalid-Markdown rejection returns `INVALID_MARKDOWN` asking for a rewrite (or `--plain` for plain text), while permission/capability rejections still fall back to plain text. **Per-channel text form**: WeChat renders neither Markdown nor line breaks — the bridge converts Markdown to plain text and joins line breaks with spaces, so replies must be one line of plain text; Feishu `text` messages keep line breaks but do not render Markdown — outbound strips Markdown and keeps line breaks; the per-turn inbound marker carries a `Reply form (WeChat|QQ|Feishu)` line matching the trajectory's bound channel. Details: `admin config docs im-bridge`.
- **Create a dedicated trajectory for an IM channel in a CCC**: the full recipe is in the in-container manual `admin config docs im-bridge` §4 (`trajectory create` → write the reply discipline in `PROMPT.md` → write the `im-account` binding file in the trajectory directory → verify with `im-bridge <channel> status`).
- **Create a dedicated trajectory for email in a CCC**: the full recipe is in the in-container manual `admin config docs email-bridge` §5 (`trajectory create` → write the reply discipline in `PROMPT.md` → write the `email-account` binding file in the trajectory directory → verify with `email-bridge status`).
- Everything listens on `127.0.0.1` by default; exposing it to the internet is your call (tunnel,
  reverse proxy, port mapping — the plugin commits to none of them).
- **Programmatic or remote access goes through the host's own official ACP server**
  (`dsh --profile acp`, plain stdio): this plugin provides no ACP surface; authentication lives in the
  access layer.

## 9 FAQ

**Nothing happens after install?**
Check that you are inside a directory with `.serenity` — outside a container the plugin does nothing
at all. Then have it run `dashboard health` for the three self-checks.

**Why did `bash` disappear?**
Safe mode is on. That is by design, not a fault: turn the SAFE slider off and native `bash` returns;
`serenity_bash` is available either way.

**Why does the agent's tool list contain only `serenity_bash`?**
Only 1 tool is registered: `serenity_bash` (always on; `im-bridge` is now a native command).
Every ACC capability (and the absorbed `read`/`grep`/`read_image`/`web_fetch`/`glob`/`web_search`) is a native command of `serenity_bash` (§4.3) — not a separately
registered tool that gets hidden and then proxied: the model faces one bash-style command vocabulary
and one set of exit codes.

**3081 login is locked out?**
5 consecutive failures lock it for 15 minutes, then exponential backoff. Wait it out, or check the
account's TOTP binding.

**Context is nearly full — what now?**
Have the agent write progress back into `SESSION.md`, then do an in-place rebuild
(`trajectory rebuild`) — the carrier is replaced, the trajectory is untouched, and you
never open a new session by hand.

**How do I connect from a phone or another editor?**
Use the host's official ACP: start `dsh --profile acp` and connect any ACP client. Authentication and
exposure are decided by your tunnel / reverse proxy / Access layer; the plugin issues no keys.

**I use opencode models inside DSH — must I hand-write request headers?**
No. The plugin only fills the missing headers in the `x-opencode-session` family and never touches a
value you wrote; if `OPENCODE_API_KEY` is in the environment and no opencode route exists, it creates
one. Turn it off with `opencodeProvider.autoConfigure`.

**How does the agent's reply get sent in WeChat?**
The agent sends it itself (`im-bridge`) — that is now the only path. The bridge does two things: turn
an inbound message into a turn, and nudge the agent when it should have sent something but did not
(at most twice). It never speaks for the agent, and there is no fallback switch.

**Are proactive messages recorded?**
Yes, through the same recording channel as replies, with `source` distinguishing them.

**Where do I rename / pin / archive a trajectory?**
Right-click the trajectory row in the left sidebar: rename = write the first line of `name.md`; pin =
trajectory-level (survives a new carrier); archive = one-way move into `_archived/` (restore by moving
it back by hand).

**How do I configure trajectory declarations, scheduled wakes, and CRO?**
Each lives where it belongs: the declaration surface (what `trajectory.json` accepts and what the
defaults are) is §3.0.1 of the standard; the tool's own manual is
`admin config docs trajectory-self` and `admin config docs
trajectory-constraint`; the CRO authoring guide is `trajectory cro-guide`; the Sidecar authoring
guide is `sidecar guide` (manual index: `admin config docs sidecar`).

## 10 Further reading and for developers

| You want | Go to |
|---|---|
| the standard: six invariants, tool contract surface, assembly content, interceptor semantics, acceptance checklist | [serenity-acc-specs](https://github.com/tellmewhattodo/serenity-acc-specs) |
| changelog and current version | [CHANGELOG.md](CHANGELOG.md) |
| why it is called a "cognitive container" / "cognitive trajectory" | [docs/cognitive-container-theory.md](docs/cognitive-container-theory.md) |
| the full criteria for the trajectory declaration surface | [docs/trajectory-declaration-file.md](docs/trajectory-declaration-file.md) |
| the design note for `serenity_bash` | [docs/serenity-bash-design.md](docs/serenity-bash-design.md) |
| code map | [docs/codebase-overview-v1.22.md](docs/codebase-overview-v1.22.md) |
| the maintainer's criteria library | the `dsh-serenity-plugin-development` skill |

```bash
pnpm typecheck   # types (node + web client)
pnpm test        # full test suite (vitest)
pnpm build       # bundle (lib/index.js + client.js)
```

- One-stop dev script: `scripts/dsp-develop.ts` (typecheck / test / build / commit / push / version /
  bump / deploy / lockfile / host-upgrade / restart-web / publish / pack-check / tag / push-tag /
  ls-remote / log / show / amend / host-diff / http-get / ports …); see `--help`.
- After touching dependencies in `package.json`, run `lockfile` and commit the lockfile — skipping it
  once left CI red at "the tests never ran".
- Host type baseline = devDependencies: `paths` in both tsconfigs point inside the repo's
  `node_modules/@deepseek-ai/*`, supplied by pinned devDeps; a new `paths` entry needs a matching
  devDependency. The gate is `tests/compliance.test.ts`.
- The package README is generated: repo-root `README.md` → `hooks/dsh-serenity-hooks/README.md`
  (`dsp-develop readme-sync`, relative links rewritten to absolute). Do not edit the packaged copy.

## License

MIT (see [LICENSE](LICENSE))
