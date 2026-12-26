import { EventEmitter } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { withTempCcc } from './helpers/temp-dir.js'
import {
  __resetSidecarsForTest,
  __setSidecarManagerDepsForTest,
  disposeSidecars,
  listSidecarTrajectories,
  reconcileSidecars,
  sendSidecarStreamDelta,
  sendSidecarStreamMessage,
  sendSidecarMessage,
  sidecarDeltaEpoch,
  sidecarFilePath,
  sidecarStatus,
  type SidecarChildLike,
  type SidecarInjectDeliver,
  type SidecarInjectInput,
  type SidecarSpawner,
} from '../src/sidecar/manager.js'

interface FakeChild {
  child: SidecarChildLike
  writes: string[]
  emitLine: (line: string) => void
  emitExit: (code: number | null, signal?: string | null) => void
  wasKilled: () => boolean
}

function makeFakeChild(pid: number): FakeChild {
  const ee = new EventEmitter()
  const stdout = new EventEmitter()
  const stderr = new EventEmitter()
  const writes: string[] = []
  let killed = false
  const child = {
    pid,
    stdin: { write: (s: string) => { writes.push(s); return true } },
    stdout,
    stderr,
    on: (ev: string, listener: (...args: unknown[]) => void) => ee.on(ev, listener),
    kill: () => { killed = true; return true },
  } as unknown as SidecarChildLike
  return {
    child,
    writes,
    emitLine: (line: string) => { stdout.emit('data', `${line}\n`) },
    emitExit: (code: number | null, signal: string | null = null) => { ee.emit('exit', code, signal) },
    wasKilled: () => killed,
  }
}

let children: FakeChild[] = []
let spawnCalls: Array<{ cmd: string; args: readonly string[]; env: NodeJS.ProcessEnv }> = []
let deliverCalls: SidecarInjectInput[] = []
let nextDeliverResult: { ok: boolean; detail: string; how?: string; notReady?: boolean } = { ok: true, detail: 'ok', how: 'steer' }
const deliver: SidecarInjectDeliver = async (input) => {
  deliverCalls.push(input)
  return nextDeliverResult
}

const spawner: SidecarSpawner = async (cmd, args, env) => {
  spawnCalls.push({ cmd, args, env })
  const c = makeFakeChild(4000 + children.length)
  children.push(c)
  return { child: c.child }
}

beforeEach(() => {
  __resetSidecarsForTest()
  children = []
  spawnCalls = []
  deliverCalls = []
  nextDeliverResult = { ok: true, detail: 'ok', how: 'steer' }
  __setSidecarManagerDepsForTest({
    spawner,
    runnerPath: () => '/fake/sidecar-runner.js',
    selfHost: () => 'host-a',
    now: () => Date.now(),
  })
})

afterEach(() => {
  __resetSidecarsForTest()
  vi.useRealTimers()
})

const DIR = '2026-01-01--S1--x'

function setup(t: { write: (rel: string, content: string) => string }, opts: { bind?: string; content?: string; file?: boolean } = {}): string {
  t.write(`AGENT_SESSIONS/${DIR}/SESSION.md`, '# x\n')
  t.write(`AGENT_SESSIONS/${DIR}/cro-host-binding`, `${opts.bind ?? 'host-a'}\n`)
  if (opts.file !== false) t.write(`AGENT_SESSIONS/${DIR}/sidecar.ts`, opts.content ?? 'export default () => {}\n')
  return DIR
}

async function tick(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('Sidecar 扫描', () => {
  test('listSidecarTrajectories：只列有 sidecar.ts 的轨迹（跳过 _ / . 前缀）', async () => {
    await withTempCcc(async (t) => {
      setup(t)
      t.write('AGENT_SESSIONS/_archived/2026-01-01--S2--y/sidecar.ts', 'x')
      t.write('AGENT_SESSIONS/2026-01-01--S3--z/SESSION.md', 'x')
      expect(listSidecarTrajectories(t.path)).toEqual([DIR])
    })
  })

  test('sidecarFilePath 在根内；带逃逸的 dirName 抛错', () => {
    expect(sidecarFilePath('/root', DIR)).toContain(DIR)
    expect(() => sidecarFilePath('/root', '../../x')).toThrow()
  })
})

describe('Sidecar 生命周期（对账）', () => {
  test('文件在 ⇒ 起进程、写 hello（含 dirName/cccRoot/accVersion）', async () => {
    await withTempCcc(async (t) => {
      setup(t)
      const log: string[] = []
      await reconcileSidecars(t.path, deliver, log)
      expect(spawnCalls).toHaveLength(1)
      expect(spawnCalls[0]!.args[0]).toBe('/fake/sidecar-runner.js')
      expect(spawnCalls[0]!.args[1]).toBe(sidecarFilePath(t.path, DIR))
      expect(spawnCalls[0]!.env.SIDECAR_DIR).toBe(DIR)
      expect(children[0]!.writes.map((w) => JSON.parse(w).type)).toContain('hello')
      expect(log.join('\n')).toContain(`sidecar ${DIR} → 启动`)
      expect(sidecarStatus(t.path, DIR)).toMatchObject({ file: true, running: true, pid: 4000 })
    })
  })

  test('机器绑定未通过 ⇒ 不起进程；日志只记一次', async () => {
    await withTempCcc(async (t) => {
      setup(t, { bind: 'host-b' })
      const log1: string[] = []
      await reconcileSidecars(t.path, deliver, log1)
      expect(spawnCalls).toHaveLength(0)
      expect(log1.join('\n')).toContain('机器绑定未通过')
      const log2: string[] = []
      await reconcileSidecars(t.path, deliver, log2)
      expect(log2).toHaveLength(0)
      expect(sidecarStatus(t.path, DIR).host.allowed).toBe(false)
    })
  })

  test('文件删掉 ⇒ 停进程；status 不再 running；send ⇒ SIDECAR_NOT_CONNECTED', async () => {
    await withTempCcc(async (t) => {
      setup(t)
      await reconcileSidecars(t.path, deliver, [])
      const child = children[0]!
      const p = sidecarFilePath(t.path, DIR)
      expect(existsSync(p)).toBe(true)
      // TempDir 没有删除 API ⇒ 用 node:fs rmSync 真删
      const { rmSync } = await import('node:fs')
      rmSync(p)
      await reconcileSidecars(t.path, deliver, [])
      expect(child.wasKilled()).toBe(true)
      expect(sidecarStatus(t.path, DIR).running).toBe(false)
      const r = sendSidecarMessage(t.path, DIR, 'hello')
      expect(r).toMatchObject({ ok: false, code: 'SIDECAR_NOT_CONNECTED' })
    })
  })

  test('文件内容变化 ⇒ 停旧起新', async () => {
    await withTempCcc(async (t) => {
      setup(t, { content: 'export default () => {}\n' })
      await reconcileSidecars(t.path, deliver, [])
      const old = children[0]!
      t.write(`AGENT_SESSIONS/${DIR}/sidecar.ts`, 'export default () => { /* changed */ }\n')
      const log: string[] = []
      await reconcileSidecars(t.path, deliver, log)
      expect(old.wasKilled()).toBe(true)
      expect(children).toHaveLength(2)
      expect(log.join('\n')).toContain('文件变化，重启')
    })
  })

  test('send ⇒ 写 message 帧；status 报 running/pid/restarts', async () => {
    await withTempCcc(async (t) => {
      setup(t)
      await reconcileSidecars(t.path, deliver, [])
      const r = sendSidecarMessage(t.path, DIR, 'hello sidecar')
      expect(r.ok).toBe(true)
      const frames = children[0]!.writes.map((w) => JSON.parse(w) as { type: string; text?: string; id?: string })
      const msg = frames.find((f) => f.type === 'message')
      expect(msg).toMatchObject({ type: 'message', text: 'hello sidecar' })
      expect(msg?.id).toBeTruthy()
      const st = sidecarStatus(t.path, DIR)
      expect(st).toMatchObject({ file: true, running: true, pid: 4000, restarts: 0, gaveUp: false })
    })
  })

  test('send 空文本 / 无绑定 的失败码', async () => {
    await withTempCcc(async (t) => {
      setup(t)
      expect(sendSidecarMessage(t.path, DIR, '   ')).toMatchObject({ ok: false, code: 'SIDECAR_EMPTY_TEXT' })
      expect(sendSidecarMessage(t.path, 'no-such-dir', 'hi')).toMatchObject({ ok: false, code: 'SIDECAR_NOT_CONNECTED' })
    })
  })
})

describe('Sidecar 注入（child → ACC）', () => {
  test('inject ⇒ 调用 deliver（缺省 wake-now）、回 ack、写日志', async () => {
    await withTempCcc(async (t) => {
      setup(t)
      await reconcileSidecars(t.path, deliver, [])
      children[0]!.emitLine(JSON.stringify({ v: 1, type: 'inject', id: 'i1', text: 'hello', reason: 'r' }))
      await tick()
      expect(deliverCalls).toHaveLength(1)
      expect(deliverCalls[0]).toMatchObject({ text: 'hello', reason: 'r', delivery: 'wake-now' })
      const acks = children[0]!.writes
        .map((w) => JSON.parse(w) as { type: string; id?: string; ok?: boolean; how?: string })
        .filter((f) => f.type === 'ack')
      expect(acks).toEqual([expect.objectContaining({ id: 'i1', ok: true, how: 'steer' })])
      const log = readFileSync(t.join(`AGENT_SESSIONS/${DIR}/sidecar-log.log`), 'utf-8')
      expect(log).toContain('reason=r')
    })
  })

  test('同 id 重复 ⇒ 不再投递，重发缓存 ack', async () => {
    await withTempCcc(async (t) => {
      setup(t)
      await reconcileSidecars(t.path, deliver, [])
      const line = JSON.stringify({ v: 1, type: 'inject', id: 'dup', text: 'hello' })
      children[0]!.emitLine(line)
      await tick()
      children[0]!.emitLine(line)
      await tick()
      expect(deliverCalls).toHaveLength(1)
      const acks = children[0]!.writes.filter((w) => JSON.parse(w).type === 'ack')
      expect(acks).toHaveLength(2)
    })
  })

  test('inject 缺 text ⇒ 回 ack ok:false，不投递，日志 error', async () => {
    await withTempCcc(async (t) => {
      setup(t)
      await reconcileSidecars(t.path, deliver, [])
      children[0]!.emitLine(JSON.stringify({ v: 1, type: 'inject', id: 'bad', text: '' }))
      await tick()
      expect(deliverCalls).toHaveLength(0)
      const acks = children[0]!.writes
        .map((w) => JSON.parse(w) as { type: string; id?: string; ok?: boolean })
        .filter((f) => f.type === 'ack')
      expect(acks[0]).toMatchObject({ id: 'bad', ok: false })
    })
  })

  test('deliver 失败 ⇒ ack ok:false 且不抛；notReady ⇒ 日志 not-ready', async () => {
    await withTempCcc(async (t) => {
      setup(t)
      await reconcileSidecars(t.path, deliver, [])
      nextDeliverResult = { ok: false, detail: '未就绪', notReady: true }
      children[0]!.emitLine(JSON.stringify({ v: 1, type: 'inject', id: 'i9', text: 'hello' }))
      await tick()
      const ack = children[0]!.writes
        .map((w) => JSON.parse(w) as { type: string; ok?: boolean; id?: string })
        .find((f) => f.type === 'ack' && f.id === 'i9')
      expect(ack).toMatchObject({ ok: false })
      const log = readFileSync(t.join(`AGENT_SESSIONS/${DIR}/sidecar-log.log`), 'utf-8')
      expect(log).toContain('not-ready')
    })
  })

  test('note 帧 ⇒ 写日志', async () => {
    await withTempCcc(async (t) => {
      setup(t)
      await reconcileSidecars(t.path, deliver, [])
      children[0]!.emitLine(JSON.stringify({ v: 1, type: 'note', text: 'just a note' }))
      await tick()
      const log = readFileSync(t.join(`AGENT_SESSIONS/${DIR}/sidecar-log.log`), 'utf-8')
      expect(log).toContain('just a note')
    })
  })
})

describe('Sidecar 流式文本订阅（child→ACC subscribe / ACC→child delta+终帧）', () => {
  test('未订阅 ⇒ epoch=null、delta/message 不写；subscribe 后写 delta；逐帧不进日志', async () => {
    await withTempCcc(async (t) => {
      setup(t)
      await reconcileSidecars(t.path, deliver, [])
      expect(sidecarDeltaEpoch(t.path, DIR)).toBeNull()
      expect(sendSidecarStreamDelta(t.path, DIR, { id: 'a1', delta: 'hi', done: false })).toBe(false)
      expect(sendSidecarStreamMessage(t.path, DIR, 'a1', 'hi')).toBe(false)

      children[0]!.emitLine(JSON.stringify({ v: 1, type: 'subscribe', events: ['delta'] }))
      expect(sidecarDeltaEpoch(t.path, DIR)).toEqual(expect.any(Number))
      expect(sendSidecarStreamDelta(t.path, DIR, { id: 'a1', delta: '你', done: false })).toBe(true)
      expect(sendSidecarStreamDelta(t.path, DIR, { id: 'a1', delta: '', done: true, finish: 'stop' })).toBe(true)
      expect(sendSidecarStreamMessage(t.path, DIR, 'a1', '你好')).toBe(true)
      const frames = children[0]!.writes
        .map((w) => JSON.parse(w) as { type: string; id?: string; delta?: string; done?: boolean; finish?: string; text?: string })
        .filter((f) => f.type === 'delta' || (f.type === 'message' && f.id === 'a1'))
      expect(frames).toEqual([
        { v: 1, type: 'delta', id: 'a1', delta: '你', done: false },
        { v: 1, type: 'delta', id: 'a1', delta: '', done: true, finish: 'stop' },
        expect.objectContaining({ v: 1, type: 'message', id: 'a1', text: '你好' }),
      ])
      const log = readFileSync(t.join(`AGENT_SESSIONS/${DIR}/sidecar-log.log`), 'utf-8')
      expect(log).toContain('subscribe')
      // 逐帧日志：delta 文本「你」「你好」不在 sidecar-log（只有 subscribe note）
      expect(log).not.toContain('你')
      expect(log).not.toContain('你好')
    })
  })

  test('child 重启后订阅态清零（需重新 subscribe 才有 epoch）', async () => {
    await withTempCcc(async (t) => {
      setup(t)
      await reconcileSidecars(t.path, deliver, [])
      children[0]!.emitLine(JSON.stringify({ v: 1, type: 'subscribe', events: ['delta'] }))
      const epoch1 = sidecarDeltaEpoch(t.path, DIR)
      expect(epoch1).toEqual(expect.any(Number))
      children[0]!.emitExit(1)
      expect(sidecarDeltaEpoch(t.path, DIR)).toBeNull()
      t.write(`AGENT_SESSIONS/${DIR}/sidecar.ts`, 'export default () => { /* changed */ }\n')
      await reconcileSidecars(t.path, deliver, [])
      expect(sidecarDeltaEpoch(t.path, DIR)).toBeNull()
      children[children.length - 1]!.emitLine(JSON.stringify({ v: 1, type: 'subscribe', events: ['delta'] }))
      const epoch2 = sidecarDeltaEpoch(t.path, DIR)
      expect(epoch2).toEqual(expect.any(Number))
      expect(epoch2).not.toBe(epoch1)
    })
  })
})

describe('Sidecar 退出 / 退避 / 放弃', () => {
  test('早退 ⇒ 退避后重启；reconcile 也能补起', async () => {
    vi.useFakeTimers()
    await withTempCcc(async (t) => {
      setup(t)
      await reconcileSidecars(t.path, deliver, [])
      expect(children).toHaveLength(1)
      children[0]!.emitExit(1)
      await vi.advanceTimersByTimeAsync(1000)
      expect(children).toHaveLength(2)
      expect(sidecarStatus(t.path, DIR).restarts).toBe(1)
    })
  })

  test('连续 5 次早退 ⇒ 放弃重启并投递机械通知；改文件后允许再起', async () => {
    vi.useFakeTimers()
    await withTempCcc(async (t) => {
      setup(t)
      await reconcileSidecars(t.path, deliver, [])
      for (let i = 0; i < 5; i++) {
        const cur = children[children.length - 1]!
        cur.emitExit(1)
        if (i < 4) await vi.advanceTimersByTimeAsync(1000 * 2 ** i)
      }
      expect(sidecarStatus(t.path, DIR).gaveUp).toBe(true)
      expect(deliverCalls.some((c) => c.notice === true)).toBe(true)
      await reconcileSidecars(t.path, deliver, [])
      expect(children).toHaveLength(5)
      t.write(`AGENT_SESSIONS/${DIR}/sidecar.ts`, 'export default () => { /* fixed */ }\n')
      await reconcileSidecars(t.path, deliver, [])
      expect(children).toHaveLength(6)
      expect(sidecarStatus(t.path, DIR).gaveUp).toBe(false)
    })
  })

  test('disposeSidecars ⇒ 全部 kill 并清表', async () => {
    await withTempCcc(async (t) => {
      setup(t)
      await reconcileSidecars(t.path, deliver, [])
      disposeSidecars()
      expect(children[0]!.wasKilled()).toBe(true)
      expect(sidecarStatus(t.path, DIR).running).toBe(false)
    })
  })
})
