/**
 * trajectory-name-hint.test.ts — 轨迹命名动态提示（无 name.md ⇒ 注入提示；有 ⇒ 空）
 */
import { describe, expect, it, vi } from 'vitest'
import { registerTrajectoryNameHintSection, trajectoryNameHintText } from '../src/seams/trajectory-name-hint.js'
import { withTempCcc } from './helpers/temp-dir.js'

const DIR = '2026-08-24--S142--demo'
const SESSION_ID = 'sess-hint-1'

type Section = { name: string; order: number; text: (c: unknown) => string }

function capture(): { sections: Section[]; ctx: unknown } {
  const sections: Section[] = []
  const ctx = { systemPrompt: { section: (s: Section) => { sections.push(s) } } }
  return { sections, ctx }
}

function bindIn(t: { write: (rel: string, content: string) => string }): void {
  t.write(`AGENT_SESSIONS/${DIR}/SESSION.md`, '# SESSION\n')
  t.write(
    `AGENT_SESSIONS/${DIR}/current.dsh_session_bind`,
    JSON.stringify({ sessionId: SESSION_ID, at: 0, action: 'activate' }),
  )
}

function agentAt(root: string, id = SESSION_ID): unknown {
  return { agent: { session: { id, header: { id, cwd: root } } } }
}

describe('trajectory-name-hint: 无 name.md 时注入命名提示', () => {
  it('绑定轨迹且无 name.md ⇒ 返回 NAME 提示，含 name.md 路径与目录名', async () => {
    await withTempCcc(async (t) => {
      bindIn(t)
      const { sections, ctx } = capture()
      registerTrajectoryNameHintSection(ctx as never)
      expect(sections).toHaveLength(1)
      expect(sections[0]!.name).toBe('serenity-trajectory-name')
      expect(sections[0]!.order).toBe(-44)
      const text = sections[0]!.text(agentAt(t.path))
      expect(text).toContain('[COGNITIVE-TRAJECTORY-ASSISTANT · NAME]')
      expect(text).toContain(`AGENT_SESSIONS/${DIR}/name.md`)
      expect(text).toContain('no name yet')
    })
  })

  it('有 name.md ⇒ 返回空串（宿主丢弃空 section，提示自动消失）', async () => {
    await withTempCcc(async (t) => {
      bindIn(t)
      t.write(`AGENT_SESSIONS/${DIR}/name.md`, '# 演示轨迹\n')
      const { sections, ctx } = capture()
      registerTrajectoryNameHintSection(ctx as never)
      expect(sections[0]!.text(agentAt(t.path))).toBe('')
    })
  })

  it('无绑定 / 非 CCC / 无 agent ⇒ 返回空串', async () => {
    await withTempCcc(async (t) => {
      t.write(`AGENT_SESSIONS/${DIR}/SESSION.md`, '# SESSION\n')
      const { sections, ctx } = capture()
      registerTrajectoryNameHintSection(ctx as never)
      // 无绑定声明
      expect(sections[0]!.text(agentAt(t.path, 'nobody'))).toBe('')
      // 非 CCC cwd
      expect(sections[0]!.text({ agent: { session: { id: SESSION_ID, header: { id: SESSION_ID, cwd: '/tmp' } } } })).toBe('')
      // 无 agent
      expect(sections[0]!.text({})).toBe('')
    })
  })

  it('提示正文纯函数：含「第一次非空行」与「Markdown 标题也认」', () => {
    const text = trajectoryNameHintText(DIR)
    expect(text).toContain('first line')
    expect(text).toContain('Markdown heading')
    expect(text).toContain(DIR)
  })

  it('注册失败不抛（systemPrompt 缺失）', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => registerTrajectoryNameHintSection({} as never)).not.toThrow()
    err.mockRestore()
  })
})
