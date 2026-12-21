/**
 * git-selective-merge.test.ts — ACC-native selective commit / preview / managed merge
 * (owner 2026-12-21: advanced-ccc-git capabilities move into container_git).
 *
 * Covers the acceptance cases AC-01..AC-19 from REQ-advanced-ccc-git-to-ACC.md plus the
 * pure-function behaviours migrated from the container MSM test file.
 */

import { describe, it, expect, afterEach } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { runGit, type GitArgs } from '../src/tools/git/service.js'
import { runSerenityBashAsync } from '../src/tools/serenity-bash/service.js'
import { planSerenityCommand } from '../src/tools/serenity-bash/plan.js'
import { unionRegistryJson, resolveAccManagedFile } from '../src/tools/git/managed.js'
import { parsePickSpecs } from '../src/tools/git/merge.js'
import { porcelainPath, statusInFiles, unquoteGitPath } from '../src/tools/git/porcelain.js'
import { git as gitRun } from '../src/tools/git/run.js'
import { getCurrentBranch, hasRemote, verifyHint } from '../src/tools/git/remote.js'
import { runPreview, runSelectiveCommit } from '../src/tools/git/selective.js'
import { checkPomVersionLineUnchanged, isTempFixBranch } from '../src/tools/git/gates.js'
import { runPreCommitHook } from '../src/tools/git/hook.js'
import { makeTempDir, type TempDir } from './helpers/temp-dir.js'

const handles: TempDir[] = []
afterEach(() => {
  for (const h of handles.splice(0)) h.cleanup()
})

function tmp(prefix: string): string {
  const h = makeTempDir(prefix)
  handles.push(h)
  return h.path
}

function g(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' })
}

function initRepo(cwd: string, branch: string): void {
  g(cwd, 'init', '-q', '-b', branch)
  g(cwd, 'config', 'user.email', 't@t')
  g(cwd, 'config', 'user.name', 't')
}

const headOf = (cwd: string): string => g(cwd, 'rev-parse', 'HEAD').trim()
const committedPaths = (cwd: string): string[] =>
  g(cwd, '-c', 'core.quotePath=false', 'show', '--name-only', '--format=', 'HEAD').trim().split('\n').filter(Boolean)

type ExitOutcome = { __exit: number; text: string }
async function rg(root: string, args: GitArgs): Promise<ExitOutcome> {
  return (await runGit(root, args)) as unknown as ExitOutcome
}

interface World {
  dir: string
  remote: string
  a: string
  b: string
}

/** bare remote + two working trees (a = origin side, b = local side) on master */
function makeWorld(): World {
  const dir = tmp('dsp-git-world-')
  const remote = join(dir, 'remote.git')
  g(dir, 'init', '-q', '--bare', remote)
  const a = join(dir, 'a')
  mkdirSync(a)
  initRepo(a, 'master')
  writeFileSync(join(a, 'base.txt'), 'base')
  g(a, 'add', '-A')
  g(a, 'commit', '-qm', 'base')
  g(a, 'remote', 'add', 'origin', remote)
  g(a, 'push', '-q', '-u', 'origin', 'master')
  const b = join(dir, 'b')
  g(dir, 'clone', '-q', remote, b)
  g(b, 'config', 'user.email', 't@t')
  g(b, 'config', 'user.name', 't')
  g(b, 'checkout', '-q', 'master')
  return { dir, remote, a, b }
}

const REG = '.opencode/skills/test-ccc/references/mech-registry.json'
const regJson = (entries: Array<Record<string, unknown>>): string =>
  JSON.stringify({ version: 1, description: 'MSM registry (managed by acc-msm / dsh-serenity-hooks)', entries }, null, 2) + '\n'

/** repo whose master and origin/side both changed the managed registry */
function makeManagedRepo(ours: string, theirs: string): { root: string; remote: string } {
  const dir = tmp('dsp-git-managed-')
  const remote = join(dir, 'remote.git')
  g(dir, 'init', '-q', '--bare', remote)
  const root = join(dir, 'repo')
  mkdirSync(root)
  initRepo(root, 'master')
  writeFileSync(join(root, '.serenity'), 'test-ccc\n')
  const regAbs = join(root, REG)
  mkdirSync(dirname(regAbs), { recursive: true })
  writeFileSync(regAbs, regJson([{ name: 'base', path: 'p.ts' }]))
  g(root, 'add', '-A')
  g(root, 'commit', '-qm', 'base')
  g(root, 'remote', 'add', 'origin', remote)
  g(root, 'push', '-q', '-u', 'origin', 'master')

  g(root, 'checkout', '-q', '-b', 'side')
  writeFileSync(regAbs, theirs)
  g(root, 'add', '-A')
  g(root, 'commit', '-qm', 'side')
  g(root, 'push', '-q', '-u', 'origin', 'side')

  g(root, 'checkout', '-q', 'master')
  writeFileSync(regAbs, ours)
  g(root, 'add', '-A')
  g(root, 'commit', '-qm', 'ours')
  return { root, remote }
}

async function runViaService(root: string, script: string): Promise<{ exitCode: number; calls: number; stderr: string; stdout: string }> {
  let calls = 0
  const outcome = await runSerenityBashAsync(
    [script],
    { root, safeModeOn: false, blacklist: [], trajectoryConstraint: null },
    async () => {
      calls += 1
      return 'ok'
    },
  )
  return { exitCode: outcome.exitCode, calls, stderr: outcome.stderr, stdout: outcome.stdout }
}

// ── FR-C: selective commit ─────────────────────────────────────────────────

describe('FR-C selective commit (AC-01..AC-07)', () => {
  it('AC-01 commit --files commits only the listed files; other changes stay in the worktree', async () => {
    const d = tmp('dsp-sel-ac01-')
    initRepo(d, 'main')
    writeFileSync(join(d, 'a.md'), 'a1')
    writeFileSync(join(d, 'b.md'), 'b1')
    writeFileSync(join(d, 'c.md'), 'c1')
    g(d, 'add', '-A')
    g(d, 'commit', '-qm', 'base')
    writeFileSync(join(d, 'a.md'), 'a2')
    writeFileSync(join(d, 'b.md'), 'b2')
    writeFileSync(join(d, 'c.md'), 'c2')

    const r = await rg(d, { action: 'commit', files: ['a.md', 'b.md'], message: 'x', noPush: true, json: true })
    expect(r.__exit).toBe(0)
    const j = JSON.parse(r.text)
    expect(committedPaths(d).sort()).toEqual(['a.md', 'b.md'])
    expect(g(d, 'status', '--porcelain')).toContain('c.md')
    expect(j.remaining.join('\n')).toContain('c.md')
  })

  it('AC-02 path escape (.. / absolute without --allow-abs) ⇒ exit 3, zero git operations', async () => {
    const d = tmp('dsp-sel-ac02-')
    initRepo(d, 'main')
    writeFileSync(join(d, 'a.md'), 'a1')
    g(d, 'add', '-A')
    g(d, 'commit', '-qm', 'base')
    writeFileSync(join(d, 'a.md'), 'a2')
    const headBefore = headOf(d)
    const statusBefore = g(d, 'status', '--porcelain')

    const r1 = await rg(d, { action: 'commit', files: ['../outside'], message: 'x', noPush: true })
    expect(r1.__exit).toBe(3)
    const r2 = await rg(d, { action: 'commit', files: [join(d, 'a.md')], message: 'x', noPush: true })
    expect(r2.__exit).toBe(3)
    expect(headOf(d)).toBe(headBefore)
    expect(g(d, 'status', '--porcelain')).toBe(statusBefore)

    // plan + service surface the same exit code with zero capability calls
    const viaService = await runViaService(d, 'container_git commit --files "../outside" -m x')
    expect(viaService.exitCode).toBe(3)
    expect(viaService.calls).toBe(0)
  })

  it('AC-03 aggregate entries (. / -A / *) ⇒ exit 1', async () => {
    const d = tmp('dsp-sel-ac03-')
    initRepo(d, 'main')
    writeFileSync(join(d, 'a.md'), 'a1')
    g(d, 'add', '-A')
    g(d, 'commit', '-qm', 'base')
    for (const f of ['.', '-A', '*']) {
      const r = await rg(d, { action: 'commit', files: [f], message: 'x', noPush: true })
      expect(r.__exit).toBe(1)
    }
    const planned = planSerenityCommand('container_git', ['commit', '--files', '.', '-m', 'x'])
    expect(planned.ok).toBe(false)
    if (!planned.ok) expect(planned.exitCode).toBe(1)
  })

  it('AC-04 empty commit is refused without --allow-empty; allowed with it', async () => {
    const d = tmp('dsp-sel-ac04-')
    initRepo(d, 'main')
    writeFileSync(join(d, 'a.md'), 'a1')
    g(d, 'add', '-A')
    g(d, 'commit', '-qm', 'base')

    const r = await rg(d, { action: 'commit', files: ['a.md'], message: 'empty', noPush: true })
    expect(r.__exit).toBe(1)
    const before = headOf(d)
    const r2 = await rg(d, { action: 'commit', files: ['a.md'], message: 'empty', allowEmpty: true, noPush: true })
    expect(r2.__exit).toBe(0)
    expect(headOf(d)).not.toBe(before)
  })

  it('AC-05/06 ignored files are skipped + listed; all-ignored ⇒ exit 2; --force-ignored adds them', async () => {
    const d = tmp('dsp-sel-ac05-')
    initRepo(d, 'main')
    writeFileSync(join(d, '.gitignore'), '*.log\n')
    writeFileSync(join(d, 'a.md'), 'a1')
    writeFileSync(join(d, 'x.log'), 'x1')
    g(d, 'add', 'a.md')
    g(d, 'commit', '-qm', 'base')
    writeFileSync(join(d, 'a.md'), 'a2')
    writeFileSync(join(d, 'x.log'), 'x2')

    const human = await rg(d, { action: 'commit', files: ['a.md', 'x.log'], message: 'x', noPush: true })
    expect(human.__exit).toBe(0)
    expect(human.text).toContain('.gitignore:1')
    expect(human.text).toContain('*.log')
    expect(human.text).toContain('--force-ignored')
    expect(committedPaths(d)).toEqual(['a.md'])
    expect(g(d, 'status', '--porcelain', '--ignored')).toContain('x.log')

    const allIgnored = await rg(d, { action: 'commit', files: ['x.log'], message: 'x', noPush: true })
    expect(allIgnored.__exit).toBe(2)
    const previewAllIgnored = await rg(d, { action: 'preview', files: ['x.log'] })
    expect(previewAllIgnored.__exit).toBe(2)

    writeFileSync(join(d, 'x.log'), 'x3')
    const forced = await rg(d, { action: 'commit', files: ['x.log'], message: 'x', noPush: true, forceIgnored: true })
    expect(forced.__exit).toBe(0)
    expect(committedPaths(d)).toEqual(['x.log'])
  })

  it('AC-07 CJK paths are matched correctly (preview cross-check does not mislabel them)', async () => {
    const d = tmp('dsp-sel-ac07-')
    initRepo(d, 'main')
    writeFileSync(join(d, '中文 文件.md'), '1')
    writeFileSync(join(d, '其他.md'), '1')
    g(d, 'add', '-A')
    g(d, 'commit', '-qm', 'base')
    writeFileSync(join(d, '中文 文件.md'), '2')
    writeFileSync(join(d, '其他.md'), '2')

    const p = await rg(d, { action: 'preview', files: ['中文 文件.md'] })
    expect(p.__exit).toBe(0)
    expect(p.text).toMatch(/✅.*中文 文件\.md/)
    const otherLine = p.text.split('\n').find((l) => l.includes('其他.md'))!
    expect(otherLine).toContain('⚠️')
    expect(otherLine).toContain('不在本次 --files 清单内')

    const r = await rg(d, { action: 'commit', files: ['中文 文件.md'], message: 'x', noPush: true })
    expect(r.__exit).toBe(0)
    expect(committedPaths(d)).toEqual(['中文 文件.md'])
  })
})

// ── FR-P: preview ──────────────────────────────────────────────────────────

describe('FR-P preview (AC-08)', () => {
  it('preview is read-only and reports addable / ignored / remaining changes', async () => {
    const d = tmp('dsp-sel-ac08-')
    initRepo(d, 'main')
    writeFileSync(join(d, '.gitignore'), '*.log\n')
    writeFileSync(join(d, 'a.md'), 'a1')
    g(d, 'add', 'a.md')
    g(d, 'commit', '-qm', 'base')
    writeFileSync(join(d, 'a.md'), 'a2')
    writeFileSync(join(d, 'x.log'), 'x')
    const headBefore = headOf(d)
    const statusBefore = g(d, 'status', '--porcelain')
    const stagedBefore = g(d, 'diff', '--cached', '--name-only')

    const r = await rg(d, { action: 'preview', files: ['a.md', 'x.log'], json: true })
    expect(r.__exit).toBe(0)
    const j = JSON.parse(r.text)
    expect(j.addable).toEqual(['a.md'])
    expect(j.ignored.map((h: { file: string }) => h.file)).toEqual(['x.log'])
    expect(j.count).toBe(1)
    expect(headOf(d)).toBe(headBefore)
    expect(g(d, 'status', '--porcelain')).toBe(statusBefore)
    expect(g(d, 'diff', '--cached', '--name-only')).toBe(stagedBefore)
  })
})

// ── FR-C gates ─────────────────────────────────────────────────────────────

describe('FR-C gates: pom version line + pluggable pre-commit hook', () => {
  const pom = (v: string): string =>
    `<?xml version="1.0"?>\n<project>\n  <parent><version>${v}</version></parent>\n  <version>${v}</version>\n</project>\n`

  it('pom version line change is rejected; non-version pom change passes', async () => {
    const d = tmp('dsp-git-pom-')
    initRepo(d, 'main')
    writeFileSync(join(d, 'pom.xml'), pom('1.0.0'))
    g(d, 'add', '-A')
    g(d, 'commit', '-qm', 'base')

    writeFileSync(join(d, 'pom.xml'), pom('2.0.0'))
    const rejected = await rg(d, { action: 'commit', files: ['pom.xml'], message: 'x', noPush: true })
    expect(rejected.__exit).toBe(1)
    expect(rejected.text).toContain('POM_VERSION_LINE_CHANGED')

    writeFileSync(join(d, 'pom.xml'), pom('1.0.0').replace('</project>', '  <description>x</description>\n</project>'))
    const ok = await rg(d, { action: 'commit', files: ['pom.xml'], message: 'x', noPush: true })
    expect(ok.__exit).toBe(0)
    expect(committedPaths(d)).toEqual(['pom.xml'])
  })

  it('configured pre-commit hook output is attached but never blocks the commit', async () => {
    const d = tmp('dsp-git-hook-')
    initRepo(d, 'main')
    writeFileSync(join(d, 'a.md'), 'a1')
    mkdirSync(join(d, '.opencode'), { recursive: true })
    writeFileSync(join(d, '.opencode', 'serenity.json'), JSON.stringify({ containerGit: { preCommitHook: 'hook.js' } }))
    writeFileSync(join(d, 'hook.js'), "let s='';process.stdin.on('data',c=>s+=c);process.stdin.on('end',()=>{const e=JSON.parse(s);console.log('HOOK_SAW '+e.event+' '+e.staged.join(','));process.exit(1)})\n")
    g(d, 'add', 'a.md')
    g(d, 'commit', '-qm', 'base')
    writeFileSync(join(d, 'a.md'), 'a2')

    const r = await rg(d, { action: 'commit', files: ['a.md'], message: 'x', noPush: true })
    expect(r.__exit).toBe(0)
    expect(r.text).toContain('HOOK_SAW pre-commit a.md')
    expect(r.text).toContain('warn-only')
    expect(committedPaths(d)).toEqual(['a.md'])
  })
})

// ── FR-M merge ─────────────────────────────────────────────────────────────

describe('FR-M managed merge (AC-09..AC-18)', () => {
  it('AC-09 merge --dry-run performs no merge or commit', async () => {
    const w = makeWorld()
    writeFileSync(join(w.a, 'f.txt'), 'a')
    g(w.a, 'add', '-A')
    g(w.a, 'commit', '-qm', 'a')
    g(w.a, 'push', '-q', 'origin', 'master')
    writeFileSync(join(w.b, 'g.txt'), 'b')
    g(w.b, 'add', '-A')
    g(w.b, 'commit', '-qm', 'b')
    const before = headOf(w.b)

    const r = await rg(w.b, { action: 'merge', dryRun: true })
    expect(r.__exit).toBe(0)
    expect(r.text).toContain('Dry-run')
    expect(headOf(w.b)).toBe(before)
    expect(existsSync(join(w.b, '.git', 'MERGE_HEAD'))).toBe(false)
  })

  it('AC-10 source resolution: explicit --source, else origin/<current branch>, else master', async () => {
    const w = makeWorld()
    g(w.a, 'checkout', '-q', '-b', 'release')
    writeFileSync(join(w.a, 'rel.txt'), 'r')
    g(w.a, 'add', '-A')
    g(w.a, 'commit', '-qm', 'rel')
    g(w.a, 'push', '-q', '-u', 'origin', 'release')

    const explicit = await rg(w.b, { action: 'merge', source: 'origin/release', dryRun: true })
    expect(explicit.__exit).toBe(0)
    expect(explicit.text).toContain('origin/release')
    expect(explicit.text).toContain('已剥离 origin/ 前缀')

    const auto = await rg(w.b, { action: 'merge', dryRun: true })
    expect(auto.__exit).toBe(0)
    expect(auto.text).toContain('源分支:       origin/master')
    expect(auto.text).toContain('自动')

    g(w.b, 'checkout', '-q', '-b', 'localonly')
    const fallback = await rg(w.b, { action: 'merge', dryRun: true })
    expect(fallback.__exit).toBe(0)
    expect(fallback.text).toContain('源分支:       origin/master')
    expect(fallback.text).toContain('回退')
  })

  it('AC-11 merge --worktree is rejected with zero git operations', async () => {
    const w = makeWorld()
    const before = headOf(w.b)
    const viaService = await runViaService(w.b, 'container_git merge --worktree /x')
    expect(viaService.exitCode).not.toBe(0)
    expect(viaService.calls).toBe(0)
    expect(headOf(w.b)).toBe(before)

    const planned = planSerenityCommand('container_git', ['merge', '--worktree', '/x'])
    expect(planned.ok).toBe(false)
  })

  it('AC-12 conflict without --pick exits non-zero, lists conflicts, and does not auto-commit', async () => {
    const w = makeWorld()
    writeFileSync(join(w.a, 'base.txt'), 'a-side')
    g(w.a, 'add', '-A')
    g(w.a, 'commit', '-qm', 'a')
    g(w.a, 'push', '-q', 'origin', 'master')
    writeFileSync(join(w.b, 'base.txt'), 'b-side')
    g(w.b, 'add', '-A')
    g(w.b, 'commit', '-qm', 'b')
    const before = headOf(w.b)

    const r = await rg(w.b, { action: 'merge' })
    expect(r.__exit).not.toBe(0)
    expect(r.text).toContain('base.txt')
    expect(g(w.b, 'status', '--porcelain')).toMatch(/^UU base\.txt/m)
    expect(headOf(w.b)).toBe(before)
  })

  it('AC-13 --pick selects sides (ours=current branch HEAD / theirs=origin/<source>) and auto-commits', async () => {
    const w = makeWorld()
    writeFileSync(join(w.a, 'a.txt'), 'a0')
    writeFileSync(join(w.a, 'b.txt'), 'b0')
    g(w.a, 'add', '-A')
    g(w.a, 'commit', '-qm', 'files')
    g(w.a, 'push', '-q', 'origin', 'master')
    g(w.b, 'fetch', '-q')
    g(w.b, 'merge', '-q', '--ff-only', 'origin/master')

    writeFileSync(join(w.a, 'a.txt'), 'a-remote')
    writeFileSync(join(w.a, 'b.txt'), 'b-remote')
    g(w.a, 'add', '-A')
    g(w.a, 'commit', '-qm', 'remote')
    g(w.a, 'push', '-q', 'origin', 'master')
    writeFileSync(join(w.b, 'a.txt'), 'a-local')
    writeFileSync(join(w.b, 'b.txt'), 'b-local')
    g(w.b, 'add', '-A')
    g(w.b, 'commit', '-qm', 'local')

    const partial = await rg(w.b, { action: 'merge', pick: ['a.txt:ours'] })
    expect(partial.__exit).not.toBe(0)
    expect(partial.text).toContain('b.txt')

    const r = await rg(w.b, { action: 'merge', pick: ['a.txt:ours,b.txt:theirs'] })
    expect(r.__exit).toBe(0)
    expect(readFileSync(join(w.b, 'a.txt'), 'utf-8')).toBe('a-local')
    expect(readFileSync(join(w.b, 'b.txt'), 'utf-8')).toBe('b-remote')
    const parents = g(w.b, 'rev-list', '--parents', '-n', '1', 'HEAD').trim().split(/\s+/)
    expect(parents.length).toBe(3)
  })

  it('AC-14 managed registry conflict is unioned as valid JSON (ours order first, source-only appended)', async () => {
    const ours = regJson([{ name: 'base', path: 'p.ts' }, { name: 'mine', path: 'm.ts' }])
    const theirs = regJson([{ name: 'base', path: 'p.ts' }, { name: 'upstream', path: 'u.ts' }])
    const { root } = makeManagedRepo(ours, theirs)

    const r = await rg(root, { action: 'merge', source: 'side' })
    expect(r.__exit).toBe(0)
    expect(r.text).toContain('并集解析完成')
    expect(r.text).toContain('本侧独有')
    const parsed = JSON.parse(readFileSync(join(root, REG), 'utf-8'))
    expect(parsed.entries.map((e: { name: string }) => e.name)).toEqual(['base', 'mine', 'upstream'])
  })

  it('AC-15 same-name differing content keeps ours, writes recovery, and does not auto-commit', async () => {
    const ours = regJson([{ name: 'base', path: 'p.ts' }, { name: 'x', path: 'ours.ts' }])
    const theirs = regJson([{ name: 'base', path: 'p.ts' }, { name: 'x', path: 'theirs.ts' }])
    const { root } = makeManagedRepo(ours, theirs)
    const before = headOf(root)

    const r = await rg(root, { action: 'merge', source: 'side' })
    expect(r.__exit).toBe(1)
    expect(r.text).toContain('同名条目两侧内容不同')
    expect(r.text).toContain('需人工核对')
    expect(r.text).toContain('acc-managed-recover')
    const parsed = JSON.parse(readFileSync(join(root, REG), 'utf-8'))
    expect(parsed.entries.find((e: { name: string }) => e.name === 'x').path).toBe('ours.ts')
    expect(existsSync(join(root, '.git', 'acc-managed-recover'))).toBe(true)
    expect(headOf(root)).toBe(before)
  })

  it('AC-16 unparseable side falls back to ours + recovery + fix guidance', async () => {
    const ours = regJson([{ name: 'base', path: 'p.ts' }, { name: 'mine', path: 'm.ts' }])
    const { root } = makeManagedRepo(ours, '{not valid json')
    const r = await rg(root, { action: 'merge', source: 'side' })
    expect(r.__exit).toBe(1)
    expect(r.text).toContain('并集不可用')
    expect(r.text).toContain('采用 ours 版本')
    expect(r.text).toContain('acc-managed-recover')
    expect(r.text).toContain('admin msm register')
    expect(() => JSON.parse(readFileSync(join(root, REG), 'utf-8'))).not.toThrow()
  })

  it('AC-16b unparseable ours adopts theirs (fallback-theirs) so the registry never stays invalid', async () => {
    const theirs = regJson([{ name: 'base', path: 'p.ts' }, { name: 'upstream', path: 'u.ts' }])
    const { root } = makeManagedRepo('{broken ours', theirs)
    const r = await rg(root, { action: 'merge', source: 'side' })
    expect(r.__exit).toBe(1)
    expect(r.text).toContain('采用 源分支 版本')
    expect(r.text).toContain('取 theirs 而非 ours')
    expect(() => JSON.parse(readFileSync(join(root, REG), 'utf-8'))).not.toThrow()
  })

  it('AC-17 --no-managed-fix leaves the managed conflict for manual handling', async () => {
    const ours = regJson([{ name: 'base', path: 'p.ts' }, { name: 'mine', path: 'm.ts' }])
    const theirs = regJson([{ name: 'base', path: 'p.ts' }, { name: 'upstream', path: 'u.ts' }])
    const { root } = makeManagedRepo(ours, theirs)
    const r = await rg(root, { action: 'merge', source: 'side', noManagedFix: true })
    expect(r.__exit).not.toBe(0)
    expect(r.text).toContain('--no-managed-fix')
    expect(g(root, 'status', '--porcelain')).toMatch(/^UU .*mech-registry\.json/m)
  })

  it('AC-18 unknown flags are rejected with zero capability calls', async () => {
    const w = makeWorld()
    for (const script of [
      'container_git commit --files a.md -m x --bogus',
      'container_git preview --files a.md --bogus',
      'container_git merge --bogus',
    ]) {
      const r = await runViaService(w.b, script)
      expect(r.exitCode).not.toBe(0)
      expect(r.calls).toBe(0)
    }
  })

  it('merge --json returns structured result (action / source / conflicts / recoveryFiles / error)', async () => {
    const ours = regJson([{ name: 'base', path: 'p.ts' }, { name: 'x', path: 'ours.ts' }])
    const theirs = regJson([{ name: 'base', path: 'p.ts' }, { name: 'x', path: 'theirs.ts' }])
    const { root } = makeManagedRepo(ours, theirs)
    const r = await rg(root, { action: 'merge', source: 'side', json: true })
    expect(r.__exit).toBe(1)
    const j = JSON.parse(r.text)
    expect(j.action).toBe('merge')
    expect(j.source).toBe('side')
    expect(j.conflicts).toEqual([REG])
    expect(j.recoveryFiles.length).toBeGreaterThan(0)
    expect(j.error.code).toBe('NEEDS_REVIEW')
  })
})

// ── AC-19: behaviours migrated from advanced-ccc-git.test.ts ────────────────

describe('AC-19 migrated behaviours', () => {
  const reg = (names: string[], pathOf?: (n: string) => string): string =>
    JSON.stringify({
      version: 1,
      entries: names.map((n) => ({ name: n, path: pathOf ? pathOf(n) : `.opencode/skills/x/scripts/${n}.ts` })),
    }, null, 2) + '\n'

  it('unionRegistryJson reports oursOnly in both directions (field present when empty)', () => {
    const real = unionRegistryJson(reg(['keep-mine', 'shared']), reg(['shared', 'upstream-new']))
    expect(real.ok).toBe(true)
    expect(real.oursOnly).toEqual(['keep-mine'])
    expect(real.sourceOnly).toEqual(['upstream-new'])

    const zero = unionRegistryJson(reg(['a', 'b']), reg(['a', 'b']))
    expect('oursOnly' in zero).toBe(true)
    expect(zero.oursOnly).toEqual([])
  })

  it('unionRegistryJson rejects invalid JSON on either side without throwing', () => {
    const bad = unionRegistryJson('{not json', reg(['a']))
    expect(bad.ok).toBe(false)
    expect(bad.oursOnly).toEqual([])
    expect(bad.reason).toContain('ours 侧不是合法 JSON')
    const bad2 = unionRegistryJson(reg(['a']), '{not json')
    expect(bad2.ok).toBe(false)
    expect(bad2.reason).toContain('源分支侧不是合法 JSON')
  })

  it('unionRegistryJson keeps ours order and appends source-only entries sorted by name', () => {
    const r = unionRegistryJson(reg(['b', 'a']), reg(['c']))
    expect(r.ok).toBe(true)
    expect(JSON.parse(r.text!).entries.map((e: { name: string }) => e.name)).toEqual(['b', 'a', 'c'])
  })

  it('unionRegistryJson same-name differing content keeps ours and reports conflicting (not oursOnly)', () => {
    const r = unionRegistryJson(reg(['x'], () => 'p1'), reg(['x'], () => 'p2'))
    expect(r.conflicting).toEqual(['x'])
    expect(r.oursOnly).toEqual([])
    expect(JSON.parse(r.text!).entries.find((e: { name: string }) => e.name === 'x').path).toBe('p1')
  })

  it('resolveAccManagedFile report side: real conflicted repo prints 本侧独有 and the zero line', async () => {
    const regText = (names: string[]): string =>
      JSON.stringify({ version: 1, entries: names.map((n) => ({ name: n })) }, null, 2) + '\n'
    const mk = (oursNames: string[], theirsNames: string[]): string => {
      const dir = tmp('dsp-sel-s112-')
      const remote = join(dir, 'remote.git')
      g(dir, 'init', '-q', '--bare', remote)
      const root = join(dir, 'repo')
      mkdirSync(root)
      initRepo(root, 'master')
      writeFileSync(join(root, '.serenity'), 'test-ccc\n')
      const regAbs = join(root, REG)
      mkdirSync(dirname(regAbs), { recursive: true })
      writeFileSync(regAbs, regText(['base']))
      g(root, 'add', '-A')
      g(root, 'commit', '-qm', 'base')
      g(root, 'checkout', '-q', '-b', 'side')
      writeFileSync(regAbs, regText(theirsNames))
      g(root, 'add', '-A')
      g(root, 'commit', '-qm', 'side')
      g(root, 'checkout', '-q', 'master')
      writeFileSync(regAbs, regText(oursNames))
      g(root, 'add', '-A')
      g(root, 'commit', '-qm', 'mine')
      spawnSync('git', ['-C', root, 'merge', 'side'], { encoding: 'utf-8' })
      return root
    }

    const root1 = mk(['keep-mine', 'shared'], ['shared'])
    const one = await resolveAccManagedFile(REG, root1, 'side', 'master')
    expect(one.resolved).toBe(true)
    expect(one.oursOnly).toEqual(['keep-mine'])
    expect(one.reports.join('\n')).toContain('本侧独有')
    expect(one.reports.join('\n')).toContain('keep-mine')

    const root2 = mk(['shared'], ['shared', 'upstream-new'])
    const two = await resolveAccManagedFile(REG, root2, 'side', 'master')
    const out = two.reports.join('\n')
    expect(two.oursOnly).toEqual([])
    expect(two.sourceOnly).toEqual(['upstream-new'])
    expect(out).toContain('本侧独有条目: 0')
    expect(out).toContain('已核对')
  })

  it('parsePickSpecs parses valid specs and reports invalid ones', () => {
    const ok = parsePickSpecs(['yarn.lock:ours,src/a.ts:theirs'])
    expect(ok.picks).toEqual([{ file: 'yarn.lock', side: 'ours' }, { file: 'src/a.ts', side: 'theirs' }])
    expect(ok.invalid).toEqual([])
    const bad = parsePickSpecs(['no-colon', 'a.ts:sideways'])
    expect(bad.picks).toEqual([])
    expect(bad.invalid).toEqual(['no-colon', 'a.ts:sideways'])
  })

  it('porcelain helpers: unquote, rename target, trailing-slash directory matching', () => {
    expect(unquoteGitPath('"a\\344\\270\\255\\346\\226\\207b"')).toBe('a中文b')
    expect(porcelainPath('R  old.md -> new.md')).toBe('new.md')
    expect(porcelainPath('?? dir/')).toBe('dir/')
    expect(statusInFiles('dir/', ['dir'])).toBe(true)
    expect(statusInFiles('dir/a.md', ['dir'])).toBe(true)
    expect(statusInFiles('other.md', ['dir'])).toBe(false)
  })

  it('plan fail-closed: --files with extra positional args is rejected (no silent partial commit)', () => {
    const planned = planSerenityCommand('container_git', ['commit', '--files', 'a.md', 'b.md', '-m', 'x'])
    expect(planned.ok).toBe(false)
    if (!planned.ok) expect(planned.message).toContain('not both')
  })
})

// ── module wiring: direct imports keep every new git module referenced by tests ──

describe('git module wiring', () => {
  it('run / remote / selective / gates / hook modules are reachable and behave on a temp repo', async () => {
    const d = tmp('dsp-git-wiring-')
    initRepo(d, 'main')
    writeFileSync(join(d, 'a.md'), 'a1')
    g(d, 'add', '-A')
    g(d, 'commit', '-qm', 'base')

    const direct = await gitRun(d, ['rev-parse', '--abbrev-ref', 'HEAD'])
    expect(direct.ok).toBe(true)
    expect(await getCurrentBranch(d)).toBe('main')
    expect(await hasRemote(d)).toBe(false)
    expect(verifyHint('main')).toContain('git ls-remote origin main')

    writeFileSync(join(d, 'a.md'), 'a2')
    const preview = await runPreview(d, { files: ['a.md'] })
    expect(preview.__exit).toBe(0)
    const commit = await runSelectiveCommit(d, { files: ['a.md'], message: 'x', noPush: true })
    expect(commit.__exit).toBe(0)

    expect(isTempFixBranch('fix-123-from-develop')).toBe(true)
    expect(isTempFixBranch('main')).toBe(false)
    expect((await checkPomVersionLineUnchanged(d)).status).toBe('pass')
    const hook = await runPreCommitHook(d, { event: 'pre-commit' })
    expect(hook.configured).toBe(false)
  })
})
