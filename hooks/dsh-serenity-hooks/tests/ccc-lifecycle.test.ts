/**
 * ccc-lifecycle.test.ts — 按 CCC 的生命周期配置（owner 2026-12-19；A156）
 *
 * 靶：`surface/settings.ts` 的 `cccLifecycleSettingsFromConfig` / `readCccLifecycle` /
 * `resolveRebuildThresholdK` / `resolveQuietRebuild`。
 * 判据：① CCC 覆盖值胜出全局兜底；② quiet rebuild 缺省关、缺省阈值 200；
 * ③ 坏条目跳过不抛（配置写坏不该让整个面板/读取炸）。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  __setSimpleSourceForTest,
  cccLifecycleSettingsFromConfig,
  defaultSimpleSettings,
  readCccLifecycle,
  resolveQuietRebuild,
  resolveRebuildThresholdK,
  simpleSettingsFromConfig,
  QUIET_REBUILD_IDLE_MINUTES,
  DEFAULT_QUIET_REBUILD_THRESHOLD_K,
} from '../src/surface/settings.js'

afterEach(() => {
  __setSimpleSourceForTest(null)
})

function installSource(
  ccc: Parameters<typeof cccLifecycleSettingsFromConfig>[0],
  globalK = 400,
): void {
  __setSimpleSourceForTest(() => ({
    ...defaultSimpleSettings(),
    rebuildThresholdK: globalK,
    cccLifecycle: cccLifecycleSettingsFromConfig(ccc),
  }))
}

describe('cccLifecycle 归一：坏条目跳过、缺省补齐', () => {
  it('完整片段：rebuildThresholdK 与 quietRebuild 原样保留', () => {
    const out = cccLifecycleSettingsFromConfig({
      alpha: { rebuildThresholdK: 700, quietRebuild: { enabled: true, thresholdK: 300 } },
    })
    expect(out.alpha).toEqual({
      rebuildThresholdK: 700,
      quietRebuild: { enabled: true, thresholdK: 300 },
    })
  })

  it('缺省：无 quietRebuild ⇒ enabled=false / thresholdK=200；无 rebuildThresholdK ⇒ 不出现该键', () => {
    const out = cccLifecycleSettingsFromConfig({ alpha: {} })
    expect(out.alpha).toEqual({ quietRebuild: { enabled: false, thresholdK: 200 } })
    expect('rebuildThresholdK' in out.alpha!).toBe(false)
  })

  it('坏条目（null / 字符串 / 非数字阈值）跳过或回落，不抛', () => {
    const out = cccLifecycleSettingsFromConfig({
      nullEntry: null as never,
      strEntry: 'nope' as never,
      badNumbers: { rebuildThresholdK: Number.NaN, quietRebuild: { enabled: true, thresholdK: Number.POSITIVE_INFINITY } },
    })
    expect('nullEntry' in out).toBe(false)
    expect('strEntry' in out).toBe(false)
    expect('rebuildThresholdK' in out.badNumbers!).toBe(false)
    // enabled 只认严格 true；非有限 thresholdK 回落缺省 200
    expect(out.badNumbers).toEqual({ quietRebuild: { enabled: true, thresholdK: 200 } })
  })

  it('整个片段 undefined ⇒ 空对象（正控：不是把缺省塞成一条假 CCC）', () => {
    expect(cccLifecycleSettingsFromConfig(undefined)).toEqual({})
  })

  it('simpleSettingsFromConfig 把 cccLifecycle 带进读取面（正控）', () => {
    const s = simpleSettingsFromConfig({ cccLifecycle: { alpha: { rebuildThresholdK: 650 } } })
    expect(s.cccLifecycle.alpha?.rebuildThresholdK).toBe(650)
  })

  it('🔴 面板层 volatile 包装 ⇒ 读取必须先解包才读得到（否则面板保存后读侧恒空）', () => {
    const wrapped = { get: () => ({ alpha: { rebuildThresholdK: 650, quietRebuild: { enabled: true, thresholdK: 210 } } }) }
    const s = simpleSettingsFromConfig({ cccLifecycle: wrapped })
    expect(s.cccLifecycle.alpha?.rebuildThresholdK).toBe(650)
    expect(s.cccLifecycle.alpha?.quietRebuild).toEqual({ enabled: true, thresholdK: 210 })
  })
})

describe('resolveRebuildThresholdK：CCC 覆盖 > 全局兜底', () => {
  it('🔴 CCC 有覆盖值 ⇒ 用覆盖值（不是全局值）', () => {
    installSource({ alpha: { rebuildThresholdK: 700 }, beta: {} }, 400)
    expect(resolveRebuildThresholdK('alpha')).toBe(700)
  })

  it('该 CCC 无覆盖 / 无该条目 / 空名 / null ⇒ 回落全局 rebuildThresholdK', () => {
    installSource({ alpha: { rebuildThresholdK: 700 }, beta: {} }, 450)
    expect(resolveRebuildThresholdK('beta')).toBe(450)
    expect(resolveRebuildThresholdK('unknown')).toBe(450)
    expect(resolveRebuildThresholdK('')).toBe(450)
    expect(resolveRebuildThresholdK(null)).toBe(450)
  })
})

describe('resolveQuietRebuild：按 CCC 读取、缺省关', () => {
  it('🔴 该 CCC 开启 ⇒ enabled 按配置（含自定义阈值，不是常量 200）', () => {
    installSource({ alpha: { quietRebuild: { enabled: true, thresholdK: 350 } } })
    expect(resolveQuietRebuild('alpha')).toEqual({ enabled: true, thresholdK: 350 })
  })

  it('该 CCC 未开开关 / 无该条目 / 空名 ⇒ 关且缺省阈值 200', () => {
    installSource({ alpha: { quietRebuild: { enabled: false, thresholdK: 999 } } })
    expect(resolveQuietRebuild('alpha')).toEqual({ enabled: false, thresholdK: 999 })
    expect(resolveQuietRebuild('unknown')).toEqual({ enabled: false, thresholdK: 200 })
    expect(resolveQuietRebuild(null)).toEqual({ enabled: false, thresholdK: 200 })
  })

  it('readCccLifecycle：空名 / 不存在 ⇒ undefined（正控：存在时拿得到）', () => {
    installSource({ alpha: { rebuildThresholdK: 600 } })
    expect(readCccLifecycle('')).toBeUndefined()
    expect(readCccLifecycle('unknown')).toBeUndefined()
    expect(readCccLifecycle('alpha')?.rebuildThresholdK).toBe(600)
  })
})

describe('owner 裁决常量（改动须同步改测试）', () => {
  it('空闲窗口 10 分钟（owner 2026-12-21 令，原 27）与 quiet 缺省阈值 200k', () => {
    expect(QUIET_REBUILD_IDLE_MINUTES).toBe(10)
    expect(DEFAULT_QUIET_REBUILD_THRESHOLD_K).toBe(200)
  })

  it('README 中英同步写明 quiet rebuild 空闲 10 分钟（防文档停回 27）', () => {
    const zh = readFileSync(new URL('../../../README.md', import.meta.url), 'utf-8')
    const en = readFileSync(new URL('../../../README.en.md', import.meta.url), 'utf-8')
    expect(zh).toContain('空闲 10 分钟')
    expect(zh).not.toContain('空闲 27 分钟')
    expect(en).toContain('idle for 10 minutes')
    expect(en).not.toContain('idle for 27 minutes')
  })
})
