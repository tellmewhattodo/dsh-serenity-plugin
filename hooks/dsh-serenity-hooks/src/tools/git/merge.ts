/**
 * tools/git/merge.ts — managed merge of origin/<source> into the CCC root's current branch.
 *
 * Scope (FR-M): only the CCC root's current branch; only `origin/<source>`; fetch first;
 * `--dry-run` previews; conflicts stay for manual resolution unless `--pick file:side` selects
 * a side (ours = current branch HEAD, theirs = origin/<source>); ACC-managed registry files
 * are unioned as JSON (M-A) unless `--no-managed-fix`; M-C warns before merging when a
 * managed file changed on both sides.
 */

import { git, localTimeout, netTimeout } from './run.js'
import { conflictFilesOf, runGitStatusLines } from './porcelain.js'
import { fixAccManagedConflicts, isAccManagedRelPath } from './managed.js'

export interface MergeArgs {
  source?: string
  pick?: string[]
  dryRun?: boolean
  noManagedFix?: boolean
  yes?: boolean
  json?: boolean
}

interface Pick {
  file: string
  side: 'ours' | 'theirs'
}

/** Parse `file:side` specs. Invalid entries are returned for a loud rejection. */
export function parsePickSpecs(raw: string[]): { picks: Pick[]; invalid: string[] } {
  const picks: Pick[] = []
  const invalid: string[] = []
  for (const group of raw) {
    for (const spec of group.split(',').map((s) => s.trim()).filter(Boolean)) {
      const idx = spec.lastIndexOf(':')
      if (idx === -1) {
        invalid.push(spec)
        continue
      }
      const file = spec.slice(0, idx).trim()
      const side = spec.slice(idx + 1).trim()
      if (file === '' || (side !== 'ours' && side !== 'theirs')) {
        invalid.push(spec)
        continue
      }
      picks.push({ file, side: side as 'ours' | 'theirs' })
    }
  }
  return { picks, invalid }
}

type Outcome = { __exit: number; text: string }

interface MergeJson {
  ok: boolean
  action: 'merge'
  source?: string
  currentBranch?: string
  dryRun: boolean
  merged: boolean
  commit?: string
  conflicts: string[]
  resolved: string[]
  unresolved: string[]
  recoveryFiles: string[]
  error?: { code: string; message: string; fix?: string }
}

export async function runMerge(root: string, args: MergeArgs): Promise<Outcome> {
  const lines: string[] = []
  const jsonMode = args.json === true
  const state: MergeJson = {
    ok: false,
    action: 'merge',
    dryRun: args.dryRun === true,
    merged: false,
    conflicts: [],
    resolved: [],
    unresolved: [],
    recoveryFiles: [],
  }
  const finish = (exit: number, error?: { code: string; message: string; fix?: string }): Outcome => {
    state.ok = exit === 0
    if (error !== undefined) state.error = error
    if (jsonMode) return { __exit: exit, text: JSON.stringify(state, null, 2) }
    return { __exit: exit, text: lines.join('\n') }
  }

  const { picks, invalid } = parsePickSpecs(args.pick ?? [])
  if (invalid.length > 0) {
    lines.push(`❌ --pick 格式无效: ${invalid.join(' / ')}`)
    lines.push('   FIX: use --pick "file:ours" or --pick "file:theirs" (ours=当前分支 HEAD, theirs=origin/<source>)')
    return finish(1, { code: 'INVALID_PICK', message: `invalid --pick specs: ${invalid.join(' / ')}`, fix: 'use --pick "file:ours|theirs"' })
  }

  const br = await git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])
  if (!br.ok || !br.stdout.trim()) {
    lines.push(`❌ ${root} 不是有效的 git 仓库`)
    return finish(1, { code: 'NOT_A_REPO', message: `${root} is not a valid git repository`, fix: 'run from a CCC root that is a git work tree' })
  }
  const currentBranch = br.stdout.trim()
  state.currentBranch = currentBranch

  lines.push(`\n📌 CCC Root:     ${root}`)
  lines.push(`📌 当前分支:     ${currentBranch}`)

  lines.push('\n🔄 拉取远程更新...')
  const fetchR = await git(root, ['fetch', 'origin'], netTimeout())
  if (fetchR.timedOut) {
    lines.push(`❌ git fetch 超时（${netTimeout() / 1000}s）—— 未执行合并`)
    return finish(2, { code: 'FETCH_TIMEOUT', message: 'git fetch timed out', fix: 'check network/remote reachability and retry' })
  }
  if (!fetchR.ok) {
    lines.push(`❌ git fetch 失败: ${fetchR.stderr || fetchR.stdout || '(no output)'}`)
    lines.push('   FIX: 检查 origin remote 是否可达/凭据是否有效，再重试')
    return finish(2, { code: 'FETCH_FAILED', message: fetchR.stderr || fetchR.stdout || 'git fetch failed', fix: 'check the origin remote and retry' })
  }
  lines.push('  完成')

  const branchLinesR = await git(root, ['branch', '-r'])
  const branchLines = branchLinesR.stdout.split('\n').map((b) => b.trim()).filter(Boolean)

  let source: string
  let sourceNote = ''
  if (args.source !== undefined && args.source.trim() !== '') {
    const raw = args.source.trim()
    source = raw.replace(/^origin\//, '')
    if (source !== raw) sourceNote = ' (已剥离 origin/ 前缀)'
  } else if (branchLines.includes(`origin/${currentBranch}`)) {
    source = currentBranch
    sourceNote = ' (自动: 远程同名分支，--source 可覆盖)'
  } else {
    source = 'master'
    sourceNote = ' (回退: 当前分支无同名远程分支)'
  }
  state.source = source

  lines.push(`📌 源分支:       origin/${source}${sourceNote}`)
  if (currentBranch === source) lines.push(`\n📋 当前分支与源同名 (${source})，需检查 origin/${source} 是否领先本地`)

  if (!branchLines.includes(`origin/${source}`)) {
    lines.push(`❌ 远程分支 origin/${source} 不存在`)
    for (const b of branchLines) lines.push(`  ${b}`)
    lines.push('   FIX: pass --source <existing remote branch>')
    return finish(1, { code: 'SOURCE_NOT_FOUND', message: `remote branch origin/${source} does not exist`, fix: 'pass --source <existing remote branch>' })
  }

  const statusBefore = await runGitStatusLines(root)
  if (statusBefore.length > 0) {
    lines.push(`\n⚠️  工作区有未提交修改 (${statusBefore.length} 个文件)`)
    for (const line of statusBefore) lines.push(`  ${line}`)
    lines.push('  建议先提交或 stash，否则可能增加冲突风险')
  }

  const mergeBaseR = await git(root, ['merge-base', 'HEAD', `origin/${source}`])
  if (!mergeBaseR.ok || !mergeBaseR.stdout.trim()) {
    lines.push(`❌ 无法计算 merge-base(HEAD, origin/${source}): ${mergeBaseR.stderr || mergeBaseR.stdout || '(no output)'}`)
    lines.push('   FIX: 两个分支可能没有共同历史（unrelated histories）—— 本命令不做 --allow-unrelated-histories')
    return finish(2, { code: 'NO_MERGE_BASE', message: 'cannot compute merge-base (unrelated histories?)', fix: 'use a source branch that shares history with the current branch' })
  }
  const mergeBase = mergeBaseR.stdout.trim()
  const currentHead = (await git(root, ['rev-parse', 'HEAD'])).stdout.trim()
  const sourceHead = (await git(root, ['rev-parse', `origin/${source}`])).stdout.trim()

  if (mergeBase === sourceHead) {
    lines.push(`\n📋 当前分支已包含 origin/${source} 的所有内容，无需合并`)
    return finish(0)
  }

  if (mergeBase === currentHead) {
    const ahead = (await git(root, ['rev-list', '--count', `${mergeBase}..${sourceHead}`])).stdout.trim()
    lines.push(`\n📋 合并预览 (fast-forward, ${ahead} 个新 commit):`)
    const log = (await git(root, ['log', '--oneline', `${currentBranch}..origin/${source}`])).stdout
    for (const line of log.split('\n').filter(Boolean)) lines.push(`  ${line}`)
  } else {
    const ahead = (await git(root, ['rev-list', '--count', `${mergeBase}..${currentHead}`])).stdout.trim()
    const behind = (await git(root, ['rev-list', '--count', `${mergeBase}..${sourceHead}`])).stdout.trim()
    lines.push(`\n📋 合并预览 (3-way merge):`)
    lines.push(`  当前领先 origin/${source}: ${ahead} commits`)
    lines.push(`  origin/${source} 领先当前:  ${behind} commits`)
    const diffStat = await git(root, ['diff', '--stat', `${mergeBase}..origin/${source}`])
    if (diffStat.ok && diffStat.stdout.trim() !== '') {
      for (const line of diffStat.stdout.split('\n').filter(Boolean)) lines.push(`  ${line}`)
    }

    // M-C: managed file changed on both sides → warn before merging
    const oursChanged = new Set(
      (await git(root, ['-c', 'core.quotePath=false', 'diff', '--name-only', `${mergeBase}..${currentHead}`]))
        .stdout.split('\n').map((s) => s.trim()).filter(Boolean),
    )
    const theirsChanged = (await git(root, ['-c', 'core.quotePath=false', 'diff', '--name-only', `${mergeBase}..origin/${source}`]))
      .stdout.split('\n').map((s) => s.trim()).filter(Boolean)
    const bothChanged = theirsChanged.filter((f) => oursChanged.has(f))
    const managedBoth = bothChanged.filter((f) => isAccManagedRelPath(root, f))
    if (managedBoth.length > 0) {
      lines.push('')
      lines.push('  🛡️  ACC 受管文件双侧均改动（registry 为整体 JSON，几乎必然冲突）:')
      for (const f of managedBoth) lines.push(`     ${f}`)
      if (args.noManagedFix === true) {
        lines.push('     ⚠️  --no-managed-fix 已开启：不会自动解析。冲突后注册表将非法，')
        lines.push('         ACC 全部 MSM + admin 会一起失效（死锁）——请谨慎。')
      } else {
        lines.push('     ✅ 冲突时将自动执行 JSON 并集解析（M-A），注册表始终保持合法')
      }
    } else if (bothChanged.length > 0) {
      lines.push(`\n  ℹ️  双侧均改动的文件 ${bothChanged.length} 个（不必然冲突，仅提示）`)
    }
  }

  if (args.dryRun === true) {
    lines.push('\n✅ Dry-run 模式，未执行 merge。移除 --dry-run 执行实际合并。')
    return finish(0)
  }

  lines.push(`\n🚀 git merge origin/${source}...`)
  const mergeR = await git(root, ['merge', '--no-edit', `origin/${source}`], localTimeout())
  if (mergeR.timedOut) {
    lines.push(`❌ git merge 超时（${localTimeout() / 1000}s）—— 是否完成未确认，请用 git status 核对`)
    return finish(2, { code: 'MERGE_TIMEOUT', message: 'git merge timed out', fix: 'check git status and finish the merge manually' })
  }

  if (mergeR.ok) {
    if (mergeR.stdout.trim() !== '') lines.push(mergeR.stdout.trim())
    lines.push(`\n✅ 合并成功! ${currentBranch} ← origin/${source}`)
    state.merged = true
    state.commit = (await git(root, ['rev-parse', 'HEAD'])).stdout.trim()
    const newStat = await git(root, ['diff', '--stat', `${currentHead}..HEAD`])
    if (newStat.ok && newStat.stdout.trim() !== '') {
      lines.push('\n📊 变更摘要:')
      for (const line of newStat.stdout.split('\n').filter(Boolean)) lines.push(`  ${line}`)
    }
    const localOnly = (await git(root, ['rev-list', '--count', `origin/${source}..HEAD`])).stdout.trim()
    if (localOnly !== '' && Number(localOnly) > 0) {
      lines.push(`\n📌 本地领先 origin/${source} ${localOnly} 个 commit（合并引入了本地提交），如需共享请推送:`)
      lines.push('   container_git push')
    }
    return finish(0)
  }

  const statusLines = await runGitStatusLines(root)
  const conflicts = conflictFilesOf(statusLines)
  state.conflicts = conflicts
  if (conflicts.length === 0) {
    lines.push(`\n❌ 合并失败: ${(mergeR.stderr || mergeR.stdout || '(no output)').slice(0, 500)}`)
    return finish(2, { code: 'MERGE_FAILED', message: (mergeR.stderr || mergeR.stdout || 'git merge failed').slice(0, 500), fix: 'inspect the error above and retry' })
  }

  lines.push(`\n⚠️  合并产生 ${conflicts.length} 个冲突文件:`)
  for (const l of conflicts) lines.push(`  🔴 ${l}`)

  const unmergedNow = async (): Promise<string[]> => conflictFilesOf(await runGitStatusLines(root))

  let blockCommit = false
  if (args.noManagedFix !== true) {
    const fix = await fixAccManagedConflicts(await unmergedNow(), root, source, currentBranch)
    for (const line of fix.reports) lines.push(line)
    state.resolved = [...fix.resolved]
    state.recoveryFiles = [...fix.recoveryFiles]
    blockCommit = fix.blockCommit
  } else if ((await unmergedNow()).some((f) => isAccManagedRelPath(root, f))) {
    lines.push('\n  ⚠️  --no-managed-fix：ACC 受管文件冲突未自动解析')
    lines.push('     注意：注册表含冲突标记 → 全部 MSM + admin 一起失效（死锁）')
    lines.push('     解除: git checkout --ours -- <registry> && git add <registry>')
  }

  if (picks.length > 0) {
    lines.push('\n━━━━ 📌 --pick 按文件选边自动解决 ━━━━━━━━━━━━━━━━━━━━━')
    const conflictFiles = await unmergedNow()
    for (const { file, side } of picks) {
      if (!conflictFiles.includes(file)) {
        lines.push(`  ⏭️  ${file} 不在冲突文件中，跳过`)
        continue
      }
      const co = await git(root, ['checkout', `--${side}`, '--', file])
      if (!co.ok) {
        lines.push(`  ${file} 选边失败: ${(co.stderr || co.stdout).slice(0, 120)}`)
        continue
      }
      const ad = await git(root, ['add', '--', file])
      if (!ad.ok) {
        lines.push(`  ${file} add 失败: ${(ad.stderr || ad.stdout).slice(0, 120)}`)
        continue
      }
      if (!state.resolved.includes(file)) state.resolved.push(file)
      lines.push(`  ✅ ${file} → ${side === 'ours'
        ? '当前分支(' + currentBranch + ')'
        : '源分支(origin/' + source + ')'}版本`)
    }
  }

  const remaining = await unmergedNow()
  state.unresolved = remaining
  if (remaining.length === 0 && !blockCommit) {
    lines.push('\n✅ 全部冲突已自动解决，提交 merge commit...')
    const commitR = await git(root, ['commit', '--no-edit'])
    if (commitR.ok) {
      lines.push(`\n✅ 冲突已解决并提交! ${currentBranch} ← origin/${source}`)
      state.merged = true
      state.commit = (await git(root, ['rev-parse', 'HEAD'])).stdout.trim()
      const newStat = await git(root, ['diff', '--stat', `${currentHead}..HEAD`])
      if (newStat.ok && newStat.stdout.trim() !== '') {
        lines.push('\n📊 变更摘要:')
        for (const line of newStat.stdout.split('\n').filter(Boolean)) lines.push(`  ${line}`)
      }
      return finish(0)
    }
    lines.push(`\n❌ merge commit 失败（可能仍有未解决冲突）: ${(commitR.stderr || commitR.stdout).slice(0, 300)}`)
    return finish(2, { code: 'MERGE_COMMIT_FAILED', message: 'merge commit failed', fix: 'resolve remaining conflicts, then run git commit --no-edit' })
  }
  if (remaining.length === 0 && blockCommit) {
    lines.push('\n⚠️  冲突文件已全部解析，但存在需人工核对项（见上方 M-A 报告），暂不自动提交')
    lines.push('   核对无误后: git commit --no-edit')
    return finish(1, { code: 'NEEDS_REVIEW', message: 'managed registry needs review (see M-A report)', fix: 'review the report, then run git commit --no-edit' })
  }
  lines.push(`\n⚠️  剩余 ${remaining.length} 个未解决冲突文件，请手工处理:`)
  for (const f of remaining) lines.push(`  🔴 ${f}`)
  lines.push('\n  解决冲突后: git add <file> && git commit')
  lines.push(`  工作目录: ${root}`)
  return finish(1, { code: 'UNRESOLVED_CONFLICTS', message: `${remaining.length} conflict(s) remain`, fix: 'resolve them, git add <file>, then git commit' })
}
