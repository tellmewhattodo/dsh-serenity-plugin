/**
 * trajectory-name-hint.test.ts — 轨迹命名提示（additionalContexts：无 name.md ⇒ 工具结果后附加；有 ⇒ 不附加）
 *
 * ⚠️ 它必须是「additionalContexts」（tools/post-execute），⛔ 不是系统提示词 section，⛔ 不是 systemPrompt.context（owner 2026-12-15 令）。
 */
import { describe, expect, it, vi } from 'vitest'
import { registerTrajectoryNameHint, trajectoryNameHintText } from '../src/seams/trajectory-name-hint.js'
import { withTempCcc } from './helpers/temp-dir.js'

const DIR = '2026-08-24--S142--demo'
const SESSION_ID = 'sess-hint-1'

interface CaptureCtx {
  handlers: Map<string, (...a: never[]) => unknown>
  ctx: unknown
}

function capture(): CaptureCtx {
  const handlers = new Map<string, (...a: never[]) => unknown>()
  const ctx = {
    on: (name: string, fn: (...a: never[]) => unknown) => { handlers.set(name, fn) },
    systemPrompt: {
      context: () => { throw new Error('命名提示不得走 systemPrompt.context') },
      section: () => { throw new Error('命名提示不得走 systemPrompt.section') },
    },
  }
  return { handlers, ctx }
}

function bindIn(t: { write: (rel: string, content: string) => string }): void {
  t.write(`AGENT_SESSIONS/${DIR}/SESSION.md`, '# SESSION\n')
  t.write(
    `AGENT_SESSIONS/${DIR}/current.dsh_session_bind`,
    JSON.stringify({ sessionId: SESSION_ID, at: 0, action: 'activate' }),
  )
}

function execIn(root: string, id = SESSION_ID): unknown {
  return { name: 'read', agent: { session: { id, header: { id, cwd: root } } } }
}

type Fire = (exec: unknown) => Promise<Record<string, unknown>>

function register(c: CaptureCtx): Fire {
  const handler = c.handlers.get('tools/post-execute')
  if (!handler) throw new Error('tools/post-execute 未注册')
  const downstream = { kind: 'accept', content: [{ type: 'text', text: 'ok' }] }
  return async (exec: unknown) => await (handler as unknown as (
    e: unknown, r: unknown, n: () => Promise<Record<string, unknown>>,
  ) => Promise<Record<string, unknown>>)(exec, {}, async () => downstream)
}

/** 从一条 additionalContext 里取出正文（结构化消息；裸字符串不合格） */
function textOf(msg: unknown): string {
  const c = (msg as { content?: Array<{ text?: string }> }).content
  return Array.isArray(c) ? c.map((b) => b.text ?? '').join('\n') : ''
}

describe('trajectory-name-hint: 无 name.md 时随工具结果附加命名提示', () => {
  it('注册到 tools/post-execute；无 name.md ⇒ additionalContexts 追加 NAME 提示，含 name.md 路径', async () => {
    await withTempCcc(async (t) => {
      bindIn(t)
      const c = capture()
      registerTrajectoryNameHint(c.ctx as never)
      expect([...c.handlers.keys()]).toEqual(['tools/post-execute'])
      const fire = register(c)
      const out = await fire(execIn(t.path))
      const contexts = out.additionalContexts as unknown[]
      expect(contexts).toHaveLength(1)
      const text = textOf(contexts[0])
      expect(text).toContain('[COGNITIVE-TRAJECTORY-ASSISTANT · NAME]')
      expect(text).toContain(`AGENT_SESSIONS/${DIR}/name.md`)
      expect(text).toContain('no name yet')
      // 保留下游决策的其它字段（⛔ 不覆盖 content）
      expect(out.kind).toBe('accept')
      expect(out.content).toEqual([{ type: 'text', text: 'ok' }])
    })
  })

  it('有 name.md ⇒ 不附加（原样放行）', async () => {
    await withTempCcc(async (t) => {
      bindIn(t)
      t.write(`AGENT_SESSIONS/${DIR}/name.md`, '# 演示轨迹\n')
      const c = capture()
      registerTrajectoryNameHint(c.ctx as never)
      const out = await register(c)(execIn(t.path))
      expect(out.additionalContexts).toBeUndefined()
      expect(out.kind).toBe('accept')
    })
  })

  it('无绑定 / 非 CCC / 无 agent ⇒ 不附加', async () => {
    await withTempCcc(async (t) => {
      t.write(`AGENT_SESSIONS/${DIR}/SESSION.md`, '# SESSION\n')
      const c = capture()
      registerTrajectoryNameHint(c.ctx as never)
      const fire = register(c)
      expect((await fire(execIn(t.path, 'nobody'))).additionalContexts).toBeUndefined()
      expect((await fire({ name: 'read', agent: { session: { id: SESSION_ID, header: { id: SESSION_ID, cwd: '/tmp' } } } })).additionalContexts).toBeUndefined()
      expect((await fire({ name: 'read' })).additionalContexts).toBeUndefined()
    })
  })

  it('无 name.md 时连续两次工具执行都附加（持续到 name.md 出现）；写完后不再附加', async () => {
    await withTempCcc(async (t) => {
      bindIn(t)
      const c = capture()
      registerTrajectoryNameHint(c.ctx as never)
      const fire = register(c)
      const a = await fire(execIn(t.path))
      const b = await fire(execIn(t.path))
      expect((a.additionalContexts as unknown[]).length).toBe(1)
      expect((b.additionalContexts as unknown[]).length).toBe(1)
      t.write(`AGENT_SESSIONS/${DIR}/name.md`, '# 演示轨迹\n')
      const cc = await fire(execIn(t.path))
      expect(cc.additionalContexts).toBeUndefined()
    })
  })

  it('下游已有 additionalContexts ⇒ 保留并追加提示（⛔ 不覆盖）', async () => {
    await withTempCcc(async (t) => {
      bindIn(t)
      const c = capture()
      registerTrajectoryNameHint(c.ctx as never)
      const handler = c.handlers.get('tools/post-execute') as unknown as (
        e: unknown, r: unknown, n: () => Promise<Record<string, unknown>>,
      ) => Promise<Record<string, unknown>>
      const existing = { kind: 'accept', additionalContexts: [{ content: [{ type: 'text', text: 'old' }] }] }
      const out = await handler(execIn(t.path), {}, async () => existing)
      const contexts = out.additionalContexts as unknown[]
      expect(contexts).toHaveLength(2)
      expect(textOf(contexts[0])).toBe('old')
      expect(textOf(contexts[1])).toContain('no name yet')
    })
  })

  it('提示正文纯函数：含「first line」与「Markdown heading」', () => {
    const text = trajectoryNameHintText(DIR)
    expect(text).toContain('first line')
    expect(text).toContain('Markdown heading')
    expect(text).toContain(DIR)
  })

  it('注册失败不抛（ctx 无 on）', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(() => registerTrajectoryNameHint({} as never)).not.toThrow()
    err.mockRestore()
  })
})
