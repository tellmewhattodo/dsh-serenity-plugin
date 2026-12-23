import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import {
  activeTrajectoryDirPath, activeTrajectoryDirPathAsync, createSession, listActiveTrajectories,
  listActiveTrajectoriesAsync, readTrajectoryName, readTrajectoryNameAsync, readTrajectoryUidAsync,
  trajectoryDisplayName, trajectoryDisplayNameAsync, trajectoryNameOf, writeTrajectoryName,
} from '../src/trajectory/core.js'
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

describe('writeTrajectoryName —— 改名只写 name.md 首行', () => {
  it('写后立即可读（下一次读盘即生效），trim 掉首尾空白，不碰目录名', async () => {
    await withTempCcc(async (t) => {
      const dir = '2026-12-14--platform-9231'
      t.write(`AGENT_SESSIONS/${dir}/SESSION.md`, '# SESSION\n')
      expect(writeTrajectoryName(t.path, dir, '  平台新名字  ')).toBe('平台新名字')
      expect(readTrajectoryName(t.path, dir)).toBe('平台新名字')
      expect(trajectoryDisplayName(t.path, dir)).toBe('平台新名字')
      // 目录名原样（改名不是 mv）
      expect(activeTrajectoryDirPath(t.path, dir)).not.toBeNull()
      expect(readFileSync(t.join('AGENT_SESSIONS', dir, 'SESSION.md'), 'utf-8')).toBe('# SESSION\n')
    })
  })

  it('空名 / 多行 / 超长 / 目录不存在 ⇒ 抛错且 name.md 不被改', async () => {
    await withTempCcc(async (t) => {
      const dir = '2026-12-14--platform-9231'
      t.write(`AGENT_SESSIONS/${dir}/name.md`, '原名\n')
      expect(() => writeTrajectoryName(t.path, dir, '   ')).toThrow(/must not be empty/)
      expect(() => writeTrajectoryName(t.path, dir, '甲\n乙')).toThrow(/single line/)
      expect(() => writeTrajectoryName(t.path, dir, 'x'.repeat(81))).toThrow(/too long/)
      expect(() => writeTrajectoryName(t.path, '2026-01-01--missing', '新名')).toThrow(/Trajectory not found/)
      expect(readTrajectoryName(t.path, dir)).toBe('原名')
    })
  })
})

describe('activeTrajectoryDirPath —— 写动作的第一道闸', () => {
  it('只认真实存在的活跃轨迹目录名（无路径分隔、非 _/. 前缀）', async () => {
    await withTempCcc(async (t) => {
      t.write('AGENT_SESSIONS/2026-12-14--ok/name.md', 'x')
      t.write('AGENT_SESSIONS/_archived/2026-12-14--old/name.md', 'x')
      expect(activeTrajectoryDirPath(t.path, '2026-12-14--ok')).not.toBeNull()
      expect(activeTrajectoryDirPath(t.path, '../2026-12-14--ok')).toBeNull()
      expect(activeTrajectoryDirPath(t.path, 'a/b')).toBeNull()
      expect(activeTrajectoryDirPath(t.path, '_archived')).toBeNull()
      expect(activeTrajectoryDirPath(t.path, '.trajectory-pins.json')).toBeNull()
      expect(activeTrajectoryDirPath(t.path, '2026-12-14--nope')).toBeNull()
      expect(activeTrajectoryDirPath(t.path, '')).toBeNull()
    })
  })
})

describe('async 版轨迹扫描（HTTP 只读路由使用）与同步版一致', () => {
  it('readTrajectoryNameAsync / trajectoryDisplayNameAsync 与同步版同结果', async () => {
    await withTempCcc(async (t) => {
      const dir = '2026-12-14--platform-9231--平台需求'
      expect(await readTrajectoryNameAsync(t.path, dir)).toBeNull()
      expect(await trajectoryDisplayNameAsync(t.path, dir)).toBe(trajectoryDisplayName(t.path, dir))
      t.write(`AGENT_SESSIONS/${dir}/name.md`, '\n# 平台 9231 需求\n正文\n')
      expect(await readTrajectoryNameAsync(t.path, dir)).toBe(readTrajectoryName(t.path, dir))
      expect(await trajectoryDisplayNameAsync(t.path, dir)).toBe(trajectoryDisplayName(t.path, dir))
    })
  })

  it('listActiveTrajectoriesAsync / readTrajectoryUidAsync 与同步版一致（含声明、归档跳过、UID）', async () => {
    await withTempCcc(async (t) => {
      t.write('AGENT_SESSIONS/2026-12-14--S001--甲/SESSION.md', '# SESSION\n')
      t.writeJSON('AGENT_SESSIONS/2026-12-14--S001--甲/current.dsh_session_bind', { sessionId: 's-1' })
      t.writeJSON('AGENT_SESSIONS/2026-12-14--S001--甲/trajectory.json', { uid: 'UID-1' })
      t.write('AGENT_SESSIONS/2026-12-15--S002--乙/SESSION.md', '# SESSION\n')
      t.write('AGENT_SESSIONS/_archived/2026-12-13--S000--旧/SESSION.md', '# SESSION\n')

      const syncList = listActiveTrajectories(t.path)
      const asyncList = await listActiveTrajectoriesAsync(t.path)
      expect(asyncList).toEqual(syncList)
      expect(await readTrajectoryUidAsync(t.join('AGENT_SESSIONS', '2026-12-14--S001--甲'))).toBe('UID-1')
    })
  })

  it('listActiveTrajectories 摘要带 name：name.md 优先，无则目录名 desc', async () => {
    await withTempCcc(async (t) => {
      t.write('AGENT_SESSIONS/2026-12-14--S001--旧描述/SESSION.md', '# SESSION\n')
      t.write('AGENT_SESSIONS/2026-12-14--S001--旧描述/name.md', '# 新名字\n')
      t.write('AGENT_SESSIONS/2026-12-15--S002--目录描述/SESSION.md', '# SESSION\n')
      const byDir = new Map((await listActiveTrajectoriesAsync(t.path)).map((x) => [x.dirName, x.name]))
      expect(byDir.get('2026-12-14--S001--旧描述')).toBe('新名字')
      expect(byDir.get('2026-12-15--S002--目录描述')).toBe('目录描述')
      expect(new Map(listActiveTrajectories(t.path).map((x) => [x.dirName, x.name])).get('2026-12-14--S001--旧描述')).toBe('新名字')
    })
  })

  it('activeTrajectoryDirPathAsync 同闸门（拒绝穿越与隐藏/下划线目录）', async () => {
    await withTempCcc(async (t) => {
      t.write('AGENT_SESSIONS/2026-12-14--ok/name.md', 'x')
      expect(await activeTrajectoryDirPathAsync(t.path, '2026-12-14--ok')).not.toBeNull()
      for (const bad of ['../2026-12-14--ok', 'a/b', '_archived', '.hidden', '2026-12-14--nope', '']) {
        expect(await activeTrajectoryDirPathAsync(t.path, bad)).toBeNull()
      }
    })
  })
})

describe('trajectoryNameOf —— 目录名 → 名称（不读盘的那一支）', () => {
  it('标准形态取 desc 段', () => {
    expect(trajectoryNameOf('2026-08-24--S142--dsh-serenity-plugin 长期维护')).toBe('dsh-serenity-plugin 长期维护')
  })

  it('descs 里含 -- 时整段保留（⛔ 不截断到第一个 --）', () => {
    expect(trajectoryNameOf('2026-08-24--S142--A--B')).toBe('A--B')
  })

  it('🔴 无 desc ⇒ 退回 code（⛔ 不返回空串）', () => {
    expect(trajectoryNameOf('2026-08-24--S142')).toBe('S142')
  })

  it('🔴 空 desc 段 ⇒ 也退回 code（`a--b--` 这种）', () => {
    expect(trajectoryNameOf('2026-08-24--butler--')).toBe('butler')
  })

  it('永不返回空串（哪怕输入是空 / 只有分隔符）', () => {
    for (const input of ['', '--', '----', 'x']) {
      expect(trajectoryNameOf(input)).not.toBe('')
    }
  })
})

describe('createSession --name（创建时直接写 name.md）', () => {
  it('desc 模式与 issue 模式都把 displayName 写进 name.md；不碰目录名', async () => {
    await withTempCcc(async (t) => {
      const descCreated = createSession({
        root: t.path, desc: 'named-work', id: 'named-code', displayName: '  我的轨迹  ', dryRun: false,
      })
      expect(readTrajectoryName(t.path, descCreated.dirName)).toBe('我的轨迹')
      expect(trajectoryDisplayName(t.path, descCreated.dirName)).toBe('我的轨迹')
      expect(descCreated.dirName).toContain('named-code')

      const issueCreated = createSession({
        root: t.path, issue: 'TEST-9', displayName: '工单轨迹', dryRun: false,
      })
      expect(readTrajectoryName(t.path, issueCreated.dirName)).toBe('工单轨迹')
    })
  })

  it('非法 displayName 在写盘前拒绝（dry-run 也拒）；dry-run 回显合法名字', async () => {
    await withTempCcc(async (t) => {
      expect(() => createSession({ root: t.path, desc: 'bad', displayName: '   ', dryRun: true })).toThrow(/must not be empty/)
      expect(() => createSession({ root: t.path, desc: 'bad', displayName: 'a\nb', dryRun: false })).toThrow(/single line/)
      expect(() => createSession({ root: t.path, desc: 'bad', displayName: 'x'.repeat(81), dryRun: false })).toThrow(/too long/)
      expect(existsSync(t.join('AGENT_SESSIONS'))).toBe(false)

      const preview = createSession({ root: t.path, desc: 'preview', id: 'preview-code', displayName: '预览名', dryRun: true })
      expect(preview.message).toContain('name=预览名')
      expect(existsSync(t.join('AGENT_SESSIONS'))).toBe(false)
    })
  })
})
