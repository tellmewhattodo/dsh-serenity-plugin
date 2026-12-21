import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { makeTempCcc, type TempDir } from './helpers/temp-dir.js'
import { GREP_CAPABILITY, GLOB_CAPABILITY, READ_CAPABILITY } from '../src/tools/serenity-bash/host-commands.js'
import { runSerenityBashAsync } from '../src/tools/serenity-bash/service.js'
import { GIT_NATIVE_CAPABILITY } from '../src/tools/git/native.js'
import { runGit } from '../src/tools/git/service.js'

let tc: TempDir
let root: string

beforeEach(() => {
  tc = makeTempCcc('hooks-sb-eventloop-', 'home-serenity\n')
  root = tc.path
})

afterEach(() => {
  tc.cleanup()
})

interface LoopStats {
  ticks: number
  maxGapMs: number
}

/** 在 await fn() 期间以 4ms 节拍采样事件循环：maxGapMs 越大 = 主线程被占得越久 */
async function measureLoop(fn: () => Promise<void>): Promise<LoopStats> {
  let ticks = 0
  let last = performance.now()
  let maxGapMs = 0
  const timer = setInterval(() => {
    const now = performance.now()
    maxGapMs = Math.max(maxGapMs, now - last)
    last = now
    ticks += 1
  }, 4)
  try {
    await fn()
  } finally {
    // 让同步忙等之后排队的定时器真正跑一次，才能量到那段阻塞间隙
    await new Promise((resolve) => setTimeout(resolve, 12))
    clearInterval(timer)
  }
  return { ticks, maxGapMs }
}

/** 正控：同步忙等一定会占住事件循环（证明采样器能看见阻塞） */
function busyWait(ms: number): void {
  const end = performance.now() + ms
  while (performance.now() < end) {
    /* spin */
  }
}

const noopRunner = async (): Promise<string> => 'ok'

describe('事件循环不被阻塞：正控 + 异步 I/O 实测', () => {
  it('正控：同步忙等 120ms ⇒ 采样器量到大间隙；其后异步 grep 扫描大目录期间持续让出', async () => {
    for (let i = 0; i < 160; i += 1) {
      let content = ''
      for (let j = 0; j < 300; j += 1) {
        content += `line ${j} alpha${j % 10 === 0 ? ' target' : ''}\n`
      }
      tc.write(`big/f${i}.txt`, content)
    }
    const busy = await measureLoop(async () => {
      busyWait(120)
    })
    expect(busy.maxGapMs).toBeGreaterThan(80)

    let matchedExit = -1
    const asyncScan = await measureLoop(async () => {
      const r = await GREP_CAPABILITY.run({ pattern: 'target', path: 'big', max: 50 }, { root, exec: {}, ctx: {} } as never) as { __exit: number }
      matchedExit = r.__exit
    })
    expect(matchedExit).toBe(0)
    expect(asyncScan.ticks).toBeGreaterThanOrEqual(3)
    // 相对判据：异步扫描期间的最大间隙必须明显低于同步忙等的间隙（同一采样器）
    expect(asyncScan.maxGapMs).toBeLessThan(busy.maxGapMs / 2)
  })

  it('异步 glob / tree / find / read 在 fs/promises 路径上让出事件循环', async () => {
    const busy = await measureLoop(async () => {
      busyWait(100)
    })
    for (let d = 0; d < 60; d += 1) {
      tc.write(`tree/d${d}/a.txt`, `alpha ${d}\n`)
      tc.write(`tree/d${d}/b.txt`, `beta ${d}\n`)
    }
    const opts = { root, safeModeOn: false, blacklist: [], trajectoryConstraint: null }

    const globStats = await measureLoop(async () => {
      const out = await GLOB_CAPABILITY.run({ pattern: '**/*.txt', path: 'tree' }, { root, exec: {}, ctx: {} } as never) as string
      expect(out).toContain('tree/d59/a.txt')
      expect(out).toContain('showing first 100 of 120 matches')
    })
    expect(globStats.ticks).toBeGreaterThanOrEqual(1)
    expect(globStats.maxGapMs).toBeLessThan(busy.maxGapMs / 2)

    const treeStats = await measureLoop(async () => {
      const out = await runSerenityBashAsync(['tree tree'], opts, noopRunner)
      expect(out.exitCode).toBe(0)
      expect(out.stdout).toContain('d59')
    })
    expect(treeStats.ticks).toBeGreaterThanOrEqual(1)
    expect(treeStats.maxGapMs).toBeLessThan(busy.maxGapMs / 2)

    const findStats = await measureLoop(async () => {
      const out = await runSerenityBashAsync(["find tree -name '*.txt' -type f"], opts, noopRunner)
      expect(out.stdout).toContain('tree/d0/a.txt')
    })
    expect(findStats.ticks).toBeGreaterThanOrEqual(1)
    expect(findStats.maxGapMs).toBeLessThan(busy.maxGapMs / 2)

    const readStats = await measureLoop(async () => {
      const out = await READ_CAPABILITY.run({ path: 'tree/d0/a.txt' }, { root, exec: {}, ctx: {} } as never) as string
      expect(out).toContain('alpha 0')
    })
    expect(readStats.ticks).toBeGreaterThanOrEqual(0)
    expect(readStats.maxGapMs).toBeLessThan(busy.maxGapMs / 2)
  })

  it('异步 git（原生 git 与 container_git 的 runGit）等待慢子进程时事件循环仍让出', async () => {
    const bin = join(root, 'fakebin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'git'), '#!/bin/sh\nsleep 0.25\n', { mode: 0o755 })
    const oldPath = process.env.PATH ?? ''
    const oldTimeout = process.env.DSH_GIT_TIMEOUT_MS
    process.env.PATH = `${bin}:${oldPath}`
    process.env.DSH_GIT_TIMEOUT_MS = '5000'
    try {
      const busy = await measureLoop(async () => {
        busyWait(100)
      })
      const nativeStats = await measureLoop(async () => {
        const r = await GIT_NATIVE_CAPABILITY.run({ argv: ['status'] }, { root, exec: {}, ctx: {} } as never) as { __exit: number }
        expect(r.__exit).toBe(0)
      })
      expect(nativeStats.ticks).toBeGreaterThanOrEqual(5)
      expect(nativeStats.maxGapMs).toBeLessThan(busy.maxGapMs / 2)

      const containerStats = await measureLoop(async () => {
        const r = await runGit(root, { action: 'status' }) as { clean?: boolean }
        expect(r.clean).toBe(true)
      })
      expect(containerStats.ticks).toBeGreaterThanOrEqual(5)
      expect(containerStats.maxGapMs).toBeLessThan(busy.maxGapMs / 2)
    } finally {
      process.env.PATH = oldPath
      if (oldTimeout === undefined) delete process.env.DSH_GIT_TIMEOUT_MS
      else process.env.DSH_GIT_TIMEOUT_MS = oldTimeout
    }
  })
})
