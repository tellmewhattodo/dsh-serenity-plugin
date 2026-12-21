/**
 * tools/git/index.ts — serenity_bash 的 `container_git` 命令（v1.30：cc_git → container_git；v1.158.0 起为原生命令；2026-12-21 由 `git` 改回 `container_git`）
 *
 * 实现全在 `./service.ts` 的 `runGit`（零 DSH 依赖，可独立单测）；
 * 本文件只把「文档 ＋ 运行」装成 serenity_bash 可分发的能力（见 `serenity-bash/capability.ts`）。
 */

import type { SerenityCapability } from '../serenity-bash/capability.js'
import { runGit, type GitArgs } from './service.js'

export const GIT_CAPABILITY: SerenityCapability = {
  doc: {
    details:
      'CCC git operations. status/commit/push/log/pull/diff keep their existing semantics. ' +
      'commit pushes right after committing by default (pass --no-push to skip); commit with positional paths ⇒ only those paths ' +
      '(omitting paths = whole-repo `add -A`, and the receipt says so explicitly). ' +
      'commit --files <list> = explicit comma-separated file list (never `.` / `-A` / globs): ignored files are partitioned ' +
      'by `git check-ignore -v` (default: add only addable, ignored listed with source; all ignored ⇒ exit 2; --force-ignored ⇒ git add -f), ' +
      'paths must stay inside the CCC root (`..` or absolute without --allow-abs ⇒ exit 3), empty commits are refused unless --allow-empty, ' +
      'the pom/deploy version-line gate runs, and the optional CCC pre-commit hook (serenity.json containerGit.preCommitHook) runs warn-only. ' +
      'preview --files <list> is strictly read-only (files to add, ignored hits, all other workspace changes). ' +
      'merge merges origin/<source> into the CCC root current branch only (fetch first; --source explicit, else origin/<current branch>, else master); ' +
      'conflicts are listed and left uncommitted unless --pick "file:ours|theirs" resolves them (ours=current branch HEAD; theirs=origin/<source>); ' +
      'ACC-managed mech-registry.json conflicts are unioned as JSON (recovery under <gitdir>/acc-managed-recover/) unless --no-managed-fix. ' +
      'Unknown flags and --worktree are rejected with zero git operations. ' +
      'Exit codes: 0 ok / 1 user input / 2 system error / 3 path escape. ' +
      'push success criterion = the ref line of `--porcelain` (a timeout or an unconfirmed result is NEVER reported as success; ' +
      'the receipt hands you a `git ls-remote` verification command). A non-fast-forward push/pull prints [REJECTED] plus advice ' +
      '(never auto-force).',
    parameters: {
      action: { type: 'string', enum: ['status', 'commit', 'preview', 'merge', 'push', 'log', 'pull', 'diff'], required: true, description: 'Subcommand: status/commit/preview/merge/push/log/pull/diff' },
      message: { type: 'string', description: 'Commit message (required for commit)' },
      paths: {
        type: 'array',
        items: { type: 'string' },
        description:
          'commit: submit only these paths (e.g. ["docs/a.md","src/b.ts"]). Omitting it = whole-repo `git add -A`, which also ' +
          'sweeps up other trajectories\' in-flight files — the receipt warns about this explicitly',
      },
      noPush: { type: 'boolean', description: 'commit: commit locally only, without pushing afterwards (default: push automatically)' },
      count: { type: 'integer', description: 'Log count (default 10, max 100; runtime clamp 1-100)' },
      staged: { type: 'boolean', description: 'diff: show staged changes (--cached)' },
      ref: { type: 'string', description: 'diff: compare ref (e.g. HEAD~1 / main / origin/main)' },
      path: { type: 'string', description: 'diff: restrict to path (e.g. src/, package.json)' },
      short: { type: 'boolean', description: 'status: one line per changed file (`<status> <path>`) instead of JSON' },
      files: { type: 'array', items: { type: 'string' }, description: 'commit/preview: explicit comma-separated file list (--files a.md,b.ts); no `.` / `-A` / globs; each file must be inside the CCC root' },
      allowEmpty: { type: 'boolean', description: 'commit --files: allow an empty commit when nothing is staged' },
      allowAbs: { type: 'boolean', description: 'commit/preview --files: permit absolute paths (still required to be inside the CCC root)' },
      dryRun: { type: 'boolean', description: 'commit --files / merge: preview only, no git writes' },
      json: { type: 'boolean', description: 'commit/preview/merge: print a structured JSON result instead of the text receipt' },
      forceIgnored: { type: 'boolean', description: 'commit/preview --files: add .gitignore-matched files with `git add -f` (default: skip and list them)' },
      source: { type: 'string', description: 'merge: source branch name (origin/ prefix stripped; default origin/<current branch>, else master)' },
      pick: { type: 'array', items: { type: 'string' }, description: 'merge: conflict sides to select, e.g. ["yarn.lock:ours","src/a.ts:theirs"] (ours=current branch HEAD, theirs=origin/<source>)' },
      noManagedFix: { type: 'boolean', description: 'merge: disable automatic JSON union for the ACC-managed mech-registry.json conflict' },
    },
  },
  run: (args, env) => runGit(env.root, args as unknown as GitArgs),
}
