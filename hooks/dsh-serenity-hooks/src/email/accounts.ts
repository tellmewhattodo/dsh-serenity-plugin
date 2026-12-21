/**
 * email/accounts.ts — ACC 全局邮箱账号的读取/选择/授权判定。
 *
 * 凭据只来自账号行（plugin Config）；错误与 status 只回 bound 布尔，不回凭据值。
 */

import type { EmailAccountSettings, EmailAuth, EmailSettings } from './config-types.js'

export interface EmailAccountResolution {
  ok: true
  account: EmailAccountSettings
  bound: boolean
}

export interface EmailAccountResolutionError {
  ok: false
  code: 'EMAIL_NOT_CONFIGURED' | 'ACCOUNT_UNKNOWN' | 'ACCOUNT_NOT_BOUND' | 'ACCOUNT_FORBIDDEN'
  error: string
  remediation?: string
}

export type EmailAccountResolutionResult = EmailAccountResolution | EmailAccountResolutionError

export function accountBound(account: EmailAccountSettings): boolean {
  const auth = account.auth
  if (!auth || typeof auth !== 'object') return false
  if (auth.kind === 'password') return typeof auth.username === 'string' && auth.username !== '' && typeof auth.password === 'string' && auth.password !== ''
  if (auth.kind === 'oauth2') return typeof auth.username === 'string' && auth.username !== '' && typeof auth.clientId === 'string' && auth.clientId !== '' && typeof auth.refreshToken === 'string' && auth.refreshToken !== ''
  return false
}

export function allowCccsOf(account: EmailAccountSettings): string[] {
  const list = account.allowCccs
  if (!Array.isArray(list)) return ['*']
  return list
}

export function isAccountAllowedForCcc(account: EmailAccountSettings, cccName: string | null | undefined, cccRoot?: string): boolean {
  const allow = allowCccsOf(account)
  if (allow.includes('*')) return true
  const name = (cccName ?? '').trim()
  const root = (cccRoot ?? '').trim()
  return allow.some((entry) => {
    const v = entry.trim()
    return v !== '' && ((name !== '' && v === name) || (root !== '' && v === root))
  })
}

/** 发送/查询时的账号选择：--account 指定，缺省 = 第一个 enabled 且 allowCccs 允许本 CCC 的账号 */
export function resolveEmailAccount(
  settings: EmailSettings,
  input: { accountId?: string; cccName?: string | null; cccRoot?: string },
): EmailAccountResolutionResult {
  if (!settings.enabled || settings.accounts.length === 0) {
    return {
      ok: false,
      code: 'EMAIL_NOT_CONFIGURED',
      error: 'email bridge is not configured (ACC global email.enabled is false or accounts is empty)',
      remediation: 'Enable the email bridge and add an account in the ACC settings panel (plugin Config email.accounts)',
    }
  }
  const wanted = (input.accountId ?? '').trim()
  if (wanted !== '') {
    const found = settings.accounts.find((a) => a.accountId === wanted)
    if (!found) {
      return {
        ok: false,
        code: 'ACCOUNT_UNKNOWN',
        error: `unknown email account "${wanted}"`,
        remediation: `Known accounts: ${settings.accounts.map((a) => a.accountId).join(', ')}`,
      }
    }
    if (found.enabled === false) {
      return { ok: false, code: 'ACCOUNT_FORBIDDEN', error: `email account "${wanted}" is disabled`, remediation: 'Enable the account in ACC settings' }
    }
    if (!isAccountAllowedForCcc(found, input.cccName, input.cccRoot)) {
      return {
        ok: false,
        code: 'ACCOUNT_FORBIDDEN',
        error: `email account "${wanted}" is not allowed for this CCC`,
        remediation: `Add this CCC to the account's allowCccs (current: ${allowCccsOf(found).join(', ')})`,
      }
    }
    if (!accountBound(found)) {
      return {
        ok: false,
        code: 'ACCOUNT_NOT_BOUND',
        error: `email account "${wanted}" has no credentials bound`,
        remediation: 'Fill the account auth credentials in the ACC settings panel',
      }
    }
    return { ok: true, account: found, bound: true }
  }
  for (const account of settings.accounts) {
    if (account.enabled === false) continue
    if (!isAccountAllowedForCcc(account, input.cccName, input.cccRoot)) continue
    if (!accountBound(account)) continue
    return { ok: true, account, bound: true }
  }
  const anyAllowed = settings.accounts.find((a) => a.enabled !== false && isAccountAllowedForCcc(a, input.cccName, input.cccRoot))
  if (anyAllowed) {
    return {
      ok: false,
      code: 'ACCOUNT_NOT_BOUND',
      error: 'no enabled, bound email account is allowed for this CCC',
      remediation: `Fill credentials for "${anyAllowed.accountId}" in the ACC settings panel`,
    }
  }
  return {
    ok: false,
    code: 'ACCOUNT_FORBIDDEN',
    error: 'no enabled email account allows this CCC',
    remediation: 'Add this CCC to an account allowCccs list in ACC settings',
  }
}

export function accountByAddress(settings: EmailSettings, address: string): EmailAccountSettings | null {
  const want = address.trim().toLowerCase()
  if (want === '') return null
  return settings.accounts.find((a) => a.address.trim().toLowerCase() === want) ?? null
}

export function authUsername(auth: EmailAuth): string {
  return auth.username
}

export function listBoundAccounts(settings: EmailSettings): Array<{ accountId: string; address: string; bound: boolean; enabled: boolean }> {
  return settings.accounts.map((a) => ({
    accountId: a.accountId,
    address: a.address,
    bound: accountBound(a),
    enabled: a.enabled !== false,
  }))
}
