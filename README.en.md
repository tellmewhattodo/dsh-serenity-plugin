# Serenity ACC — a "cognitive container" for DeepSeek Harness

> **In one line**: this plugin turns an ordinary directory into an AI **cognitive container**. Inside
> it, the agent gets **memory, discipline, tools and boundaries** — the model side sees only
> **`serenity_bash`** as its general entry point (plus browser slots and two tools that appear on
> condition); path guards, safe mode, cognitive trajectories and log rotation all live in
> **mechanism**, not in prompt persuasion.

## 1 What it is / is not

| | |
|---|---|
| **Is** | a **DSH plugin** (npm `@shgroup/dsh-serenity-hooks`): adds tools, interceptor seams and assembly text to the host |
| **Is** | one *implementation* of a **standard** — the standard lives in [serenity-acc-specs](https://github.com/tellmewhattodo/serenity-acc-specs); this repo is its DSH adaptation layer |
| **Is not** | an agent framework. It defines no agent loop, picks no model, does no prompt orchestration — that is the host's job |
| **Is not** | a replacement or fork of DSH. **The plugin never modifies the host** |
| **Is not** | a model router / gateway. It does not proxy model requests and does not pick a model for you |
| **Is not** | private to one container. Another standard-conforming implementation drives the same container unchanged |

**Supported host bands** = `peerDependencies` in the package `package.json`.
**Current version / tool count / test scale**: never written into prose here — version in
[CHANGELOG.md](CHANGELOG.md), runtime state in `serenity_bash dashboard health`.

### Three concepts (everything below rests on these)

| Concept | What it is | Where it lives |
|---|---|---|
| **CCC** (Concrete Cognitive Container) | a directory plus a `.serenity` marker. **Without the marker the plugin does nothing** | that directory |
| **Cognitive trajectory** | a piece of **long-running engineering**, not a one-off chat. It has no lifecycle: it never completes, closes or expires; the only state change is **archive** (one-way move into `_archived/`) | `AGENT_SESSIONS/<date>--<code>--<name>/SESSION.md` |
| **Session** | the trajectory's **rebuildable carrier**. The model changes, context fills, processes restart — replace the carrier, the trajectory stays put | the host's session log |

> One-sentence reading: **identity belongs to the trajectory, not to any session.** This distinction
> governs the whole plugin: the left sidebar lists **trajectories** (§5), history lives in
> `SESSION.md`, and the tool entry point converges on `serenity_bash` (§4).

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
#   · have it run serenity_bash dashboard health: P1 / P2 / config all pass
```

Uninstall: `dsh plugin --profile web remove @shgroup/dsh-serenity-hooks`

From source (when you change the code):

```bash
git clone https://github.com/tellmewhattodo/dsh-serenity-plugin.git
cd dsh-serenity-plugin
dsh plugin --profile web add link:$(pwd)/hooks/dsh-serenity-hooks
```

⚠️ Do **not** use `dsh plugin add github:…` — that URL points at the repository root, not at the
plugin package, so nothing loads.

## 3 What a container looks like

**A container is a directory plus one marker file**:

```
my-container/
├── .serenity            ← marker: this directory is a container (without it the plugin does nothing)
├── .opencode/skills/    ← domain skills: one body of knowledge per domain, may carry small tools (MSM)
├── AGENT_SESSIONS/      ← the vault: one directory per cognitive trajectory, SESSION.md is its body; _archived/ is the archive
├── _tmp/                ← images and files pasted into the conversation land here
└── localstore.json      ← credentials and local preferences (not committed by default; a private repo may set gitTrack)
```

**Safe mode**: flip the SAFE slider in the title capsule ⇒ native `bash`/`pwsh` is **removed** from the
agent's tool list while `serenity_bash` (§4) appears in its place. The switch is on the human side
only.

## 4 The tool surface: `serenity_bash` is the only entry point for ACC operations

### 4.1 Fourteen tools (two of them conditional)

> **14 tools** are registered; the model **sees only 4** on its tool surface — `serenity_bash`,
> `browser_slot`, and the conditional `im-bridge` / `diagram`. The other **10 legacy tools are
> permanently hidden from the model** (still registered; `serenity_bash` calls them in-process):
> the model faces one bash-style command vocabulary.

### 4.2 What `serenity_bash` is

**A limited entry that borrows bash syntax — not real bash**:

- One simple command per call, **no shell, no command string assembly**: no pipes / redirections /
  variables / globs / multiple commands / control flow / assignments
- Working directory is **fixed to the CCC root** (no `workdir` parameter)
- The same path guard as `container_fs`: outside the container (RR5) / blacklist / governance files
  (`.serenity` etc. are write-protected) / credential hard list (`localstore.json` is always refused) /
  trajectory write allow-list / symlink realpath escape — every one checked in a **single throat**
- Exit codes: `0` success / `1` command failed / `2` syntax·usage·limit / `126` path refused /
  command refused / `127` unknown command
- A stream over 32,000 chars keeps its tail and appends `[output truncated; full output: <path>]` — the
  full output lands under `<CCC>/_tmp/serenity-bash-out/`; read that path to recover the dropped head
- Safe mode **on** ⇒ visible; safe mode **off** ⇒ hidden, native `bash` comes back

Two-layer help: `serenity_bash help` lists the full table, `serenity_bash help <command>` gives the
usage of one command.

### 4.3 Command table

**File commands** (equivalent to the former `container_fs`):

```
pwd  realpath  test  ls [-l] [path]...  tree [-L n]  relpath
mkdir [-p]  rm [-r] [--dry-run]  mv  cp [-r]  touch  reveal  info  find
```

**Delegate commands** (route the command to an ACC tool in this process):

| Command | What it does |
|---|---|
| `dashboard [health\|time\|diag]` | always-on instruments: three self-checks / clock / runtime diagnosis (live sessions, wake clock, CRO, wake registry) |
| `praxis [eap\|neat\|cce\|ontology]` | on-demand method injection: EAP / Neat / CCE / ontology engineering |
| `ontology <init\|check\|explain\|verify\|review\|compliance\|viz> <file>` | ontology engineering engine (Turtle criteria sets); `init` writes a template |
| `git <status\|log\|diff\|commit\|push\|pull>` | the CCC's git: `status [--short]`, `commit -m msg [paths...] [--no-push]`; **never force-pushes** |
| `msm [--help <name>] [name] [args...]` | run a registered CCC small tool (no args = catalog, `--help` = usage) |
| `localstore <list\|get\|set\|unset\|show\|doc>` | credentials and local preferences (`localstore.json`) |
| `skill <guide\|create\|check\|review\|index\|status>` | creator for enhanced skills |
| `trajectory <list\|show\|create\|use\|rebuild\|archive\|uid\|send-now\|send-later\|cro-guide\|resident>` | cognitive trajectory: create / show / switch / in-place rebuild / archive / **wake at a future instant** (`send-later`) / **deliver right now** (`send-now`) |
| `admin <config\|msm> <action>` | the maintenance bay: `config` (manual index / trajectory constraint / current values) + `msm` (registry management) |

**Read-only note**: things like `sort`/`grep`/`awk` do not exist — use `find`, `ls -l`, `info`, or the
file-read tool when you need them.

### 4.4 The 10 absorbed legacy tools (permanently hidden from the model)

| Legacy tool | How to call it now | Why it is hidden |
|---|---|---|
| `container_fs` | `serenity_bash` file commands | in safe mode `serenity_bash` replaces `bash`; source `containerFsReplaced` always hides it |
| `cognitive_trajectory` | `serenity_bash trajectory …` | same batch, converged onto one bash vocabulary (source `absorbed`) |
| `dashboard` | `serenity_bash dashboard …` | same |
| `container_git` | `serenity_bash git …` | same |
| `msm` | `serenity_bash msm …` | same (coexisted for one release, then hidden with the batch) |
| `praxis` / `ontology` | `serenity_bash praxis …` / `ontology …` | same |
| `serenity-skill-creator` | `serenity_bash skill …` | same |
| `localstore` | `serenity_bash localstore …` | same |
| `container_admin` | `serenity_bash admin …` | same |

**Kept standalone** (not absorbed: incompatible with bash syntax, or the output is an image block):

| Tool | What it does |
|---|---|
| `browser_slot` | **browser slot manager** (up to 20 independent Chromes): `acquire` / `list` / `release` plus 19 page actions (`ax` / `click` / `fill` / `wait` / `upload` / `dialog` …). Slots carry ownership and state; if you forget to release one, **the watchman nudges the session holding it** |
| `im-bridge` ● | send messages to contacts (WeChat / Feishu): text, files, contacts, channel status. Registered only when an IM channel is enabled |
| `diagram` ● | tag source → diagram, rasterized **in-process** and pasted into the conversation (no browser, no file). Experimental, off by default (settings panel "Tools" group) |

● = **conditional**: when the condition is unmet the tool is **not registered at all** (the agent
cannot see it, and it costs no context).

### 4.5 Trajectory-level constraint actions

`trajectory.json` can narrow a trajectory's permissions: `tools` (tool allow-list) and the
**command-level** `commands` (the `serenity_bash` command allow-list; same three states as `tools`:
absent = no narrowing / `[]` = refuse everything except `help` / non-empty = only those listed).
Out-of-bounds calls ⇒ `COMMAND_DENIED` (exit code 126); `help` is always available.
`serenity_bash admin config validate` checks unknown command names, and
`serenity_bash admin config list` includes a `commands` column in its summary.

### 4.6 Things worth knowing

> **Runtime diagnosis**: `serenity_bash dashboard diag` (always visible, no declaration needed) —
> live sessions / wake scheduler clock / CRO-enabled trajectories / wake registry (future vs overdue).

> **Renames are hard cuts with no compatibility alias**: `cc_fs` → `container_fs`, `logbook` /
> `trajectory` → **`cognitive_trajectory`**, `eap` / `neat` / `cce` → `praxis`, `acc-diag` →
> **`dashboard diag`**, `safe_bash` → **`serenity_bash`** (v1.153.0). Read old names through this table.

> 🔴 **Retired actions and keys** (meeting them means your upstream doc is stale, not that you
> misconfigured something): `container_fs`'s `append` / `dashboard`'s `wait` / the `exclusiveTools`
> mechanism / `weixin.autoReplyWithLastMessage` and `weixin.fallbackOnNoSend` / `reconstruct`
> (the capability lives in `trajectory rebuild`).

## 5 The sidebar: trajectories first

Inside a container workspace (one with `.serenity`), the left session list shows **active trajectories**, not all sessions:

| What you see | Meaning |
|---|---|
| One row = one trajectory | Line 1 is the trajectory name (first line of `<trajectory dir>/name.md`, falling back to the directory name); line 2 carries the code, the next wake time, or the host title (when there is nothing to say, the row drops back to one line) |
| Only carrier rows are listed | Non-trajectory sessions take no slot; a trajectory without a carrier takes no slot either; the blank new-session row stays; extra rows fold behind "Show N more trajectories" |
| Right-click = trajectory lifecycle actions | **View trajectory details** / **Pin trajectory** / **Rename trajectory** / **Copy trajectory ID** (the code, e.g. `S142`) / **Archive trajectory**. Host session actions (mark unread, fork session, copy Session ID, archive session) do not appear on trajectory rows |
| Pinning is trajectory-level | Stored in `<CCC>/AGENT_SESSIONS/.trajectory-pins.json`, **not** the host session pin — it survives a carrier replacement (rebuild opens a new session) |
| Rename changes the display name only | Writes the first line of `<trajectory dir>/name.md`; the **directory name is untouched** (it is the key and the date order) |
| Archive is the only irreversible change | One-way move into `AGENT_SESSIONS/_archived/` (directory and `SESSION.md` stay byte-identical) and the pin record is cleared; no in-UI unarchive (restore = move the directory back by hand) |

> The write side lives in `POST /serenity/trajectory-action` (accepts WebUI clients only:
> `x-serenity-ui: 1`; `root` must resolve back to the same CCC root and `dirName` must be an active
> trajectory directory under `AGENT_SESSIONS/`; the action set is closed: `pin` / `unpin` / `rename` /
> `archive`). The read-only listing is `GET /serenity/trajectory-catalog?workspace=<path>`. Since v1.157.0.

## 6 Mechanical constraints (the agent cannot talk its way past these)

> This is the plugin's main selling point: none of the following relies on prompting — it relies on
> mechanism. Every item is observable from your side.

| Constraint | What you will see |
|---|---|
| **Container wall** | usable inside, refused outside — the path is not even resolved |
| **Safe mode** | native `bash` disappears from the tool list (re-synced every step); `serenity_bash` appears in exchange at the same moment; a forced call is still refused by the backstop |
| **Governance files and blacklist** | `.serenity` and other governance files are write-protected for the agent; other paths can be blacklisted |
| **Credential guard** | `localstore.json` is refused to **every** tool (including read / grep / glob) ⇒ secret values cannot structurally leave |
| **Outbound output guard** | on outward-facing sessions, an answer containing a sensitive term is **sent back for a rewrite**, naming the term and the direction to change |
| **Progress reminder** | after long work the agent is told to write progress back into the work log and must answer with an ack code — the reminder is mechanism, not self-discipline |
| **Log size governance** | when `SESSION.md` exceeds the threshold the agent is prompted to rewrite it (keep the skeleton / move detail out / merge what can merge). Threshold `sessionKeeper.sessionMdMaxKB`, 0 = off |
| **Automatic log rotation** | on context rebuild, the fine-grained log `LOG/LOG.md` is **frozen whole** into `LOG-<timestamp>.md` and a new generation begins. Name collisions auto-avoid, **it never overwrites**, and the frozen file's byte count is read back for verification |
| **Trajectory-level pin and name** | pin and display name are trajectory-side files (`.trajectory-pins.json` / `name.md`) and survive a carrier replacement; rename and archive go through `POST /serenity/trajectory-action`, the UI offers no bypass |

> **Why the last one is worth its own row**: it used to be a *rule* ("remember to rotate"). The
> failure mode of a rule is that the agent forgets, **nothing signals it, and the log grows without
> bound**. Moving it onto the rebuild path makes forgetting irrelevant.

## 7 Outward-facing endpoints (optional)

| Endpoint | Default | Purpose |
|---|---|---|
| DSH main UI | 3080 | local use. **The plugin does not touch this port** and does not start this listener |
| Web login entry | 3081 (**off by default**) | reach the full UI from a phone or the internet: password or a 6-digit TOTP, per-account failure lockout, reverse-proxied to 3080 after login |
| WeChat proactive send | 3082 (`127.0.0.1` only) | scripts **outside** the container use it to send WeChat messages; the agent inside does not — it uses `im-bridge` directly |
| WeChat bridge | no port (outbound long poll) | family members talk to the agent directly in WeChat: QR binding, accepts text / voice / image / file |

- **Sessions hang off trajectories**: the same trajectory keeps the same session, history survives a
  restart (identity sits outside this layer).
- **Routing = WeChat id → trajectory code** (exact match first, `*` as fallback).
- Everything listens on `127.0.0.1` by default; exposing it to the internet is your call (tunnel,
  reverse proxy, port mapping — the plugin commits to none of them).
- **Programmatic or remote access goes through the host's own official ACP server**
  (`dsh --profile acp`, plain stdio): this plugin provides no ACP surface; authentication lives in the
  access layer.

## 8 FAQ

**Nothing happens after install?**
Check that you are inside a directory with `.serenity` — outside a container the plugin does nothing
at all. Then have it run `serenity_bash dashboard health` for the three self-checks.

**Why did `bash` disappear?**
Safe mode is on. That is by design, not a fault: turn the SAFE slider off and native `bash` returns
while `serenity_bash` steps aside.

**Why does the agent's tool list contain only `serenity_bash`?**
Since v1.155.0 the ACC tool surface converges onto it: 10 legacy tools (`container_fs` / `dashboard` /
`container_git` / `msm` / `cognitive_trajectory` …) stay registered but are permanently hidden from
the model, which uses `serenity_bash` commands instead (§4.3); `browser_slot` and the two conditional
tools (`im-bridge` / `diagram`) stay standalone.

**3081 login is locked out?**
5 consecutive failures lock it for 15 minutes, then exponential backoff. Wait it out, or check the
account's TOTP binding.

**Context is nearly full — what now?**
Have the agent write progress back into `SESSION.md`, then do an in-place rebuild
(`serenity_bash trajectory rebuild`) — **the carrier is replaced, the trajectory is untouched**, and
you never open a new session by hand.

**How do I connect from a phone or another editor?**
Use the host's official ACP: start `dsh --profile acp` and connect any ACP client. Authentication and
exposure are decided by your tunnel / reverse proxy / Access layer; the plugin issues no keys.

**I use opencode models inside DSH — must I hand-write request headers?**
No. The plugin only fills the **missing** headers in the `x-opencode-session` family and **never
touches a value you wrote**; if `OPENCODE_API_KEY` is in the environment and no opencode route
exists, it creates one. Turn it off with `opencodeProvider.autoConfigure`.

**How does the agent's reply get sent in WeChat?**
The **agent sends it itself** (`im-bridge`) — that is now the **only** path. The bridge does two
things: turn an inbound message into a turn, and **nudge the agent when it should have sent something
but did not** (at most twice). It never speaks for the agent, and there is no fallback switch (both
old switches are retired; see §4.6).

**Are proactive messages recorded?**
Yes, through the same recording channel as replies, with `source` distinguishing them.

**Where do I rename / pin / archive a trajectory?**
Right-click the trajectory row in the left sidebar (§5): rename = write the first line of `name.md`;
pin = trajectory-level (survives a new carrier); archive = one-way move into `_archived/` (restore by
moving it back by hand).

**How do I configure trajectory declarations, scheduled wakes, and CRO?**
Not here — each lives where it belongs: the **declaration surface** (what `trajectory.json` accepts
and what the defaults are) is §3.0.1 of the standard; the **tool's own manual** is
`serenity_bash admin config docs trajectory-self` (describing yourself) and
`serenity_bash admin config docs trajectory-constraint` (restricting yourself); the **CRO authoring
guide** is `serenity_bash trajectory cro-guide`.

## 9 Further reading

| You want | Go to |
|---|---|
| the **standard**: six invariants, tool contract surface, assembly content, interceptor semantics, acceptance checklist | [serenity-acc-specs](https://github.com/tellmewhattodo/serenity-acc-specs) |
| **what changed and why**, plus the current version | [CHANGELOG.md](CHANGELOG.md) |
| why it is called a "cognitive container" / "cognitive trajectory" | [docs/cognitive-container-theory.md](docs/cognitive-container-theory.md) |
| the full criteria for the trajectory declaration surface | [docs/trajectory-declaration-file.md](docs/trajectory-declaration-file.md) |
| the design note for `serenity_bash` | [docs/serenity-bash-design.md](docs/serenity-bash-design.md) |
| code map | [docs/codebase-overview-v1.22.md](docs/codebase-overview-v1.22.md) |
| the maintainer's criteria library (this repo's maintenance discipline) | the `dsh-serenity-plugin-development` skill |

### For plugin developers

```bash
pnpm typecheck   # types (node + web client)
pnpm test        # full test suite (vitest)
pnpm build       # bundle (lib/index.js + client.js)
```

- One-stop dev script: `scripts/dsp-develop.ts` (typecheck / test / build / commit / push / version /
  bump / deploy / lockfile / host-upgrade / restart-web / publish / pack-check / tag / push-tag /
  ls-remote / log / show / amend / host-diff / http-get / ports …); see `--help`.
- 🔴 After touching dependencies in `package.json`, run `lockfile` and commit the lockfile — skipping
  it once left CI red at "the tests never ran".
- Host type baseline = devDependencies: `paths` in both tsconfigs point inside the repo's
  `node_modules/@deepseek-ai/*`, supplied by pinned devDeps ⇒ **a new `paths` entry needs a matching
  devDependency**; the gate is `tests/compliance.test.ts`.
- The package README is **generated**: repo-root `README.md` → `hooks/dsh-serenity-hooks/README.md`
  (`dsp-develop readme-sync`, relative links rewritten to absolute). **Do not edit the packaged copy.**

## License

MIT (see [LICENSE](LICENSE))
