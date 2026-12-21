import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { makeTempCcc, type TempDir } from './helpers/temp-dir.js'
import { runSerenityBash, runSerenityBashAsync } from '../src/tools/serenity-bash/service.js'

let tc: TempDir
let root: string

beforeEach(() => {
  tc = makeTempCcc('hooks-sb-async-', 'home-serenity\n')
  root = tc.path
})

afterEach(() => {
  tc.cleanup()
})

const noopRunner = async (): Promise<string> => 'ok'

describe('serenity_bash 异步 fs 执行路径（真实工具路径）', () => {
  it('tree / find / cp -r / rm -r 异步路径与同步路径输出一致', async () => {
    tc.write('docs/a.txt', 'hello')
    tc.write('docs/sub/b.txt', 'world')
    const opts = { root, safeModeOn: false, blacklist: [], trajectoryConstraint: null }

    const syncTree = runSerenityBash(['tree docs'], opts)
    const asyncTree = await runSerenityBashAsync(['tree docs'], opts, noopRunner)
    expect(asyncTree.stdout).toBe(syncTree.stdout)
    expect(asyncTree.exitCode).toBe(0)

    const findCmd = "find docs -name '*.txt' -type f -maxdepth 2"
    const syncFind = runSerenityBash([findCmd], opts)
    const asyncFind = await runSerenityBashAsync([findCmd], opts, noopRunner)
    expect(asyncFind.stdout).toBe(syncFind.stdout)
    expect(asyncFind.stdout).toContain('docs/a.txt')
    expect(asyncFind.stdout).toContain('docs/sub/b.txt')

    const cp = await runSerenityBashAsync(['cp -r docs copy'], opts, noopRunner)
    expect(cp.exitCode).toBe(0)
    expect(cp.stdout).toContain('copied: docs → copy')
    const copied = await runSerenityBashAsync(["find copy -name '*.txt'"], opts, noopRunner)
    expect(copied.stdout).toContain('copy/sub/b.txt')

    const dry = await runSerenityBashAsync(['rm -r --dry-run copy'], opts, noopRunner)
    expect(dry.stdout).toContain('[DRY-RUN] directory: copy (recursive)')
    const rm = await runSerenityBashAsync(['rm -r copy'], opts, noopRunner)
    expect(rm.stdout).toContain('[OK] deleted: copy')
    expect((await runSerenityBashAsync(['test -d copy'], opts, noopRunner)).exitCode).toBe(1)
  })

  it('ls -la / test -f|-d / find -iname -maxdepth（原生命令常见写法）', async () => {
    tc.write('docs/A.TXT', 'x')
    tc.write('docs/sub/b.txt', 'y')
    const opts = { root, safeModeOn: false, blacklist: [], trajectoryConstraint: null }
    const ls = await runSerenityBashAsync(['ls -la docs'], opts, noopRunner)
    expect(ls.exitCode).toBe(0)
    expect(ls.stdout).toContain('A.TXT')
    expect((await runSerenityBashAsync(['test -f docs/A.TXT'], opts, noopRunner)).exitCode).toBe(0)
    expect((await runSerenityBashAsync(['test -d docs'], opts, noopRunner)).exitCode).toBe(0)
    expect((await runSerenityBashAsync(['test -f docs'], opts, noopRunner)).exitCode).toBe(1)
    const fi = await runSerenityBashAsync(["find docs -iname '*.txt' -maxdepth 1"], opts, noopRunner)
    expect(fi.stdout).toContain('docs/A.TXT')
    const dirsOnly = await runSerenityBashAsync(['find docs -maxdepth 2 -type d'], opts, noopRunner)
    expect(dirsOnly.exitCode).toBe(0)
    expect(dirsOnly.stdout).toContain('docs/sub')
    expect(dirsOnly.stdout).not.toContain('docs/A.TXT')
  })
})
