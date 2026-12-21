/**
 * email-accounts-model.test.ts — 「邮箱桥」面板全局账号编辑的纯逻辑
 *
 * 钉住：
 * ① 草稿 ↔ 账号往返不丢字段（password / oauth2 两种认证）；
 * ② 校验拒绝的每一种坏输入都给中文提示，且不产出半张账号行；
 * ③ 编辑旧账号（含改 ID）替换原行；新建追加；保存只动 accounts 数组（调用方保留 enabled/poll/subscriptions）；
 * ④ 轮询间隔 ≥ 15 且为整数（空/非数字/小数/越界都拒）。
 */
import { describe, it, expect } from 'vitest'
import {
  DEFAULT_EMAIL_POLL_INTERVAL_SEC,
  MIN_EMAIL_POLL_INTERVAL_SEC,
  draftFromAccount,
  emailSettingsWire,
  emptyAccountDraft,
  planAccountSave,
  planBasicSave,
  removeAccount,
} from '../src/client/email-accounts-model.js'
import type { EmailAccountSettings } from '../src/email/types.js'

const passwordAccount: EmailAccountSettings = {
  accountId: 'qq-main',
  address: '604516675@qq.com',
  name: '宁静号',
  enabled: true,
  imap: { host: 'imap.qq.com', port: 993, security: 'tls' },
  smtp: { host: 'smtp.qq.com', port: 465, security: 'tls' },
  auth: { kind: 'password', username: '604516675@qq.com', password: 'authcode-16' },
  folders: ['INBOX'],
  allowCccs: ['*'],
  markRead: false,
}

const oauthAccount: EmailAccountSettings = {
  accountId: 'outlook',
  address: 'a@outlook.com',
  enabled: false,
  imap: { host: 'outlook.office365.com', port: 993, security: 'tls' },
  smtp: { host: 'smtp.office365.com', port: 587, security: 'starttls' },
  auth: {
    kind: 'oauth2',
    username: 'a@outlook.com',
    clientId: 'cid',
    refreshToken: 'rt',
    tokenEndpoint: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scope: 'offline_access',
  },
  folders: ['INBOX', 'Sent'],
  allowCccs: ['S142', '/srv/ccc/alpha'],
  markRead: true,
  maxAttachmentMB: 10,
}

describe('emailSettingsWire：host Config 投影 → 完整 EmailSettings', () => {
  it('未设置 / 缺字段 ⇒ 内建缺省（enabled false / poll 60 / 空数组）', () => {
    expect(emailSettingsWire(undefined)).toEqual({
      enabled: false,
      pollIntervalSec: DEFAULT_EMAIL_POLL_INTERVAL_SEC,
      accounts: [],
      subscriptions: [],
    })
    expect(emailSettingsWire({})).toEqual(emailSettingsWire(undefined))
  })

  it('给定值原样保留；subscriptions 不被丢弃', () => {
    const subs = [{ ccc: 'home-serenity', trajectory: 'mail-triage', from: '*@x.com' }]
    const out = emailSettingsWire({ enabled: true, pollIntervalSec: 30, accounts: [passwordAccount], subscriptions: subs })
    expect(out.enabled).toBe(true)
    expect(out.pollIntervalSec).toBe(30)
    expect(out.accounts).toEqual([passwordAccount])
    expect(out.subscriptions).toEqual(subs)
  })
})

describe('draftFromAccount ↔ planAccountSave：往返', () => {
  it('password 账号往返：字段与凭据原样保留', () => {
    const draft = draftFromAccount(passwordAccount)
    const plan = planAccountSave(draft, [], null)
    expect(plan.ok).toBe(true)
    if (plan.ok) expect(plan.accounts).toEqual([passwordAccount])
  })

  it('oauth2 账号往返：clientId/refreshToken/tokenEndpoint/scope 保留，maxAttachmentMB 保留', () => {
    const draft = draftFromAccount(oauthAccount)
    expect(draft.authKind).toBe('oauth2')
    expect(draft.authPassword).toBe('')
    const plan = planAccountSave(draft, [], null)
    expect(plan.ok).toBe(true)
    if (plan.ok) expect(plan.accounts).toEqual([oauthAccount])
  })

  it('emptyAccountDraft：QQ 默认端点提示值（993/465 tls），允许 CCC 缺省 *，文件夹缺省 INBOX', () => {
    const d = emptyAccountDraft()
    expect(d.imapPort).toBe('993')
    expect(d.smtpPort).toBe('465')
    expect(d.imapSecurity).toBe('tls')
    expect(d.allowCccsText).toBe('*')
    expect(d.foldersText).toBe('INBOX')
  })
})

describe('planAccountSave：校验与合并', () => {
  it('🔴 新建追加到表尾；不修改传入的旧表（不可变）', () => {
    const accounts = [passwordAccount]
    const plan = planAccountSave({ ...emptyAccountDraft(), accountId: 'qq-2', address: 'b@qq.com', imapHost: 'imap.qq.com', smtpHost: 'smtp.qq.com', authUsername: 'b@qq.com', authPassword: 'x' }, accounts, null)
    expect(plan.ok).toBe(true)
    if (plan.ok) {
      expect(plan.accounts).toHaveLength(2)
      expect(plan.accounts[1]!.accountId).toBe('qq-2')
    }
    expect(accounts).toHaveLength(1)
  })

  it('🔴 编辑（editingId=旧 ID）：替换原行；改 ID 时旧行被新 ID 顶替', () => {
    const accounts = [passwordAccount, oauthAccount]
    const draft = { ...draftFromAccount(passwordAccount), accountId: 'qq-renamed', address: 'new@qq.com' }
    const plan = planAccountSave(draft, accounts, 'qq-main')
    expect(plan.ok).toBe(true)
    if (plan.ok) {
      expect(plan.accounts.map((a) => a.accountId)).toEqual(['qq-renamed', 'outlook'])
      expect(plan.accounts[0]!.address).toBe('new@qq.com')
    }
  })

  it('🔴 账号 ID 重复（新建撞已有 / 编辑撞别的账号）⇒ 拒绝', () => {
    const dupNew = planAccountSave({ ...emptyAccountDraft(), accountId: 'qq-main', address: 'x@qq.com', imapHost: 'imap.qq.com', smtpHost: 'smtp.qq.com', authUsername: 'x@qq.com', authPassword: 'x' }, [passwordAccount], null)
    expect(dupNew.ok).toBe(false)
    if (!dupNew.ok) expect(dupNew.notice).toContain('已存在')
    const dupEdit = planAccountSave({ ...emptyAccountDraft(), accountId: 'outlook', address: 'x@qq.com', imapHost: 'imap.qq.com', smtpHost: 'smtp.qq.com', authUsername: 'x@qq.com', authPassword: 'x' }, [passwordAccount, oauthAccount], 'qq-main')
    expect(dupEdit.ok).toBe(false)
  })

  it('必填项逐个拒绝（账号 ID / 地址 / 主机 / 端口 / 用户名 / 凭据）', () => {
    const base = { ...emptyAccountDraft(), accountId: 'a', address: 'a@x.com', imapHost: 'imap.x.com', smtpHost: 'smtp.x.com', authUsername: 'a@x.com', authPassword: 'p' }
    expect(planAccountSave({ ...base, accountId: '  ' }, [], null).ok).toBe(false)
    expect(planAccountSave({ ...base, address: '' }, [], null).ok).toBe(false)
    expect(planAccountSave({ ...base, imapHost: '' }, [], null).ok).toBe(false)
    expect(planAccountSave({ ...base, smtpHost: '' }, [], null).ok).toBe(false)
    expect(planAccountSave({ ...base, imapPort: '0' }, [], null).ok).toBe(false)
    expect(planAccountSave({ ...base, imapPort: '65536' }, [], null).ok).toBe(false)
    expect(planAccountSave({ ...base, smtpPort: 'abc' }, [], null).ok).toBe(false)
    expect(planAccountSave({ ...base, authUsername: '' }, [], null).ok).toBe(false)
    expect(planAccountSave({ ...base, authPassword: '' }, [], null).ok).toBe(false)
  })

  it('oauth2：缺 clientId / refreshToken ⇒ 拒绝；可选字段空 ⇒ 不写键', () => {
    const base = { ...emptyAccountDraft(), authKind: 'oauth2' as const, accountId: 'o', address: 'o@x.com', imapHost: 'imap.x.com', smtpHost: 'smtp.x.com', authUsername: 'o@x.com' }
    expect(planAccountSave({ ...base, oauthClientId: '', oauthRefreshToken: 'rt' }, [], null).ok).toBe(false)
    expect(planAccountSave({ ...base, oauthClientId: 'cid', oauthRefreshToken: '' }, [], null).ok).toBe(false)
    const ok = planAccountSave({ ...base, oauthClientId: 'cid', oauthRefreshToken: 'rt' }, [], null)
    expect(ok.ok).toBe(true)
    if (ok.ok) {
      const auth = ok.accounts[0]!.auth
      expect(auth.kind).toBe('oauth2')
      if (auth.kind === 'oauth2') {
        expect(auth.tokenEndpoint).toBeUndefined()
        expect(auth.scope).toBeUndefined()
      }
    }
  })

  it('allowCccs / folders：逗号或空白分隔；空文本回落缺省 [*] / [INBOX]', () => {
    const base = { ...emptyAccountDraft(), accountId: 'a', address: 'a@x.com', imapHost: 'imap.x.com', smtpHost: 'smtp.x.com', authUsername: 'a@x.com', authPassword: 'p' }
    const plan = planAccountSave({ ...base, allowCccsText: 'S142, netops\nhome-serenity', foldersText: 'INBOX，Sent' }, [], null)
    expect(plan.ok).toBe(true)
    if (plan.ok) {
      expect(plan.accounts[0]!.allowCccs).toEqual(['S142', 'netops', 'home-serenity'])
      expect(plan.accounts[0]!.folders).toEqual(['INBOX', 'Sent'])
    }
    const blank = planAccountSave({ ...base, allowCccsText: '  ', foldersText: '' }, [], null)
    expect(blank.ok).toBe(true)
    if (blank.ok) {
      expect(blank.accounts[0]!.allowCccs).toEqual(['*'])
      expect(blank.accounts[0]!.folders).toEqual(['INBOX'])
    }
  })

  it('maxAttachmentMB：空 ⇒ 不写键；正数 ⇒ 数值；非数字/非正 ⇒ 拒绝', () => {
    const base = { ...emptyAccountDraft(), accountId: 'a', address: 'a@x.com', imapHost: 'imap.x.com', smtpHost: 'smtp.x.com', authUsername: 'a@x.com', authPassword: 'p' }
    const blank = planAccountSave({ ...base, maxAttachmentMB: '' }, [], null)
    expect(blank.ok).toBe(true)
    if (blank.ok) expect('maxAttachmentMB' in blank.accounts[0]!).toBe(false)
    const ok = planAccountSave({ ...base, maxAttachmentMB: '25' }, [], null)
    expect(ok.ok).toBe(true)
    if (ok.ok) expect(ok.accounts[0]!.maxAttachmentMB).toBe(25)
    for (const bad of ['0', '-5', 'abc']) {
      expect(planAccountSave({ ...base, maxAttachmentMB: bad }, [], null).ok, `"${bad}" 应被拒`).toBe(false)
    }
  })

  it('markRead / enabled 草稿布尔原样落到账号行', () => {
    const base = { ...emptyAccountDraft(), accountId: 'a', address: 'a@x.com', imapHost: 'imap.x.com', smtpHost: 'smtp.x.com', authUsername: 'a@x.com', authPassword: 'p' }
    const plan = planAccountSave({ ...base, enabled: false, markRead: true }, [], null)
    expect(plan.ok).toBe(true)
    if (plan.ok) {
      expect(plan.accounts[0]!.enabled).toBe(false)
      expect(plan.accounts[0]!.markRead).toBe(true)
    }
  })
})

describe('removeAccount / planBasicSave', () => {
  it('removeAccount 只移除指定 ID，其余保留', () => {
    expect(removeAccount([passwordAccount, oauthAccount], 'qq-main').map((a) => a.accountId)).toEqual(['outlook'])
    expect(removeAccount([passwordAccount], 'nope').map((a) => a.accountId)).toEqual(['qq-main'])
  })

  it('planBasicSave：轮询间隔 ≥ 15 且为整数；空/非数字/小数/越界拒绝', () => {
    expect(planBasicSave(true, '15')).toEqual({ ok: true, value: { enabled: true, pollIntervalSec: 15 } })
    expect(planBasicSave(false, ' 60 ')).toEqual({ ok: true, value: { enabled: false, pollIntervalSec: 60 } })
    for (const bad of ['', 'abc', '14', '15.5', String(MIN_EMAIL_POLL_INTERVAL_SEC - 1)]) {
      const r = planBasicSave(true, bad)
      expect(r.ok, `"${bad}" 应被拒`).toBe(false)
      if (!r.ok) expect(r.notice).toContain('轮询间隔')
    }
  })
})
