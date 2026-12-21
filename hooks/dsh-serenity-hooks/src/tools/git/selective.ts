/**
 * tools/git/selective.ts — explicit-file commit and preview (FR-C / FR-P).
 *
 * Contract summary (owner 2026-12-21, advanced-ccc-git → ACC native):
 *  - `--files` is an explicit comma-separated list; never `.` / `-A` / globs.
 *  - paths must stay inside the CCC root; `..` and absolute paths (without --allow-abs) are exit 3.
 *  - ignored files are partitioned by `git check-ignore -v` (addable vs ignored); all-ignored ⇒ exit 2.
 *  - exit codes: 0 ok / 1 user input / 2 system error / 3 operator error (path escape).
 *  - preview is strictly read-only; dry-run prints the commands without touching git.
 */

import { existsSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import { checkIgnoreHits, porcelainPath, runGitStatusLines, statusInFiles, type IgnoredHit } from './porcelain.js'
import { checkPomVersionLineUnchanged } from './gates.js'
import { runPreCommitHook } from './hook.js'
import { git, localTimeout } from './run.js'
import { pushCore } from './remote.js'

export interface SelectiveArgs {
  files: string[]
  message?: string
  allowEmpty?: boolean
  allowAbs?: boolean
  dryRun?: boolean
  json?: boolean
  forceIgnored?: boolean
  noPush?: boolean
}

type Outcome = { __exit: number; text: string }

interface Failure {
  ok: false
  exit: number
  code: string
  message: string
  fix: string
}

function failure(exit: number, code: string, message: string, fix: string): Failure {
  return { ok: false, exit, code, message, fix }
}

function emit(exit: number, lines: string[], json: unknown, jsonMode: boolean): Outcome {
  if (jsonMode) return { __exit: exit, text: JSON.stringify(json, null, 2) }
  return { __exit: exit, text: lines.join('\n') }
}

function failOutcome(f: Failure, jsonMode: boolean): Outcome {
  const lines = [`ERROR [${f.code}] ${f.message}`, `FIX: ${f.fix}`]
  const json = { ok: false, error: { code: f.code, message: f.message, fix: f.fix }, exitCode: f.exit }
  return emit(f.exit, lines, json, jsonMode)
}

function isAggregateEntry(f: string): boolean {
  return f === '.' || f === './' || f.startsWith('-') || /[*?[\]]/.test(f)
}

function normalizeFiles(
  root: string,
  files: string[],
  allowAbs: boolean | undefined,
): { ok: true; relFiles: string[] } | Failure {
  const relFiles: string[] = []
  for (const raw of files) {
    const f = raw.trim()
    if (f === '') continue
    if (isAggregateEntry(f)) {
      return failure(
        1,
        'AGGREGATE_ENTRY',
        `--files must be an explicit file list (rejected aggregate/glob entry: ${raw})`,
        'List concrete paths, e.g. --files a.md,b.ts',
      )
    }
    if (f.includes('..')) {
      return failure(3, 'PATH_ESCAPE', `path contains '..' (path escape rejected): ${raw}`, 'Use a path inside the CCC root.')
    }
    let abs: string
    if (isAbsolute(f)) {
      if (allowAbs !== true) {
        return failure(3, 'ABSOLUTE_PATH', `absolute path rejected: ${raw}`, 'Use a path relative to the CCC root, or pass --allow-abs if intended.')
      }
      abs = f
    } else {
      abs = resolve(root, f)
    }
    const rel = relative(root, abs)
    if (rel.startsWith('..') || isAbsolute(rel)) {
      return failure(3, 'PATH_OUTSIDE_ROOT', `path is outside the CCC root: ${raw} → ${abs}`, 'Only files inside the CCC root can be committed.')
    }
    relFiles.push(rel.split('\\').join('/'))
  }
  if (relFiles.length === 0) {
    return failure(1, 'MISSING_FILES', '--files is required (comma-separated explicit file list)', 'Pass --files a.md,b.ts')
  }
  return { ok: true, relFiles }
}

function formatIgnored(ignored: IgnoredHit[]): string[] {
  const lines: string[] = []
  lines.push(`\n⚠️  被 .gitignore 跳过的文件 (${ignored.length} 项):`)
  for (const h of ignored) {
    lines.push(`  - ${h.file}  ←  ${h.source}:${h.lineNo}  模式「${h.pattern}」`)
  }
  lines.push('  加 --force-ignored 可强制纳入（git add -f）')
  return lines
}

// ── FR-P: preview (read-only) ──────────────────────────────────────────────

export async function runPreview(root: string, args: SelectiveArgs): Promise<Outcome> {
  const jsonMode = args.json === true
  const normalized = normalizeFiles(root, args.files ?? [], args.allowAbs)
  if (!normalized.ok) return failOutcome(normalized, jsonMode)
  const relFiles = (normalized as { ok: true; relFiles: string[] }).relFiles

  const partitioned = args.forceIgnored === true
    ? { addable: relFiles, ignored: [] as IgnoredHit[] }
    : await checkIgnoreHits(relFiles, root)
  const { addable, ignored } = partitioned

  const lines: string[] = []
  lines.push(`仓库: ${root}`)
  if (args.forceIgnored === true) {
    lines.push(`预览 --files (${relFiles.length} 项，全部将强制 add — 含被 .gitignore 命中者):`)
  } else {
    lines.push(`预览 --files (${relFiles.length} 项，将 add ${addable.length} 项${ignored.length > 0 ? `，跳过被忽略 ${ignored.length} 项` : ''}):`)
  }
  for (const f of relFiles) {
    const abs = resolve(root, f)
    const exists = existsSync(abs) ? '✅' : '⚠️ 不存在'
    const isIgnored = ignored.some((h) => h.file === f)
    const tag = args.forceIgnored === true ? ' [强制纳入]' : isIgnored ? ' [将跳过]' : ''
    lines.push(`  ${exists}  ${f}${tag}`)
  }
  if (ignored.length > 0 && args.forceIgnored !== true) lines.push(...formatIgnored(ignored))

  const allChanges = await runGitStatusLines(root)
  if (allChanges.length > 0) {
    lines.push(`\n工作区全部变更 (${allChanges.length} 项) — 标记 ⚠️ 为本次不提交:`)
    for (const line of allChanges) {
      const filePath = porcelainPath(line)
      const inList = statusInFiles(filePath, relFiles)
      lines.push(`  ${inList ? '✅' : '⚠️'} ${line}${inList ? '' : '   ← 不在本次 --files 清单内'}`)
    }
  }

  if (addable.length === 0 && ignored.length > 0 && args.forceIgnored !== true) {
    const errLines = [
      ...lines,
      `\n❌ --files 中的 ${relFiles.length} 个文件全部被 .gitignore 命中，preview 无实际可 add 项。`,
      ...ignored.map((h) => `  - ${h.file}  ←  ${h.source}:${h.lineNo}  模式「${h.pattern}」`),
      '  加 --force-ignored 可强制纳入（git add -f），或修改文件路径/状态。',
    ]
    const json = { ok: false, action: 'preview', repo: root, files: relFiles, addable, ignored, error: { code: 'ALL_IGNORED', fix: 'add --force-ignored or change the file list' } }
    return emit(2, errLines, json, jsonMode)
  }

  lines.push('\n✅ preview 完成（未修改任何文件）')
  const json = { ok: true, action: 'preview', repo: root, files: relFiles, addable, ignored, forceIgnored: args.forceIgnored === true, count: addable.length }
  return emit(0, lines, json, jsonMode)
}

// ── FR-C: selective commit ─────────────────────────────────────────────────

export async function runSelectiveCommit(root: string, args: SelectiveArgs): Promise<Outcome> {
  const jsonMode = args.json === true
  const dryRun = args.dryRun === true
  const message = args.message

  const normalized = normalizeFiles(root, args.files ?? [], args.allowAbs)
  if (!normalized.ok) return failOutcome(normalized, jsonMode)
  const relFiles = (normalized as { ok: true; relFiles: string[] }).relFiles

  if (!dryRun && (message === undefined || message.trim() === '')) {
    return failOutcome(failure(1, 'MISSING_MESSAGE', '-m/--message is required (unless --dry-run)', 'Pass -m "<commit message>"'), jsonMode)
  }

  const gate = await checkPomVersionLineUnchanged(root)
  if (gate.status === 'reject') {
    const lines = [`\n🔴 闸门拒绝（${gate.code}）`, gate.detail, `\n✅ 怎么做才对：\n${gate.fix}`]
    const json = { ok: false, action: 'commit', error: { code: gate.code, message: gate.detail, fix: gate.fix }, exitCode: 1 }
    return emit(1, lines, json, jsonMode)
  }
  if (gate.status === 'unknown') console.warn(`\n⚠️ 闸门未评估：${gate.detail}`)

  const partitioned = args.forceIgnored === true
    ? { addable: relFiles, ignored: [] as IgnoredHit[] }
    : await checkIgnoreHits(relFiles, root)
  const { addable, ignored } = partitioned

  const lines: string[] = []
  lines.push(`仓库: ${root}`)
  if (args.forceIgnored === true) {
    lines.push(`待 add 文件 (${relFiles.length} 项，全部将强制 add — 含被 .gitignore 命中者):`)
  } else {
    lines.push(`待 add 文件 (${addable.length} 项${ignored.length > 0 ? `，跳过被忽略 ${ignored.length} 项` : ''}):`)
  }
  for (const f of args.forceIgnored === true ? relFiles : addable) lines.push(`  - ${f}`)
  if (ignored.length > 0 && args.forceIgnored !== true) lines.push(...formatIgnored(ignored))

  if (addable.length === 0 && ignored.length > 0 && args.forceIgnored !== true) {
    const errLines = [
      ...lines,
      `\n❌ --files 中的 ${relFiles.length} 个文件全部被 .gitignore 命中，无可 add 项。`,
      ...ignored.map((h) => `  - ${h.file}  ←  ${h.source}:${h.lineNo}  模式「${h.pattern}」`),
      '  加 --force-ignored 可强制纳入（git add -f），或修改文件路径/状态。',
    ]
    const json = { ok: false, action: 'commit', repo: root, files: relFiles, addable, ignored, error: { code: 'ALL_IGNORED', fix: 'add --force-ignored or change the file list' } }
    return emit(2, errLines, json, jsonMode)
  }

  const statusBefore = await runGitStatusLines(root)
  if (statusBefore.length > 0) {
    lines.push(dryRun
      ? `ℹ️  工作区已有 ${statusBefore.length} 处未提交变更（含 --files 指定之外）`
      : `ℹ️  工作区有 ${statusBefore.length} 处未提交变更；本次仅提交 --files 指定的文件`)
  }

  const toAdd = args.forceIgnored === true ? relFiles : addable

  if (dryRun) {
    lines.push('\n🔍 --dry-run 模式：不执行 add/commit')
    lines.push('将执行的命令:')
    lines.push(args.forceIgnored === true
      ? `  git add -f -- ${relFiles.map((f) => `"${f}"`).join(' ')}`
      : `  git add -- ${addable.map((f) => `"${f}"`).join(' ')}`)
    if (message !== undefined) lines.push(`  git commit -m "${message.replace(/"/g, '\\"')}"`)
    lines.push('\n✅ dry-run 完成')
    const json = { ok: true, dryRun: true, action: 'commit', repo: root, files: relFiles, addable, ignored, forceIgnored: args.forceIgnored === true, message }
    return emit(0, lines, json, jsonMode)
  }

  // 1) add the explicit files
  const addR = args.forceIgnored === true
    ? await git(root, ['add', '-f', '--', ...relFiles])
    : await git(root, ['add', '--', ...addable])
  if (addR.timedOut) return failOutcome(failure(2, 'ADD_TIMEOUT', `git add timed out (${localTimeout() / 1000}s)`, 'Retry after the repository lock clears.'), jsonMode)
  if (!addR.ok) {
    return failOutcome(failure(2, 'ADD_FAILED', `git add failed: ${addR.stderr || addR.stdout || '(no output)'}`, 'Check the path list and repository state, then retry.'), jsonMode)
  }
  lines.push(`✅ git add 完成 (${toAdd.length} 项)`)

  // 2) staged content check (avoid an unintended empty commit)
  const diffR = await git(root, ['-c', 'core.quotePath=false', 'diff', '--cached', '--name-only'])
  const staged = (diffR.stdout || '').split('\n').map((s) => s.trim()).filter(Boolean)
  if (staged.length === 0 && args.allowEmpty !== true) {
    const f = failure(1, 'EMPTY_COMMIT', 'staged 为空，无任何变更可提交（所有 --files 文件无修改，或路径错误）', '如确认要空提交，加 --allow-empty')
    return failOutcome(f, jsonMode)
  }

  // 3) pluggable pre-commit hook (warn-only; a non-zero exit never blocks)
  const hook = await runPreCommitHook(root, { event: 'pre-commit', root, message, files: toAdd, staged })
  if (hook.configured) {
    lines.push(hook.ok ? '\nℹ️  pre-commit hook 输出 (warn-only):' : '\n⚠️  pre-commit hook 未通过 (warn-only, 不阻断):')
    if (hook.output.trim() !== '') lines.push(hook.output.trim().slice(0, 4000))
  }

  // 4) commit — restrict to the staged list so anything previously staged by another
  //    trajectory is never swept in. An allowed empty commit has no staged path at all.
  const commitArgs = staged.length === 0
    ? ['commit', '--allow-empty', '-m', message as string]
    : ['commit', '-m', message as string, '--', ...toAdd]
  const commitR = await git(root, commitArgs)
  if (commitR.timedOut) return failOutcome(failure(2, 'COMMIT_TIMEOUT', `git commit timed out (${localTimeout() / 1000}s)`, 'Retry after the repository lock clears.'), jsonMode)
  const combined = `${commitR.stdout}\n${commitR.stderr}`
  if (combined.includes('nothing to commit')) {
    return failOutcome(failure(1, 'EMPTY_COMMIT', 'staged 为空，无任何变更可提交', '如确认要空提交，加 --allow-empty'), jsonMode)
  }
  if (!commitR.ok) {
    return failOutcome(failure(2, 'COMMIT_FAILED', `git commit failed: ${commitR.stderr || commitR.stdout}`, 'Inspect the error above and retry.'), jsonMode)
  }
  lines.push(`✅ git commit 完成`)
  if (commitR.stdout.trim()) lines.push(commitR.stdout.trim())

  const headR = await git(root, ['rev-parse', 'HEAD'])
  const head = headR.stdout.trim()
  lines.push(`\n🎯 新 commit: ${head.substring(0, 12)}`)

  const remaining = await runGitStatusLines(root)
  if (remaining.length > 0) {
    lines.push(`\n工作区剩余未提交 (${remaining.length} 项) — 请核对是否符合预期:`)
    for (const line of remaining) lines.push(`  ⚠️ ${line}`)
  } else {
    lines.push('\n✅ 工作区干净，无剩余未提交文件')
  }

  let pushText: string | undefined
  if (args.noPush !== true) {
    const p = await pushCore(root)
    pushText = p.text
    lines.push(p.hard ? `🔴 **已本地提交，但未推送** ——\n${p.text}` : p.text)
  } else {
    lines.push('⚠️ 按 `--no-push` 只提交到本地 —— 尚未推送到 origin。推送：container_git push')
  }

  const json = {
    ok: true,
    action: 'commit',
    commit: head,
    committedFiles: staged,
    message: message as string,
    repo: root,
    files: relFiles,
    addable,
    ignored,
    skippedIgnored: ignored.map((h) => h.file),
    remaining,
    ...(pushText === undefined ? {} : { push: pushText }),
  }
  return emit(0, lines, json, jsonMode)
}
