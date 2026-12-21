import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { makeTempDir } from '../helpers/temp-dir.js'
import { runEmailBridge, isEmailWiredTrajectory, type EmailImapLike, type EmailBridgeDeps } from '../../src/email/bridge.js'
import { buildMessage } from '../../src/email/mime.js'
import { emptyEmailState, saveEmailState } from '../../src/email/state.js'
import type { EmailAccountSettings, EmailSettings } from '../../src/email/types.js'

let dir = ''
beforeEach(() => {
  dir = makeTempDir('email-bridge-').path
  mkdirSync(join(dir, '.opencode'), { recursive: true })
  writeFileSync(join(dir, '.serenity'), 'home-serenity\n')
  writeFileSync(join(dir, 'traj.md'), 'x')
  mkdirSync(join(dir, 'AGENT_SESSIONS', '2026-12-21--T1--mail'), { recursive: true })
  writeFileSync(join(dir, 'AGENT_SESSIONS', '2026-12-21--T1--mail', 'SESSION.md'), '# S\n')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function account(overrides: Partial<EmailAccountSettings> = {}): EmailAccountSettings {
  return {
    accountId: 'qq-main', address: 'me@qq.com', name: '宁静号', enabled: true,
    imap: { host: 'imap.qq.com', port: 993, security: 'tls' },
    smtp: { host: 'smtp.qq.com', port: 465, security: 'tls' },
    auth: { kind: 'password', username: 'me@qq.com', password: 'auth-code' },
    folders: ['INBOX'], allowCccs: ['*'], markRead: false,
    ...overrides,
  }
}

function settings(overrides: Partial<EmailSettings> = {}): EmailSettings {
  return { enabled: true, pollIntervalSec: 60, accounts: [account()], subscriptions: [], ...overrides }
}

function writeCccEmail(email: unknown): void {
  writeFileSync(join(dir, '.opencode', 'serenity.json'), JSON.stringify({ email }))
}

class FakeImap implements EmailImapLike {
  selected: string[] = []
  searchCriteria: string[] = []
  uids: number[] = []
  fetches = new Map<number, { raw?: Buffer; header?: Buffer; size?: number }>()
  folders = ['INBOX', 'Sent']
  async select(folder: string): Promise<{ uidValidity: string | null; exists: number }> {
    this.selected.push(folder)
    return { uidValidity: '100', exists: this.uids.length }
  }
  async uidSearch(criteria: string): Promise<number[]> {
    this.searchCriteria.push(criteria)
    return this.uids
  }
  async uidFetch(uid: number) {
    const f = this.fetches.get(uid)
    if (!f) return { uid }
    return { uid, ...f }
  }
  async list(): Promise<string[]> { return this.folders }
  async logout(): Promise<void> {}
}

describe('email-bridge: 动作矩阵', () => {
  it('未配置/未知动作/缺收件人/缺正文', async () => {
    expect(await runEmailBridge(dir, { action: 'status' }, { settings: { ...settings(), enabled: false } })).toMatchObject({ ok: false, code: 'EMAIL_NOT_CONFIGURED' })
    expect(await runEmailBridge(dir, { action: 'nope' }, { settings: settings() })).toMatchObject({ ok: false, code: 'ACTION_UNKNOWN' })
    expect(await runEmailBridge(dir, { action: 'send', body: 'hi' }, { settings: settings() })).toMatchObject({ ok: false, code: 'RECIPIENT_REQUIRED' })
    expect(await runEmailBridge(dir, { action: 'send', to: 'a@b.com' }, { settings: settings() })).toMatchObject({ ok: false, code: 'TEXT_REQUIRED' })
    expect(await runEmailBridge(dir, { action: 'send', to: 'bad', body: 'hi' }, { settings: settings() })).toMatchObject({ ok: false, code: 'RECIPIENT_REQUIRED' })
  })

  it('send：构造 MIME（线程头/origin/附件），记 journal，返回 messageId；失败 SEND_FAILED', async () => {
    writeCccEmail({ enabled: true, routes: [{ from: '*', trajectory: 'T1' }] })
    const sent: any[] = []
    const statePath = join(dir, 'state.json')
    const deps: EmailBridgeDeps = {
      settings: settings(),
      statePath,
      cccName: 'home-serenity',
      smtpFactory: () => ({ sendMail: async (input, auth) => { sent.push({ input, auth }) } }),
    }
    const res = await runEmailBridge(dir, {
      action: 'send', to: 'boss@example.com, cc@example.com', cc: 'c@example.com', bcc: 'b@example.com',
      subject: '报告', body: '正文', attach: ['traj.md'], inReplyTo: '<prev@x>', references: '<r1@x> <r2@x>',
    }, deps)
    expect(res).toMatchObject({ ok: true, action: 'send' })
    if (!res.ok) throw new Error('unreachable')
    const detail = res.detail as { messageId: string; to: string[] }
    expect(detail.messageId).toMatch(/^<.+@qq\.com>$/)
    expect(detail.to).toEqual(['boss@example.com', 'cc@example.com'])
    expect(sent).toHaveLength(1)
    expect(sent[0].input.subject).toBe('报告')
    expect(sent[0].input.inReplyTo).toBe('<prev@x>')
    expect(sent[0].input.references).toEqual(['<r1@x>', '<r2@x>'])
    expect(sent[0].input.origin).toContain('ccc=home-serenity')
    expect(sent[0].input.attachments[0].name).toBe('traj.md')
    const st = JSON.parse(readFileSync(statePath, 'utf-8'))
    expect(st.journal[0]).toMatchObject({ outcome: 'send-ok', direction: 'outgoing' })

    const fail = await runEmailBridge(dir, { action: 'send', to: 'boss@example.com', body: 'x' }, {
      settings: settings(), statePath, cccName: 'home-serenity',
      smtpFactory: () => ({ sendMail: async () => { throw new Error('smtp down') } }),
    })
    expect(fail).toMatchObject({ ok: false, code: 'SEND_FAILED' })
    expect(JSON.parse(readFileSync(statePath, 'utf-8')).journal.at(-1)).toMatchObject({ outcome: 'send-failed' })
  })

  it('send 附件守卫：根外路径 FILE_ESCAPE、缺失 FILE_NOT_FOUND、超限 FILE_TOO_LARGE', async () => {
    const deps: EmailBridgeDeps = { settings: settings({ accounts: [account({ maxAttachmentMB: 0.001 })] }), cccName: 'home-serenity', smtpFactory: () => ({ sendMail: async () => {} }) }
    expect(await runEmailBridge(dir, { action: 'send', to: 'a@b.com', body: 'x', attach: ['../outside.txt'] }, deps)).toMatchObject({ ok: false, code: 'FILE_ESCAPE' })
    expect(await runEmailBridge(dir, { action: 'send', to: 'a@b.com', body: 'x', attach: ['missing.txt'] }, deps)).toMatchObject({ ok: false, code: 'FILE_NOT_FOUND' })
    writeFileSync(join(dir, 'big.txt'), 'x'.repeat(2000))
    expect(await runEmailBridge(dir, { action: 'send', to: 'a@b.com', body: 'x', attach: ['big.txt'] }, deps)).toMatchObject({ ok: false, code: 'FILE_TOO_LARGE' })
  })

  it('list：search 条件（since/from/subject/unread）、limit 取最新倒序、摘要解析', async () => {
    const imap = new FakeImap()
    imap.uids = [1, 2, 3]
    const header = Buffer.from('From: Boss <boss@example.com>\r\nTo: me@qq.com\r\nSubject: =?UTF-8?B?5Y+R56Wo?=\r\nDate: Mon, 21 Dec 2026 10:00:00 +0800\r\nMessage-ID: <m@x>\r\n\r\n')
    imap.fetches.set(2, { header, size: 100 })
    imap.fetches.set(3, { header: Buffer.from('From: a@b.com\r\nSubject: hi\r\n\r\n'), size: 50 })
    const res = await runEmailBridge(dir, { action: 'list', limit: 2, since: '2026-12-01T00:00:00Z', from: 'boss@example.com', subject: '发票', unread: true }, {
      settings: settings(), imapFactory: async () => imap,
    })
    expect(res).toMatchObject({ ok: true, action: 'list' })
    expect(imap.searchCriteria[0]).toContain('SINCE 01-Dec-2026')
    expect(imap.searchCriteria[0]).toContain('FROM "boss@example.com"')
    expect(imap.searchCriteria[0]).toContain('SUBJECT "发票"')
    expect(imap.searchCriteria[0]).toContain('UNSEEN')
    if (res.ok) {
      const detail = res.detail as { messages: Array<{ uid: number; subject: string }> }
      expect(detail.messages.map((m) => m.uid)).toEqual([3, 2])
      expect(detail.messages[1]!.subject).toBe('发票')
    }
  })

  it('read：取全文、解析附件、保存到 CCC 内；UID 不存在/保存路径逃逸', async () => {
    const imap = new FakeImap()
    const raw = Buffer.from(buildMessage({
      from: { name: 'Boss', address: 'boss@example.com' },
      to: [{ address: 'me@qq.com' }],
      subject: '发票',
      text: '正文内容',
      messageId: '<m@x>',
      attachments: [{ name: 'a.txt', contentType: 'text/plain', data: Buffer.from('att') }],
    }))
    imap.fetches.set(7, { raw, size: raw.length })
    const res = await runEmailBridge(dir, { action: 'read', uid: 7, saveAttachments: '_tmp/mail-att', full: true }, {
      settings: settings(), imapFactory: async () => imap,
    })
    expect(res).toMatchObject({ ok: true, action: 'read' })
    if (res.ok) {
      const detail = res.detail as { text: string; attachments: Array<{ relPath?: string }> }
      expect(detail.text).toBe('正文内容')
      expect(detail.attachments[0]!.relPath).toBe('_tmp/mail-att/a.txt')
      expect(existsSync(join(dir, '_tmp/mail-att/a.txt'))).toBe(true)
    }
    expect(await runEmailBridge(dir, { action: 'read', uid: 99 }, { settings: settings(), imapFactory: async () => imap })).toMatchObject({ ok: false, code: 'UID_NOT_FOUND' })
    expect(await runEmailBridge(dir, { action: 'read', uid: 7, saveAttachments: '../out' }, { settings: settings(), imapFactory: async () => imap })).toMatchObject({ ok: false, code: 'FILE_ESCAPE' })
    expect(await runEmailBridge(dir, { action: 'read' }, { settings: settings(), imapFactory: async () => imap })).toMatchObject({ ok: false, code: 'UID_NOT_FOUND' })
  })

  it('search / folders / status / contacts', async () => {
    const imap = new FakeImap()
    imap.uids = [5, 6]
    const deps: EmailBridgeDeps = { settings: settings(), imapFactory: async () => imap }
    expect(await runEmailBridge(dir, { action: 'search', query: 'FROM "boss@example.com"', folder: 'INBOX' }, deps)).toMatchObject({ ok: true, action: 'search' })
    expect(await runEmailBridge(dir, { action: 'search', query: '' }, deps)).toMatchObject({ ok: false, code: 'INVALID_ARGS' })
    expect(await runEmailBridge(dir, { action: 'folders' }, deps)).toMatchObject({ ok: true, action: 'folders' })

    writeCccEmail({ enabled: true, routes: [{ from: 'boss@example.com', trajectory: 'T1' }] })
    const st = emptyEmailState()
    st.journal.push(
      { ts: 1000, direction: 'incoming', outcome: 'delivered', accountId: 'qq-main', ccc: 'home-serenity', trajectory: 'T1', peer: 'boss@example.com' },
      { ts: 2000, direction: 'outgoing', outcome: 'send-ok', accountId: 'qq-main', ccc: 'home-serenity', trajectory: 'T1', peer: 'other@example.com' },
    )
    const statePath = join(dir, 'state.json')
    saveEmailState(st, statePath)
    const status = await runEmailBridge(dir, { action: 'status' }, { settings: settings(), statePath, cccName: 'home-serenity' })
    expect(status).toMatchObject({ ok: true, action: 'status' })
    if (status.ok) {
      const detail = status.detail as { routes: Array<{ targetExists: boolean }>; accounts: Array<{ bound: boolean }> }
      expect(detail.routes[0]!.targetExists).toBe(true)
      expect(detail.accounts[0]!.bound).toBe(true)
    }
    const contacts = await runEmailBridge(dir, { action: 'contacts' }, { settings: settings(), statePath, cccName: 'home-serenity' })
    expect(contacts).toMatchObject({ ok: true, action: 'contacts' })
    if (contacts.ok) {
      const detail = contacts.detail as { contacts: Array<{ peer: string }>; unrouted: string[] }
      expect(detail.contacts.map((c) => c.peer)).toContain('boss@example.com')
      expect(detail.unrouted).toContain('other@example.com')
    }
  })

  it('isEmailWiredTrajectory：enabled + routes 点名；空/未启用 false', () => {
    expect(isEmailWiredTrajectory(dir, 'T1')).toBe(false)
    writeCccEmail({ enabled: false, routes: [{ from: '*', trajectory: 'T1' }] })
    expect(isEmailWiredTrajectory(dir, 'T1')).toBe(false)
    writeCccEmail({ enabled: true, routes: [{ from: '*', trajectory: 'T1' }] })
    expect(isEmailWiredTrajectory(dir, 'T1')).toBe(true)
    expect(isEmailWiredTrajectory(dir, 'T2')).toBe(false)
    expect(isEmailWiredTrajectory(dir, null)).toBe(false)
  })
})
