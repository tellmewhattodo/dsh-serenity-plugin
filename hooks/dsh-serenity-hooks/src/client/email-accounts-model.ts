/**
 * email-accounts-model.ts — 「邮箱桥」设置面板**全局账号**编辑的纯逻辑（无 React，可单测）。
 *
 * 全局账号 = ACC 插件 Config 的 `email.accounts`（机器级一份，所有 CCC 共用；凭据在账号行）。
 * 草稿全是字符串（输入框值）；保存前经 planAccountSave 校验并转回 EmailAccountSettings。
 * 保存只替换 accounts 数组 —— enabled / pollIntervalSec / subscriptions 原样保留。
 */

import type { EmailAccountSettings, EmailAuth, EmailSecurity, EmailSettings } from '../email/config-types.js'

export type { EmailSettings }

export interface EmailAccountDraft {
  accountId: string
  address: string
  name: string
  enabled: boolean
  imapHost: string
  imapPort: string
  imapSecurity: EmailSecurity
  smtpHost: string
  smtpPort: string
  smtpSecurity: EmailSecurity
  authKind: 'password' | 'oauth2'
  authUsername: string
  authPassword: string
  oauthClientId: string
  oauthRefreshToken: string
  oauthTokenEndpoint: string
  oauthScope: string
  allowCccsText: string
  foldersText: string
  markRead: boolean
  maxAttachmentMB: string
}

export type AccountSavePlan =
  | { ok: true; accounts: EmailAccountSettings[]; notice: string }
  | { ok: false; notice: string }

export type BasicSavePlan =
  | { ok: true; value: { enabled: boolean; pollIntervalSec: number } }
  | { ok: false; notice: string }

export const DEFAULT_EMAIL_POLL_INTERVAL_SEC = 60
export const MIN_EMAIL_POLL_INTERVAL_SEC = 15

/** 面板 wire（host Config 投影的 `email` 可能缺字段/未设置）→ 完整 EmailSettings（缺省同 schema） */
export function emailSettingsWire(value?: Partial<EmailSettings> | null): EmailSettings {
  const poll = value?.pollIntervalSec
  return {
    enabled: value?.enabled === true,
    pollIntervalSec: typeof poll === 'number' && Number.isFinite(poll) ? poll : DEFAULT_EMAIL_POLL_INTERVAL_SEC,
    accounts: Array.isArray(value?.accounts) ? value.accounts : [],
    subscriptions: Array.isArray(value?.subscriptions) ? value.subscriptions : [],
  }
}

export function emptyAccountDraft(): EmailAccountDraft {
  return {
    accountId: '',
    address: '',
    name: '',
    enabled: true,
    imapHost: '',
    imapPort: '993',
    imapSecurity: 'tls',
    smtpHost: '',
    smtpPort: '465',
    smtpSecurity: 'tls',
    authKind: 'password',
    authUsername: '',
    authPassword: '',
    oauthClientId: '',
    oauthRefreshToken: '',
    oauthTokenEndpoint: '',
    oauthScope: '',
    allowCccsText: '*',
    foldersText: 'INBOX',
    markRead: false,
    maxAttachmentMB: '',
  }
}

export function draftFromAccount(a: EmailAccountSettings): EmailAccountDraft {
  const auth = a.auth
  return {
    accountId: a.accountId,
    address: a.address,
    name: a.name ?? '',
    enabled: a.enabled !== false,
    imapHost: a.imap.host,
    imapPort: String(a.imap.port),
    imapSecurity: a.imap.security,
    smtpHost: a.smtp.host,
    smtpPort: String(a.smtp.port),
    smtpSecurity: a.smtp.security,
    authKind: auth.kind,
    authUsername: auth.username,
    authPassword: auth.kind === 'password' ? auth.password : '',
    oauthClientId: auth.kind === 'oauth2' ? auth.clientId : '',
    oauthRefreshToken: auth.kind === 'oauth2' ? auth.refreshToken : '',
    oauthTokenEndpoint: auth.kind === 'oauth2' ? (auth.tokenEndpoint ?? '') : '',
    oauthScope: auth.kind === 'oauth2' ? (auth.scope ?? '') : '',
    allowCccsText: (a.allowCccs ?? ['*']).join(', '),
    foldersText: (a.folders ?? ['INBOX']).join(', '),
    markRead: a.markRead === true,
    maxAttachmentMB: typeof a.maxAttachmentMB === 'number' && Number.isFinite(a.maxAttachmentMB) ? String(a.maxAttachmentMB) : '',
  }
}

function parsePort(raw: string): number | undefined {
  const t = raw.trim()
  if (!/^\d+$/.test(t)) return undefined
  const n = Number(t)
  return n >= 1 && n <= 65535 ? n : undefined
}

/** 逗号/空白（半角或全角）分隔的列表；空 ⇒ []（调用方决定回退缺省） */
function parseList(raw: string): string[] {
  return raw.split(/[,\s，]+/).map((s) => s.trim()).filter((s) => s !== '')
}

/**
 * 校验账号草稿并产出下一张 accounts 表（不可变）。
 * editingId = 正在编辑的旧账号 ID（null = 新建）；改 ID 时替换旧行。
 */
export function planAccountSave(
  draft: EmailAccountDraft,
  accounts: EmailAccountSettings[],
  editingId: string | null,
): AccountSavePlan {
  const accountId = draft.accountId.trim()
  if (accountId === '') return { ok: false, notice: '账号 ID 不能为空（如 qq-main）' }
  if (accounts.some((a) => a.accountId === accountId && a.accountId !== editingId)) {
    return { ok: false, notice: `账号 ID「${accountId}」已存在` }
  }
  const address = draft.address.trim()
  if (address === '') return { ok: false, notice: '邮箱地址不能为空' }
  const imapHost = draft.imapHost.trim()
  if (imapHost === '') return { ok: false, notice: 'IMAP 主机不能为空（QQ 邮箱：imap.qq.com）' }
  const imapPort = parsePort(draft.imapPort)
  if (imapPort === undefined) return { ok: false, notice: 'IMAP 端口必须是 1~65535 的数字' }
  const smtpHost = draft.smtpHost.trim()
  if (smtpHost === '') return { ok: false, notice: 'SMTP 主机不能为空（QQ 邮箱：smtp.qq.com）' }
  const smtpPort = parsePort(draft.smtpPort)
  if (smtpPort === undefined) return { ok: false, notice: 'SMTP 端口必须是 1~65535 的数字' }
  const username = draft.authUsername.trim()
  if (username === '') return { ok: false, notice: '认证用户名不能为空（通常是邮箱地址）' }

  let auth: EmailAuth
  if (draft.authKind === 'oauth2') {
    const clientId = draft.oauthClientId.trim()
    const refreshToken = draft.oauthRefreshToken.trim()
    if (clientId === '') return { ok: false, notice: 'OAuth2 认证需要 clientId' }
    if (refreshToken === '') return { ok: false, notice: 'OAuth2 认证需要 refreshToken' }
    auth = {
      kind: 'oauth2',
      username,
      clientId,
      refreshToken,
      ...(draft.oauthTokenEndpoint.trim() !== '' ? { tokenEndpoint: draft.oauthTokenEndpoint.trim() } : {}),
      ...(draft.oauthScope.trim() !== '' ? { scope: draft.oauthScope.trim() } : {}),
    }
  } else {
    if (draft.authPassword.trim() === '') return { ok: false, notice: '密码/授权码不能为空（QQ 邮箱填 16 位授权码）' }
    auth = { kind: 'password', username, password: draft.authPassword }
  }

  let maxAttachmentMB: number | undefined
  if (draft.maxAttachmentMB.trim() !== '') {
    const n = Number(draft.maxAttachmentMB.trim())
    if (!Number.isFinite(n) || n <= 0) return { ok: false, notice: '附件上限必须是正数（MB）' }
    maxAttachmentMB = n
  }

  const allowCccs = parseList(draft.allowCccsText)
  const folders = parseList(draft.foldersText)
  const account: EmailAccountSettings = {
    accountId,
    address,
    ...(draft.name.trim() !== '' ? { name: draft.name.trim() } : {}),
    enabled: draft.enabled,
    imap: { host: imapHost, port: imapPort, security: draft.imapSecurity },
    smtp: { host: smtpHost, port: smtpPort, security: draft.smtpSecurity },
    auth,
    folders: folders.length > 0 ? folders : ['INBOX'],
    allowCccs: allowCccs.length > 0 ? allowCccs : ['*'],
    markRead: draft.markRead,
    ...(maxAttachmentMB !== undefined ? { maxAttachmentMB } : {}),
  }
  const next = editingId !== null
    ? accounts.map((a) => (a.accountId === editingId ? account : a))
    : [...accounts, account]
  return { ok: true, accounts: next, notice: `已保存账号 ${accountId}` }
}

export function removeAccount(accounts: EmailAccountSettings[], accountId: string): EmailAccountSettings[] {
  return accounts.filter((a) => a.accountId !== accountId)
}

export function planBasicSave(enabled: boolean, pollDraft: string): BasicSavePlan {
  const trimmed = pollDraft.trim()
  const n = Number(trimmed)
  if (trimmed === '' || !Number.isFinite(n) || !Number.isInteger(n) || n < MIN_EMAIL_POLL_INTERVAL_SEC) {
    return { ok: false, notice: `轮询间隔必须是不小于 ${MIN_EMAIL_POLL_INTERVAL_SEC} 的整数（秒）` }
  }
  return { ok: true, value: { enabled, pollIntervalSec: n } }
}
