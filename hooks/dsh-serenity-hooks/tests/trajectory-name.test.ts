import { describe, expect, it } from 'vitest'
import { readTrajectoryName, trajectoryDisplayName } from '../src/trajectory/core.js'
import { withTempCcc } from './helpers/temp-dir.js'

describe('轨迹命名：name.md（轨迹目录根固定文件）', () => {
  it('name.md 优先于目录名 desc/code；纯文本与 Markdown 标题都认', async () => {
    await withTempCcc(async (t) => {
      const dir = '2026-12-14--platform-9231'
      t.write(`AGENT_SESSIONS/${dir}/name.md`, '平台 9231 需求\n')
      expect(readTrajectoryName(t.path, dir)).toBe('平台 9231 需求')
      expect(trajectoryDisplayName(t.path, dir)).toBe('平台 9231 需求')

      t.write(`AGENT_SESSIONS/${dir}/name.md`, '\n# 平台 9231 需求\n\n正文不参与命名\n')
      expect(readTrajectoryName(t.path, dir)).toBe('平台 9231 需求')
    })
  })

  it('name.md 改了就变（每次读盘，无需重启/缓存）', async () => {
    await withTempCcc(async (t) => {
      const dir = '2026-12-14--platform-9231'
      t.write(`AGENT_SESSIONS/${dir}/name.md`, '第一版')
      expect(trajectoryDisplayName(t.path, dir)).toBe('第一版')
      t.write(`AGENT_SESSIONS/${dir}/name.md`, '第二版')
      expect(trajectoryDisplayName(t.path, dir)).toBe('第二版')
    })
  })

  it('无 name.md / 空文件 / 空白前几行 → 回退目录名 desc 段，再回退 code', async () => {
    await withTempCcc(async (t) => {
      const withDesc = '2026-08-24--S142--dsh-serenity-plugin 长期维护'
      const noDesc = '2026-12-14--platform-9231'
      expect(trajectoryDisplayName(t.path, withDesc)).toBe('dsh-serenity-plugin 长期维护')
      expect(trajectoryDisplayName(t.path, noDesc)).toBe('platform-9231')

      t.write(`AGENT_SESSIONS/${noDesc}/name.md`, '   \n\n')
      expect(trajectoryDisplayName(t.path, noDesc)).toBe('platform-9231')
    })
  })
})
