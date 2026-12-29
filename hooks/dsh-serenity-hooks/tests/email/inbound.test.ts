import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { makeTempDir } from '../helpers/temp-dir.js'
import { pollEmailAccount, type EmailImapLike, type EmailInboundDeps } from '../../src/email/inbound.js'
import { loadEmailState, saveEmailState, setCursor } from '../../src/email/state.js'
import { buildMessage } from '../../src/email/mime.js'
import { EMAIL_INBOUND_MARKER, EMAIL_MANUAL_OUTPUT_MARKER } from '../../src/email/marker.js'
import type { EmailAccountSettings, EmailSettings } from '../../src/email/types.js'

let dir = ''
beforeEach(() => {
  dir = makeTempDir('email-inbound-').path
  mkdirSync(join(dir, '.opencode'), { recursive: true })
  writeFileSync(join(dir, '.serenity'), 'home-serenity\n')
  mkdirSync(join(dir, 'AGENT_SESSIONS', '2026-12-21--T1--mail'), { recursive: true })
  writeFileSync(join(dir, 'AGENT_SESSIONS', '2026-12-21--T1--mail', 'SESSION.md'), '# S\n')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function account(overrides: Partial<EmailAccountSettings> = {}): EmailAccountSettings {
  return {
    accountId: 'qq-main', address: 'me@qq.com', enabled: true,
    imap: { host: 'imap.qq.com', port: 993, security: 'tls' },
    smtp: { host: 'smtp.qq.com', port: 465, security: 'tls' },
    auth: { kind: 'password', username: 'me@qq.com', password: 'p' },
    folders: ['INBOX'], allowCccs: ['*'],
    ...overrides,
  }
}
function settings(overrides: Partial<EmailSettings> = {}): EmailSettings {
  return { enabled: true, pollIntervalSec: 60, accounts: [account()], subscriptions: [], ...overrides }
}
function writeCccEmail(email: unknown): void {
  writeFileSync(join(dir, '.opencode', 'serenity.json'), JSON.stringify({ email }))
}
function rawMail(opts: { from?: string; subject?: string; messageId?: string; text?: string; attachments?: Array<{ name: string; data: Buffer }>; origin?: string } = {}): Buffer {
  return Buffer.from(buildMessage({
    from: { address: opts.from ?? 'boss@example.com', name: 'Boss' },
    to: [{ address: 'me@qq.com' }],
    subject: opts.subject ?? '发票',
    text: opts.text ?? '正文',
    messageId: opts.messageId ?? '<m1@x>',
    ...(opts.origin ? { origin: opts.origin } : {}),
    ...(opts.attachments ? { attachments: opts.attachments } : {}),
  }))
}

class FakeImap implements EmailImapLike {
  selected: string[] = []
  searchCriteria: string[] = []
  uids: number[] = []
  fetches = new Map<number, { raw?: Buffer; size?: number }>()
  uidValidity: string | null = '100'
  async select(folder: string): Promise<{ uidValidity: string | null; exists: number }> {
    this.selected.push(folder)
    return { uidValidity: this.uidValidity, exists: this.uids.length }
  }
  async uidSearch(criteria: string): Promise<number[]> {
    this.searchCriteria.push(criteria)
    if (criteria === 'ALL') return this.uids
    const m = /^UID (\d+):\*$/.exec(criteria)
    if (m) return this.uids.filter((u) => u >= Number(m[1]))
    return this.uids
  }
  async uidFetch(uid: number) {
    const f = this.fetches.get(uid)
    if (!f) return { uid }
    return { uid, ...f }
  }
  async list(): Promise<string[]> { return ['INBOX'] }
  async logout(): Promise<void> {}
}

describe('email/inbound: 游标/去重/路由/投递', () => {
  it('正常投递：推进游标、写 processed、journal delivered；入站文本带标记与回复命令', async () => {
    writeCccEmail({ enabled: true, routes: [{ from: 'boss@example.com', trajectory: 'T1' }] })
    const imap = new FakeImap()
    imap.uids = [10]
    imap.fetches.set(10, { raw: rawMail({ attachments: [{ name: 'a.txt', data: Buffer.from('att') }] }) })
    const delivered: string[] = []
    const statePath = join(dir, 'state.json')
    const deps: EmailInboundDeps = {
      statePath,
      cccs: [{ name: 'home-serenity', root: dir }],
      imapFactory: async () => imap,
      deliver: async (input) => { delivered.push(input.text); return { ok: true, sessionId: input.sessionId, how: 'followup' } },
    }
    const res = await pollEmailAccount(null, account(), settings(), deps)
    expect(res).toMatchObject({ ok: true, processed: 1 })
    expect(delivered).toHaveLength(1)
    expect(delivered[0]).toContain(EMAIL_INBOUND_MARKER)
    expect(delivered[0]).toContain(EMAIL_MANUAL_OUTPUT_MARKER)
    expect(delivered[0]).toContain('email-bridge send')
    expect(delivered[0]).toContain('_tmp/email-inbound/')
    expect(existsSync(join(dir, '_tmp/email-inbound'))).toBe(true)
    const st = loadEmailState(statePath)
    expect(st.accounts['qq-main']!.folders['INBOX']).toMatchObject({ uidValidity: '100', lastUid: 10 })
    expect(st.processed).toHaveLength(1)
    expect(st.journal.at(-1)).toMatchObject({ outcome: 'delivered', ccc: 'home-serenity', trajectory: 'T1' })
  })

  it('投递失败：不推进游标、不写 processed，返回 ok:false', async () => {
    writeCccEmail({ enabled: true, routes: [{ from: '*', trajectory: 'T1' }] })
    const imap = new FakeImap()
    imap.uids = [10]
    imap.fetches.set(10, { raw: rawMail() })
    const statePath = join(dir, 'state.json')
    const deps: EmailInboundDeps = {
      statePath, cccs: [{ name: 'home-serenity', root: dir }], imapFactory: async () => imap,
      deliver: async () => ({ ok: false, error: 'host down' }),
    }
    const res = await pollEmailAccount(null, account(), settings(), deps)
    expect(res.ok).toBe(false)
    expect(res.error).toContain('host down')
    const st = loadEmailState(statePath)
    expect(st.accounts['qq-main']?.folders['INBOX']?.lastUid ?? 0).toBe(0)
    expect(st.processed).toHaveLength(0)
    expect(st.journal.at(-1)).toMatchObject({ outcome: 'delivery-failed' })
  })

  it('去重：第二次轮询同 messageId 不重复投递，游标推进', async () => {
    writeCccEmail({ enabled: true, routes: [{ from: '*', trajectory: 'T1' }] })
    const imap = new FakeImap()
    imap.uids = [10]
    imap.fetches.set(10, { raw: rawMail() })
    let calls = 0
    const statePath = join(dir, 'state.json')
    const deps: EmailInboundDeps = {
      statePath, cccs: [{ name: 'home-serenity', root: dir }], imapFactory: async () => imap,
      deliver: async (input) => { calls += 1; return { ok: true, sessionId: input.sessionId, how: 'followup' } },
    }
    await pollEmailAccount(null, account(), settings(), deps)
    // 同一 uid 被重复返回（模拟游标未推进前的重放）
    const st = loadEmailState(statePath)
    st.accounts['qq-main']!.folders['INBOX']!.lastUid = 0
    saveEmailState(st, statePath)
    const res2 = await pollEmailAccount(null, account(), settings(), deps)
    expect(res2.ok).toBe(true)
    expect(calls).toBe(1)
    expect(loadEmailState(statePath).accounts['qq-main']!.folders['INBOX']!.lastUid).toBe(10)
  })

  it('自回环过滤：自己账号地址或 X-Serenity-Origin ⇒ self-skip，不投递', async () => {
    writeCccEmail({ enabled: true, routes: [{ from: '*', trajectory: 'T1' }] })
    const imap = new FakeImap()
    imap.uids = [1, 2]
    imap.fetches.set(1, { raw: rawMail({ from: 'me@qq.com', messageId: '<self@x>' }) })
    imap.fetches.set(2, { raw: rawMail({ messageId: '<origin@x>', origin: 'ccc=home-serenity;trajectory=T1;account=qq-main' }) })
    let calls = 0
    const statePath = join(dir, 'state.json')
    const res = await pollEmailAccount(null, account(), settings(), {
      statePath, cccs: [{ name: 'home-serenity', root: dir }], imapFactory: async () => imap,
      deliver: async (input) => { calls += 1; return { ok: true, sessionId: input.sessionId } },
    })
    expect(res.ok).toBe(true)
    expect(calls).toBe(0)
    const st = loadEmailState(statePath)
    expect(st.journal.filter((j) => j.outcome === 'self-skip')).toHaveLength(2)
    expect(st.accounts['qq-main']!.folders['INBOX']!.lastUid).toBe(2)
  })

  it('未命中路由 ⇒ unrouted，推进游标；冲突/目标缺失 ⇒ 不推进游标、不投递', async () => {
    writeCccEmail({ enabled: true, routes: [{ from: 'nobody@example.com', trajectory: 'T1' }] })
    const imap = new FakeImap()
    imap.uids = [1]
    imap.fetches.set(1, { raw: rawMail() })
    let calls = 0
    const statePath = join(dir, 'state.json')
    const deps: EmailInboundDeps = {
      statePath, cccs: [{ name: 'home-serenity', root: dir }], imapFactory: async () => imap,
      deliver: async (input) => { calls += 1; return { ok: true, sessionId: input.sessionId } },
    }
    await pollEmailAccount(null, account(), settings(), deps)
    expect(calls).toBe(0)
    let st = loadEmailState(statePath)
    expect(st.journal.at(-1)?.outcome).toBe('unrouted')
    expect(st.accounts['qq-main']!.folders['INBOX']!.lastUid).toBe(1)

    // 冲突：两个 CCC 同分不同目标
    const dir2 = makeTempDir('email-inbound2-').path
    try {
      writeFileSync(join(dir2, '.serenity'), 'other\n')
      mkdirSync(join(dir2, '.opencode'), { recursive: true })
      writeFileSync(join(dir2, '.opencode', 'serenity.json'), JSON.stringify({ email: { enabled: true, routes: [{ from: '*', trajectory: 'T2' }] } }))
      mkdirSync(join(dir2, 'AGENT_SESSIONS', '2026-12-21--T2--mail'), { recursive: true })
      writeFileSync(join(dir2, 'AGENT_SESSIONS', '2026-12-21--T2--mail', 'SESSION.md'), '# S\n')
      writeCccEmail({ enabled: true, routes: [{ from: '*', trajectory: 'T1' }] })
      const st2 = join(dir2, 'state.json')
      const res = await pollEmailAccount(null, account(), settings(), {
        statePath: st2, cccs: [{ name: 'home-serenity', root: dir }, { name: 'other', root: dir2 }],
        imapFactory: async () => imap, deliver: async () => { calls += 1; return { ok: true, sessionId: 's' } },
      })
      expect(res.ok).toBe(false)
      expect(calls).toBe(0)
      expect(loadEmailState(st2).journal.at(-1)?.outcome).toBe('conflict')
      expect(loadEmailState(st2).accounts['qq-main']?.folders['INBOX']?.lastUid ?? 0).toBe(0)
    } finally {
      rmSync(dir2, { recursive: true, force: true })
    }

    // 目标轨迹不存在
    writeCccEmail({ enabled: true, routes: [{ from: '*', trajectory: 'NOPE' }] })
    const st3 = join(dir, 'state3.json')
    const res3 = await pollEmailAccount(null, account(), settings(), {
      statePath: st3, cccs: [{ name: 'home-serenity', root: dir }], imapFactory: async () => imap,
      deliver: async () => { calls += 1; return { ok: true, sessionId: 's' } },
    })
    expect(res3.ok).toBe(false)
    expect(calls).toBe(0)
    expect(loadEmailState(st3).journal.at(-1)?.outcome).toBe('target-missing')
    expect(loadEmailState(st3).accounts['qq-main']?.folders['INBOX']?.lastUid ?? 0).toBe(0)
  })

  it('UIDVALIDITY 变化：游标重置到当前最大 UID，不重放整箱', async () => {
    writeCccEmail({ enabled: true, routes: [{ from: '*', trajectory: 'T1' }] })
    const imap = new FakeImap()
    imap.uids = [5, 6, 7]
    imap.uidValidity = '200'
    const statePath = join(dir, 'state.json')
    const st = loadEmailState(statePath)
    setCursor(st, 'qq-main', 'INBOX', { uidValidity: '100', lastUid: 4, lastPollAt: 1 })
    saveEmailState(st, statePath)
    let calls = 0
    const res = await pollEmailAccount(null, account(), settings(), {
      statePath, cccs: [{ name: 'home-serenity', root: dir }], imapFactory: async () => imap,
      deliver: async (input) => { calls += 1; return { ok: true, sessionId: input.sessionId } },
    })
    expect(res.ok).toBe(true)
    expect(calls).toBe(0)
    const after = loadEmailState(statePath)
    expect(after.accounts['qq-main']!.folders['INBOX']).toMatchObject({ uidValidity: '200', lastUid: 7 })
    expect(after.journal.at(-1)?.outcome).toBe('uidvalidity-reset')
  })

  it('取件失败 ⇒ unparsed 并推进游标（毒件不循环）', async () => {
    writeCccEmail({ enabled: true, routes: [{ from: '*', trajectory: 'T1' }] })
    const imap = new FakeImap()
    imap.uids = [1]
    const statePath = join(dir, 'state.json')
    const res = await pollEmailAccount(null, account(), settings(), {
      statePath, cccs: [{ name: 'home-serenity', root: dir }], imapFactory: async () => imap,
      deliver: async (input) => ({ ok: true, sessionId: input.sessionId }),
    })
    expect(res.ok).toBe(true)
    const st = loadEmailState(statePath)
    expect(st.journal.at(-1)?.outcome).toBe('unparsed')
    expect(st.accounts['qq-main']!.folders['INBOX']!.lastUid).toBe(1)
  })

  it('机器级 subscriptions 优先于 CCC 路由', async () => {
    writeCccEmail({ enabled: true, routes: [{ from: '*', trajectory: 'T1' }] })
    const imap = new FakeImap()
    imap.uids = [1]
    imap.fetches.set(1, { raw: rawMail() })
    let gotTrajectory = ''
    const res = await pollEmailAccount(null, account(), settings({
      subscriptions: [{ ccc: 'home-serenity', trajectory: 'T1', from: 'boss@example.com' }],
    }), {
      statePath: join(dir, 'state.json'), cccs: [{ name: 'home-serenity', root: dir }], imapFactory: async () => imap,
      deliver: async (input) => { gotTrajectory = input.trajectory; return { ok: true, sessionId: input.sessionId } },
    })
    expect(res.ok).toBe(true)
    expect(gotTrajectory).toBe('T1')
  })
})
