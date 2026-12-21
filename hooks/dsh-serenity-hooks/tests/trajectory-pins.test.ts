/**
 * trajectory-pins.test.ts — 轨迹级置顶（`.trajectory-pins.json`，2026-12-16）
 *
 * 判据：置顶存在 CCC 的 AGENT_SESSIONS 下隐藏文件里（轨迹级、不挂宿主 session pin）；
 * 读失败/坏形状 ⇒ 空清单；置顶幂等且最近置顶在前；取消置顶删除该条。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  readTrajectoryPins, readTrajectoryPinsAsync, setTrajectoryPinned, TRAJECTORY_PINS_FILENAME,
} from '../src/trajectory/pins.js'
import { listActiveTrajectories } from '../src/trajectory/core.js'
import { withTempCcc } from './helpers/temp-dir.js'

describe('轨迹级置顶读写', () => {
  it('置顶 → 清单写入且最近置顶在前；幂等不重复；取消置顶移除', async () => {
    await withTempCcc(async (t) => {
      expect(readTrajectoryPins(t.path)).toEqual([])
      expect(setTrajectoryPinned(t.path, '2026-01-01--A--甲', true)).toEqual(['2026-01-01--A--甲'])
      expect(setTrajectoryPinned(t.path, '2026-01-02--B--乙', true)).toEqual(['2026-01-02--B--乙', '2026-01-01--A--甲'])
      expect(setTrajectoryPinned(t.path, '2026-01-01--A--甲', true)).toEqual(['2026-01-01--A--甲', '2026-01-02--B--乙'])
      expect(readTrajectoryPins(t.path)).toEqual(['2026-01-01--A--甲', '2026-01-02--B--乙'])
      expect(setTrajectoryPinned(t.path, '2026-01-02--B--乙', false)).toEqual(['2026-01-01--A--甲'])
      const raw = JSON.parse(readFileSync(join(t.path, 'AGENT_SESSIONS', TRAJECTORY_PINS_FILENAME), 'utf-8')) as { pins: string[] }
      expect(raw).toEqual({ pins: ['2026-01-01--A--甲'] })
    })
  })

  it('坏 JSON / 形状不对 ⇒ 空清单（不抛）；置顶文件不被当成轨迹列出', async () => {
    await withTempCcc(async (t) => {
      t.write(`AGENT_SESSIONS/${TRAJECTORY_PINS_FILENAME}`, '{not json')
      expect(readTrajectoryPins(t.path)).toEqual([])
      t.write(`AGENT_SESSIONS/${TRAJECTORY_PINS_FILENAME}`, JSON.stringify({ pins: 'oops' }))
      expect(readTrajectoryPins(t.path)).toEqual([])
      t.write('AGENT_SESSIONS/2026-01-01--A--甲/SESSION.md', '# SESSION\n')
      expect(listActiveTrajectories(t.path).map(x => x.dirName)).toEqual(['2026-01-01--A--甲'])
    })
  })

  it('readTrajectoryPinsAsync 与同步版一致（无文件/坏 JSON/去重保序）', async () => {
    await withTempCcc(async (t) => {
      expect(await readTrajectoryPinsAsync(t.path)).toEqual([])
      t.write(`AGENT_SESSIONS/${TRAJECTORY_PINS_FILENAME}`, JSON.stringify({ pins: ['b', 'a', 'b', ''] }))
      expect(await readTrajectoryPinsAsync(t.path)).toEqual(readTrajectoryPins(t.path))
      expect(await readTrajectoryPinsAsync(t.path)).toEqual(['b', 'a'])
      t.write(`AGENT_SESSIONS/${TRAJECTORY_PINS_FILENAME}`, '{not json')
      expect(await readTrajectoryPinsAsync(t.path)).toEqual([])
    })
  })
})
