/**
 * lock-state.test.ts — 锁屏探测（2026-12-01 owner 令「锁屏则自动启用 Xvfb」）
 *
 * 🔴 本文件钉的两件事，都是**实测换来的**，⛔ 不是照文档想的：
 *
 *   ① **`loginctl` 的输出里天然含 `Active=yes`**。若用 `includes('yes')` 判锁屏，
 *      **每个未锁的会话都会被判成锁屏**。⇒ 必须按行锚定 `^LockedHint=(yes|no)$`。
 *      本文件第一条用例就是这个形态的负控（含 `Active=yes` 但没锁 ⇒ 必须 `unlocked`）。
 *
 *   ② **"读不到"与"没锁"必须分开**（三态）。折叠成 boolean 的后果是：
 *      在所有无 systemd-logind / 非 GNOME 的机器上，`auto` 会**静默把槽位换成隐形屏**，
 *      而用户看不见却不知道 —— 比"截不到图"更坏（那个会报错，这个不会）。
 *
 * ⚠️ 全部用**注入**判（`exec` / `platform`），⛔ 不在测试里真起 `loginctl`/`gdbus` ——
 *    否则换一台机器（CI / 容器）就结构上判不了，而"判不了"会伪装成"通过"。
 */
import { describe, it, expect } from 'vitest'
import {
  parseLoginctlLockedHint,
  parseBooleanReply,
  detectLock,
  type LockExec,
} from '../src/browser/lock-state.js'

describe('🔴 parseLoginctlLockedHint：按行锚定（⛔ 不许 includes("yes")）', () => {
  it('**未锁**的会话：输出里含 `Active=yes`，仍必须判 unlocked', () => {
    // 实测原样（2026-12-01 本机 session 3）：
    const real = 'Name=yh\nType=wayland\nActive=yes\nState=active\nLockedHint=no'
    expect(real).toContain('Active=yes') // 前提成立：这段里**确实**有 yes
    expect(parseLoginctlLockedHint(real)).toBe('unlocked')
  })

  it('**已锁** ⇒ locked', () => {
    expect(parseLoginctlLockedHint('Name=yh\nActive=yes\nLockedHint=yes')).toBe('locked')
  })

  it('多会话：**任一**说 yes 即 locked（屏幕锁着 = 至少一个图形会话报告锁了）', () => {
    const two = 'LockedHint=no\n---\nLockedHint=yes'
    expect(parseLoginctlLockedHint(two)).toBe('locked')
  })

  it('多会话全都 no ⇒ unlocked', () => {
    expect(parseLoginctlLockedHint('LockedHint=no\nLockedHint=no')).toBe('unlocked')
  })

  it('🔴 一个 `LockedHint=` 都没有 ⇒ **unknown**（⛔ 不许默认成 unlocked）', () => {
    // 这正是"读不到"的形态：命令失败 / 输出格式变了 / 权限不足只剩空串
    expect(parseLoginctlLockedHint('')).toBe('unknown')
    expect(parseLoginctlLockedHint('Name=yh\nActive=yes')).toBe('unknown')
    expect(parseLoginctlLockedHint('some unexpected noise')).toBe('unknown')
  })

  it('大小写与前后空白都容忍（`Yes` / 行首缩进）', () => {
    expect(parseLoginctlLockedHint('  LockedHint=Yes  ')).toBe('locked')
    expect(parseLoginctlLockedHint('\tLockedHint=NO')).toBe('unlocked')
  })
})

describe('parseBooleanReply：gdbus / dbus-send 两种形态', () => {
  it('gdbus 形态 `(true,)` / `(false,)`', () => {
    expect(parseBooleanReply('(true,)')).toBe('locked')
    expect(parseBooleanReply('(false,)')).toBe('unlocked')
    expect(parseBooleanReply('( true, )')).toBe('locked')
  })

  it('dbus-send 形态 `   boolean false`', () => {
    expect(parseBooleanReply('method return time=1.2\n   boolean true')).toBe('locked')
    expect(parseBooleanReply('   boolean false')).toBe('unlocked')
  })

  it('解析不出来 ⇒ **unknown**（⛔ 不折叠）', () => {
    expect(parseBooleanReply('')).toBe('unknown')
    expect(parseBooleanReply('Error: no such bus')).toBe('unknown')
    expect(parseBooleanReply('()')).toBe('unknown')
  })
})

describe('detectLock：两条通道依次试，且**永不抛错**', () => {
  /** 造一个按命令分派的假执行器（记录调用，便于断言"先试哪条"） */
  function fakeExec(handlers: Record<string, (args: string[]) => { code: number | null; out: string }>): {
    exec: LockExec
    calls: string[]
  } {
    const calls: string[] = []
    const exec: LockExec = (cmd, args) => {
      calls.push(`${cmd} ${args.join(' ')}`.trim())
      const h = handlers[cmd]
      if (!h) return { code: 127, out: '' } // 命令不存在
      return h(args)
    }
    return { exec, calls }
  }

  it('loginctl 给出确定结论 ⇒ **不查** gdbus（省一次子进程）', async () => {
    const { exec, calls } = fakeExec({
      loginctl: (args) =>
        args[0] === 'list-sessions'
          ? { code: 0, out: '3 1000 yh seat0 3874 user tty2 no -' }
          : { code: 0, out: 'LockedHint=yes' },
    })
    const r = await detectLock({ platform: 'linux', exec })
    expect(r.state).toBe('locked')
    expect(r.via).toBe('loginctl')
    expect(calls.some((c) => c.startsWith('gdbus'))).toBe(false)
  })

  it('loginctl **读不到** ⇒ 回落 gdbus（正控：回落真的发生）', async () => {
    const { exec, calls } = fakeExec({
      loginctl: () => ({ code: 1, out: '' }), // 全失败
      gdbus: () => ({ code: 0, out: '(true,)' }),
    })
    const r = await detectLock({ platform: 'linux', exec })
    expect(r.state).toBe('locked')
    expect(r.via).toBe('gdbus')
    expect(calls.some((c) => c.startsWith('loginctl'))).toBe(true) // 先试过
  })

  it('🔴 两条都读不到 ⇒ **unknown**，且 detail 说清为什么（⛔ 不许猜"没锁"）', async () => {
    const { exec } = fakeExec({
      loginctl: () => ({ code: 1, out: '' }),
      gdbus: () => ({ code: 1, out: '' }),
    })
    const r = await detectLock({ platform: 'linux', exec })
    expect(r.state).toBe('unknown')
    expect(r.via).toBe('none')
    expect(r.detail)
      .toContain('loginctl')
  })

  it('mac / win ⇒ **unknown 是预期**，且**一次子进程都不起**', async () => {
    for (const p of ['darwin', 'win32']) {
      const { exec, calls } = fakeExec({})
      const r = await detectLock({ platform: p, exec })
      expect(r.state).toBe('unknown')
      expect(calls.length).toBe(0)
      expect(r.detail)
        .toContain(p)
    }
  })

  it('🔴 执行器**抛错**也不许把调用方带崩（探测只回答"读到什么"）', async () => {
    const throwing: LockExec = () => { throw new Error('boom') }
    const r = await detectLock({ platform: 'linux', exec: throwing })
    expect(r.state).toBe('unknown')
  })

  it('有多个会话时**逐个问**（权限不足的跳过，⛔ 不据此判"没锁"）', async () => {
    const seen: string[] = []
    const { exec } = fakeExec({
      loginctl: (args) => {
        if (args[0] === 'list-sessions') {
          return { code: 0, out: '1 1000 yh - 1888 manager - no -\n3 1000 yh seat0 3874 user tty2 no -' }
        }
        const id = args[1] ?? ''
        seen.push(id)
        // 会话 1 是 manager，权限不足；会话 3 是图形会话，锁着
        if (id === '1') return { code: 1, out: '' }
        return { code: 0, out: 'LockedHint=yes' }
      },
      gdbus: () => ({ code: 1, out: '' }),
    })
    const r = await detectLock({ platform: 'linux', exec })
    expect(seen).toEqual(['1', '3']) // 两个都问过
    expect(r.state).toBe('locked') // 只凭会话 3 就判出锁屏
  })
})
