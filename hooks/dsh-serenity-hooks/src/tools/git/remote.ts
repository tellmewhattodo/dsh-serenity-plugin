/**
 * tools/git/remote.ts — branch discovery and push helpers shared by container_git subcommands.
 */

import { git, netTimeout } from './run.js'

export async function getCurrentBranch(root: string): Promise<string> {
  const r = await git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])
  if (!r.ok || !r.stdout) throw new Error('git: cannot determine current branch')
  return r.stdout
}

export async function hasChanges(root: string): Promise<boolean> {
  return (await git(root, ['-c', 'core.quotepath=false', 'status', '--porcelain'])).stdout.length > 0
}

export async function hasRemote(root: string): Promise<boolean> {
  return (await git(root, ['remote'])).stdout.length > 0
}

/** The only honest verification command (shown to the caller, also embedded in receipts) */
export function verifyHint(branch: string): string {
  return `🔴 Verification (the only honest check): git ls-remote origin ${branch}, or git fetch && git rev-parse origin/${branch} — compare against local HEAD. **Do not trust any receipt.**`
}

export const REJECTED_TEXT = (branch: string): string =>
  `[REJECTED] Push to origin/${branch} was rejected (non-fast-forward).\n\nRemote has new commits and your local branch is behind. Suggested actions:\n  1. Use bash: git fetch origin ${branch}\n  2. Inspect remote changes: git log HEAD..origin/${branch}\n  3. Merge or rebase: git merge origin/${branch} or git rebase origin/${branch}\n  4. Resolve conflicts manually if any: git add ... && git commit\n  5. Push again: git push`

/**
 * Push and translate the result honestly (`hard` = caller should raise it when this is a standalone action).
 * Success criterion = a ref line in `--porcelain` stdout; exit 0 without a ref line is NOT success.
 */
export async function pushCore(root: string): Promise<{ text: string; hard: boolean }> {
  if (!(await hasRemote(root))) {
    return {
      text: '⚠️ 未配置 remote ⇒ **未推送**（本地提交不受影响）。加 remote: git remote add origin <url>',
      hard: true,
    }
  }
  const branch = await getCurrentBranch(root)
  await git(root, ['fetch', 'origin', branch], netTimeout())

  const r = await git(root, ['push', '--porcelain', 'origin', branch], netTimeout())

  if (r.timedOut) {
    return {
      text: `[TIMEOUT] git push 在 ${netTimeout() / 1000}s 内未结束 —— 🔴 **推送是否成功【未确认】**（既未成功也未失败）。\n原始输出: ${r.stdout || '(空)'}\n${r.stderr ? `stderr: ${r.stderr}\n` : ''}${verifyHint(branch)}`,
      hard: true,
    }
  }

  const refLines = r.stdout.split('\n').filter((l) => /^[ =*+!-]\t/.test(l))
  if (refLines.some((l) => l.startsWith('!'))) {
    return { text: REJECTED_TEXT(branch), hard: false }
  }
  const updated = refLines.filter((l) => /^[ *+-]/.test(l))
  const upToDate = refLines.length > 0 && refLines.every((l) => l.startsWith('='))
  if (updated.length > 0 && !upToDate) {
    return { text: `✅ 已推送 origin/${branch}\n${updated.join('\n')}`, hard: false }
  }
  if (upToDate) {
    return { text: `origin/${branch} 已是最新（无可推送的新提交）\n${refLines.join('\n')}`, hard: false }
  }
  if (!r.ok) {
    return {
      text: `[FAILED] git push 退出码 ${r.status ?? '未知'} —— **未推送**\n${r.stderr || r.stdout || '(无输出)'}\n${verifyHint(branch)}`,
      hard: true,
    }
  }
  return {
    text: `[UNVERIFIED] git push 退出码 0，但**未从 --porcelain 读到 ref 行** ⇒ 🔴 **不视为成功**。\n原始输出: ${r.stdout || '(空)'}\n${verifyHint(branch)}`,
    hard: true,
  }
}
