/**
 * email/inbound.ts — 收件主流程：解析 → 自回环过滤 → 去重 → 路由 → 投递轨迹 → hook → 推进游标。
 *
 * 不变量：投递失败/目标缺失/冲突不推进游标；去重标记只在投递成功后写入；毒件解析失败推进游标。
 */

import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import type { Context } from 'cordis'
import { readCccName, resolveInside } from '../kernel/ccc.js'
import { listCccs } from '../kernel/ccc-roots.js'
import { findDirNameByCode, readTrajectoryConstraintByCode, type TrajectoryConstraint } from '../trajectory/policy/profile.js'
import { createTrajectoryAgent, deliverToTrajectory, getTrajectoryAgent } from '../trajectory/session.js'
import { listBoundSessionIds } from '../trajectory/bound.js'
import { hostAliveProbe } from '../trajectory/alive.js'
import { headerMap, parseMessage } from './mime.js'
import { buildInboundEmailText } from './marker.js'
import { decideEmailRoute, readCccEmailSettings, resolveCccByAlias, type EmailRouteDecision } from './route.js'
import { buildEmailIncomingHookEvent, runEmailHook } from './hook.js'
import { ImapClient, type ImapFetchResult } from './imap.js'
import {
  appendJournal,
  ensureAccountState,
  getCursor,
  isProcessed,
  loadEmailState,
  markProcessed,
  saveEmailState,
  setAccountError,
  setCursor,
  type EmailState,
} from './state.js'
import type { EmailAccountSettings, EmailSettings, ParsedEmail } from './types.js'

const ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024
const ATTACHMENT_TOTAL_MAX_BYTES = 50 * 1024 * 1024

export interface EmailImapLike {
  select(folder: string, readOnly?: boolean): Promise<{ uidValidity: string | null; exists: number }>
  uidSearch(criteria: string): Promise<number[]>
  uidFetch(uid: number, items: string): Promise<ImapFetchResult>
  logout(): Promise<void>
  close?(): void
}

export interface EmailInboundDeps {
  cccs?: Array<{ name: string; root: string }>
  imapFactory?: (account: EmailAccountSettings) => Promise<EmailImapLike>
  deliver?: (input: { root: string; trajectory: string; sessionId: string; text: string }) => Promise<{ ok: boolean; sessionId: string; how?: string; error?: string }>
  statePath?: string
  now?: () => number
}

export interface PollAccountResult {
  ok: boolean
  processed: number
  error?: string
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf-8').digest('hex')
}

function sanitizeName(name: string): string {
  return name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '_').slice(0, 120) || 'attachment.bin'
}

function dedupeKey(message: ParsedEmail, uidValidity: string | null, uid: number): string {
  if (message.messageId && message.messageId.trim() !== '') return `sha256:${sha256Hex(message.messageId.trim())}`
  return `uid:${uidValidity ?? '0'}:${uid}`
}

function carrierSessionIdForEmail(ctx: Context | null, root: string, code: string): string {
  const derived = `skiff-email-${code}`
  if (!ctx) return derived
  try {
    const dirName = findDirNameByCode(root, code)
    if (dirName === null) return derived
    const bound = listBoundSessionIds(root, dirName, hostAliveProbe(ctx, root))
    return bound.length > 0 ? (bound[0] as string) : derived
  } catch {
    return derived
  }
}

async function defaultDeliver(
  ctx: Context,
  input: { root: string; trajectory: string; sessionId: string; text: string },
): Promise<{ ok: boolean; sessionId: string; how?: string; error?: string }> {
  const profile = readTrajectoryConstraintByCode(input.root, input.trajectory)
  const effective: TrajectoryConstraint = profile ?? {
    dirName: input.trajectory,
    code: input.trajectory,
    path: '',
    tools: [],
    msms: [],
    cognitiveTrajectory: { session: true, keeper: true, rebuild: true },
  }
  try {
    const existing = getTrajectoryAgent(input.sessionId)
    const ref = existing
      ? { agent: existing, sessionId: input.sessionId, resumed: true }
      : await createTrajectoryAgent(ctx, input.root, effective, input.sessionId)
    const delivered = deliverToTrajectory(ref.agent, input.text)
    if (delivered.how === 'none') {
      return { ok: false, sessionId: input.sessionId, how: delivered.how, error: 'deliverToTrajectory returned none (no steer/followup)' }
    }
    return { ok: true, sessionId: input.sessionId, how: delivered.how }
  } catch (err) {
    return { ok: false, sessionId: input.sessionId, error: err instanceof Error ? err.message : String(err) }
  }
}

async function listAllCccs(ctx: Context | null, deps: EmailInboundDeps): Promise<Array<{ name: string; root: string }>> {
  if (deps.cccs) return deps.cccs
  if (!ctx) return []
  try {
    const entries = await listCccs(ctx)
    return entries.map((e) => ({ name: e.name, root: e.root }))
  } catch {
    return []
  }
}

export interface EmailDeliveryContext {
  ctx: Context | null
  settings: EmailSettings
  deps: EmailInboundDeps
  state: EmailState
  statePath?: string
}

async function deliverMessage(
  dc: EmailDeliveryContext,
  account: EmailAccountSettings,
  parsed: ParsedEmail,
  decision: EmailRouteDecision,
  cccs: Array<{ name: string; root: string }>,
): Promise<{ outcome: 'delivered' | 'target-missing' | 'failed'; ccc?: string; trajectory?: string; sessionId?: string; error?: string }> {
  if (decision.kind !== 'machine' && decision.kind !== 'ccc' && decision.kind !== 'binding') return { outcome: 'failed', error: 'not a delivery decision' }
  const target = decision.target
  const ccc = resolveCccByAlias(target.ccc, cccs)
  if (!ccc) return { outcome: 'target-missing', ccc: target.ccc, trajectory: target.trajectory, error: `target CCC "${target.ccc}" not found` }
  const dirName = findDirNameByCode(ccc.root, target.trajectory)
  if (dirName === null) {
    return { outcome: 'target-missing', ccc: ccc.name, trajectory: target.trajectory, error: `trajectory "${target.trajectory}" not found in ${ccc.name}` }
  }

  const hash = sha256Hex(parsed.messageId ?? `${Date.now()}`).slice(0, 16)
  const attachments: Array<{ name: string; size: number; relPath: string }> = []
  const degradedNotes: string[] = []
  let total = 0
  for (const att of parsed.attachments) {
    const name = sanitizeName(att.name)
    if (att.size > ATTACHMENT_MAX_BYTES) {
      degradedNotes.push(`（附件 ${name} 超过 20 MB 上限，未保存）`)
      continue
    }
    if (total + att.size > ATTACHMENT_TOTAL_MAX_BYTES) {
      degradedNotes.push(`（附件 ${name} 超出单封 50 MB 合计上限，未保存）`)
      continue
    }
    try {
      const dir = resolveInside(ccc.root, `_tmp/email-inbound/${hash}`)
      await mkdir(dir, { recursive: true })
      const abs = join(dir, name)
      await writeFile(abs, att.data)
      total += att.size
      attachments.push({ name, size: att.size, relPath: relative(ccc.root, abs) })
    } catch {
      degradedNotes.push(`（附件 ${name} 保存失败）`)
    }
  }

  const sessionId = carrierSessionIdForEmail(dc.ctx, ccc.root, target.trajectory)
  const text = buildInboundEmailText({
    accountId: account.accountId,
    from: parsed.from,
    to: parsed.to.map((a) => a.address),
    subject: parsed.subject,
    ...(parsed.date ? { date: parsed.date } : {}),
    ...(parsed.messageId ? { messageId: parsed.messageId } : {}),
    text: parsed.text,
    attachments,
    degradedNotes,
  })
  const deliver = dc.deps.deliver ?? (dc.ctx ? (input: { root: string; trajectory: string; sessionId: string; text: string }) => defaultDeliver(dc.ctx!, input) : null)
  if (!deliver) return { outcome: 'failed', ccc: ccc.name, trajectory: target.trajectory, error: 'no delivery function available' }
  const result = await deliver({ root: ccc.root, trajectory: target.trajectory, sessionId, text })
  if (!result.ok) return { outcome: 'failed', ccc: ccc.name, trajectory: target.trajectory, sessionId, error: result.error ?? 'delivery failed' }

  const hookRel = readCccEmailSettings(ccc.root).hook
  if (hookRel) {
    void runEmailHook(ccc.root, hookRel, buildEmailIncomingHookEvent({
      cccRoot: ccc.root,
      accountId: account.accountId,
      address: account.address,
      from: parsed.from?.address ?? '',
      sessionId: result.sessionId,
      trajectory: target.trajectory,
      message: {
        ...(parsed.messageId ? { messageId: parsed.messageId } : {}),
        ...(parsed.inReplyTo ? { inReplyTo: parsed.inReplyTo } : {}),
        references: parsed.references,
        subject: parsed.subject,
        from: parsed.from?.address ?? '',
        to: parsed.to.map((a) => a.address),
        cc: parsed.cc.map((a) => a.address),
        ...(parsed.date ? { date: parsed.date } : {}),
        text: parsed.text.slice(0, 32_000),
        attachments: attachments.map((a) => ({ name: a.name, size: a.size, relPath: a.relPath })),
      },
    })).catch(() => {})
  }
  return { outcome: 'delivered', ccc: ccc.name, trajectory: target.trajectory, sessionId: result.sessionId }
}

function isSelfLoop(parsed: ParsedEmail, raw: string, settings: EmailSettings): boolean {
  const own = new Set(settings.accounts.map((a) => a.address.trim().toLowerCase()).filter((a) => a !== ''))
  const from = parsed.from?.address.trim().toLowerCase() ?? ''
  if (from !== '' && own.has(from)) return true
  const map = headerMap(raw)
  return (map.get('x-serenity-origin') ?? '').trim() !== ''
}

/**
 * 轮询一个账号的所有文件夹（连接/认证失败抛错，由 poller 退避）。
 */
export async function pollEmailAccount(
  ctx: Context | null,
  account: EmailAccountSettings,
  settings: EmailSettings,
  deps: EmailInboundDeps = {},
): Promise<PollAccountResult> {
  const statePath = deps.statePath
  const state = loadEmailState(statePath)
  const now = deps.now ?? (() => Date.now())
  const folders = account.folders && account.folders.length > 0 ? account.folders : ['INBOX']
  let processedCount = 0
  let imap: EmailImapLike | null = null
  try {
    imap = await (deps.imapFactory ?? (async (a: EmailAccountSettings) => {
      const c = new ImapClient(a.imap)
      await c.connect()
      await c.login(a.auth)
      return c
    }))(account)
    const cccs = await listAllCccs(ctx, deps)
    const cccSettings = cccs.map((c) => ({ ...c, settings: readCccEmailSettings(c.root) }))
    for (const folder of folders) {
      const sel = await imap.select(folder, account.markRead !== true)
      const uidValidity = sel.uidValidity
      const prev = getCursor(state, account.accountId, folder)
      if (prev && prev.uidValidity !== null && uidValidity !== null && prev.uidValidity !== uidValidity) {
        const all = await imap.uidSearch('ALL')
        const maxUid = all.length > 0 ? Math.max(...all) : 0
        setCursor(state, account.accountId, folder, { uidValidity, lastUid: maxUid, lastPollAt: now() })
        appendJournal(state, { ts: now(), direction: 'incoming', outcome: 'uidvalidity-reset', accountId: account.accountId, subject: `UIDVALIDITY ${prev.uidValidity} -> ${uidValidity}` })
        saveEmailState(state, statePath)
        console.warn(`[serenity-hooks] email UIDVALIDITY changed for ${account.accountId}/${folder}: ${prev.uidValidity} -> ${uidValidity}; cursor reset to ${maxUid}`)
        continue
      }
      const lastUid = prev?.lastUid ?? 0
      let cursorUid = lastUid
      const rawUids = await imap.uidSearch(`UID ${lastUid + 1}:*`)
      const uids = rawUids.filter((u) => u > lastUid).sort((a, b) => a - b)
      for (const uid of uids) {
        let raw = ''
        let parsed: ParsedEmail
        try {
          const bodyItem = account.markRead === true ? 'BODY[]' : 'BODY.PEEK[]'
          const fetched = await imap.uidFetch(uid, `UID INTERNALDATE RFC822.SIZE ${bodyItem}`)
          if (!fetched.raw) throw new Error('empty fetch')
          raw = fetched.raw.toString('utf-8')
          parsed = parseMessage(raw)
        } catch (err) {
          appendJournal(state, { ts: now(), direction: 'incoming', outcome: 'unparsed', accountId: account.accountId, uid, error: err instanceof Error ? err.message : String(err) })
          setCursor(state, account.accountId, folder, { uidValidity, lastUid: uid, lastPollAt: now() })
          cursorUid = uid
          saveEmailState(state, statePath)
          console.warn(`[serenity-hooks] email unparsed uid=${uid} account=${account.accountId}: ${err instanceof Error ? err.message : String(err)}`)
          processedCount += 1
          continue
        }
        const key = dedupeKey(parsed, uidValidity, uid)
        if (isProcessed(state, key)) {
          setCursor(state, account.accountId, folder, { uidValidity, lastUid: uid, lastPollAt: now() })
          cursorUid = uid
          saveEmailState(state, statePath)
          continue
        }
        if (isSelfLoop(parsed, raw, settings)) {
          appendJournal(state, { ts: now(), direction: 'incoming', outcome: 'self-skip', accountId: account.accountId, uid, peer: parsed.from?.address ?? '', subject: parsed.subject, ...(parsed.messageId ? { messageId: parsed.messageId } : {}) })
          setCursor(state, account.accountId, folder, { uidValidity, lastUid: uid, lastPollAt: now() })
          cursorUid = uid
          markProcessed(state, key)
          saveEmailState(state, statePath)
          processedCount += 1
          continue
        }
        const decision = decideEmailRoute({
          accountId: account.accountId,
          account,
          from: parsed.from?.address ?? '',
          to: parsed.to.map((a) => a.address),
          cc: parsed.cc.map((a) => a.address),
          deliveredTo: parsed.deliveredTo,
          subject: parsed.subject,
          subscriptions: settings.subscriptions,
          cccs: cccSettings,
        })
        for (const d of decision.defects) console.warn(`[serenity-hooks] email route config defect: ${d}`)
        if (decision.kind === 'none') {
          appendJournal(state, { ts: now(), direction: 'incoming', outcome: 'unrouted', accountId: account.accountId, uid, peer: parsed.from?.address ?? '', subject: parsed.subject, ...(parsed.messageId ? { messageId: parsed.messageId } : {}) })
          setCursor(state, account.accountId, folder, { uidValidity, lastUid: uid, lastPollAt: now() })
          cursorUid = uid
          markProcessed(state, key)
          saveEmailState(state, statePath)
          processedCount += 1
          continue
        }
        if (decision.kind === 'conflict') {
          appendJournal(state, { ts: now(), direction: 'incoming', outcome: 'conflict', accountId: account.accountId, uid, peer: parsed.from?.address ?? '', subject: parsed.subject, error: JSON.stringify(decision.hits.map((h) => h.target)) })
          saveEmailState(state, statePath)
          console.error(`[serenity-hooks] email route conflict for account=${account.accountId} uid=${uid}: ${JSON.stringify(decision.hits.map((h) => h.target))} — 不投递、不推进游标`)
          return { ok: false, processed: processedCount, error: 'route conflict (cursor not advanced)' }
        }
        const delivered = await deliverMessage({ ctx, settings, deps, state, statePath }, account, parsed, decision, cccs)
        if (delivered.outcome !== 'delivered') {
          appendJournal(state, {
            ts: now(), direction: 'incoming', outcome: delivered.outcome === 'target-missing' ? 'target-missing' : 'delivery-failed',
            accountId: account.accountId, uid, peer: parsed.from?.address ?? '', subject: parsed.subject,
            ...(parsed.messageId ? { messageId: parsed.messageId } : {}),
            ...(delivered.ccc ? { ccc: delivered.ccc } : {}),
            ...(delivered.trajectory ? { trajectory: delivered.trajectory } : {}),
            ...(delivered.error ? { error: delivered.error } : {}),
          })
          saveEmailState(state, statePath)
          console.error(`[serenity-hooks] email delivery failed (${delivered.outcome}) account=${account.accountId} uid=${uid}: ${delivered.error ?? ''} — 不推进游标`)
          return { ok: false, processed: processedCount, error: delivered.error ?? delivered.outcome }
        }
        markProcessed(state, key)
        setCursor(state, account.accountId, folder, { uidValidity, lastUid: uid, lastPollAt: now() })
        cursorUid = uid
        appendJournal(state, {
          ts: now(), direction: 'incoming', outcome: 'delivered', accountId: account.accountId, uid,
          ccc: delivered.ccc, trajectory: delivered.trajectory, peer: parsed.from?.address ?? '',
          subject: parsed.subject, ...(parsed.messageId ? { messageId: parsed.messageId } : {}),
        })
        saveEmailState(state, statePath)
        processedCount += 1
        console.log(`[serenity-hooks] email 投递：${account.accountId} uid=${uid} → ${delivered.ccc}/${delivered.trajectory} (${delivered.sessionId})`)
      }
      setCursor(state, account.accountId, folder, { uidValidity, lastUid: cursorUid, lastPollAt: now() })
    }
    ensureAccountState(state, account.accountId)
    setAccountError(state, account.accountId, null)
    saveEmailState(state, statePath)
    return { ok: true, processed: processedCount }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    setAccountError(state, account.accountId, msg)
    saveEmailState(state, statePath)
    return { ok: false, processed: processedCount, error: msg }
  } finally {
    try {
      await imap?.logout()
    } catch {
      imap?.close?.()
    }
  }
}
