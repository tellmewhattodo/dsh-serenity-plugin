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
      'CCC git operations (cc-git semantics, aligned with osp). status/commit/push/log/pull/diff. ' +
      'commit pushes right after committing by default (pass noPush to skip); commit with paths ⇒ only those paths ' +
      '(omitting paths = whole-repo `add -A`, and the receipt says so explicitly). ' +
      'push success criterion = the ref line of `--porcelain` (a timeout or an unconfirmed result is NEVER reported as success; ' +
      'the receipt hands you a `git ls-remote` verification command). A non-fast-forward push/pull prints [REJECTED] plus advice ' +
      '(never auto-force). merge/rebase/conflict resolution go through bash.',
    parameters: {
      action: { type: 'string', enum: ['status', 'commit', 'push', 'log', 'pull', 'diff'], required: true, description: 'Subcommand: status/commit/push/log/pull/diff' },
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
    },
  },
  run: (args, env) => runGit(env.root, args as unknown as GitArgs),
}
