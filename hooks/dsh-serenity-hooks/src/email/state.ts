/**
 * email/state.ts — 收件游标 / 去重 / journal 持久化（~/.dsh/serenity-email-state.json，0600）。
 *
 * 不变量：去重标记只在投递成功后写入；游标只在处理成功后推进；正文永不落 ACC 状态。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, chmodSync } from 'node:fs'
import { dirname, join } from 'node:path'

export interface EmailFolderCursor {
  uidValidity: string | null
  lastUid: number
  lastPollAt: number
}

export interface EmailAccountState {
  folders: Record<string, EmailFolderCursor>
  lastError: string | null
  lastErrorAt: number | null
}

export type EmailJournalOutcome =
  | 'delivered'
  | 'unrouted'
  | 'conflict'
  | 'target-missing'
  | 'self-skip'
  | 'unparsed'
  | 'uidvalidity-reset'
  | 'send-ok'
  | 'send-failed'
  | 'delivery-failed'

export interface EmailJournalEntry {
  ts: number
  direction: 'incoming' | 'outgoing'
  outcome: EmailJournalOutcome
  accountId: string
  ccc?: string
  trajectory?: string
  peer?: string
  subject?: string
  messageId?: string
  uid?: number
  error?: string
}

export interface EmailState {
  accounts: Record<string, EmailAccountState>
  processed: string[]
  journal: EmailJournalEntry[]
}

const MAX_PROCESSED = 5000
const MAX_JOURNAL = 2000

export function emailStatePath(): string {
  const override = process.env.SERENITY_EMAIL_STATE
  if (override && override !== '') return override
  const dshHome = process.env.DSH_HOME ?? join(process.env.HOME ?? '', '.dsh')
  return join(dshHome, 'serenity-email-state.json')
}

export function emptyEmailState(): EmailState {
  return { accounts: {}, processed: [], journal: [] }
}

export function loadEmailState(path: string = emailStatePath()): EmailState {
  try {
    if (!existsSync(path)) return emptyEmailState()
    const parsed = JSON.parse(readFileSync(path, 'utf-8')) as Partial<EmailState>
    return {
      accounts: parsed.accounts && typeof parsed.accounts === 'object' ? parsed.accounts : {},
      processed: Array.isArray(parsed.processed) ? parsed.processed.filter((x): x is string => typeof x === 'string') : [],
      journal: Array.isArray(parsed.journal) ? parsed.journal.filter((x) => x && typeof x === 'object') as EmailJournalEntry[] : [],
    }
  } catch {
    return emptyEmailState()
  }
}

export function saveEmailState(state: EmailState, path: string = emailStatePath()): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { encoding: 'utf-8', mode: 0o600 })
  renameSync(tmp, path)
  try {
    chmodSync(path, 0o600)
  } catch {
    /* Windows / 权限环境忽略 */
  }
}

export function ensureAccountState(state: EmailState, accountId: string): EmailAccountState {
  let a = state.accounts[accountId]
  if (!a) {
    a = { folders: {}, lastError: null, lastErrorAt: null }
    state.accounts[accountId] = a
  }
  return a
}

export function getCursor(state: EmailState, accountId: string, folder: string): EmailFolderCursor | null {
  return state.accounts[accountId]?.folders[folder] ?? null
}

export function setCursor(
  state: EmailState,
  accountId: string,
  folder: string,
  cursor: EmailFolderCursor,
): void {
  const a = ensureAccountState(state, accountId)
  a.folders[folder] = cursor
}

export function setAccountError(state: EmailState, accountId: string, error: string | null): void {
  const a = ensureAccountState(state, accountId)
  a.lastError = error
  a.lastErrorAt = error === null ? null : Date.now()
}

export function isProcessed(state: EmailState, key: string): boolean {
  return state.processed.includes(key)
}

export function markProcessed(state: EmailState, key: string): void {
  if (state.processed.includes(key)) return
  state.processed.push(key)
  if (state.processed.length > MAX_PROCESSED) {
    state.processed.splice(0, state.processed.length - MAX_PROCESSED)
  }
}

export function appendJournal(state: EmailState, entry: EmailJournalEntry): void {
  state.journal.push(entry)
  if (state.journal.length > MAX_JOURNAL) {
    state.journal.splice(0, state.journal.length - MAX_JOURNAL)
  }
}
