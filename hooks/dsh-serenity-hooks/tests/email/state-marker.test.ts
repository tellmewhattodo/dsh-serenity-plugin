import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { makeTempDir } from '../helpers/temp-dir.js'
import {
  appendJournal,
  emptyEmailState,
  ensureAccountState,
  getCursor,
  isProcessed,
  loadEmailState,
  markProcessed,
  saveEmailState,
  setAccountError,
  setCursor,
} from '../../src/email/state.js'
import { EMAIL_INBOUND_MARKER, EMAIL_MANUAL_OUTPUT_MARKER, buildInboundEmailText, emailReplyCommand } from '../../src/email/marker.js'
import { buildEmailIncomingHookEvent, buildEmailOutgoingHookEvent, runEmailHook } from '../../src/email/hook.js'

let dir = ''
beforeEach(() => { dir = makeTempDir('email-state-').path })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe('email/state', () => {
  it('空状态/读写往返/文件权限 0600/坏 JSON 回空', () => {
    const p = join(dir, 'state.json')
    expect(loadEmailState(p)).toEqual(emptyEmailState())
    const s = emptyEmailState()
    setCursor(s, 'qq-main', 'INBOX', { uidValidity: '1', lastUid: 42, lastPollAt: 100 })
    setAccountError(s, 'qq-main', 'boom')
    appendJournal(s, { ts: 1, direction: 'incoming', outcome: 'delivered', accountId: 'qq-main', ccc: 'home', trajectory: 'S142', peer: 'a@b.com', subject: 'hi', messageId: '<m>', uid: 42 })
    markProcessed(s, 'sha256:abc')
    saveEmailState(s, p)
    const loaded = loadEmailState(p)
    expect(loaded).toEqual(s)
    if (process.platform !== 'win32') expect(statSync(p).mode & 0o777).toBe(0o600)
    writeFileSync(p, '{bad json')
    expect(loadEmailState(p)).toEqual(emptyEmailState())
  })

  it('游标/去重/账号错误', () => {
    const s = emptyEmailState()
    expect(getCursor(s, 'a', 'INBOX')).toBeNull()
    expect(ensureAccountState(s, 'a')).toEqual({ folders: {}, lastError: null, lastErrorAt: null })
    setCursor(s, 'a', 'INBOX', { uidValidity: null, lastUid: 5, lastPollAt: 1 })
    expect(getCursor(s, 'a', 'INBOX')?.lastUid).toBe(5)
    markProcessed(s, 'k1')
    markProcessed(s, 'k1')
    expect(s.processed).toEqual(['k1'])
    expect(isProcessed(s, 'k1')).toBe(true)
    expect(isProcessed(s, 'k2')).toBe(false)
    setAccountError(s, 'a', 'err')
    expect(s.accounts.a!.lastError).toBe('err')
    setAccountError(s, 'a', null)
    expect(s.accounts.a!.lastErrorAt).toBeNull()
  })
})

describe('email/marker', () => {
  it('回复命令带 account/to/subject/in-reply-to；Re: 不重复前缀', () => {
    const cmd = emailReplyCommand({ accountId: 'qq-main', to: 'boss@example.com', subject: '发票', messageId: '<m@x>' })
    expect(cmd).toContain('email-bridge send')
    expect(cmd).toContain('--account "qq-main"')
    expect(cmd).toContain('--to "boss@example.com"')
    expect(cmd).toContain('--subject "Re: 发票"')
    expect(cmd).toContain('--in-reply-to "<m@x>"')
    expect(emailReplyCommand({ accountId: 'a', to: 'b@x', subject: 'Re: x' })).toContain('--subject "Re: x"')
    expect(emailReplyCommand({ accountId: 'a', to: 'b@x', subject: 'line1\nline2' })).toContain('--subject "Re: line1 line2"')
  })

  it('入站文本：头字段/附件/标记；超 32KB 截断；无 from 时占位', () => {
    const text = buildInboundEmailText({
      accountId: 'qq-main',
      from: { name: 'Boss', address: 'boss@example.com' },
      to: ['me@qq.com'],
      subject: '发票',
      date: '2026-12-21T10:00:00+08:00',
      messageId: '<m@x>',
      text: 'x'.repeat(33_000),
      attachments: [{ name: 'a.pdf', size: 1234, relPath: '_tmp/a.pdf' }],
      degradedNotes: ['（降级）'],
    })
    expect(text.startsWith(EMAIL_INBOUND_MARKER)).toBe(true)
    expect(text).toContain('From: Boss <boss@example.com>')
    expect(text).toContain('附件：a.pdf')
    expect(text).toContain('（降级）')
    expect(text).toContain(EMAIL_MANUAL_OUTPUT_MARKER)
    expect(text).toContain('已截断')
    const noFrom = buildInboundEmailText({ accountId: 'a', from: null, to: [], subject: '', text: 'hi', attachments: [] })
    expect(noFrom).toContain('From: (unknown sender)')
  })
})

describe('email/hook', () => {
  it('事件形状：incoming userId=from，outgoing userId=主收件人', () => {
    const incoming = buildEmailIncomingHookEvent({
      cccRoot: '/ccc', accountId: 'qq-main', address: 'me@qq.com', from: 'boss@example.com',
      sessionId: 's1', trajectory: 'S142',
      message: { messageId: '<m>', subject: 's', from: 'boss@example.com', to: ['me@qq.com'], cc: [], text: 't', attachments: [] },
    })
    expect(incoming).toMatchObject({ event: 'incoming', channel: 'email', userId: 'boss@example.com', trajectory: 'S142' })
    const outgoing = buildEmailOutgoingHookEvent({
      cccRoot: '/ccc', accountId: 'qq-main', address: 'me@qq.com', to: ['a@x.com', 'b@x.com'],
      sessionId: 's1', trajectory: 'S142',
      message: { subject: 's', to: ['a@x.com', 'b@x.com'], cc: [], text: 't', attachments: [] },
    })
    expect(outgoing).toMatchObject({ event: 'outgoing', userId: 'a@x.com' })
  })

  it('执行 hook：stdin JSON 传入脚本并落盘；脚本缺失/路径逃逸 ⇒ ok:false 不抛', async () => {
    const script = join(dir, 'hook.mjs')
    const out = join(dir, 'event.json')
    writeFileSync(script, `import { readFileSync, writeFileSync } from 'node:fs'; const s = readFileSync(0, 'utf-8'); writeFileSync(${JSON.stringify(out)}, s);`)
    const event = buildEmailOutgoingHookEvent({
      cccRoot: dir, accountId: 'a', address: 'me@x.com', to: ['to@x.com'], sessionId: 's', trajectory: 'T',
      message: { subject: 'sub', to: ['to@x.com'], cc: [], text: 'hello', attachments: [] },
    })
    const res = await runEmailHook(dir, 'hook.mjs', event, 5000)
    expect(res.ok).toBe(true)
    expect(JSON.parse(readFileSync(out, 'utf-8'))).toMatchObject({ event: 'outgoing', message: { text: 'hello' } })
    expect(await runEmailHook(dir, 'missing.mjs', event)).toMatchObject({ ok: false })
    expect(await runEmailHook(dir, '../escape.mjs', event)).toMatchObject({ ok: false })
  })
})
