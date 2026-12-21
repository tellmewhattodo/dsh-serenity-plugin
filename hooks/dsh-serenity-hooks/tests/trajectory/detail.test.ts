import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildTrajectoryDetail, buildTrajectoryDetailAsync, MAX_TRAJECTORY_PROMPT_BYTES } from '../../src/trajectory/detail.js'
import { makeTempCcc, type TempDir } from '../helpers/temp-dir.js'

const DIR = '2026-12-20--S999--demo'
let t: TempDir

function trajectoryPath(rel: string): string {
  return `AGENT_SESSIONS/${DIR}/${rel}`
}

beforeEach(() => {
  t = makeTempCcc('traj-detail-')
  t.mkdir(`AGENT_SESSIONS/${DIR}`)
})

afterEach(() => {
  t.cleanup()
})

describe('trajectory/detail: 轨迹详情取数', () => {
  it('读 PROMPT.md 正文/元数据、SESSION.md 元数据、绑定、约束与待唤醒', () => {
    t.write(trajectoryPath('PROMPT.md'), '# 章程\n按这个做。\n')
    t.write(trajectoryPath('SESSION.md'), '# SESSION: demo\n')
    t.writeJSON(trajectoryPath('current.dsh_session_bind'), {
      sessionId: 's-1', at: 1766160000000, action: 'create', note: '建载体',
    })
    t.writeJSON(trajectoryPath('trajectory.json'), {
      model: 'p/m',
      tools: ['read'],
      msms: [],
      commands: ['ls', 'cat'],
      writes: ['docs/'],
      cognitiveTrajectory: { session: false, keeper: true },
      resident: { serves: '演示用' },
      prompt: { injection: 'replace', replaces: ['eap'] },
      systemPrompt: '内嵌提示词',
      systemPromptFile: 'docs/old.md',
    })
    t.writeJSON('AGENT_SESSIONS/wake-registry.json', {
      version: 1,
      entries: [
        {
          id: 'w-a', target: 'S999', at: '2026-12-20T10:00:00.000+08:00', message: '晚点叫我',
          state: 'pending', createdBy: 'S142', createdAt: '2026-12-20T09:00:00.000+08:00',
          attempts: 0, lastResult: null, deliveredAt: null,
        },
        {
          id: 'w-b', target: 'S999', at: '2026-12-20T09:30:00.000+08:00', message: '先叫我',
          state: 'pending', createdBy: 'S142', createdAt: '2026-12-20T09:00:00.000+08:00',
          attempts: 0, lastResult: null, deliveredAt: null,
        },
        {
          id: 'w-c', target: 'S999', at: '2026-12-20T09:40:00.000+08:00', message: '已送达的不列',
          state: 'delivered', createdBy: 'S142', createdAt: '2026-12-20T09:00:00.000+08:00',
          attempts: 1, lastResult: 'ok', deliveredAt: '2026-12-20T09:40:00.000+08:00',
        },
      ],
    })

    const d = buildTrajectoryDetail(t.path, DIR)
    expect(d).not.toBeNull()
    expect(d!.dirName).toBe(DIR)
    expect(d!.promptMd.exists).toBe(true)
    expect(d!.promptMd.text).toBe('# 章程\n按这个做。\n')
    expect(d!.promptMd.truncated).toBe(false)
    expect(d!.promptMd.bytes).toBeGreaterThan(0)
    expect(d!.promptMd.mtimeMs).toBeTypeOf('number')
    expect(d!.sessionMd).toMatchObject({ exists: true })
    expect(d!.bind).toMatchObject({ sessionId: 's-1', action: 'create', note: '建载体' })
    expect(d!.constraint).toMatchObject({
      file: 'trajectory.json',
      model: 'p/m',
      tools: ['read'],
      msms: [],
      commands: ['ls', 'cat'],
      writes: ['docs/'],
      cognitiveTrajectory: { session: false, keeper: true, rebuild: true },
      resident: { serves: '演示用' },
      promptInjection: { injection: 'replace', replaces: ['eap'] },
      systemPromptFile: 'docs/old.md',
      systemPromptChars: 5,
    })
    expect(d!.wakes.readable).toBe(true)
    expect(d!.wakes.pending.map((w) => w.message)).toEqual(['先叫我', '晚点叫我'])
  })

  it('无 PROMPT.md / 无 trajectory.json ⇒ exists:false、constraint:null（不冒充有章程）', () => {
    const d = buildTrajectoryDetail(t.path, DIR)
    expect(d).not.toBeNull()
    expect(d!.promptMd).toMatchObject({ exists: false, text: null, bytes: null, mtimeMs: null, truncated: false })
    expect(d!.sessionMd.exists).toBe(false)
    expect(d!.bind).toBeNull()
    expect(d!.constraint).toBeNull()
  })

  it('超大 PROMPT.md ⇒ 只返回前 MAX 字节且标记 truncated', () => {
    t.write(trajectoryPath('PROMPT.md'), 'a'.repeat(MAX_TRAJECTORY_PROMPT_BYTES + 64))
    const d = buildTrajectoryDetail(t.path, DIR)
    expect(d!.promptMd.exists).toBe(true)
    expect(d!.promptMd.truncated).toBe(true)
    expect(d!.promptMd.bytes).toBe(MAX_TRAJECTORY_PROMPT_BYTES + 64)
    expect(d!.promptMd.text).toHaveLength(MAX_TRAJECTORY_PROMPT_BYTES)
  })

  it('dirName 非法或不存在的活跃目录 ⇒ null（防路径穿越）', () => {
    expect(buildTrajectoryDetail(t.path, '../etc')).toBeNull()
    expect(buildTrajectoryDetail(t.path, 'a/b')).toBeNull()
    expect(buildTrajectoryDetail(t.path, '_archived')).toBeNull()
    expect(buildTrajectoryDetail(t.path, '.hidden')).toBeNull()
    expect(buildTrajectoryDetail(t.path, '2026-01-01--S000--nope')).toBeNull()
  })

  it('唤醒注册表损坏 ⇒ wakes.readable:false（读不到 ≠ 零条唤醒）', () => {
    t.write(trajectoryPath('SESSION.md'), '# SESSION\n')
    t.write('AGENT_SESSIONS/wake-registry.json', '{ bad json')
    const d = buildTrajectoryDetail(t.path, DIR)
    expect(d!.wakes).toEqual({ readable: false, pending: [] })
  })

  it('🔴 buildTrajectoryDetailAsync 与同步版逐字段一致（含截断、缺失与非法目录）', async () => {
    t.write(trajectoryPath('PROMPT.md'), '# 章程\n按这个做。\n')
    t.write(trajectoryPath('SESSION.md'), '# SESSION: demo\n')
    t.writeJSON(trajectoryPath('current.dsh_session_bind'), {
      sessionId: 's-1', at: 1766160000000, action: 'create', note: '建载体',
    })
    t.writeJSON(trajectoryPath('trajectory.json'), {
      model: 'p/m',
      tools: ['read'],
      cognitiveTrajectory: { keeper: false },
      resident: { serves: '演示用' },
    })
    expect(await buildTrajectoryDetailAsync(t.path, DIR)).toEqual(buildTrajectoryDetail(t.path, DIR))

    t.write(trajectoryPath('PROMPT.md'), 'a'.repeat(MAX_TRAJECTORY_PROMPT_BYTES + 64))
    const truncated = await buildTrajectoryDetailAsync(t.path, DIR)
    expect(truncated).toEqual(buildTrajectoryDetail(t.path, DIR))
    expect(truncated!.promptMd.truncated).toBe(true)

    expect(await buildTrajectoryDetailAsync(t.path, '../etc')).toBeNull()
    expect(await buildTrajectoryDetailAsync(t.path, '2026-01-01--S000--nope')).toBeNull()
  })
})
