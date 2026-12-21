/**
 * tools/git/service.ts — serenity_bash git 纯操作层（cc_git → serenity_bash git，v1.30；零 DSH 依赖）
 *
 * 行为对齐 osp（opencode-serenity-plugin/src/git/cc-git-tool.ts）——osp 是 ACC 工具 spec：
 *   - status：JSON {clean, files:[{status,file}], summary, ahead, behind}
 *   - commit：默认「只提交指定 paths」；未给 paths ⇒ 整仓 add -A（并在回执里显式告知）
 *   - commit：**默认随后 push**（`noPush` 可关）；push 结果如实附在回执里
 *   - push：成功判据 = **`git push --porcelain` 的 stdout 里读到 ref 行**（绝不采信"stderr 为空"）
 *   - pull：git fetch + merge --ff-only；up-to-date / [REJECTED] 建议
 *   - log：--oneline [-n <count>]
 *   - diff：git diff [--cached] [<ref>] [-- <path>]
 * 保留 dsp 增强：localstore git 合规联动（S134：deny 且 .gitignore 未覆盖 → status 提示 / commit 拒绝）。
 *
 * 🔴 2026-09-26 修（由另一个 CCC 实例报障）：**push 曾把"超时被杀"报成成功**。
 *   机制（**实测**，非推断）：`spawnSync` 超时**不设 `err.killed`**（实测 `code=ETIMEDOUT` /
 *   `signal=SIGTERM` / `status=null` / `stderr` 长度 0），而 `execFileSync` **成功时丢弃 stderr**；
 *   于是"超时被杀"与"真成功"都交出 `{stdout:'', stderr:''}` —— 旧判据 `if (!stderr) → 成功`
 *   把两者判成同一件事，回显 `Pushed to origin/<branch>` 而远程 ref 从未变。
 *   ⇒ 本版三处硬修：① `git()` 交出**结构化结果**（ok/timedOut/status），守卫一律看它，不再看
 *   "stderr 是否为空"；② push 的成功判据改为**可核验事实**（`--porcelain` 的 ref 行）；
 *   ③ 超时/未确认一律**不报成功**，并给出 `git ls-remote` 核验指令。
 */

import { checkLocalstoreGitCompliance } from '../localstore/service.js'
import type { JsonValue } from '../../kernel/json.js'
import { git, localTimeout, netTimeout } from './run.js'
import { getCurrentBranch, hasChanges, hasRemote, pushCore } from './remote.js'
import { runPreview, runSelectiveCommit } from './selective.js'
import { runMerge } from './merge.js'

type GitAction = 'status' | 'commit' | 'push' | 'log' | 'pull' | 'diff' | 'preview' | 'merge'

export const GIT_ACTIONS: readonly GitAction[] = ['status', 'commit', 'preview', 'merge', 'push', 'log', 'pull', 'diff']

export interface GitArgs {
  action: GitAction
  message?: string
  /** commit：只提交这些路径（不传 ⇒ 整仓 `add -A`） */
  paths?: string[]
  /** commit：只提交到本地、不随后推送（默认提交后自动推送） */
  noPush?: boolean
  /** log 条数（对齐 osp 参数 n，默认 10，max 100） */
  count?: number
  /** diff: 显示暂存区变更（--cached） */
  staged?: boolean
  /** diff: 对比 ref（如 HEAD~1 / main / origin/main） */
  ref?: string
  /** diff: 限定路径 */
  path?: string
  /** status：一行一个改动（`<status> <path>`），不返回 JSON 对象 */
  short?: boolean
  /** commit/preview：显式文件清单（逗号分隔的 `--files` 归一后的数组） */
  files?: string[]
  /** commit --files：允许空提交 */
  allowEmpty?: boolean
  /** commit/preview --files：允许绝对路径（仍须在 CCC 根内） */
  allowAbs?: boolean
  /** commit --files：只打印将执行的命令，不实际 add/commit */
  dryRun?: boolean
  /** commit/preview：JSON 输出（仅结构化结果） */
  json?: boolean
  /** commit/preview --files：被 .gitignore 命中的文件改为 `git add -f` */
  forceIgnored?: boolean
  /** merge：源分支（可带 origin/ 前缀） */
  source?: string
  /** merge：按文件选边（`file:ours|theirs` 条目数组） */
  pick?: string[]
  /** merge：关闭 ACC 受管注册表 JSON 并集自动解析 */
  noManagedFix?: boolean
  /** merge：兼容旧 CLI 的 --yes（无实际作用） */
  yes?: boolean
}

export async function runGit(root: string, args: GitArgs): Promise<JsonValue> {
  switch (args.action) {
    case 'status': {
      // -c core.quotepath=false：中文/空格路径按原文输出
      const r = await git(root, ['-c', 'core.quotepath=false', 'status', '--porcelain'])
      if (r.timedOut) throw new Error(`status timed out (${localTimeout() / 1000}s)`)
      if (!r.ok) throw new Error(`status failed: ${r.stderr || r.stdout || '(no output)'}`)
      const lines = r.stdout ? r.stdout.split('\n') : []
      const files = lines.map((line) => {
        const status = line.slice(0, 2).trim() || '??'
        const file = line.slice(3)
        return { status, file }
      })
      if (args.short === true) return files.map((f) => `${f.status} ${f.file}`).join('\n')
      const out: Record<string, unknown> = {
        clean: files.length === 0,
        files,
        summary: files.length === 0 ? '(clean)' : `${files.length} file(s) with changes`,
      }
      // 🆕 本地领先/落后 origin（只读本地 remote-tracking ref；要它新 ⇒ 先 fetch）
      if (await hasRemote(root)) {
        try {
          const branch = await getCurrentBranch(root)
          const rr = await git(root, ['rev-list', '--left-right', '--count', `origin/${branch}...HEAD`])
          if (rr.ok && /^\d+\s+\d+$/.test(rr.stdout)) {
            const [behind, ahead] = rr.stdout.split(/\s+/).map(Number) as [number, number]
            out.ahead = ahead
            out.behind = behind
            if (ahead > 0) {
              out.summary = `${out.summary} ｜ 🔴 本地领先 origin/${branch} **${ahead} 笔未推送**`
            }
          }
        } catch {
          // 取不到 ahead/behind 不阻断 status（可能是 detached HEAD / 无 upstream）
        }
      }
      // localstore git 联动（S134）：deny 且 .gitignore 未覆盖 → status 输出提示（不阻断）
      const ls = checkLocalstoreGitCompliance(root)
      if (!ls.ok) out.warning = ls.reason
      return out as JsonValue
    }
    case 'commit': {
      // explicit --files list ⇒ selective commit contract (FR-C)
      if (args.files !== undefined) {
        return runSelectiveCommit(root, {
          files: args.files,
          message: args.message,
          allowEmpty: args.allowEmpty,
          allowAbs: args.allowAbs,
          dryRun: args.dryRun,
          json: args.json,
          forceIgnored: args.forceIgnored,
          noPush: args.noPush,
        }) as unknown as JsonValue
      }
      // localstore git 联动（S134 第二道防线）：文件存在 && deny && .gitignore 未覆盖 → 拒绝 commit
      const ls = checkLocalstoreGitCompliance(root)
      if (!ls.ok) throw new Error(ls.reason)
      if (!args.message || args.message.trim() === '') {
        throw new Error('git commit: missing required arg "message"')
      }
      const paths = (args.paths ?? []).map((p) => p.trim()).filter((p) => p !== '')
      const scoped = paths.length > 0

      if (!scoped && !(await hasChanges(root))) return '(nothing to commit — working tree clean)'

      // 1) 暂存：给了 paths ⇒ 只暂存这些路径；未给 ⇒ 保持原行为（整仓）
      //
      // 🔴 **2026-10-20（S222 实测报告，owner 转 S142 处置）：归档移动提交不了。**
      //
      // 现场：17 条轨迹 `mv` 进 `_archived/` 之后，按路径提交报
      //   `fatal: 路径规格 '…' 未匹配任何文件`（exit 128）。
      //
      // 真因（本轮用 `--dry-run` 逐形态实测，不是推断）：
      //   · `git add -- <已跟踪的、文件已消失的路径>` ⇒ **能**匹配，输出「删除 '…'」（正常）
      //   · `git add -- <源目录已不存在、且从未被跟踪的路径>` ⇒ **`fatal` exit 128**
      //   · 整条命令**整体失败** ⇒ 同批里那些本来能匹配的删除也**一条都没暂存**
      //     ⇒ 这才是"归档 + 按路径提交不通"的真实形状：**一条坏路径毒死整批**。
      //
      // 修法：改用 `git add -A -- <paths>`。
      //   `-A` 的语义 = 这些 pathspec 下**增/删/改全收**，因此：
      //   ① 源目录消失的删除仍被收下（这正是归档要提交的那一半）；
      //   ② 对"根本不存在"的 pathspec，`-A` 不再 exit 128（`--dry-run` 实测：空输出、exit 0）。
      //   ⚠️ **风险边界**：`-A` 只作用于**给定的 pathspec**，不会扩大成整仓
      //   （那正是 `add -A`（无 pathspec）才有的行为，本函数未传 paths 时仍走那条老路）。
      const addR = await git(root, scoped ? ['add', '-A', '--', ...paths] : ['add', '-A'])
      if (addR.timedOut) throw new Error(`git commit: git add timed out (${localTimeout() / 1000}s)`)
      if (!addR.ok) throw new Error(`git commit: git add failed\n${addR.stderr || addR.stdout}`)

      // 2) 提交（同样按 paths 限定）
      const commitR = await git(
        root,
        scoped ? ['commit', '-m', args.message, '--', ...paths] : ['commit', '-m', args.message],
      )
      if (commitR.timedOut) throw new Error(`git commit: git commit timed out (${localTimeout() / 1000}s)`)
      const combined = `${commitR.stdout}\n${commitR.stderr}`
      if (combined.includes('nothing to commit')) return '(nothing to commit — working tree clean)'
      if (!commitR.ok) {
        throw new Error(`git commit: git commit failed\n${commitR.stderr || commitR.stdout}`)
      }

      const lines: string[] = [(commitR.stdout || commitR.stderr || 'committed').trimEnd()]
      if (!scoped) {
        lines.push(
          'ℹ️ 本次是**整仓**提交（未传 `paths`）—— 包含工作树里**所有**改动，可能含其它轨迹的在途文件。要只提交指定路径 ⇒ 传 `paths`。',
        )
      }
      // 3) 🆕 默认随后推送（`noPush` 可关）—— 提交与持久化不再分家
      if (args.noPush) {
        lines.push('⚠️ 按 `noPush` 只提交到**本地** —— 尚未推送到 origin。推送：git push')
        return lines.join('\n')
      }
      const p = await pushCore(root)
      lines.push(p.hard ? `🔴 **已本地提交，但未推送** ——\n${p.text}` : p.text)
      return lines.join('\n')
    }
    case 'push': {
      const p = await pushCore(root)
      if (p.hard) throw new Error(p.text)
      return p.text
    }
    case 'pull': {
      if (!(await hasRemote(root))) {
        throw new Error(
          'git pull: no remote configured. Add one with:\n  git remote add origin <url>',
        )
      }
      const branch = await getCurrentBranch(root)
      const fetchResult = await git(root, ['fetch', 'origin', branch], netTimeout())
      if (fetchResult.timedOut) {
        return `[TIMEOUT] git fetch did not finish within ${netTimeout() / 1000}s — **whether it fetched is UNCONFIRMED**; no merge performed.`
      }
      if (!fetchResult.ok) return `[WARN] fetch failed:\n${fetchResult.stderr || fetchResult.stdout}`
      const revResult = await git(root, ['rev-list', '--count', 'HEAD..FETCH_HEAD'])
      if (!revResult.ok) return `[WARN] cannot check ahead count:\n${revResult.stderr || revResult.stdout}`
      if (revResult.stdout === '0' || revResult.stdout === '') return 'Already up to date.'
      const mergeResult = await git(root, ['merge', '--ff-only', 'FETCH_HEAD'])
      if (mergeResult.timedOut) {
        return `[TIMEOUT] git merge did not finish within ${localTimeout() / 1000}s — **whether the merge completed is UNCONFIRMED**.`
      }
      if (mergeResult.ok) {
        const msg = mergeResult.stdout || 'Pulled successfully.'
        return msg.endsWith('\n') ? msg.trimEnd() : msg
      }
      const mErr = `${mergeResult.stderr}\n${mergeResult.stdout}`
      if (
        mErr.includes('non-fast-forward') ||
        mErr.includes('Not possible to fast-forward') ||
        mErr.includes('rejected') ||
        mErr.includes('could not be applied')
      ) {
        return `[REJECTED] Pull from origin/${branch} was rejected (non-fast-forward).\n\nRemote has new commits and your local history diverged from remote (non-fast-forward). Suggested actions:\n  1. Inspect differences: git log HEAD..origin/${branch}\n  2. Merge manually with bash: git merge origin/${branch}\n  3. Or rebase: git rebase origin/${branch}\n  4. Resolve conflicts manually if any: git add <file> && git commit\n  5. Push: git push`
      }
      throw new Error(`git pull failed:\n${mergeResult.stderr || mergeResult.stdout}`)
    }
    case 'log': {
      // 对齐 osp：-n 默认 10，max 100（运行时兜底 + schema minimum/maximum 双保险）
      const n = Math.min(Math.max(args.count ?? 10, 1), 100)
      const r = await git(root, ['-c', 'core.quotepath=false', 'log', '--oneline', '-n', String(n)])
      if (r.timedOut) throw new Error(`git log timed out (${localTimeout() / 1000}s)`)
      if (!r.ok) throw new Error(`git log failed: ${r.stderr || r.stdout || '(no output)'}`)
      if (!r.stdout) return '(no commits)'
      return r.stdout
    }
    case 'diff': {
      const diffArgs: string[] = ['diff']
      if (args.staged) diffArgs.push('--cached')
      if (args.ref) diffArgs.push(args.ref)
      if (args.path) diffArgs.push('--', args.path)
      const r = await git(root, diffArgs)
      if (r.timedOut) throw new Error(`git diff timed out (${localTimeout() / 1000}s)`)
      if (!r.ok) return `[WARN] git diff failed:\n${r.stderr || r.stdout || '(no output)'}`
      if (!r.stdout) return '(no diff)'
      return r.stdout
    }
    case 'preview': {
      return runPreview(root, {
        files: args.files ?? [],
        allowAbs: args.allowAbs,
        json: args.json,
        forceIgnored: args.forceIgnored,
      }) as unknown as JsonValue
    }
    case 'merge': {
      return runMerge(root, {
        source: args.source,
        pick: args.pick,
        dryRun: args.dryRun,
        noManagedFix: args.noManagedFix,
        yes: args.yes,
        json: args.json,
      }) as unknown as JsonValue
    }
    default:
      throw new Error(`Unknown action: ${args.action as string}`)
  }
}
