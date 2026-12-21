/**
 * email/bridge.ts — email-bridge 动作实现（send/list/read/search/folders/status/contacts）。
 *
 * 只作用于当前 CCC；账号来自 ACC 全局 email 设置；凭据不进日志/回显。
 */

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import { readCccName, resolveInside } from '../kernel/ccc.js'
import { findDirNameByCode } from '../trajectory/policy/profile.js'
import { trajectoryCodeForSession } from '../trajectory/policy/profile.js'
import { readSimpleSettings } from '../surface/settings.js'
import { resolveEmailAccount, accountBound, isAccountAllowedForCcc } from './accounts.js'
import { ImapClient, type ImapFetchResult } from './imap.js'
import { SmtpClient } from './smtp.js'
import { parseAddress, parseMessage, parseHeaders, splitHeadersBody, decodeHeaderValue } from './mime.js'
import { readCccEmailSettings, matchFromPattern } from './route.js'
import { readAccountBindings, bindingForTrajectoryCode } from '../trajectory/account-binding.js'
import {
  appendJournal,
  loadEmailState,
  saveEmailState,
  type EmailState,
} from './state.js'
import { buildEmailOutgoingHookEvent, runEmailHook } from './hook.js'
import type { EmailAccountSettings, EmailAddress, EmailSettings } from './types.js'

export const EMAIL_BRIDGE_ACTIONS = ['send', 'list', 'read', 'search', 'folders', 'status', 'contacts'] as const

export type EmailBridgeAction = (typeof EMAIL_BRIDGE_ACTIONS)[number]

export interface EmailBridgeRequest {
  action?: string
  account?: string
  to?: string[] | string
  cc?: string[] | string
  bcc?: string[] | string
  subject?: string
  body?: string
  attach?: string[]
  inReplyTo?: string
  references?: string[] | string
  folder?: string
  limit?: number
  since?: string
  from?: string
  unread?: boolean
  json?: boolean
  uid?: number | string
  full?: boolean
  saveAttachments?: string
  query?: string
}

export interface EmailImapLike {
  select(folder: string, readOnly?: boolean): Promise<{ uidValidity: string | null; exists: number }>
  uidSearch(criteria: string): Promise<number[]>
  uidFetch(uid: number, items: string): Promise<ImapFetchResult>
  list(): Promise<string[]>
  logout(): Promise<void>
  close?(): void
}

export interface EmailSmtpLike {
  sendMail(input: Parameters<SmtpClient['sendMail']>[0], auth: EmailAccountSettings['auth']): Promise<void>
}

export interface EmailBridgeDeps {
  settings?: EmailSettings
  statePath?: string
  cccName?: string | null
  sessionId?: string
  imapFactory?: (account: EmailAccountSettings) => Promise<EmailImapLike>
  smtpFactory?: (account: EmailAccountSettings) => EmailSmtpLike
}

export type EmailBridgeResult =
  | { ok: true; action: string; detail: unknown }
  | { ok: false; code: string; error: string; remediation?: string }

const MAX_TEXT_PREVIEW = 4000
const DEFAULT_ATTACHMENT_MB = 20

function fail(code: string, error: string, remediation?: string): EmailBridgeResult {
  return { ok: false, code, error, ...(remediation ? { remediation } : {}) }
}

function asList(value: string[] | string | undefined): string[] {
  if (value === undefined) return []
  if (Array.isArray(value)) return value.map((v) => v.trim()).filter((v) => v !== '')
  return value.split(',').map((v) => v.trim()).filter((v) => v !== '')
}

function parseAddresses(list: string[]): EmailAddress[] {
  return list.map((s) => parseAddress(s)).filter((a): a is EmailAddress => a !== null)
}

function sanitizeName(name: string): string {
  return name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '_').slice(0, 120) || 'attachment.bin'
}

async function defaultImapFactory(account: EmailAccountSettings): Promise<EmailImapLike> {
  const client = new ImapClient(account.imap)
  await client.connect()
  await client.login(account.auth)
  return client
}

function defaultSmtpFactory(account: EmailAccountSettings): EmailSmtpLike {
  const client = new SmtpClient(account.smtp)
  return {
    sendMail: async (input, auth) => {
      await client.sendMail(input, auth)
    },
  }
}

function settingsOf(deps: EmailBridgeDeps): EmailSettings {
  return deps.settings ?? readSimpleSettings().email
}

function cccNameOf(root: string, deps: EmailBridgeDeps): string | null {
  return deps.cccName !== undefined ? deps.cccName : readCccName(root)
}

function trajectoryOf(root: string, deps: EmailBridgeDeps): string {
  if (deps.sessionId) {
    try {
      const code = trajectoryCodeForSession(root, deps.sessionId)
      if (code) return code
    } catch {
      /* 绑定读取失败回落 */
    }
  }
  return 'unknown'
}

function sinceCriteria(iso: string): string | null {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
  const day = String(d.getUTCDate()).padStart(2, '0')
  return `${day}-${months[d.getUTCMonth()]}-${d.getUTCFullYear()}`
}

function headerSummary(uid: number, fetched: ImapFetchResult): Record<string, unknown> {
  const headerText = fetched.header ? fetched.header.toString('utf-8') : ''
  const map = new Map<string, string>()
  for (const [k, v] of parseHeaders(splitHeadersBody(headerText).headerText)) if (!map.has(k)) map.set(k, v)
  const fromList = map.get('from') ? [parseAddress(map.get('from')!)].filter(Boolean) : []
  const from = fromList[0] as EmailAddress | undefined
  return {
    uid,
    from: from ? (from.name ? `${from.name} <${from.address}>` : from.address) : '',
    to: map.get('to') ?? '',
    cc: map.get('cc') ?? '',
    subject: decodeHeaderValue(map.get('subject') ?? ''),
    date: map.get('date') ?? fetched.internalDate ?? '',
    size: fetched.size ?? 0,
    messageId: map.get('message-id') ?? '',
  }
}

function readAttachment(root: string, relOrAbs: string): Promise<{ ok: true; name: string; data: Buffer } | { ok: false; code: string; error: string }> {
  return (async () => {
    let abs: string
    try {
      abs = isAbsolute(relOrAbs) ? resolve(relOrAbs) : resolveInside(root, relOrAbs)
    } catch {
      return { ok: false as const, code: 'FILE_ESCAPE', error: `attachment path escapes the CCC root: ${relOrAbs}` }
    }
    const rel = relative(resolve(root), abs)
    if (rel.startsWith('..') || isAbsolute(rel)) {
      return { ok: false as const, code: 'FILE_ESCAPE', error: `attachment path escapes the CCC root: ${relOrAbs}` }
    }
    try {
      const st = await stat(abs)
      if (!st.isFile()) return { ok: false as const, code: 'FILE_NOT_FOUND', error: `attachment is not a file: ${relOrAbs}` }
      return { ok: true as const, name: basename(abs), data: await readFile(abs) }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'FILE_NOT_FOUND' : 'FILE_NOT_FOUND'
      return { ok: false as const, code, error: `attachment not found: ${relOrAbs}` }
    }
  })()
}

function maxAttachmentBytes(account: EmailAccountSettings): number {
  const mb = typeof account.maxAttachmentMB === 'number' && account.maxAttachmentMB > 0 ? account.maxAttachmentMB : DEFAULT_ATTACHMENT_MB
  return Math.floor(mb * 1024 * 1024)
}

async function doSend(
  root: string,
  req: EmailBridgeRequest,
  deps: EmailBridgeDeps,
  settings: EmailSettings,
  state: EmailState,
  statePath: string,
): Promise<EmailBridgeResult> {
  const accountRes = resolveEmailAccount(settings, {
    ...(req.account ? { accountId: req.account } : {}),
    cccName: cccNameOf(root, deps),
    cccRoot: root,
  })
  if (!accountRes.ok) return fail(accountRes.code, accountRes.error, accountRes.remediation)
  const account = accountRes.account
  const toList = asList(req.to)
  if (toList.length === 0) return fail('RECIPIENT_REQUIRED', '--to is required', 'Provide at least one recipient address')
  const to = parseAddresses(toList)
  if (to.length !== toList.length) return fail('RECIPIENT_REQUIRED', `invalid recipient address in: ${toList.join(', ')}`)
  const body = req.body ?? ''
  if (body === '') return fail('TEXT_REQUIRED', '--body is required', 'Provide the message body text')
  const cc = parseAddresses(asList(req.cc))
  const bcc = parseAddresses(asList(req.bcc))
  const subject = (req.subject ?? '').trim() || '(无主题)'

  const attachments: Array<{ name: string; data: Buffer }> = []
  let total = 0
  const limit = maxAttachmentBytes(account)
  for (const path of req.attach ?? []) {
    const file = await readAttachment(root, path)
    if (!file.ok) return fail(file.code, file.error)
    total += file.data.length
    if (total > limit) {
      return fail('FILE_TOO_LARGE', `attachments exceed ${Math.round(limit / (1024 * 1024))} MB`)
    }
    attachments.push({ name: file.name, data: file.data })
  }

  const domain = account.address.split('@')[1] ?? 'localhost'
  const messageId = `<${randomUUID()}@${domain}>`
  const inReplyTo = req.inReplyTo?.trim() || undefined
  const references = asList(req.references).flatMap((v) => v.split(/\s+/)).filter((v) => v !== '')
  if (references.length === 0 && inReplyTo) references.push(inReplyTo)
  const cccName = cccNameOf(root, deps) ?? 'unknown'
  const trajectory = trajectoryOf(root, deps)
  const origin = `ccc=${cccName};trajectory=${trajectory};account=${account.accountId}`
  const smtp = (deps.smtpFactory ?? defaultSmtpFactory)(account)
  try {
    await smtp.sendMail({
      from: { address: account.address, ...(account.name ? { name: account.name } : {}) },
      to,
      cc,
      bcc,
      subject,
      text: body,
      messageId,
      ...(inReplyTo ? { inReplyTo } : {}),
      ...(references.length > 0 ? { references } : {}),
      origin,
      attachments,
    }, account.auth)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    appendJournal(state, {
      ts: Date.now(), direction: 'outgoing', outcome: 'send-failed', accountId: account.accountId,
      ccc: cccName, trajectory, peer: to[0]?.address ?? '', subject, messageId, error: msg.slice(0, 300),
    })
    saveEmailState(state, statePath)
    return fail('SEND_FAILED', msg)
  }

  appendJournal(state, {
    ts: Date.now(), direction: 'outgoing', outcome: 'send-ok', accountId: account.accountId,
    ccc: cccName, trajectory, peer: to[0]?.address ?? '', subject, messageId,
  })
  saveEmailState(state, statePath)

  const hookRel = readCccEmailSettings(root).hook
  if (hookRel) {
    const sessionId = deps.sessionId ?? `skiff-email-${trajectory}`
    void runEmailHook(root, hookRel, buildEmailOutgoingHookEvent({
      cccRoot: root,
      accountId: account.accountId,
      address: account.address,
      to: to.map((a) => a.address),
      sessionId,
      trajectory,
      message: {
        messageId,
        subject,
        to: to.map((a) => a.address),
        cc: cc.map((a) => a.address),
        bcc: bcc.map((a) => a.address),
        ...(inReplyTo ? { inReplyTo } : {}),
        ...(references.length > 0 ? { references } : {}),
        text: body,
        attachments: attachments.map((a) => ({ name: a.name, size: a.data.length })),
      },
    })).catch(() => {})
  }

  return {
    ok: true,
    action: 'send',
    detail: { accountId: account.accountId, messageId, to: to.map((a) => a.address), subject },
  }
}

async function withImap<T>(account: EmailAccountSettings, deps: EmailBridgeDeps, fn: (imap: EmailImapLike) => Promise<T>): Promise<T> {
  const imap = await (deps.imapFactory ?? defaultImapFactory)(account)
  try {
    return await fn(imap)
  } finally {
    try {
      await imap.logout()
    } catch {
      imap.close?.()
    }
  }
}

async function doList(
  root: string,
  req: EmailBridgeRequest,
  deps: EmailBridgeDeps,
  settings: EmailSettings,
): Promise<EmailBridgeResult> {
  const res = resolveEmailAccount(settings, { ...(req.account ? { accountId: req.account } : {}), cccName: cccNameOf(root, deps), cccRoot: root })
  if (!res.ok) return fail(res.code, res.error, res.remediation)
  const account = res.account
  const folder = (req.folder ?? account.folders?.[0] ?? 'INBOX').trim() || 'INBOX'
  const limit = typeof req.limit === 'number' && req.limit > 0 ? Math.min(req.limit, 200) : 20
  try {
    const messages = await withImap(account, deps, async (imap) => {
      await imap.select(folder, true)
      const criteria: string[] = []
      if (req.since) {
        const s = sinceCriteria(req.since)
        if (s) criteria.push(`SINCE ${s}`)
      }
      if (req.from) criteria.push(`FROM ${JSON.stringify(req.from)}`)
      if (req.subject) criteria.push(`SUBJECT ${JSON.stringify(req.subject)}`)
      if (req.unread) criteria.push('UNSEEN')
      const uids = await imap.uidSearch(criteria.length > 0 ? criteria.join(' ') : 'ALL')
      const selected = uids.slice(-limit).reverse()
      const out: Array<Record<string, unknown>> = []
      for (const uid of selected) {
        const fetched = await imap.uidFetch(uid, 'UID INTERNALDATE RFC822.SIZE BODY.PEEK[HEADER.FIELDS (FROM TO CC SUBJECT DATE MESSAGE-ID)]')
        out.push(headerSummary(uid, fetched))
      }
      return out
    })
    return { ok: true, action: 'list', detail: { accountId: account.accountId, folder, messages } }
  } catch (err) {
    return fail('IMAP_FAILED', err instanceof Error ? err.message : String(err))
  }
}

async function doRead(
  root: string,
  req: EmailBridgeRequest,
  deps: EmailBridgeDeps,
  settings: EmailSettings,
): Promise<EmailBridgeResult> {
  const res = resolveEmailAccount(settings, { ...(req.account ? { accountId: req.account } : {}), cccName: cccNameOf(root, deps), cccRoot: root })
  if (!res.ok) return fail(res.code, res.error, res.remediation)
  const account = res.account
  const uidRaw = req.uid
  const uid = typeof uidRaw === 'number' ? uidRaw : Number.parseInt(String(uidRaw ?? ''), 10)
  if (!Number.isInteger(uid) || uid <= 0) return fail('UID_NOT_FOUND', 'a positive integer UID is required')
  const folder = (req.folder ?? account.folders?.[0] ?? 'INBOX').trim() || 'INBOX'
  try {
    return await withImap(account, deps, async (imap) => {
      await imap.select(folder, true)
      const fetched = await imap.uidFetch(uid, 'UID INTERNALDATE RFC822.SIZE BODY.PEEK[]')
      if (!fetched.raw) return fail('UID_NOT_FOUND', `no message with UID ${uid} in ${folder}`)
      const parsed = parseMessage(fetched.raw.toString('utf-8'))
      const attachments: Array<{ name: string; size: number; relPath?: string }> = []
      if (req.saveAttachments) {
        let dir: string
        try {
          dir = resolveInside(root, req.saveAttachments)
        } catch {
          return fail('FILE_ESCAPE', `--save-attachments escapes the CCC root: ${req.saveAttachments}`)
        }
        await mkdir(dir, { recursive: true })
        for (const att of parsed.attachments) {
          const name = sanitizeName(att.name)
          await writeFile(join(dir, name), att.data)
          attachments.push({ name, size: att.size, relPath: relative(root, join(dir, name)) })
        }
      } else {
        for (const att of parsed.attachments) attachments.push({ name: att.name, size: att.size })
      }
      const text = req.full === true ? parsed.text : parsed.text.slice(0, MAX_TEXT_PREVIEW)
      return {
        ok: true as const,
        action: 'read',
        detail: {
          uid,
          folder,
          accountId: account.accountId,
          ...(parsed.messageId ? { messageId: parsed.messageId } : {}),
          ...(parsed.inReplyTo ? { inReplyTo: parsed.inReplyTo } : {}),
          references: parsed.references,
          subject: parsed.subject,
          from: parsed.from ? (parsed.from.name ? `${parsed.from.name} <${parsed.from.address}>` : parsed.from.address) : '',
          to: parsed.to.map((a) => a.address),
          cc: parsed.cc.map((a) => a.address),
          ...(parsed.date ? { date: parsed.date } : {}),
          text,
          attachments,
        },
      }
    })
  } catch (err) {
    return fail('IMAP_FAILED', err instanceof Error ? err.message : String(err))
  }
}

async function doSearch(
  root: string,
  req: EmailBridgeRequest,
  deps: EmailBridgeDeps,
  settings: EmailSettings,
): Promise<EmailBridgeResult> {
  const res = resolveEmailAccount(settings, { ...(req.account ? { accountId: req.account } : {}), cccName: cccNameOf(root, deps), cccRoot: root })
  if (!res.ok) return fail(res.code, res.error, res.remediation)
  const account = res.account
  const query = (req.query ?? '').trim()
  if (query === '') return fail('INVALID_ARGS', 'search requires a query string')
  const folder = (req.folder ?? account.folders?.[0] ?? 'INBOX').trim() || 'INBOX'
  try {
    const uids = await withImap(account, deps, async (imap) => {
      await imap.select(folder, true)
      return imap.uidSearch(query)
    })
    return { ok: true, action: 'search', detail: { accountId: account.accountId, folder, query, uids } }
  } catch (err) {
    return fail('IMAP_FAILED', err instanceof Error ? err.message : String(err))
  }
}

async function doFolders(
  root: string,
  req: EmailBridgeRequest,
  deps: EmailBridgeDeps,
  settings: EmailSettings,
): Promise<EmailBridgeResult> {
  const res = resolveEmailAccount(settings, { ...(req.account ? { accountId: req.account } : {}), cccName: cccNameOf(root, deps), cccRoot: root })
  if (!res.ok) return fail(res.code, res.error, res.remediation)
  try {
    const folders = await withImap(res.account, deps, (imap) => imap.list())
    return { ok: true, action: 'folders', detail: { accountId: res.account.accountId, folders } }
  } catch (err) {
    return fail('IMAP_FAILED', err instanceof Error ? err.message : String(err))
  }
}

function doStatus(root: string, deps: EmailBridgeDeps, settings: EmailSettings, state: EmailState): EmailBridgeResult {
  const cccName = cccNameOf(root, deps)
  const cccSettings = readCccEmailSettings(root)
  const accounts = settings.accounts.map((a) => ({
    accountId: a.accountId,
    address: a.address,
    enabled: a.enabled !== false,
    bound: accountBound(a),
    allowed: isAccountAllowedForCcc(a, cccName, root),
  }))
  const routes = cccSettings.routes.map((r, index) => ({
    index,
    ...r,
    targetExists: findDirNameByCode(root, r.trajectory) !== null,
  }))
  const scan = readAccountBindings(root, 'email')
  const bindings = scan.bindings.map((b) => ({
    trajectory: b.code,
    dirName: b.dirName,
    accountId: b.accountId,
    accountExists: settings.accounts.some((a) => a.accountId === b.accountId),
    targetExists: findDirNameByCode(root, b.code) !== null,
  }))
  const cursors: Record<string, unknown> = {}
  for (const a of settings.accounts) {
    const st = state.accounts[a.accountId]
    if (st) cursors[a.accountId] = { folders: st.folders, lastError: st.lastError, lastErrorAt: st.lastErrorAt }
  }
  return {
    ok: true,
    action: 'status',
    detail: {
      enabled: settings.enabled,
      pollIntervalSec: settings.pollIntervalSec,
      cccEnabled: cccSettings.enabled,
      cccName,
      accounts,
      routes,
      bindings,
      defects: scan.defects,
      subscriptions: settings.subscriptions.length,
      cursors,
    },
  }
}

function doContacts(root: string, deps: EmailBridgeDeps, settings: EmailSettings, state: EmailState, statePath: string): EmailBridgeResult {
  const cccName = cccNameOf(root, deps)
  const routes = readCccEmailSettings(root).routes
  // 账号 → 绑定轨迹（`<轨迹目录>/email-account`）；同一账号多绑时记 null（冲突不任选）
  const bindingsByAccount = new Map<string, string | null>()
  for (const b of readAccountBindings(root, 'email').bindings) {
    const prev = bindingsByAccount.get(b.accountId)
    bindingsByAccount.set(b.accountId, prev === undefined ? b.code : null)
  }
  const routeForPeer = (peer: string): string | null => {
    for (const r of routes) {
      if (r.from && matchFromPattern(r.from, peer)) return r.trajectory
    }
    return null
  }
  const contacts = new Map<string, { peer: string; accountIds: Set<string>; firstSeen: number; lastSeen: number; messages: number }>()
  for (const e of state.journal) {
    if (e.ccc !== cccName || !e.peer) continue
    const key = e.peer.toLowerCase()
    const cur = contacts.get(key) ?? { peer: e.peer, accountIds: new Set<string>(), firstSeen: e.ts, lastSeen: e.ts, messages: 0 }
    cur.accountIds.add(e.accountId)
    cur.firstSeen = Math.min(cur.firstSeen, e.ts)
    cur.lastSeen = Math.max(cur.lastSeen, e.ts)
    cur.messages += 1
    contacts.set(key, cur)
  }
  const list = [...contacts.values()].map((c) => {
    const accountIds = [...c.accountIds]
    let bound: string | null = null
    for (const id of accountIds) {
      if (bindingsByAccount.has(id) && bindingsByAccount.get(id) !== null) {
        bound = bindingsByAccount.get(id)!
        break
      }
    }
    return {
      peer: c.peer,
      accountIds,
      route: bound !== null ? bound : routeForPeer(c.peer),
      firstSeen: new Date(c.firstSeen).toISOString(),
      lastSeen: new Date(c.lastSeen).toISOString(),
      messages: c.messages,
    }
  })
  const seen = new Set(contacts.keys())
  const unrouted = list.filter((c) => c.route === null).map((c) => c.peer)
  const orphanRoutes = routes
    .filter((r) => r.from && r.from !== '*' && !r.from.startsWith('*@') && !seen.has(r.from.toLowerCase()))
    .map((r) => r.from!)
  return {
    ok: true,
    action: 'contacts',
    detail: { contacts: list, unrouted, orphanRoutes, sources: [statePath] },
  }
}

export async function runEmailBridge(
  root: string,
  req: EmailBridgeRequest,
  deps: EmailBridgeDeps = {},
): Promise<EmailBridgeResult> {
  const action = (req.action ?? '').trim()
  if (!(EMAIL_BRIDGE_ACTIONS as readonly string[]).includes(action)) {
    return fail('ACTION_UNKNOWN', `unknown email-bridge action "${action}"`, `Use ${EMAIL_BRIDGE_ACTIONS.join(' / ')}`)
  }
  const settings = settingsOf(deps)
  if (!settings.enabled) {
    return fail('EMAIL_NOT_CONFIGURED', 'email bridge is not enabled in ACC global settings', 'Enable email.enabled in ACC settings')
  }
  const statePath = deps.statePath ?? undefined
  const state = loadEmailState(statePath)
  switch (action) {
    case 'send': return doSend(root, req, deps, settings, state, statePath ?? (await import('./state.js')).emailStatePath())
    case 'list': return doList(root, req, deps, settings)
    case 'read': return doRead(root, req, deps, settings)
    case 'search': return doSearch(root, req, deps, settings)
    case 'folders': return doFolders(root, req, deps, settings)
    case 'status': return doStatus(root, deps, settings, state)
    case 'contacts': return doContacts(root, deps, settings, state, statePath ?? (await import('./state.js')).emailStatePath())
    default: return fail('ACTION_UNKNOWN', `unknown email-bridge action "${action}"`)
  }
}

/** 轨迹级可见性判据（同 im-bridge）：本 CCC email.enabled 且该轨迹有绑定文件（账号存在）或出现在旧 email.routes[].trajectory */
export function isEmailWiredTrajectory(root: string, trajectoryCode: string | null | undefined): boolean {
  if (typeof trajectoryCode !== 'string' || trajectoryCode.trim() === '') return false
  const settings = readCccEmailSettings(root)
  if (!settings.enabled) return false
  const wanted = trajectoryCode.trim()
  const binding = bindingForTrajectoryCode(root, wanted, 'email')
  if (binding !== null) {
    const global = readSimpleSettings().email
    const acc = global.accounts.find((a) => a.accountId === binding.accountId)
    if (acc !== undefined && acc.enabled !== false) return true
  }
  return settings.routes.some((r) => r.trajectory === wanted)
}

/** 供 status 与测试：某账号在本 CCC 是否允许（不连网） */
export function emailAccountAllowedForCcc(account: EmailAccountSettings, root: string): boolean {
  return isAccountAllowedForCcc(account, readCccName(root), root)
}

/** 面板「测试连接」：只做 IMAP 登录/NOOP 与 SMTP 握手认证，不发信 */
export async function testEmailAccount(account: EmailAccountSettings): Promise<{ ok: boolean; imap?: string; smtp?: string; error?: string }> {
  try {
    const imap = new ImapClient(account.imap, { timeoutMs: 15_000 })
    await imap.connect()
    await imap.login(account.auth)
    await imap.noop()
    await imap.logout()
  } catch (err) {
    return { ok: false, error: `IMAP: ${err instanceof Error ? err.message : String(err)}` }
  }
  try {
    const smtp = new SmtpClient(account.smtp, { timeoutMs: 15_000 })
    await smtp.verify(account.auth)
  } catch (err) {
    return { ok: false, error: `SMTP: ${err instanceof Error ? err.message : String(err)}` }
  }
  return { ok: true, imap: 'ok', smtp: 'ok' }
}
