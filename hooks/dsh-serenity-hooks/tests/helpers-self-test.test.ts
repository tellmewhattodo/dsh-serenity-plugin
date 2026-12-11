/**
 * helpers-self-test.test.ts — 夹具自己的判据
 *
 * ## 为什么夹具必须有测试（这不是形式主义）
 *
 * 本仓已有先例（`trajectory-constraint-fixture.ts` 头部）：夹具造错世界 ⇒
 * **183 个用例以各种不同症状集体变红**，而真因只有一个。夹具是放大器：
 * 它对了会把判据放大到全部用例，它错了会把噪音放大到全部用例。
 *
 * ⇒ 这里钉三件事：
 *  ① 每个夹具**真的造出了它声称的东西**（不是"调用没报错"）；
 *  ② **清理幂等**（第二次 cleanup 不抛）—— 否则 `finally` 里重复调用会掩盖真错；
 *  ③ `env-isolation` 能还原**"本来就没有"**这一态（`delete` 分支，实测最易漏）。
 */
import { describe, it, expect, afterEach } from 'vitest'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

import { makeTempDir, makeTempCcc, withTempDir, withTempCcc } from './helpers/temp-dir.js'
import { captureEnv, useTempHooksConfig, useTempDshHome } from './helpers/env-isolation.js'
import {
  trajectoryDirName,
  makeTrajectoryDir,
  writeSerenityConfig,
  writeLegacySerenityConfig,
  writeSafeModeOn,
  makeAgentSessionsDir,
} from './helpers/ccc-fixture.js'
import { findSerenityRoot, loadSerenityConfig, isSafeModeOn } from '../src/kernel/ccc.js'

const created: Array<{ cleanup: () => void }> = []
afterEach(() => {
  while (created.length > 0) created.pop()!.cleanup()
})

describe('temp-dir: 造出来的真是临时目录', () => {
  it('makeTempDir 造出存在的目录，且 join/write/mkdir 都落在它下面', () => {
    const t = makeTempDir('selftest-')
    created.push(t)
    expect(existsSync(t.path)).toBe(true)

    const f = t.write('a/b/c.txt', 'hi')
    expect(existsSync(f)).toBe(true)
    // 🔴 不止"文件存在"：它必须**在这个根之下**（否则夹具会把东西写得到处都是）
    expect(f.startsWith(t.path + '/')).toBe(true)

    const d = t.mkdir('x/y')
    expect(existsSync(d)).toBe(true)
    expect(d.startsWith(t.path + '/')).toBe(true)
  })

  it('cleanup 幂等：调两次不抛（否则 finally 里重复调用会掩盖真错）', () => {
    const t = makeTempDir('selftest-idem-')
    t.cleanup()
    expect(() => t.cleanup()).not.toThrow()
    expect(existsSync(t.path)).toBe(false)
  })

  it('空 prefix 直接拒绝（否则临时目录无法归因）', () => {
    expect(() => makeTempDir('')).toThrow(/prefix/)
  })

  it('withTempDir 成功路径：回调返回后目录已被清理', async () => {
    let seen = ''
    const out = await withTempDir('selftest-with-', (t) => {
      seen = t.path
      expect(existsSync(t.path)).toBe(true)
      return 42
    })
    expect(out).toBe(42)
    expect(existsSync(seen)).toBe(false)
  })

  it('🔴 withTempDir 失败路径：回调抛错时**仍然清理**，且错误照常抛出', async () => {
    let seen = ''
    await expect(withTempDir('selftest-throw-', (t) => {
      seen = t.path
      throw new Error('boom')
    })).rejects.toThrow('boom')
    expect(existsSync(seen)).toBe(false)
  })
})

describe('temp-dir: CCC 根', () => {
  it('makeTempCcc 造出的是**真能**被 findSerenityRoot 认出的根（判据是标记文件）', () => {
    const t = makeTempCcc('selftest-ccc-')
    created.push(t)
    expect(findSerenityRoot(t.path)).toBe(t.path)
  })

  it('withTempCcc 自动清理', async () => {
    let seen = ''
    await withTempCcc((t) => {
      seen = t.path
      expect(findSerenityRoot(t.path)).toBe(t.path)
    })
    expect(existsSync(seen)).toBe(false)
  })
})

describe('ccc-fixture: 造的世界能被生产代码读回（这才是"真造出来了"）', () => {
  it('writeSerenityConfig ⇒ loadSerenityConfig 真读到那个值', () => {
    const t = makeTempCcc('selftest-cfg-')
    created.push(t)
    writeSerenityConfig(t, { sessionKeeper: { threshold: 77 } })
    expect(loadSerenityConfig(t.path).sessionKeeper?.threshold).toBe(77)
  })

  it('回退位置：只有 .dsh/serenity.json 时也能读到', () => {
    const t = makeTempCcc('selftest-cfg-fallback-')
    created.push(t)
    writeLegacySerenityConfig(t, { sessionKeeper: { threshold: 33 } })
    expect(loadSerenityConfig(t.path).sessionKeeper?.threshold).toBe(33)
  })

  it('writeSafeModeOn ⇒ isSafeModeOn 真变 true', () => {
    const t = makeTempCcc('selftest-safe-')
    created.push(t)
    expect(isSafeModeOn(t.path)).toBe(false)
    writeSafeModeOn(t)
    expect(isSafeModeOn(t.path)).toBe(true)
  })

  it('轨迹目录名与目录本身都按生产同形造出（SESSION.md 存在）', () => {
    expect(trajectoryDirName({ code: 'S999', date: '2026-02-02', desc: 'x' })).toBe('2026-02-02--S999--x')
    // 缺省段
    expect(trajectoryDirName({ code: 'butler' })).toBe('2026-01-01--butler--示例')

    const t = makeTempCcc('selftest-traj-')
    created.push(t)
    const { dirName, dir } = makeTrajectoryDir(t, { code: 'S999', date: '2026-02-02', desc: 'x' })
    expect(dirName).toBe('2026-02-02--S999--x')
    expect(existsSync(join(dir, 'SESSION.md'))).toBe(true)
    expect(dir.startsWith(t.path + '/AGENT_SESSIONS/')).toBe(true)
  })

  it('makeAgentSessionsDir 造出的目录在，且**不含**任何轨迹（负控用）', () => {
    const t = makeTempCcc('selftest-agents-')
    created.push(t)
    const p = makeAgentSessionsDir(t)
    expect(existsSync(p)).toBe(true)
    expect(existsSync(join(p, 'anything'))).toBe(false)
  })
})

describe('env-isolation: 还原必须能还原"本来就没有"这一态', () => {
  const KEY = 'SERENITY_HOOKS_SELFTEST_KEY'

  it('🔴 原本不存在 ⇒ 还原后必须**不存在**（不是字符串 "undefined"）', () => {
    delete process.env[KEY]
    const box = captureEnv([KEY])
    process.env[KEY] = '/tmp/x'
    box.restore()
    expect(Object.prototype.hasOwnProperty.call(process.env, KEY)).toBe(false)
    // 这一条是真正的坏形态：写成 undefined 会变成 "undefined"
    expect(process.env[KEY]).toBeUndefined()
  })

  it('原本存在 ⇒ 还原成原值', () => {
    process.env[KEY] = 'original'
    const box = captureEnv([KEY])
    process.env[KEY] = '/tmp/changed'
    box.restore()
    expect(process.env[KEY]).toBe('original')
    delete process.env[KEY]
  })

  it('restore 幂等', () => {
    delete process.env[KEY]
    const box = captureEnv([KEY])
    process.env[KEY] = 'x'
    box.restore()
    expect(() => box.restore()).not.toThrow()
  })

  it('useTempHooksConfig：真把环境指过去、造出配置、restore 后环境与目录一起消失', () => {
    delete process.env.SERENITY_HOOKS_CONFIG
    const cfg = useTempHooksConfig({ content: { a: 1 } })
    expect(process.env.SERENITY_HOOKS_CONFIG).toBe(cfg.path)
    expect(existsSync(cfg.path)).toBe(true)
    const dir = cfg.dir
    cfg.restore()
    expect(Object.prototype.hasOwnProperty.call(process.env, 'SERENITY_HOOKS_CONFIG')).toBe(false)
    expect(existsSync(dir)).toBe(false)
  })

  it('useTempDshHome：sessions() 造出的目录真在隔离的 DSH_HOME 下', () => {
    delete process.env.DSH_HOME
    const home = useTempDshHome()
    const p = home.sessions('proj', 'sid')
    expect(process.env.DSH_HOME).toBe(home.path)
    expect(p.startsWith(home.path + '/sessions/')).toBe(true)
    expect(existsSync(p)).toBe(true)
    const dir = home.path
    home.restore()
    expect(Object.prototype.hasOwnProperty.call(process.env, 'DSH_HOME')).toBe(false)
    expect(existsSync(dir)).toBe(false)
  })
})
