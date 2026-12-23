import { EventEmitter } from 'node:events'
import { describe, expect, test } from 'vitest'
import { planSerenityCommand } from '../src/tools/serenity-bash/plan.js'
import { checkCommandWhitelistEntry } from '../src/tools/serenity-bash/plan.js'
import { SIDECAR_CAPABILITY } from '../src/tools/sidecar.js'
import {
  __resetSidecarsForTest,
  __setSidecarManagerDepsForTest,
  reconcileSidecars,
  type SidecarChildLike,
  type SidecarInjectDeliver,
} from '../src/sidecar/manager.js'
import { withTempCcc } from './helpers/temp-dir.js'

const DIR = '2026-01-01--S1--x'
const SESSION_ID = 'sess-1'

function execFor(cwd: string, sessionId = SESSION_ID): unknown {
  return { agent: { session: { header: { id: sessionId, cwd } } } }
}

describe('sidecar 命令规划', () => {
  test('status / send <text> 规划成功；send 多词拼正文', () => {
    const s = planSerenityCommand('sidecar', ['status'])
    expect(s.ok).toBe(true)
    if (s.ok) expect(s.plan).toMatchObject({ command: 'sidecar', args: { action: 'status' }, subcommand: 'status' })
    const send = planSerenityCommand('sidecar', ['send', 'hello', 'world'])
    expect(send.ok).toBe(true)
    if (send.ok) expect(send.plan.args).toEqual({ action: 'send', text: 'hello world' })
  })

  test('缺 action / 未知 action / status 多余参数 / send 空文本 ⇒ 失败', () => {
    expect(planSerenityCommand('sidecar', []).ok).toBe(false)
    expect(planSerenityCommand('sidecar', ['bogus']).ok).toBe(false)
    expect(planSerenityCommand('sidecar', ['status', 'x']).ok).toBe(false)
    expect(planSerenityCommand('sidecar', ['send']).ok).toBe(false)
  })

  test('guide 规划成功；guide 多余参数失败；guide 不需要轨迹绑定', async () => {
    const g = planSerenityCommand('sidecar', ['guide'])
    expect(g.ok).toBe(true)
    if (g.ok) expect(g.plan).toMatchObject({ command: 'sidecar', args: { action: 'guide' }, subcommand: 'guide' })
    expect(planSerenityCommand('sidecar', ['guide', 'x']).ok).toBe(false)
    await withTempCcc(async (t) => {
      const out = (await SIDECAR_CAPABILITY.run(
        { action: 'guide' },
        { root: t.path, exec: execFor(t.path, 'unbound') as never, ctx: {} as never },
      )) as { ok: boolean; guide: string }
      expect(out.ok).toBe(true)
      expect(out.guide).toContain('Sidecar 机械边舱编写指南')
      expect(out.guide).toContain('channel.onMessage')
      expect(out.guide).toContain('channel.inject')
      expect(out.guide).toContain('channel.note')
      expect(out.guide).toContain('SIDECAR_NOT_CONNECTED')
      expect(out.guide).toContain('wake-now')
      expect(out.guide).toContain('sidecar.ts')
    })
  })

  test('白名单条目：sidecar status/send 合法，sidecar bogus 非法', () => {
    expect(checkCommandWhitelistEntry('sidecar status')).toBeNull()
    expect(checkCommandWhitelistEntry('sidecar send')).toBeNull()
    expect(checkCommandWhitelistEntry('sidecar guide')).toBeNull()
    expect(checkCommandWhitelistEntry('sidecar bogus')).not.toBeNull()
  })
})

describe('sidecar 能力壳', () => {
  test('status：返回本轨迹状态（未启动 running:false，file:true）', async () => {
    await withTempCcc(async (t) => {
      t.write(`AGENT_SESSIONS/${DIR}/SESSION.md`, '# x\n')
      t.write(`AGENT_SESSIONS/${DIR}/sidecar.ts`, 'export default () => {}\n')
      t.write(`AGENT_SESSIONS/${DIR}/cro-host-binding`, 'host-x\n')
      t.write(
        `AGENT_SESSIONS/${DIR}/current.dsh_session_bind`,
        JSON.stringify({ sessionId: SESSION_ID, at: 1, action: 'activate' }),
      )
      const out = (await SIDECAR_CAPABILITY.run(
        { action: 'status' },
        { root: t.path, exec: execFor(t.path) as never, ctx: {} as never },
      )) as { ok: boolean; dirName: string; file: boolean; running: boolean }
      expect(out).toMatchObject({ ok: true, dirName: DIR, file: true, running: false })
    })
  })

  test('未绑定轨迹 / 未知 action ⇒ 明确错误', async () => {
    await withTempCcc(async (t) => {
      expect(() =>
        SIDECAR_CAPABILITY.run({ action: 'status' }, { root: t.path, exec: execFor(t.path, 'other') as never, ctx: {} as never }),
      ).toThrow(/SIDECAR_NO_TRAJECTORY/)
      expect(() =>
        SIDECAR_CAPABILITY.run({ action: 'bogus' }, { root: t.path, exec: execFor(t.path) as never, ctx: {} as never }),
      ).toThrow(/SIDECAR_UNKNOWN_ACTION/)
    })
  })

  test('send：无连接 ⇒ SIDECAR_NOT_CONNECTED；有连接 ⇒ 写入 message 帧', async () => {
    await withTempCcc(async (t) => {
      t.write(`AGENT_SESSIONS/${DIR}/SESSION.md`, '# x\n')
      t.write(`AGENT_SESSIONS/${DIR}/sidecar.ts`, 'export default () => {}\n')
      t.write(`AGENT_SESSIONS/${DIR}/cro-host-binding`, 'host-x\n')
      t.write(
        `AGENT_SESSIONS/${DIR}/current.dsh_session_bind`,
        JSON.stringify({ sessionId: SESSION_ID, at: 1, action: 'activate' }),
      )
      expect(() =>
        SIDECAR_CAPABILITY.run({ action: 'send', text: 'hi' }, { root: t.path, exec: execFor(t.path) as never, ctx: {} as never }),
      ).toThrow(/SIDECAR_NOT_CONNECTED/)

      const stdout = new EventEmitter()
      const writes: string[] = []
      const child = {
        pid: 99,
        stdin: { write: (s: string) => { writes.push(s); return true } },
        stdout,
        stderr: new EventEmitter(),
        on: () => undefined,
        kill: () => true,
      } as unknown as SidecarChildLike
      __setSidecarManagerDepsForTest({
        spawner: async () => ({ child }),
        runnerPath: () => '/fake/sidecar-runner.js',
        selfHost: () => 'host-x',
      })
      const deliver: SidecarInjectDeliver = async () => ({ ok: true, detail: 'x' })
      try {
        await reconcileSidecars(t.path, deliver, [])
        const ok = (await SIDECAR_CAPABILITY.run(
          { action: 'send', text: 'hello' },
          { root: t.path, exec: execFor(t.path) as never, ctx: {} as never },
        )) as { ok: boolean; detail: string }
        expect(ok.ok).toBe(true)
        expect(writes.map((w) => JSON.parse(w) as { type: string; text?: string })).toContainEqual(
          expect.objectContaining({ type: 'message', text: 'hello' }),
        )
      } finally {
        __resetSidecarsForTest()
      }
    })
  })
})
