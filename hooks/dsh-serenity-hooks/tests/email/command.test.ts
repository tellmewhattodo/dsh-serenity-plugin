import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { makeTempDir } from '../helpers/temp-dir.js'
import { planSerenityCommand } from '../../src/tools/serenity-bash/plan.js'
import { runSerenityBashAsync } from '../../src/tools/serenity-bash/service.js'
import { SERENITY_BASH_COMMANDS } from '../../src/tools/serenity-bash/registry.js'
import { EMAIL_BRIDGE_ACTIONS } from '../../src/email/bridge.js'

let dir = ''
beforeEach(() => {
  dir = makeTempDir('email-cmd-').path
  mkdirSync(join(dir, '.opencode'), { recursive: true })
  writeFileSync(join(dir, '.serenity'), 'home-serenity\n')
  mkdirSync(join(dir, 'AGENT_SESSIONS', '2026-12-21--T1--mail'), { recursive: true })
  writeFileSync(join(dir, 'AGENT_SESSIONS', '2026-12-21--T1--mail', 'SESSION.md'), '# S\n')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('email-bridge 命令规划', () => {
  it('注册表含 email-bridge；规划 send/list/read/search/status', () => {
    expect(SERENITY_BASH_COMMANDS.some((c) => c.name === 'email-bridge')).toBe(true)
    expect(planSerenityCommand('email-bridge', ['send', '--to', 'a@x.com,b@x.com', '--to', 'c@x.com', '--subject', 's', '--body', 'hi', '--attach', 'a.txt', '--in-reply-to', '<m>', '--references', '<r1> <r2>', '--account', 'qq-main'])).toEqual({
      ok: true,
      plan: {
        command: 'email-bridge',
        args: { action: 'send', account: 'qq-main', subject: 's', body: 'hi', inReplyTo: '<m>', to: ['a@x.com', 'b@x.com', 'c@x.com'], attach: ['a.txt'], references: ['<r1>', '<r2>'] },
        guardPaths: ['a.txt'],
        subcommand: 'send',
      },
    })
    expect(planSerenityCommand('email-bridge', ['list', '--limit', '10', '--unread', '--folder', 'INBOX', '--json'])).toEqual({
      ok: true,
      plan: { command: 'email-bridge', args: { action: 'list', folder: 'INBOX', limit: 10, unread: true, json: true }, guardPaths: [], subcommand: 'list' },
    })
    expect(planSerenityCommand('email-bridge', ['read', '42', '--full', '--save-attachments', '_tmp/a'])).toEqual({
      ok: true,
      plan: { command: 'email-bridge', args: { action: 'read', full: true, saveAttachments: '_tmp/a', uid: 42 }, guardPaths: ['_tmp/a'], subcommand: 'read' },
    })
    expect(planSerenityCommand('email-bridge', ['search', 'FROM "a@b.com"'])).toEqual({
      ok: true,
      plan: { command: 'email-bridge', args: { action: 'search', query: 'FROM "a@b.com"' }, guardPaths: [], subcommand: 'search' },
    })
    expect(planSerenityCommand('email-bridge', ['status'])).toEqual({
      ok: true,
      plan: { command: 'email-bridge', args: { action: 'status' }, guardPaths: [], subcommand: 'status' },
    })
  })

  it('规划错误：缺动作/未知动作/read 缺 uid/limit 越界/多余参数', () => {
    expect(planSerenityCommand('email-bridge', [])).toMatchObject({ ok: false, message: expect.stringContaining('usage: email-bridge') })
    expect(planSerenityCommand('email-bridge', ['nope'])).toMatchObject({ ok: false, message: expect.stringContaining('unknown action') })
    expect(planSerenityCommand('email-bridge', ['read'])).toMatchObject({ ok: false, message: expect.stringContaining('usage: email-bridge read') })
    expect(planSerenityCommand('email-bridge', ['read', 'abc'])).toMatchObject({ ok: false })
    expect(planSerenityCommand('email-bridge', ['list', '--limit', '0'])).toMatchObject({ ok: false, message: expect.stringContaining('--limit') })
    expect(planSerenityCommand('email-bridge', ['status', 'extra'])).toMatchObject({ ok: false, message: expect.stringContaining('unexpected extra argument') })
    expect(planSerenityCommand('email-bridge', ['search'])).toMatchObject({ ok: false, message: expect.stringContaining('usage: email-bridge search') })
  })

  it('actions 常量覆盖 7 个动作', () => {
    expect([...EMAIL_BRIDGE_ACTIONS]).toEqual(['send', 'list', 'read', 'search', 'folders', 'status', 'contacts'])
  })
})

describe('email-bridge 访问门（预检）', () => {
  it('未启用/未接线轨迹 ⇒ COMMAND_DENIED 126', async () => {
    const o = await runSerenityBashAsync(['email-bridge status'], { root: dir, safeModeOn: false, blacklist: [], trajectoryConstraint: null, sessionId: 'sess-x' }, async () => 'should not run')
    expect(o.exitCode).toBe(126)
    expect(o.stderr).toContain('COMMAND_DENIED')
    expect(o.stderr).toContain('email.routes')
  })

  it('接线轨迹（email.enabled + routes 点名 + 绑定会话）⇒ 放行到能力执行', async () => {
    writeFileSync(join(dir, '.opencode', 'serenity.json'), JSON.stringify({ email: { enabled: true, routes: [{ from: '*', trajectory: 'T1' }] } }))
    writeFileSync(join(dir, 'AGENT_SESSIONS', '2026-12-21--T1--mail', 'current.dsh_session_bind'), JSON.stringify({ sessionId: 'sess-t1' }))
    let ran = false
    const o = await runSerenityBashAsync(['email-bridge status'], { root: dir, safeModeOn: false, blacklist: [], trajectoryConstraint: null, sessionId: 'sess-t1' }, async (p) => { ran = p.command === 'email-bridge'; return 'ok' })
    expect(ran).toBe(true)
    expect(o.exitCode).toBe(0)
  })
})
