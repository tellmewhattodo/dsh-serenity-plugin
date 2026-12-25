import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { existsSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeTempCcc, type TempDir } from '../../helpers/temp-dir.js'
import { runGlob } from '../../../src/tools/serenity-bash/host-commands.js'

let tc: TempDir
let root: string

beforeEach(() => {
  tc = makeTempCcc('glob-rg-', 'home-serenity\n')
  root = tc.path
  tc.write('docs/a.ts', 'a')
  tc.write('docs/sub/b.ts', 'b')
  tc.write('src/c.md', 'c')
  tc.write('.hidden/secret.ts', 'h')
  tc.write('.git/config', 'git')
  tc.write('.git/hidden.ts', 'git')
  const now = Date.now() / 1000
  utimesSync(join(root, 'docs', 'a.ts'), now - 300, now - 300)
  utimesSync(join(root, 'docs', 'sub', 'b.ts'), now - 100, now - 100)
  utimesSync(join(root, 'src', 'c.md'), now - 200, now - 200)
  utimesSync(join(root, '.hidden', 'secret.ts'), now - 400, now - 400)
})

afterEach(() => {
  tc.cleanup()
})

function env(exec: Record<string, unknown> = {}) {
  return { root, exec, ctx: {} } as never
}

const realRg = existsSync('/usr/bin/rg') ? '/usr/bin/rg' : null
const fakeShell = process.platform === 'win32' ? null : '/bin/sh'

describe.skipIf(realRg === null)('glob ripgrep 路径与 JS walk 逐字一致', () => {
  it('同一组模式 × path 下输出完全相同（含符号链接环）', async () => {
    try {
      symlinkSync(join(root, 'docs'), join(root, 'docs', 'loop'), process.platform === 'win32' ? 'junction' : 'dir')
    } catch {
      /* 平台不支持就跳过该夹具 */
    }
    const cases: Array<Record<string, unknown>> = [
      { pattern: '**/*.ts' },
      { pattern: '*.ts' },
      { pattern: 'docs/*.ts' },
      { pattern: '*.ts', path: 'docs' },
      { pattern: '**/*.nope' },
      { pattern: '*.md', path: 'src' },
    ]
    for (const args of cases) {
      const viaRg = await runGlob(args, env(), { rgPath: realRg })
      const viaJs = await runGlob(args, env(), { rgPath: null })
      expect(viaRg).toBe(viaJs)
    }
  })

  it('默认（不传 rgPath）走 PATH 上的 rg 也给同一结果', async () => {
    const out = await runGlob({ pattern: '*.ts' }, env())
    expect(out.split('\n')).toEqual(['docs/sub/b.ts', 'docs/a.ts', '.hidden/secret.ts'])
    expect(out).not.toContain('.git')
  })
})

describe.skipIf(fakeShell === null)('glob rg 路径的边界与回落', () => {
  function fakeRg(name: string, body: string): string {
    const p = join(root, name)
    writeFileSync(p, `#!/bin/sh\n${body}\n`, { mode: 0o755 })
    return p
  }

  it('argv：--files --null --no-ignore --hidden + 逐 VCS 否定 glob + -- 目标', async () => {
    const argvFile = join(root, 'argv.txt')
    const fake = fakeRg('fake-rg-argv.sh', `printf '%s\\n' "$@" > '${argvFile}'\nexit 1`)
    expect(await runGlob({ pattern: '*.ts', path: 'docs' }, env(), { rgPath: fake })).toBe('(no matches)')
    const argv = readFileSync(argvFile, 'utf8').split('\n').filter((line) => line !== '')
    expect(argv).toContain('--files')
    expect(argv).toContain('--null')
    expect(argv).toContain('--no-ignore')
    expect(argv).toContain('--hidden')
    expect(argv).toContain('--glob=!**/.git')
    expect(argv).toContain('--glob=!**/.git/**')
    expect(argv).toContain('--glob=!**/.sl/**')
    expect(argv.slice(-2)).toEqual(['--', 'docs'])
  })

  it('rg 只列路径：JS 正则过滤、剔除目标外路径、mtime 由 JS stat 排', async () => {
    const fake = fakeRg(
      'fake-rg-paths.sh',
      String.raw`printf './docs/sub/b.ts\0./docs/a.ts\0./docs/other.md\0./other/x.ts\0'`,
    )
    const out = await runGlob({ pattern: '*.ts', path: 'docs' }, env(), { rgPath: fake })
    expect(out.split('\n')).toEqual(['docs/sub/b.ts', 'docs/a.ts'])
  })

  it('输出的最后一段没有 NUL 也能收尾', async () => {
    const fake = fakeRg('fake-rg-tail.sh', String.raw`printf './docs/a.ts'`)
    const out = await runGlob({ pattern: '*.ts', path: 'docs' }, env(), { rgPath: fake })
    expect(out).toBe('docs/a.ts')
  })

  it('rg 非零退出（2）或路径不存在 ⇒ 回落 JS walk 且结果与强制 JS 相同', async () => {
    const fake = fakeRg('fake-rg-exit2.sh', 'exit 2')
    const viaFallback = await runGlob({ pattern: '**/*.ts' }, env(), { rgPath: fake })
    const viaJs = await runGlob({ pattern: '**/*.ts' }, env(), { rgPath: null })
    expect(viaFallback).toBe(viaJs)
    const missing = await runGlob({ pattern: '**/*.ts' }, env(), { rgPath: join(root, 'no-such-rg') })
    expect(missing).toBe(viaJs)
  })

  it('到点杀 rg 子进程并抛 TIMEOUT；调用方取消抛 aborted', async () => {
    const fake = fakeRg('fake-rg-sleep.sh', 'exec sleep 5')
    const t0 = performance.now()
    await expect(runGlob({ pattern: '*.ts', path: 'docs' }, env(), { rgPath: fake, timeoutMs: 100 }))
      .rejects.toThrow(/TIMEOUT: glob exceeded/)
    expect(performance.now() - t0).toBeLessThan(3000)

    const ac = new AbortController()
    ac.abort()
    await expect(runGlob({ pattern: '*.ts', path: 'docs' }, env({ signal: ac.signal }), { rgPath: fake }))
      .rejects.toThrow(/glob: aborted/)
  })
})
