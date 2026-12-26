import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { makeTempDir, withTempCcc, type TempDir } from './helpers/temp-dir.js'
import { checkCommandWhitelistEntry, planSerenityCommand } from '../src/tools/serenity-bash/plan.js'
import { RELAY_CAPABILITY } from '../src/tools/relay.js'

const DIR = '2026-01-01--S1--x'
const SESSION_ID = 'sess-1'

function execFor(cwd: string, sessionId = SESSION_ID): unknown {
  return { agent: { session: { header: { id: sessionId, cwd } } } }
}

let cfgTmp: TempDir | null = null
let cfgDir = ''
const prevCfg = process.env.SERENITY_HOOKS_CONFIG

function setRelayConfig(enabled: boolean): void {
  writeFileSync(join(cfgDir, 'serenity-hooks.json'), JSON.stringify({ relay: { enabled, port: 0 } }))
}

beforeEach(() => {
  cfgTmp = makeTempDir('relay-cmd-')
  cfgDir = cfgTmp.path
  process.env.SERENITY_HOOKS_CONFIG = join(cfgDir, 'serenity-hooks.json')
  setRelayConfig(true)
})

afterEach(() => {
  if (prevCfg === undefined) delete process.env.SERENITY_HOOKS_CONFIG
  else process.env.SERENITY_HOOKS_CONFIG = prevCfg
  cfgTmp?.cleanup()
  cfgTmp = null
})

function bindSession(t: { write: (rel: string, c: string) => string }, dir = DIR): void {
  t.write(`AGENT_SESSIONS/${dir}/SESSION.md`, '# x\n')
  t.write(
    `AGENT_SESSIONS/${dir}/current.dsh_session_bind`,
    JSON.stringify({ sessionId: SESSION_ID, at: 1, action: 'activate' }),
  )
}

async function runCmd(args: Record<string, unknown>, t: { path: string; write: (rel: string, c: string) => string }, sessionId = SESSION_ID): Promise<unknown> {
  return await RELAY_CAPABILITY.run(args, { root: t.path, exec: execFor(t.path, sessionId) as never, ctx: {} as never })
}

describe('relay 命令规划', () => {
  test('各动作规划成功', () => {
    const status = planSerenityCommand('relay', ['status'])
    expect(status.ok && status.plan.args).toEqual({ action: 'status' })
    const peers = planSerenityCommand('relay', ['peers'])
    expect(peers.ok).toBe(true)
    const guide = planSerenityCommand('relay', ['guide'])
    expect(guide.ok).toBe(true)
    const inbox = planSerenityCommand('relay', ['inbox', '--peer', 'card-1'])
    expect(inbox.ok && inbox.plan.args).toEqual({ action: 'inbox', peer: 'card-1' })
    const sendText = planSerenityCommand('relay', ['send', '--to', 'card-1', '--text', 'hello', '--meta', '{"a":1}', '--content-type', 'text/plain', '--item-id', 'it-1'])
    expect(sendText.ok).toBe(true)
    if (sendText.ok) {
      expect(sendText.plan).toMatchObject({
        command: 'relay',
        subcommand: 'send',
        writeAction: 'relay send',
        args: { action: 'send', to: 'card-1', text: 'hello', meta: '{"a":1}', contentType: 'text/plain', itemId: 'it-1' },
        guardPaths: [],
      })
    }
    const sendFile = planSerenityCommand('relay', ['send', '--to', 'card-1', '--file', 'a/b.bin'])
    expect(sendFile.ok).toBe(true)
    if (sendFile.ok) expect(sendFile.plan.guardPaths).toEqual(['a/b.bin'])
    const peerAdd = planSerenityCommand('relay', ['peer', 'add', 'card-1', '--name', 'Card', '--owner', 'yh'])
    expect(peerAdd.ok).toBe(true)
    if (peerAdd.ok) {
      expect(peerAdd.plan).toMatchObject({
        subcommand: 'peer add',
        writeAction: 'relay peer add',
        args: { action: 'peer', subaction: 'add', peerId: 'card-1', name: 'Card', owner: 'yh' },
      })
    }
    const peerList = planSerenityCommand('relay', ['peer', 'list'])
    expect(peerList.ok && peerList.plan.args).toMatchObject({ action: 'peer', subaction: 'list' })
    const peerDefault = planSerenityCommand('relay', ['peer'])
    expect(peerDefault.ok && peerDefault.plan.args).toMatchObject({ action: 'peer', subaction: 'list' })
    const revoke = planSerenityCommand('relay', ['peer', 'revoke', 'card-1'])
    expect(revoke.ok).toBe(true)
    if (revoke.ok) expect(revoke.plan.writeAction).toBe('relay peer revoke')
    const rotate = planSerenityCommand('relay', ['peer', 'rotate', 'card-1'])
    expect(rotate.ok && rotate.plan.writeAction).toBe('relay peer rotate')
    const bind = planSerenityCommand('relay', ['bind', 'card-1', '--trajectory', DIR])
    expect(bind.ok).toBe(true)
    if (bind.ok) expect(bind.plan).toMatchObject({ subcommand: 'bind', writeAction: 'relay bind', args: { action: 'bind', peerId: 'card-1', trajectory: DIR } })
    const unbind = planSerenityCommand('relay', ['unbind', 'card-1', '--trajectory', DIR])
    expect(unbind.ok).toBe(true)
    if (unbind.ok) expect(unbind.plan).toMatchObject({ subcommand: 'unbind', writeAction: 'relay unbind', args: { action: 'unbind', peerId: 'card-1', trajectory: DIR } })
  })

  test('规划错误路径', () => {
    expect(planSerenityCommand('relay', []).ok).toBe(false)
    expect(planSerenityCommand('relay', ['bogus']).ok).toBe(false)
    expect(planSerenityCommand('relay', ['status', 'x']).ok).toBe(false)
    expect(planSerenityCommand('relay', ['status', '--to', 'x']).ok).toBe(false)
    expect(planSerenityCommand('relay', ['inbox', 'x']).ok).toBe(false)
    expect(planSerenityCommand('relay', ['inbox', '--to', 'x']).ok).toBe(false)
    expect(planSerenityCommand('relay', ['send']).ok).toBe(false)
    expect(planSerenityCommand('relay', ['send', '--to', 'p']).ok).toBe(false)
    expect(planSerenityCommand('relay', ['send', '--to', 'p', '--file', 'a', '--text', 'b']).ok).toBe(false)
    expect(planSerenityCommand('relay', ['send', '--text', 'x']).ok).toBe(false)
    expect(planSerenityCommand('relay', ['send', '--to', 'p', '--text', 'x', 'extra']).ok).toBe(false)
    expect(planSerenityCommand('relay', ['send', '--to', 'p', '--text', 'x', '--bogus', 'y']).ok).toBe(false)
    expect(planSerenityCommand('relay', ['peer', 'add']).ok).toBe(false)
    expect(planSerenityCommand('relay', ['peer', 'add', 'p', '--to', 'x']).ok).toBe(false)
    expect(planSerenityCommand('relay', ['peer', 'list', 'p']).ok).toBe(false)
    expect(planSerenityCommand('relay', ['peer', 'list', '--name', 'x']).ok).toBe(false)
    expect(planSerenityCommand('relay', ['peer', 'bogus', 'p']).ok).toBe(false)
    expect(planSerenityCommand('relay', ['bind', 'p']).ok).toBe(false)
    expect(planSerenityCommand('relay', ['bind', 'p', '--trajectory', DIR, '--name', 'x']).ok).toBe(false)
    expect(planSerenityCommand('relay', ['unbind']).ok).toBe(false)
    expect(planSerenityCommand('relay', ['unbind', 'p', '--to', 'x']).ok).toBe(false)
    expect(planSerenityCommand('relay', ['guide', 'x']).ok).toBe(false)
  })

  test('白名单条目', () => {
    expect(checkCommandWhitelistEntry('relay status')).toBeNull()
    expect(checkCommandWhitelistEntry('relay send')).toBeNull()
    expect(checkCommandWhitelistEntry('relay peer add')).toBeNull()
    expect(checkCommandWhitelistEntry('relay inbox')).toBeNull()
    expect(checkCommandWhitelistEntry('relay bogus')).not.toBeNull()
  })
})

describe('relay 能力壳', () => {
  test('guide 含关键句', async () => {
    await withTempCcc(async (t) => {
      const out = (await runCmd({ action: 'guide' }, t)) as { ok: boolean; guide: string }
      expect(out.ok).toBe(true)
      for (const needle of ['channel.onRelay', 'channel.relaySend', 'channel.onStream', 'NO_STREAM_PROCESSOR', 'RELAY_KEY_', 'trajectory.json', '可选处理']) {
        expect(out.guide).toContain(needle)
      }
    })
  })

  test('status / peers / peer add|list|rotate|revoke / bind|unbind 闭环（回执不含 key 值）', async () => {
    await withTempCcc(async (t) => {
      bindSession(t)
      const status0 = (await runCmd({ action: 'status' }, t)) as { ok: boolean; enabled: boolean; listener: unknown; stats: { peers: number } }
      expect(status0).toMatchObject({ ok: true, enabled: true, listener: null })
      expect(status0.stats.peers).toBe(0)
      const add = (await runCmd({ action: 'peer', subaction: 'add', peerId: 'card-1', name: 'Card' }, t)) as Record<string, unknown>
      expect(add).toMatchObject({ ok: true, key_ref: 'RELAY_KEY_CARD_1', credential_key: 'RELAY_KEY_CARD_1' })
      expect('key' in add).toBe(false)
      expect(String(add.hint)).toContain('localstore get RELAY_KEY_CARD_1')
      const addDup = await runCmd({ action: 'peer', subaction: 'add', peerId: 'card-1' }, t).catch((e: Error) => e)
      expect(String(addDup)).toContain('CONFLICT')
      const peers = (await runCmd({ action: 'peers' }, t)) as { peers: Array<{ peer_id: string; binding: { state: string } }>; count: number }
      expect(peers.count).toBe(1)
      expect(peers.peers[0]).toMatchObject({ peer_id: 'card-1', binding: { state: 'unbound' } })
      const list = (await runCmd({ action: 'peer', subaction: 'list' }, t)) as { count: number }
      expect(list.count).toBe(1)
      // bind（先造一个 unbound 上行项，绑定后转入 inbox）
      const { submitInlineItem } = await import('../src/relay/store.js')
      submitInlineItem(t.path, 'card-1', { itemId: 'u1', bytes: Buffer.from('x') })
      const bind = (await runCmd({ action: 'bind', peerId: 'card-1', trajectory: DIR }, t)) as { ok: boolean; moved_unbound: number }
      expect(bind).toMatchObject({ ok: true, moved_unbound: 1 })
      const decl = JSON.parse(readFileSync(`${t.path}/AGENT_SESSIONS/${DIR}/trajectory.json`, 'utf-8')) as { relay: { peers: string[] } }
      expect(decl.relay.peers).toEqual(['card-1'])
      const status1 = (await runCmd({ action: 'status' }, t)) as { stats: { boundPeers: number; inboxItems: number } }
      expect(status1.stats.boundPeers).toBe(1)
      expect(status1.stats.inboxItems).toBe(1)
      // inbox（当前会话绑定该轨迹）
      const inbox = (await runCmd({ action: 'inbox' }, t)) as { ok: boolean; dirName: string; items: Array<{ id: string; path: string }> }
      expect(inbox.ok).toBe(true)
      expect(inbox.dirName).toBe(DIR)
      expect(inbox.items.map((i) => i.id)).toEqual(['u1'])
      // rotate / revoke
      const rot = (await runCmd({ action: 'peer', subaction: 'rotate', peerId: 'card-1' }, t)) as { ok: boolean; key_ref: string }
      expect(rot).toMatchObject({ ok: true, key_ref: 'RELAY_KEY_CARD_1' })
      const rev = (await runCmd({ action: 'peer', subaction: 'revoke', peerId: 'card-1' }, t)) as { ok: boolean }
      expect(rev.ok).toBe(true)
      // unbind
      const unb = (await runCmd({ action: 'unbind', peerId: 'card-1', trajectory: DIR }, t)) as { ok: boolean; peers: string[] }
      expect(unb).toMatchObject({ ok: true, peers: [] })
    })
  })

  test('peer/bind/unbind 参数与错误路径', async () => {
    await withTempCcc(async (t) => {
      expect(await runCmd({ action: 'bogus' }, t).catch((e: Error) => e)).toBeInstanceOf(Error)
      expect(String(await runCmd({ action: 'peer', subaction: 'add', peerId: 'BAD' }, t).catch((e: Error) => e))).toContain('RELAY_BAD_PEER')
      expect(String(await runCmd({ action: 'peer', subaction: 'bogus', peerId: 'card-1' }, t).catch((e: Error) => e))).toContain('RELAY_UNKNOWN_ACTION')
      expect(String(await runCmd({ action: 'peer', subaction: 'revoke', peerId: 'nope' }, t).catch((e: Error) => e))).toContain('PEER_NOT_FOUND')
      expect(String(await runCmd({ action: 'peer', subaction: 'rotate', peerId: 'nope' }, t).catch((e: Error) => e))).toContain('PEER_NOT_FOUND')
      expect(String(await runCmd({ action: 'bind', peerId: 'BAD', trajectory: DIR }, t).catch((e: Error) => e))).toContain('RELAY_BAD_PEER')
      expect(String(await runCmd({ action: 'bind', peerId: 'card-1', trajectory: '_x' }, t).catch((e: Error) => e))).toContain('RELAY_BAD_TRAJECTORY')
      expect(String(await runCmd({ action: 'unbind', peerId: 'BAD' }, t).catch((e: Error) => e))).toContain('RELAY_BAD_PEER')
      expect(String(await runCmd({ action: 'unbind', peerId: 'card-1' }, t).catch((e: Error) => e))).toContain('NOT_FOUND')
    })
  })

  test('inbox/send 需要当前会话绑定轨迹；send 需要 relay 启用', async () => {
    await withTempCcc(async (t) => {
      expect(String(await runCmd({ action: 'inbox' }, t, 'unbound-session').catch((e: Error) => e))).toContain('RELAY_NO_TRAJECTORY')
      expect(String(await runCmd({ action: 'send', to: 'card-1', text: 'x' }, t, 'unbound-session').catch((e: Error) => e))).toContain('RELAY_NO_TRAJECTORY')
      bindSession(t)
      setRelayConfig(false)
      expect(String(await runCmd({ action: 'send', to: 'card-1', text: 'x' }, t).catch((e: Error) => e))).toContain('RELAY_DISABLED')
      setRelayConfig(true)
      expect(String(await runCmd({ action: 'send', to: 'BAD', text: 'x' }, t).catch((e: Error) => e))).toContain('RELAY_BAD_PEER')
      expect(String(await runCmd({ action: 'send', to: 'card-1' }, t).catch((e: Error) => e))).toContain('RELAY_BAD_ARGS')
      expect(String(await runCmd({ action: 'send', to: 'card-1', file: 'a', text: 'b' }, t).catch((e: Error) => e))).toContain('RELAY_BAD_ARGS')
      expect(String(await runCmd({ action: 'send', to: 'card-1', text: 'x', meta: '{bad' }, t).catch((e: Error) => e))).toContain('RELAY_BAD_META')
    })
  })

  test('send --text / --file 入 outbox；未绑定 peer 拒绝；文件越界/不存在/非文件报错', async () => {
    await withTempCcc(async (t) => {
      bindSession(t)
      await runCmd({ action: 'peer', subaction: 'add', peerId: 'card-1' }, t)
      await runCmd({ action: 'peer', subaction: 'add', peerId: 'card-2' }, t)
      await runCmd({ action: 'bind', peerId: 'card-1', trajectory: DIR }, t)
      const sent = (await runCmd({ action: 'send', to: 'card-1', text: 'hello', itemId: 'o-text' }, t)) as { ok: boolean; seq: number; bytes: number; sha256: string }
      expect(sent).toMatchObject({ ok: true, seq: 1, bytes: 5 })
      t.write('payload.bin', 'filedata')
      const sentFile = (await runCmd({ action: 'send', to: 'card-1', file: 'payload.bin', itemId: 'o-file', meta: '{"k":1}', contentType: 'application/octet-stream' }, t)) as { ok: boolean; seq: number; bytes: number }
      expect(sentFile).toMatchObject({ ok: true, seq: 2, bytes: 8 })
      const outDir = `${t.path}/AGENT_SESSIONS/_relay/trajectories/${DIR}/outbox/card-1`
      expect(readFileSync(`${outDir}/2-o-file.bin`).toString()).toBe('filedata')
      // 未绑定 peer
      expect(String(await runCmd({ action: 'send', to: 'card-2', text: 'x' }, t).catch((e: Error) => e))).toContain('NOT_BOUND')
      // 越界 / 不存在 / 目录
      expect(String(await runCmd({ action: 'send', to: 'card-1', file: '../etc/passwd' }, t).catch((e: Error) => e))).toContain('RELAY_PATH_ESCAPE')
      expect(String(await runCmd({ action: 'send', to: 'card-1', file: 'nope.bin' }, t).catch((e: Error) => e))).toContain('RELAY_NOT_FOUND')
      t.mkdir('adir')
      expect(String(await runCmd({ action: 'send', to: 'card-1', file: 'adir' }, t).catch((e: Error) => e))).toContain('RELAY_BAD_ARGS')
    })
  })
})
