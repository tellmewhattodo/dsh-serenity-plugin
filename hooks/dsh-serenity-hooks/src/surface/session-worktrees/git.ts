import { execFile } from 'node:child_process'
import { join, dirname, basename, resolve } from 'node:path'
import { promisify } from 'node:util'
import { check, directory, localFile, validName, validRef, type Entry } from './local.js'
import type { Repository } from './types.js'

const run = promisify(execFile)

/** A linked checkout and its administrative directory must point back at one another. */
async function verifyCheckout(root: string, entry: Entry) {
  const cwd = join(root, entry.worktree_path)
  const main = join(root, entry.main_repo_relpath)
  const common = join(main, '.git')
  for (const path of [cwd, main, common, join(common, 'objects'), join(common, 'refs')]) await directory(path)
  const pointer = await localFile(join(cwd, '.git'), 4096)
  check(/^gitdir: [^\r\n]+$/.test(pointer.text.trim()))
  const gitDir = resolve(cwd, pointer.text.trim().slice(8))
  check(dirname(gitDir) === join(common, 'worktrees') && validName(basename(gitDir)))
  await directory(gitDir)
  const back = await localFile(join(gitDir, 'gitdir'), 4096)
  const shared = await localFile(join(gitDir, 'commondir'), 4096)
  check(resolve(gitDir, back.text.trim()) === join(cwd, '.git'))
  check(resolve(gitDir, shared.text.trim()) === common)
  const head = await localFile(join(gitDir, 'HEAD'), 4096)
  const config = join(common, 'config')
  const state = JSON.stringify([pointer, back, shared, head, await localFile(config, 128 * 1024)])
  return { cwd, gitDir, common, config, head: head.text.trim(), state }
}

function parseStatus(text: string, entry: Entry, head: string): Repository {
  let changed = 0
  let conflicts = 0
  let branch: string | undefined
  let upstream: string | null = null
  let ahead: number | null = null
  let behind: number | null = null
  for (const line of text.split('\0')) {
    if (!line) continue
    if (line.startsWith('# branch.head ')) branch = line.slice(14)
    else if (line.startsWith('# branch.upstream ')) upstream = line.slice(18)
    else if (line.startsWith('# branch.ab ')) {
      const match = line.match(/^# branch\.ab \+(\d+) -(\d+)$/)
      if (match) {
        ahead = Number(match[1])
        behind = Number(match[2])
        check(Number.isSafeInteger(ahead) && Number.isSafeInteger(behind))
      }
    } else if (!line.startsWith('# ')) {
      check(/^[1u?] /.test(line))
      changed++
      if (line.startsWith('u ')) conflicts++
    }
  }
  check(validRef(branch) && head === 'ref: refs/heads/' + branch)
  check(upstream === null || validRef(upstream))
  return {
    repo: entry.repo, branch, registered: entry.branch,
    status: branch === entry.branch ? 'ok' : 'mismatch',
    changed, conflicts, upstream, ahead, behind,
  }
}

/** Fixed Git plumbing only. No shell, inherited user config, pager, hooks,
 * optional locks, automatic maintenance, submodule scans or lazy downloads. */
export async function inspect(root: string, entry: Entry, signal: AbortSignal) {
  try {
    signal.throwIfAborted()
    const { cwd, gitDir, common, config, head, state } = await verifyCheckout(root, entry)
    const git = async (args: string[]) => (await run('/usr/bin/git', [
      '--no-optional-locks', '--no-lazy-fetch', '--no-pager', '--no-replace-objects',
      '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.untrackedCache=false',
      '-c', 'core.excludesFile=/dev/null', '-c', 'core.attributesFile=/dev/null',
      '-c', 'maintenance.auto=false', '-c', 'gc.auto=0', '-c', 'protocol.allow=never', ...args,
    ], {
      cwd, timeout: 2400, killSignal: 'SIGKILL', maxBuffer: 512 * 1024, signal,
      env: {
        GIT_DIR: gitDir, GIT_COMMON_DIR: common, GIT_WORK_TREE: cwd, PATH: '/usr/bin:/bin', LC_ALL: 'C',
        GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ATTR_NOSYSTEM: '1',
        GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1',
      },
    })).stdout
    const keys = await git(['config', '--file', config, '--no-includes', '--name-only', '--null', '--list'])
    check(!keys.split('\0').some(k => /^(?:include(?:if)?|filter|extensions|submodule)\./i.test(k)))
    check((await verifyCheckout(root, entry)).state === state)
    const text = await git(['status', '--porcelain=v2', '--branch', '-z', '--no-renames',
      '--untracked-files=all', '--ignore-submodules=all'])
    check((await verifyCheckout(root, entry)).state === state)
    return { repository: parseStatus(text, entry, head), state }
  } catch {
    signal.throwIfAborted()
    return null
  }
}

export async function checkCheckout(root: string, entry: Entry, state: string): Promise<void> {
  check((await verifyCheckout(root, entry)).state === state)
}
