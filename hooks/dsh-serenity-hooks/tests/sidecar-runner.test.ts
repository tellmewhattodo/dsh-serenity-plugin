import { describe, expect, test } from 'vitest'
import { createSidecarChannel, runSidecarProgram, type SidecarIncomingMessage } from '../src/sidecar/runner-core.js'

describe('Sidecar channel（子进程侧）', () => {
  test('onMessage：handleLine 收到 message 帧时分发给处理函数（可注销）', () => {
    const out: string[] = []
    const rt = createSidecarChannel({ write: (s) => out.push(s) })
    const got: SidecarIncomingMessage[] = []
    const off = rt.channel.onMessage((m) => got.push(m))
    rt.handleLine(JSON.stringify({ v: 1, type: 'message', id: 'm1', text: 'hi', ts: 't' }))
    expect(got).toEqual([{ id: 'm1', text: 'hi', ts: 't' }])
    off()
    rt.handleLine(JSON.stringify({ v: 1, type: 'message', id: 'm2', text: 'hi2', ts: 't' }))
    expect(got).toHaveLength(1)
  })

  test('onDelta：注册时写 subscribe 帧；handleLine 收到 delta 帧分发给处理函数（可注销）；message 不进 onDelta', () => {
    const out: string[] = []
    const rt = createSidecarChannel({ write: (s) => out.push(s) })
    const got: Array<{ id: string; delta: string; done: boolean; finish?: string }> = []
    const off = rt.channel.onDelta((e) => got.push(e))
    expect(JSON.parse(out[0]!)).toEqual({ v: 1, type: 'subscribe', events: ['delta'] })
    rt.handleLine(JSON.stringify({ v: 1, type: 'delta', id: 'a1', delta: '你', done: false }))
    rt.handleLine(JSON.stringify({ v: 1, type: 'delta', id: 'a1', delta: '', done: true, finish: 'stop' }))
    rt.handleLine(JSON.stringify({ v: 1, type: 'message', id: 'm1', text: '全文', ts: 't' }))
    expect(got).toEqual([
      { id: 'a1', delta: '你', done: false },
      { id: 'a1', delta: '', done: true, finish: 'stop' },
    ])
    off()
    rt.handleLine(JSON.stringify({ v: 1, type: 'delta', id: 'a2', delta: 'x', done: false }))
    expect(got).toHaveLength(2)
  })

  test('inject：写一帧 inject 并等 ack（resolve 结果）', async () => {
    const out: string[] = []
    const rt = createSidecarChannel({ write: (s) => out.push(s) })
    const p = rt.channel.inject({ text: 'hello', reason: 'r' })
    expect(out).toHaveLength(1)
    const frame = JSON.parse(out[0]!) as { v: number; type: string; id: string; text: string; reason?: string }
    expect(frame).toMatchObject({ v: 1, type: 'inject', text: 'hello', reason: 'r' })
    rt.handleLine(JSON.stringify({ v: 1, type: 'ack', id: frame.id, ok: true, how: 'steer' }))
    await expect(p).resolves.toEqual({ ok: true, how: 'steer' })
  })

  test('inject：超时 ⇒ ok:false（不挂死）', async () => {
    const rt = createSidecarChannel({ write: () => {}, ackTimeoutMs: 10 })
    const r = await rt.channel.inject({ text: 'x' })
    expect(r.ok).toBe(false)
    expect(r.detail).toContain('timeout')
  })

  test('inject：空 text ⇒ reject', async () => {
    const rt = createSidecarChannel({ write: () => {} })
    await expect(rt.channel.inject({ text: '  ' })).rejects.toThrow()
  })

  test('inject：write 抛错 ⇒ ok:false', async () => {
    const rt = createSidecarChannel({
      write: () => { throw new Error('boom') },
    })
    const r = await rt.channel.inject({ text: 'x' })
    expect(r).toEqual({ ok: false, detail: 'write failed: boom' })
  })

  test('note：写 note 帧；空文本忽略', () => {
    const out: string[] = []
    const rt = createSidecarChannel({ write: (s) => out.push(s) })
    rt.channel.note('hello')
    rt.channel.note('   ')
    expect(out).toHaveLength(1)
    expect(JSON.parse(out[0]!)).toEqual({ v: 1, type: 'note', text: 'hello' })
  })

  test('协议错误回调（坏行）；未知帧忽略', () => {
    const errs: string[] = []
    const rt = createSidecarChannel({ write: () => {}, onProtocolError: (m) => errs.push(m) })
    rt.handleLine('{bad json')
    rt.handleLine(JSON.stringify({ v: 1, type: 'hello', dirName: 'd', cccRoot: '/r', accVersion: '1' }))
    expect(errs).toHaveLength(1)
    expect(errs[0]).toContain('sidecar-bad-json')
  })

  test('ack 未知 id 忽略', () => {
    const rt = createSidecarChannel({ write: () => {} })
    expect(() => rt.handleLine(JSON.stringify({ v: 1, type: 'ack', id: 'nope', ok: true }))).not.toThrow()
  })
})

describe('runSidecarProgram（加载 sidecar.ts 并调用默认导出）', () => {
  const channel = createSidecarChannel({ write: () => {} }).channel

  test('缺路径参数 / 文件不存在 / 加载失败 / 非函数默认导出 / 抛错 ⇒ fail', async () => {
    const fails: string[] = []
    const depsBase = { exists: () => true, loadModule: async () => ({}), channel, fail: (m: string) => fails.push(m) }
    expect(await runSidecarProgram({ ...depsBase, argv: ['n', 'e'] })).toBe(false)
    expect(fails[0]).toContain('缺少 sidecar 文件路径参数')
    expect(await runSidecarProgram({ ...depsBase, argv: ['n', 'e', '/x.ts'], exists: () => false })).toBe(false)
    expect(fails[1]).toContain('不存在')

    const loadFail = { ...depsBase, argv: ['n', 'e', '/x.ts'], loadModule: async () => { throw new Error('load-x') } }
    expect(await runSidecarProgram(loadFail)).toBe(false)
    expect(fails[2]).toContain('加载失败')

    expect(await runSidecarProgram({ ...depsBase, argv: ['n', 'e', '/x.ts'], loadModule: async () => ({ default: 42 }) })).toBe(false)
    expect(fails[3]).toContain('export default')

    const thrower = { ...depsBase, argv: ['n', 'e', '/x.ts'], loadModule: async () => ({ default: () => { throw new Error('boom-throw') } }) }
    expect(await runSidecarProgram(thrower)).toBe(false)
    expect(fails[4]).toContain('boom-throw')
  })

  test('成功：调用默认导出且传入 channel', async () => {
    let saw: unknown
    const ok = await runSidecarProgram({
      argv: ['n', 'e', '/x.ts'],
      exists: () => true,
      loadModule: async () => ({ default: ({ channel: c }: { channel: unknown }) => { saw = c } }),
      channel,
      fail: () => {},
    })
    expect(ok).toBe(true)
    expect(saw).toBe(channel)
  })
})
