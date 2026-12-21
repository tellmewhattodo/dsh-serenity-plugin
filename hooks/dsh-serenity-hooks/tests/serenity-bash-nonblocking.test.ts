import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeTempCcc, type TempDir } from './helpers/temp-dir.js'
import { runSerenityBash, runSerenityBashAsync } from '../src/tools/serenity-bash/service.js'
import { GIT_NATIVE_CAPABILITY } from '../src/tools/git/native.js'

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

describe('git（通用只读原生 git）', () => {
  function initRepo(dir: string): void {
    execFileSync('git', ['init', '-q'], { cwd: dir })
    execFileSync('git', ['config', 'user.email', 't@example.com'], { cwd: dir })
    execFileSync('git', ['config', 'user.name', 'T'], { cwd: dir })
    execFileSync('git', ['add', '-A'], { cwd: dir })
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir })
  }

  it('-C / log --oneline -5 / branch -a --list / show 参数原样透传', async () => {
    tc.write('sub/readme.txt', 'hi')
    initRepo(join(root, 'sub'))
    const env = { root, exec: {}, ctx: {} } as never
    const log = await GIT_NATIVE_CAPABILITY.run({ argv: ['-C', 'sub', 'log', '--oneline', '-5'] }, env) as {
      __exit: number
      text: string
    }
    expect(log.__exit).toBe(0)
    expect(log.text).toContain('init')
    const branch = await GIT_NATIVE_CAPABILITY.run({ argv: ['-C', 'sub', 'branch', '-a', '--list'] }, env) as {
      __exit: number
      text: string
    }
    expect(branch.__exit).toBe(0)
    expect(branch.text.trim().length).toBeGreaterThan(0)
  })

  it('-C 越出 CCC 根 ⇒ 拒绝；写子命令 ⇒ 指向 container_git', async () => {
    const env = { root, exec: {}, ctx: {} } as never
    await expect(GIT_NATIVE_CAPABILITY.run({ argv: ['-C', '../outside', 'log'] }, env)).rejects.toThrow(/escapes the CCC root/)
    await expect(GIT_NATIVE_CAPABILITY.run({ argv: ['commit', '-m', 'x'] }, env)).rejects.toThrow(/container_git/)
  })

  it('参数错误 / -c 与 --no-pager / version / 非仓库报错 / 超时 124 分支', async () => {
    const env = { root, exec: {}, ctx: {} } as never
    await expect(GIT_NATIVE_CAPABILITY.run({ argv: [] }, env)).rejects.toThrow(/missing arguments/)
    await expect(GIT_NATIVE_CAPABILITY.run({ argv: ['-C'] }, env)).rejects.toThrow(/-C requires a path/)
    await expect(GIT_NATIVE_CAPABILITY.run({ argv: ['-c'] }, env)).rejects.toThrow(/-c requires key=value/)
    await expect(GIT_NATIVE_CAPABILITY.run({ argv: ['--bogus', 'log'] }, env)).rejects.toThrow(/not supported/)

    const version = await GIT_NATIVE_CAPABILITY.run({ argv: ['--no-pager', '-c', 'core.pager=cat', 'version'] }, env) as {
      __exit: number
      text: string
    }
    expect(version.__exit).toBe(0)
    expect(version.text).toContain('git version')

    const notRepo = await GIT_NATIVE_CAPABILITY.run({ argv: ['log'] }, env) as { __exit: number; text: string }
    expect(notRepo.__exit).not.toBe(0)
    expect(notRepo.text.length).toBeGreaterThan(0)

    const bin = join(root, 'fakebin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'git'), '#!/bin/sh\nsleep 2\n', { mode: 0o755 })
    const oldPath = process.env.PATH ?? ''
    const oldTimeout = process.env.DSH_GIT_TIMEOUT_MS
    process.env.PATH = `${bin}:${oldPath}`
    process.env.DSH_GIT_TIMEOUT_MS = '80'
    try {
      const timed = await GIT_NATIVE_CAPABILITY.run({ argv: ['status'] }, env) as { __exit: number; text: string }
      expect(timed.__exit).toBe(124)
      expect(timed.text).toContain('[TIMEOUT]')
    } finally {
      process.env.PATH = oldPath
      if (oldTimeout === undefined) delete process.env.DSH_GIT_TIMEOUT_MS
      else process.env.DSH_GIT_TIMEOUT_MS = oldTimeout
    }
  })
})
