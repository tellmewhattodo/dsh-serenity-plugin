/**
 * tests/trajectory-alive-scope.test.ts — 判活探针的作用域（2026-12-17，owner 报「都慢」）
 *
 * 缺陷：`hostAliveProbe` 的磁盘维调 `hasSessionLogById` → 遍历 `DSH_HOME/sessions` 下**全部**
 * project 目录（现场 865 个）；每条绑定一次全扫 × 每个 tick × 几百条轨迹 ⇒ 事件循环被同步
 * 读盘卡住（症状 = 打开任何会话都慢、卡在「载入历史…」）。
 * ⇒ 给了 root 就只查该 CCC 自己的 project 目录（`projectDirNameForCwd(root)`）。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { hostAliveProbe } from '../src/trajectory/alive.js'
import { projectDirNameForCwd } from '../src/trajectory/interrupted.js'
import { withTempDir } from './helpers/temp-dir.js'

function withDshHome<T>(dshHome: string, fn: () => T): T {
  const prev = process.env.DSH_HOME
  process.env.DSH_HOME = dshHome
  try {
    return fn()
  } finally {
    if (prev === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prev
  }
}

function seedLog(dshHome: string, projectDir: string, sessionId: string): void {
  const dir = join(dshHome, 'sessions', projectDir, sessionId)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'session.v4.jsonl.zstd'), '')
}

describe('hostAliveProbe 作用域：给了 root 只查该 CCC 的 project 目录', () => {
  it('🔴 只在别的 project 目录里有日志 ⇒ 给了 root 不认（不是全盘扫）', async () => {
    await withTempDir('dsp-alive-', async (d) => {
      const dshHome = d.mkdir('dsh')
      const ccc = d.mkdir('ccc')
      withDshHome(dshHome, () => {
        seedLog(dshHome, '--some-other-project--', 'session-x')
        expect(hostAliveProbe({}, ccc)('session-x')).toBe(false)
        // 无 root 的旧行为（全盘扫）仍然认 —— 缺省参数没变语义
        expect(hostAliveProbe({})('session-x')).toBe(true)
      })
    })
  })

  it('该 CCC 自己的 project 目录里有日志 ⇒ 认；没有 ⇒ 不认', async () => {
    await withTempDir('dsp-alive-', async (d) => {
      const dshHome = d.mkdir('dsh')
      const ccc = d.mkdir('ccc')
      withDshHome(dshHome, () => {
        seedLog(dshHome, projectDirNameForCwd(ccc), 'session-y')
        expect(hostAliveProbe({}, ccc)('session-y')).toBe(true)
        expect(hostAliveProbe({}, ccc)('session-gone')).toBe(false)
      })
    })
  })
})
