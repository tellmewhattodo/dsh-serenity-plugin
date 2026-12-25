/**
 * client-replace-reload.test.ts — 客户端插件被 HMR 换入时整页刷新，避免宿主依赖插件级联重启后输入框消失。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createReplaceReloader, isInitialBoot, type ReplaceReloadWindow } from '../src/client/hmr-reload.js'

function fakeWindow(): { win: ReplaceReloadWindow; fire(type: 'beforeunload' | 'pagehide'): void; reloads: number } {
  const listeners = new Map<string, Array<() => void>>()
  const state = { reloads: 0 }
  const win: ReplaceReloadWindow = {
    location: { reload: () => { state.reloads += 1 } },
    addEventListener: (type, listener) => {
      listeners.set(type, [...(listeners.get(type) ?? []), listener])
    },
  }
  return {
    win,
    fire: (type) => { for (const listener of listeners.get(type) ?? []) listener() },
    get reloads() { return state.reloads },
  }
}

describe('客户端插件替换 ⇒ 整页刷新', () => {
  it('非页面卸载时调用触发 ⇒ 刷新一次', () => {
    const env = fakeWindow()
    const onReplace = createReplaceReloader(env.win)
    onReplace()
    expect(env.reloads).toBe(1)
  })

  it('pagehide 之后的拆除（页面卸载）不触发刷新', () => {
    const env = fakeWindow()
    const onReplace = createReplaceReloader(env.win)
    env.fire('pagehide')
    onReplace()
    expect(env.reloads).toBe(0)
  })

  it('beforeunload 之后的拆除（刷新/关闭页面）不触发刷新', () => {
    const env = fakeWindow()
    const onReplace = createReplaceReloader(env.win)
    env.fire('beforeunload')
    onReplace()
    expect(env.reloads).toBe(0)
  })

  it('isInitialBoot：boot 加载屏在 ⇒ 初次启动；不在 ⇒ HMR 换入', () => {
    expect(isInitialBoot({ querySelector: selector => selector === '[data-dsh-boot]' ? {} : null })).toBe(true)
    expect(isInitialBoot({ querySelector: () => null })).toBe(false)
  })

  it('接线：client/index.ts 在 apply 开头先判初次启动，替换时整页刷新；初次启动则注册拆除刷新 effect', () => {
    const clientDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'client')
    const raw = readFileSync(join(clientDir, 'index.ts'), 'utf8')
    const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    const bootCheck = code.indexOf('isInitialBoot(document)')
    const reload = code.indexOf('window.location.reload()')
    const wiring = code.indexOf('createReplaceReloader(window)')
    const effect = code.indexOf("'serenity: full reload on client plugin replacement'")
    const workspace = code.indexOf('applyWorkspace(ctx')
    for (const at of [bootCheck, reload, wiring, effect, workspace]) expect(at).toBeGreaterThan(-1)
    expect(bootCheck).toBeLessThan(workspace)
    expect(reload).toBeGreaterThan(bootCheck)
    expect(reload).toBeLessThan(workspace)
    expect(wiring).toBeLessThan(workspace)
    expect(effect).toBeLessThan(workspace)
  })
})
