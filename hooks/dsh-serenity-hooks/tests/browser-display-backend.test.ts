import { describe, expect, it } from 'vitest'
import {
  classifyLaunchBackend,
  launchSlot,
  readSlotBackend,
} from '../src/browser/process.js'
import { SLOTS_DIR_ENV } from '../src/browser/home.js'
import { withTempDir } from './helpers/temp-dir.js'

/**
 * 显示后端可见性（2026-12-27，owner 令「上网站不要用无头」）：
 *   · 在跑槽位的后端要能从命令行读出来（wayland / x11 / xvfb / headless / 未知不猜）；
 *   · 无显示服务时 launchSlot **拒绝启动**，⛔ 不再静默回退 --headless=new。
 */
describe('classifyLaunchBackend（读在跑进程的命令行⇒真实后端）', () => {
  it('wayland / headless / 未知：逐档钉死', () => {
    expect(classifyLaunchBackend('chrome --ozone-platform=wayland --wayland-socket-path=/run/user/1000/wayland-0', '', 1)).toBe('wayland')
    expect(classifyLaunchBackend('chrome --headless=new about:blank', '', 1)).toBe('headless')
    expect(classifyLaunchBackend('chrome about:blank', '', 1)).toBe('unknown')
  })

  it('x11 与 xvfb 同参数（--ozone-platform=x11），靠 DISPLAY 是否等于本槽位虚拟屏号区分', () => {
    const cmd = 'chrome --ozone-platform=x11 about:blank'
    // 槽位 3 ⇒ Xvfb 显示号 :93（xvfbDisplayFor(3)）
    expect(classifyLaunchBackend(cmd, ':93', 3)).toBe('xvfb')
    expect(classifyLaunchBackend(cmd, ':0', 3)).toBe('x11')
    // 空 DISPLAY ⇒ 不是 xvfb（⛔ 不能把读不到 env 当成虚拟屏）
    expect(classifyLaunchBackend(cmd, '', 3)).toBe('x11')
    // 负控：别的槽位的虚拟屏号不算本槽位的 xvfb
    expect(classifyLaunchBackend(cmd, ':91', 3)).toBe('x11')
  })
})

describe('readSlotBackend（读不到不猜）', () => {
  it('macOS ⇒ cocoa；Windows ⇒ native（按平台，不依赖 /proc）', async () => {
    expect(await readSlotBackend(1, 12345, 'darwin')).toBe('cocoa')
    expect(await readSlotBackend(1, 12345, 'win32')).toBe('native')
  })

  it('pid 非法 / 不存在 ⇒ unknown', async () => {
    expect(await readSlotBackend(1, 0, 'linux')).toBe('unknown')
    expect(await readSlotBackend(1, -3, 'linux')).toBe('unknown')
  })
})

describe('launchSlot：无显示服务 ⇒ 拒绝启动（不回退无头）', () => {
  it('wayland/X socket 都没有 ⇒ ok=false 且给出路（⛔ 不起 Chrome、不产 --headless）', async () => {
    // 槽位家目录指向临时目录：变异检验时拒绝门若被拆掉，落盘只落在临时目录里
    await withTempDir('slot-backend-', async (t) => {
      const prev = process.env[SLOTS_DIR_ENV]
      process.env[SLOTS_DIR_ENV] = t.path
      try {
        const r = await launchSlot(1, {
          env: { XDG_RUNTIME_DIR: '/nonexistent-xyz', HOME: '/n', USER: 'n' },
          probe: { exists: () => false },
          platform: 'linux',
        })
        expect(r.ok).toBe(false)
        expect(r.pid).toBe(0)
        expect(r.detail).toContain('拒绝启动')
        expect(r.detail).toContain('SERENITY_BROWSER_XVFB')
        expect(r.detail).not.toContain('已启动')
      } finally {
        if (prev === undefined) delete process.env[SLOTS_DIR_ENV]
        else process.env[SLOTS_DIR_ENV] = prev
      }
    })
  })
})
