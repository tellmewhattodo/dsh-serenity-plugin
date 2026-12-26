import { describe, expect, test } from 'vitest'
import {
  createSidecarStreamRouter,
  type AssistantStreamEventLike,
  type SidecarStreamDeps,
  type SidecarStreamTarget,
} from '../src/sidecar/stream.js'

const TARGET: SidecarStreamTarget = { root: '/r', dirName: '2026-01-01--S1--x' }

function setup(opts: { epoch?: number | null } = {}): {
  router: ReturnType<typeof createSidecarStreamRouter>
  deltas: Array<{ id: string; delta: string; done: boolean; finish?: string }>
  messages: Array<{ id: string; text: string }>
  logs: Array<{ how: string; text: string }>
  setEpoch: (e: number | null) => void
  setTarget: (t: SidecarStreamTarget | null) => void
} {
  let epoch: number | null = opts.epoch === undefined ? 1 : opts.epoch
  let target: SidecarStreamTarget | null = TARGET
  const deltas: Array<{ id: string; delta: string; done: boolean; finish?: string }> = []
  const messages: Array<{ id: string; text: string }> = []
  const logs: Array<{ how: string; text: string }> = []
  const deps: SidecarStreamDeps = {
    resolveTarget: () => target,
    epochOf: () => epoch,
    pushDelta: (_root, _dir, input) => { deltas.push(input); return true },
    pushMessage: (_root, _dir, id, text) => { messages.push({ id, text }); return true },
    log: (_root, _dir, how, text) => { logs.push({ how, text }) },
  }
  return {
    router: createSidecarStreamRouter(deps),
    deltas,
    messages,
    logs,
    setEpoch: (e) => { epoch = e },
    setTarget: (t) => { target = t },
  }
}

const start = (attemptId: string, agent: unknown = { session: { header: { id: 's1', cwd: '/r' } } }): AssistantStreamEventLike => ({
  agent,
  frame: { type: 'start', attemptId },
})
const text = (attemptId: string, t: string): AssistantStreamEventLike => ({
  frame: { type: 'chunk', attemptId, chunk: { type: 'text-delta', text: t } },
})
const finishChunk = (attemptId: string, kind: string): AssistantStreamEventLike => ({
  frame: { type: 'chunk', attemptId, chunk: { type: 'finish', reason: { kind } } },
})
const endCommitted = (attemptId: string, eventType = 'assistant/message'): AssistantStreamEventLike => ({
  frame: { type: 'end', attemptId, outcome: { kind: 'committed', eventType } },
})
const endAbandoned = (attemptId: string): AssistantStreamEventLike => ({
  frame: { type: 'end', attemptId, outcome: { kind: 'abandoned' } },
})

describe('Sidecar 流式文本路由', () => {
  test('text-delta 逐段转发；结束补 done(finish)+终帧 message（同 id、全文=累积）；非文本 chunk 不转', () => {
    const s = setup()
    s.router.handle(start('a1'))
    s.router.handle(text('a1', '你好'))
    s.router.handle({ frame: { type: 'chunk', attemptId: 'a1', chunk: { type: 'reasoning-delta', text: '思考' } } })
    s.router.handle({ frame: { type: 'chunk', attemptId: 'a1', chunk: { type: 'tool-call-delta', text: '{"x":1}' } } })
    s.router.handle(text('a1', '，世界'))
    s.router.handle(finishChunk('a1', 'stop'))
    s.router.handle(endCommitted('a1'))
    expect(s.deltas).toEqual([
      { id: 'a1', delta: '你好', done: false },
      { id: 'a1', delta: '，世界', done: false },
      { id: 'a1', delta: '', done: true, finish: 'stop' },
    ])
    expect(s.messages).toEqual([{ id: 'a1', text: '你好，世界' }])
    expect(s.logs.map((l) => l.how)).toEqual(['stream-start', 'stream-end'])
    expect(s.logs[1]!.text).toContain('finish=stop')
    expect(s.router.activeCount()).toBe(0)
  })

  test('空文本 attempt（只有 start + end）⇒ 不发 delta/done/message、不写 start/end 日志', () => {
    const s = setup()
    s.router.handle(start('a1'))
    s.router.handle(endCommitted('a1'))
    expect(s.deltas).toEqual([])
    expect(s.messages).toEqual([])
    expect(s.logs).toEqual([])
  })

  test('abandoned ⇒ finish=aborted；无 finish chunk 且 assistant/attempt ⇒ finish=error', () => {
    const s = setup()
    s.router.handle(start('a1'))
    s.router.handle(text('a1', '半截'))
    s.router.handle(endAbandoned('a1'))
    expect(s.deltas.at(-1)).toEqual({ id: 'a1', delta: '', done: true, finish: 'aborted' })
    expect(s.messages).toEqual([{ id: 'a1', text: '半截' }])

    s.router.handle(start('a2'))
    s.router.handle(text('a2', 'x'))
    s.router.handle(endCommitted('a2', 'assistant/attempt'))
    expect(s.deltas.at(-1)).toEqual({ id: 'a2', delta: '', done: true, finish: 'error' })
  })

  test('未订阅（epoch=null）⇒ 一帧不发', () => {
    const s = setup({ epoch: null })
    s.router.handle(start('a1'))
    s.router.handle(text('a1', 'hi'))
    s.router.handle(endCommitted('a1'))
    expect(s.deltas).toEqual([])
    expect(s.messages).toEqual([])
    expect(s.logs).toEqual([])
  })

  test('流中途 epoch 变化（sidecar 重启/重新订阅）⇒ 丢弃当前流，不补 done/message', () => {
    const s = setup()
    s.router.handle(start('a1'))
    s.router.handle(text('a1', '前半'))
    s.setEpoch(2)
    s.router.handle(text('a1', '后半'))
    s.router.handle(endCommitted('a1'))
    expect(s.deltas).toEqual([{ id: 'a1', delta: '前半', done: false }])
    expect(s.messages).toEqual([])
    expect(s.router.activeCount()).toBe(0)
  })

  test('上一个 attempt 未收 end 又来 start ⇒ 防御性收尾旧流（finish=aborted），新流继续', () => {
    const s = setup()
    s.router.handle(start('a1'))
    s.router.handle(text('a1', '旧'))
    s.router.handle(start('a2'))
    expect(s.deltas).toContainEqual({ id: 'a1', delta: '', done: true, finish: 'aborted' })
    expect(s.messages).toContainEqual({ id: 'a1', text: '旧' })
    s.router.handle(text('a2', '新'))
    s.router.handle(endCommitted('a2'))
    expect(s.messages.at(-1)).toEqual({ id: 'a2', text: '新' })
  })

  test('未绑定轨迹（resolveTarget=null）⇒ 忽略；错 id 的 chunk/end 不影响当前流', () => {
    const s = setup()
    s.setTarget(null)
    s.router.handle(start('a1'))
    s.router.handle(text('a1', 'x'))
    expect(s.deltas).toEqual([])
    s.setTarget(TARGET)
    s.router.handle(start('a2'))
    s.router.handle(text('a2', '好'))
    s.router.handle(text('other', '不该进'))
    s.router.handle(endCommitted('other'))
    s.router.handle(endCommitted('a2'))
    expect(s.deltas).toEqual([
      { id: 'a2', delta: '好', done: false },
      { id: 'a2', delta: '', done: true, finish: 'stop' },
    ])
    expect(s.messages).toEqual([{ id: 'a2', text: '好' }])
  })

  test('finish chunk 的 kind 原样透传（tool-calls / max-tokens）', () => {
    const s = setup()
    for (const kind of ['tool-calls', 'max-tokens']) {
      const id = `a-${kind}`
      s.router.handle(start(id))
      s.router.handle(text(id, 't'))
      s.router.handle(finishChunk(id, kind))
      s.router.handle(endCommitted(id))
      expect(s.deltas.at(-1)).toEqual({ id, delta: '', done: true, finish: kind })
    }
  })
})
