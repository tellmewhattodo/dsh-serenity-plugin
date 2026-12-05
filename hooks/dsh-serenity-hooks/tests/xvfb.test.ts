/**
 * xvfb.test.ts — Xvfb 显示后端的**机械自动识别**（2026-12-01，owner 令）
 *
 * owner 原话：「Xvfb 估计只在 linux 上有，可以做成机械的自动识别并使用，不影响兼容性」。
 *
 * 🔴 本文件钉的就是那两句话：
 *   ① **只在 Linux** —— mac/win 上 `findXvfb()` **恒 null**、`decideDisplayPolicy()` 恒不启用。
 *      这条如果失守，后果是**在 mac/win 上悄悄把槽位换成隐形屏**（用户看不见却不知道）。
 *   ② **不影响兼容性** —— 不启用时**行为与改动前逐字节相同**；Xvfb 起不来时**回落**而非不给槽位。
 *
 * ⚠️ 全部用**注入**判（`platform` / `exists` / `spawnFn`），⛔ 不依赖本机真装了 Xvfb ——
 *    否则换一台机器（CI）就结构上判不了，而"判不了"会伪装成"通过"（承 resolveDisplay 的先例）。
 */
import { describe, it, expect } from 'vitest'
import {
  decideDisplayPolicy,
  findXvfb,
  xvfbDisplayFor,
  xSocketPath,
  xvfbPidPath,
  XVFB_CANDIDATES,
  ensureXvfb,
  stopXvfb,
} from '../src/browser/xvfb.js'
import { resolveDisplay } from '../src/browser/process.js'

const FLAGFILE = (p: string): boolean => p === XVFB_CANDIDATES[0]

describe('🔴 边界①：Xvfb 只在 Linux（兼容性的机械保证）', () => {
  it('findXvfb：macOS / Windows **恒 null**，即使二进制文件在那个路径上存在', () => {
    // 反证式构造：`exists` 对每个候选都说"在"，mac/win 仍必须 null
    const alwaysExists = (): boolean => true
    expect(findXvfb('darwin', alwaysExists)).toBeNull()
    expect(findXvfb('win32', alwaysExists)).toBeNull()
    // 正控：同样的探针在 linux 上**必须**找得到（否则上面两条是"因为没找"而不是"因为平台"）
    expect(findXvfb('linux', alwaysExists)).toBe(XVFB_CANDIDATES[0])
  })

  it('findXvfb：Linux 上真没有 ⇒ null（未装是常态，不是错误）', () => {
    expect(findXvfb('linux', () => false)).toBeNull()
  })

  it('decideDisplayPolicy：darwin / win32 恒不启用，且 reason 指出平台', () => {
    // 🔴 连 **locked** 都不启用 —— 这是最严的一格：锁屏想换也换不了（本平台没有 Xvfb）
    for (const p of ['darwin', 'win32']) {
      for (const mode of ['on', 'off', 'auto'] as const) {
        const r = decideDisplayPolicy({
          platform: p, xvfbBin: XVFB_CANDIDATES[0], mode, lockState: 'locked',
        })
        expect(r.useXvfb, `${p}/${mode} 不该启用 Xvfb`).toBe(false)
        expect(r.reason)
          .toContain(p)
      }
    }
  })

  it('decideDisplayPolicy：**冗余的一层** —— 即使 xvfbBin 被人为注入，mac/win 仍不启用', () => {
    // 这一格故意绕开 findXvfb 的平台门，直接喂一个"看起来可用"的 bin
    const r = decideDisplayPolicy({
      platform: 'darwin', xvfbBin: '/usr/bin/Xvfb', mode: 'on', lockState: 'locked',
    })
    expect(r.useXvfb).toBe(false)
  })
})

describe('🔴 2026-12-01 owner 令：**锁屏则自动启用**（mode=auto）', () => {
  const base = { platform: 'linux', xvfbBin: XVFB_CANDIDATES[0] } as const

  it('auto + **锁屏** ⇒ true（owner 令的正控）', () => {
    const r = decideDisplayPolicy({ ...base, mode: 'auto', lockState: 'locked' })
    expect(r.useXvfb).toBe(true)
    // 理由里必须点出"没有人看着屏幕"这一条 —— 否则后人读不出"为什么这次不是权衡"
    expect(r.reason)
      .toContain('没有')
    expect(r.reason)
      .toContain('看着屏幕')
  })

  it('auto + **未锁** ⇒ false（人此刻可能正看着这块屏）', () => {
    const r = decideDisplayPolicy({ ...base, mode: 'auto', lockState: 'unlocked' })
    expect(r.useXvfb).toBe(false)
    expect(r.reason)
      .toContain('未锁屏')
  })

  it('🔴 auto + **读不到锁屏态** ⇒ false，且理由说明这是**刻意选的失效方向**', () => {
    const r = decideDisplayPolicy({ ...base, mode: 'auto', lockState: 'unknown' })
    expect(r.useXvfb).toBe(false)
    // 必须点出"比截不到图更坏"这条判据，⛔ 不许只是一句"未知"
    expect(r.reason)
      .toContain('隐形屏')
    expect(r.reason)
      .toContain('更坏')
  })

  it('三态必须**互不相同**（否则 unknown 被折叠进 unlocked 也测不出来）', () => {
    const locked = decideDisplayPolicy({ ...base, mode: 'auto', lockState: 'locked' })
    const unlocked = decideDisplayPolicy({ ...base, mode: 'auto', lockState: 'unlocked' })
    const unknown = decideDisplayPolicy({ ...base, mode: 'auto', lockState: 'unknown' })
    expect(locked.useXvfb)
      .not.toBe(unlocked.useXvfb) // 锁屏与未锁**必须**可区分
    expect(unlocked.reason)
      .not.toBe(unknown.reason) // 未锁与读不到**必须**给出不同的话
  })

  it('锁屏探测的口径进 reason（回执要能说出"凭哪条通道判的"）', () => {
    const r = decideDisplayPolicy({
      ...base, mode: 'auto', lockState: 'locked', lockDetail: 'loginctl：2 个会话 LockedHint → locked',
    })
    expect(r.reason)
      .toContain('loginctl')
  })
})

describe('档位三态：on / off / auto（⛔ 不是 boolean）', () => {
  const base = { platform: 'linux', xvfbBin: XVFB_CANDIDATES[0] } as const

  it('**off** ⇒ 一律不启用，**即使锁屏**（显式要求"我要看得见"）', () => {
    for (const lockState of ['locked', 'unlocked', 'unknown'] as const) {
      const r = decideDisplayPolicy({ ...base, mode: 'off', lockState })
      expect(r.useXvfb, `off/${lockState} 不该启用`)
        .toBe(false)
    }
  })

  it('**on** ⇒ 一律启用，**即使未锁屏**（正控：否则上面那条可能只是"恒 false"）', () => {
    for (const lockState of ['locked', 'unlocked', 'unknown'] as const) {
      const r = decideDisplayPolicy({ ...base, mode: 'on', lockState })
      expect(r.useXvfb, `on/${lockState} 该启用`)
        .toBe(true)
      // on 是显式要求隐形屏 ⇒ 必须告知"人看不见"
      expect(r.reason)
        .toContain('看不见')
    }
  })

  it('Linux + **没有** Xvfb + 锁屏 + auto ⇒ false（装都没装，不能启用）', () => {
    const r = decideDisplayPolicy({ platform: 'linux', xvfbBin: null, mode: 'auto', lockState: 'locked' })
    expect(r.useXvfb).toBe(false)
    expect(r.reason)
      .toContain('没有 Xvfb')
  })
})

describe('显示号与路径：确定性（S↑，⛔ 不许随机）', () => {
  it('同一槽位每次得到同一个显示号，且避开真实桌面 :0 与小号段', () => {
    expect(xvfbDisplayFor(1)).toBe(xvfbDisplayFor(1))
    expect(xvfbDisplayFor(1)).toBe(':91')
    expect(xvfbDisplayFor(20)).toBe(':110')
    for (let n = 1; n <= 20; n++) {
      const num = Number(xvfbDisplayFor(n).slice(1))
      expect(num).toBeGreaterThan(10) // 避开 :0 真实桌面与 :1..:9 Xwayland 常用段
    }
  })

  it('socket 路径按显示号推导（内核侧事实，⛔ 不是 pid 文件）', () => {
    expect(xSocketPath(':91')).toBe('/tmp/.X11-unix/X91')
    expect(xSocketPath(':0')).toBe('/tmp/.X11-unix/X0')
  })

  it('pid 文件落在**槽位自己的目录**里（不污染别处）', () => {
    expect(xvfbPidPath(3, '/tmp/xx')).toBe('/tmp/xx/b3/xvfb.pid')
  })
})

describe('resolveDisplay：Xvfb 分支（且不越界）', () => {
  it('给了 xvfbDisplay ⇒ backend=xvfb，DISPLAY 指向虚拟屏，**WAYLAND_DISPLAY 被清空**', () => {
    const d = resolveDisplay({ WAYLAND_DISPLAY: 'wayland-0' }, { xvfbDisplay: ':91' }, 'linux')
    expect(d.backend).toBe('xvfb')
    expect(d.env.DISPLAY).toBe(':91')
    // 🔴 这条是承重的：留着 WAYLAND_DISPLAY，Chrome 会优先回 Wayland 后端 ⇒ 锁屏又出不了帧
    expect(d.env.WAYLAND_DISPLAY).toBe('')
    expect(d.args).toEqual(['--ozone-platform=x11'])
    expect(d.detail).toContain('Xvfb')
  })

  it('不给 xvfbDisplay ⇒ **原样**走既有判定（兼容性：Linux 上仍是 wayland/x11）', () => {
    const d = resolveDisplay({ WAYLAND_DISPLAY: 'wayland-0' }, { exists: () => true }, 'linux')
    expect(d.backend).toBe('wayland')
    expect(d.env.WAYLAND_DISPLAY).toBe('wayland-0') // ⛔ 没被我们的分支碰过
  })

  it('🔴 macOS / Windows 即使传了 xvfbDisplay 也不走（平台分支在前）', () => {
    expect(resolveDisplay({}, { xvfbDisplay: ':91' }, 'darwin').backend).toBe('cocoa')
    expect(resolveDisplay({}, { xvfbDisplay: ':91' }, 'win32').backend).toBe('native')
  })
})

describe('ensureXvfb / stopXvfb：幂等 + 分级失败', () => {
  /**
   * 🔴 **每条用例都必须注入 `spawnFn`**（这条是变异检验逼出来的，⛔ 不是我事先想到的）：
   *    把 `findXvfb` 的平台门改成 `if (false && …)` 时，下面第一条用例**真的 spawn 了一个 Xvfb**
   *    （实测留下 `Xvfb :91` 进程与 `~/.dsh/…/b1/xvfb.pid`）。
   *    ⇒ 判据：**测试替身必须复刻"会拒绝"的那一侧** —— 只要 `spawnFn` 是缺省的真实现，
   *      "门失效"就会从"断言红"退化成"起一个真进程然后超时"。
   *    ⚠️ 它同时说明：**变异检验不只验判据，也验夹具是否真的隔离**。
   */
  const noSpawn = ((): never => {
    throw new Error('本用例不该 spawn —— 若看到这句，说明门失效了')
  }) as never

  it('mac/win ⇒ ok:false，且 detail 明说"这是预期不是故障"', async () => {
    for (const p of ['darwin', 'win32']) {
      const r = await ensureXvfb(1, { platform: p, exists: FLAGFILE, spawnFn: noSpawn, homeDir: '/tmp/xvfb-mem' })
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.detail).toContain('预期')
    }
  })

  it('Linux 没有 Xvfb ⇒ ok:false 并列出候选路径（能照着装）', async () => {
    const r = await ensureXvfb(1, { platform: 'linux', exists: () => false, spawnFn: noSpawn, homeDir: '/tmp/xvfb-mem' })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.detail).toContain(XVFB_CANDIDATES[0])
  })

  it('socket 已在 **且真能连** ⇒ **复用**，⛔ 不再 spawn（幂等）', async () => {
    let spawned = 0
    const fakeSpawn = (() => { spawned++; return { pid: 4242, unref: () => {} } }) as never
    const r = await ensureXvfb(2, {
      platform: 'linux',
      // 二进制"在" ＋ 目标 socket 也"在"
      exists: (p) => p === XVFB_CANDIDATES[0] || p === xSocketPath(xvfbDisplayFor(2)),
      // 🔴 2026-12-05：**必须注入 probeLive** —— 判「已在跑」从 `exists()` 改成了"真连一次"。
      //    不注入会走默认实现（去连一个测试里根本不存在的假路径）⇒ 恒 false ⇒ 本条用例必红。
      //    ⚠️ 这不是"迁就实现"：`exists()` 判存活**本身就是缺陷**，见下一条用例。
      probeLive: async () => true,
      spawnFn: fakeSpawn,
      homeDir: '/tmp/xvfb-mem',
    })
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.alreadyRunning).toBe(true)
    expect(spawned).toBe(0)
  })

  it('🔴 socket 文件在**但连不上**（残留）⇒ ⛔ 不当"已在跑"，且清掉残留后真 spawn', async () => {
    // 2026-12-05 修的真缺陷回归钉：
    // 实测本机 `X91/X92/X94` 三个 socket 文件都在盘上，而 server 早已死（连接 ENOENT）——
    // 旧判据 `exists(sock)` 把它们全判成"已在跑" ⇒ Chrome 拿到死 DISPLAY ⇒ `Missing X server`。
    let spawned = 0
    const fakeSpawn = (() => { spawned++; return { pid: 7777, unref: () => {} } }) as never
    const sockPath = xSocketPath(xvfbDisplayFor(2))
    let sockExists = true // 一开始"文件还在"
    const r = await ensureXvfb(2, {
      platform: 'linux',
      exists: (p) => {
        if (p === XVFB_CANDIDATES[0]) return true
        if (p === sockPath) return sockExists
        return false
      },
      // server 已死 ⇒ 连不上
      probeLive: async () => false,
      spawnFn: ((_b: string, _a: string[]) => {
        spawned++
        sockExists = true // spawn 之后"新" socket 出现（配合下一轮的 exists）
        return { pid: 7777, unref: () => {} }
      }) as never,
      homeDir: '/tmp/xvfb-mem',
      waitMs: 400,
      pollMs: 20,
    })
    // 关键断言：**没有**把它当成 alreadyRunning
    if (r.ok) expect(r.alreadyRunning).toBe(false)
    expect(r.ok).toBe(true)
    expect(spawned).toBe(1) // 真的起了，而不是"复用"一个死 display
  })

  it('socket 不在 ⇒ spawn，并在 socket 出现后 ok（有界轮询，⛔ 不固定 sleep）', async () => {
    let spawnedArgs: string[] = []
    const fakeSpawn = ((_bin: string, args: string[]) => {
      spawnedArgs = args
      return { pid: 5150, unref: () => {} }
    }) as never
    // 第一轮"不在"，之后"在" ⇒ 证明它是**轮询**出来的
    let calls = 0
    const r = await ensureXvfb(3, {
      platform: 'linux',
      exists: (p) => {
        if (p === XVFB_CANDIDATES[0]) return true
        if (p === xSocketPath(xvfbDisplayFor(3))) { calls++; return calls > 2 }
        return false
      },
      spawnFn: fakeSpawn,
      homeDir: '/tmp/xvfb-mem',
      waitMs: 2000,
      pollMs: 10,
    })
    expect(r.ok).toBe(true)
    // 🔴 屏幕尺寸必须用该槽位的约定分辨率（b3 ∈ b1–b10 ⇒ 1600x1000），⛔ 不许写死
    expect(spawnedArgs).toContain('1600x1000x24')
    expect(spawnedArgs).toContain('-nolisten')
  })

  it('spawn 后 socket 一直不出现 ⇒ ok:false 且指出等了多久（⛔ 不静默成功）', async () => {
    const fakeSpawn = (() => ({ pid: 5151, unref: () => {} })) as never
    const r = await ensureXvfb(4, {
      platform: 'linux',
      exists: (p) => p === XVFB_CANDIDATES[0],
      spawnFn: fakeSpawn,
      homeDir: '/tmp/xvfb-mem',
      waitMs: 60,
      pollMs: 10,
    })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.detail).toContain('未出现')
  })

  it('stopXvfb：没有 pid 记录 ⇒ 视为未在跑（幂等，⛔ 不抛）', () => {
    const r = stopXvfb(9, '/tmp/definitely-not-a-slot-dir')
    expect(r.killed).toBe(false)
  })
})
