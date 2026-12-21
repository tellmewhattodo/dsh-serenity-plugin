import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { makeTempDir } from '../helpers/temp-dir.js'
import {
  decideEmailRoute,
  matchFromPattern,
  readCccEmailSettings,
  resolveCccByAlias,
  rowMatches,
  routeScore,
} from '../../src/email/route.js'
import {
  accountBound,
  allowCccsOf,
  isAccountAllowedForCcc,
  listBoundAccounts,
  resolveEmailAccount,
} from '../../src/email/accounts.js'
import { defaultEmailSettings, emailSettingsFromConfig } from '../../src/surface/settings.js'
import type { EmailAccountSettings, EmailCccSettings, EmailSettings } from '../../src/email/types.js'

let dir = ''
beforeEach(() => {
  dir = makeTempDir('email-route-').path
  mkdirSync(join(dir, '.opencode'), { recursive: true })
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function account(overrides: Partial<EmailAccountSettings> = {}): EmailAccountSettings {
  return {
    accountId: 'qq-main',
    address: 'me@qq.com',
    enabled: true,
    imap: { host: 'imap.qq.com', port: 993, security: 'tls' },
    smtp: { host: 'smtp.qq.com', port: 465, security: 'tls' },
    auth: { kind: 'password', username: 'me@qq.com', password: 'secret' },
    ...overrides,
  }
}

function settings(overrides: Partial<EmailSettings> = {}): EmailSettings {
  return { enabled: true, pollIntervalSec: 60, accounts: [account()], subscriptions: [], ...overrides }
}

describe('email/route: CCC 配置读取', () => {
  it('缺省/坏形状 ⇒ enabled:false 空 routes；正常读取过滤空 trajectory 与空条件', () => {
    expect(readCccEmailSettings(dir)).toEqual({ enabled: false, routes: [] })
    writeFileSync(join(dir, '.opencode', 'serenity.json'), JSON.stringify({ email: { enabled: true, routes: [
      { from: '*', trajectory: 'S142' },
      { from: '', trajectory: 'S143' },
      { from: '*', trajectory: '' },
      null,
    ], hook: ' scripts/h.ts ' } }))
    const s = readCccEmailSettings(dir)
    expect(s.enabled).toBe(true)
    expect(s.hook).toBe('scripts/h.ts')
    expect(s.routes).toEqual([{ from: '*', trajectory: 'S142' }, { trajectory: 'S143' }])
  })
})

describe('email/route: 匹配与特异度', () => {
  it('from 三种形态 + to/subject/account 的 AND 匹配', () => {
    expect(matchFromPattern('boss@example.com', 'BOSS@example.com')).toBe(true)
    expect(matchFromPattern('*@example.com', 'boss@example.com')).toBe(true)
    expect(matchFromPattern('*@example.com', 'example.com')).toBe(false)
    expect(matchFromPattern('*', 'anyone@x.com')).toBe(true)
    expect(matchFromPattern('', 'a@b.com')).toBe(false)
    const base = { accountId: 'qq-main', from: 'boss@example.com', to: ['me@qq.com'], cc: [], deliveredTo: [], subject: 'Invoice 2026' }
    expect(rowMatches({ account: 'qq-main', from: 'boss@example.com', to: 'me@qq.com', subject: 'invoice' }, base)).toBe(true)
    expect(rowMatches({ account: 'other', from: '*' }, base)).toBe(false)
    expect(rowMatches({ to: 'other@qq.com' }, base)).toBe(false)
    expect(rowMatches({ subject: 'nope' }, base)).toBe(false)
    expect(rowMatches({ to: 'me@qq.com' }, { ...base, deliveredTo: ['me@qq.com'], to: [] })).toBe(true)
    expect(rowMatches({ to: 'me@qq.com' }, { ...base, cc: ['me@qq.com'], to: [] })).toBe(true)
  })

  it('特异度打分：from 精确 4 / *@domain 2 / * 1；account/to/subject 各 +1', () => {
    expect(routeScore({ from: 'a@b.com' })).toBe(4)
    expect(routeScore({ from: '*@b.com' })).toBe(2)
    expect(routeScore({ from: '*' })).toBe(1)
    expect(routeScore({ from: 'a@b.com', account: 'x', to: 'y', subject: 'z' })).toBe(7)
    expect(routeScore({})).toBe(0)
  })

  it('CCC 路由：最高分唯一 → ccc；同分多目标不同 → conflict；同目标多行 → 正常', () => {
    const input = {
      accountId: 'qq-main', account: account(),
      from: 'boss@example.com', to: ['me@qq.com'], cc: [], deliveredTo: [], subject: '发票',
      subscriptions: [],
    }
    const cccA: EmailCccSettings = { enabled: true, routes: [{ from: '*', trajectory: 'T1' }] }
    const cccB: EmailCccSettings = { enabled: true, routes: [{ from: 'boss@example.com', trajectory: 'T2' }] }
    const win = decideEmailRoute({ ...input, cccs: [{ name: 'A', root: '/a', settings: cccA }, { name: 'B', root: '/b', settings: cccB }] })
    expect(win.kind).toBe('ccc')
    if (win.kind === 'ccc') expect(win.target).toEqual({ ccc: 'B', trajectory: 'T2' })

    const conflict = decideEmailRoute({
      ...input,
      cccs: [
        { name: 'A', root: '/a', settings: { enabled: true, routes: [{ from: '*@example.com', trajectory: 'T1' }] } },
        { name: 'B', root: '/b', settings: { enabled: true, routes: [{ from: '*@example.com', trajectory: 'T2' }] } },
      ],
    })
    expect(conflict.kind).toBe('conflict')
    if (conflict.kind === 'conflict') expect(conflict.hits).toHaveLength(2)

    const same = decideEmailRoute({
      ...input,
      cccs: [
        { name: 'A', root: '/a', settings: { enabled: true, routes: [{ from: '*@example.com', trajectory: 'T1' }, { from: 'boss@example.com', trajectory: 'T1' }] } },
      ],
    })
    expect(same.kind).toBe('ccc')
  })

  it('机器级 subscriptions 优先；缺 ccc/trajectory 记 defect；allowCccs 拒绝的订阅不命中', () => {
    const input = {
      accountId: 'qq-main', account: account({ allowCccs: ['A'] }),
      from: 'boss@example.com', to: ['me@qq.com'], cc: [], deliveredTo: [], subject: 'x',
      subscriptions: [
        { ccc: 'B', trajectory: 'TB', from: '*' },
        { ccc: 'A', trajectory: 'TA', from: '*' },
        { ccc: '', trajectory: 'bad' },
      ],
      cccs: [{ name: 'A', root: '/a', settings: { enabled: true, routes: [{ from: '*', trajectory: 'T1' }] } }],
    }
    const d = decideEmailRoute(input)
    expect(d.kind).toBe('machine')
    if (d.kind === 'machine') expect(d.target).toEqual({ ccc: 'A', trajectory: 'TA' })
    expect(d.defects.length).toBe(1)
  })

  it('无命中 ⇒ none；未启用 CCC 不参与；无条件的 CCC 路由记 defect', () => {
    const input = {
      accountId: 'qq-main', account: account(), from: 'x@y.com', to: [], cc: [], deliveredTo: [], subject: '',
      subscriptions: [],
      cccs: [
        { name: 'A', root: '/a', settings: { enabled: false, routes: [{ from: '*', trajectory: 'T1' }] } },
        { name: 'B', root: '/b', settings: { enabled: true, routes: [{ trajectory: 'T2' }] } },
      ],
    }
    const d = decideEmailRoute(input)
    expect(d.kind).toBe('none')
    expect(d.defects.some((x) => x.includes('no match condition'))).toBe(true)
    expect(resolveCccByAlias('A', [{ name: 'A', root: '/a' }])).toEqual({ name: 'A', root: '/a' })
    expect(resolveCccByAlias('/a', [{ name: 'A', root: '/a' }])).toEqual({ name: 'A', root: '/a' })
    expect(resolveCccByAlias('none', [{ name: 'A', root: '/a' }])).toBeNull()
  })
})

describe('email/accounts 与 settings 归一', () => {
  it('凭据绑定判定：password 需 username+password；oauth2 需 clientId+refreshToken', () => {
    expect(accountBound(account())).toBe(true)
    expect(accountBound(account({ auth: { kind: 'password', username: 'u', password: '' } }))).toBe(false)
    expect(accountBound(account({ auth: { kind: 'oauth2', username: 'u', clientId: 'c', refreshToken: 'r' } }))).toBe(true)
    expect(accountBound(account({ auth: { kind: 'oauth2', username: 'u', clientId: 'c', refreshToken: '' } }))).toBe(false)
    expect(allowCccsOf(account({ allowCccs: [] }))).toEqual([])
    expect(allowCccsOf(account({ allowCccs: undefined }))).toEqual(['*'])
    expect(isAccountAllowedForCcc(account({ allowCccs: ['A'] }), 'A', '/a')).toBe(true)
    expect(isAccountAllowedForCcc(account({ allowCccs: ['/a'] }), 'B', '/a')).toBe(true)
    expect(isAccountAllowedForCcc(account({ allowCccs: ['A'] }), 'B', '/b')).toBe(false)
  })

  it('账号选择：禁用/未知/未授权/未绑定/未配置 的错误码', () => {
    expect(resolveEmailAccount(defaultEmailSettings(), {})).toMatchObject({ ok: false, code: 'EMAIL_NOT_CONFIGURED' })
    const s = settings({ accounts: [account(), account({ accountId: 'other', enabled: false }), account({ accountId: 'nobind', auth: { kind: 'password', username: 'u', password: '' } })] })
    expect(resolveEmailAccount(s, { accountId: 'zzz' })).toMatchObject({ ok: false, code: 'ACCOUNT_UNKNOWN' })
    expect(resolveEmailAccount(s, { accountId: 'other' })).toMatchObject({ ok: false, code: 'ACCOUNT_FORBIDDEN' })
    expect(resolveEmailAccount(settings({ accounts: [account({ allowCccs: ['A'] })] }), { accountId: 'qq-main', cccName: 'B' })).toMatchObject({ ok: false, code: 'ACCOUNT_FORBIDDEN' })
    expect(resolveEmailAccount(s, { accountId: 'nobind' })).toMatchObject({ ok: false, code: 'ACCOUNT_NOT_BOUND' })
    expect(resolveEmailAccount(s, { accountId: 'qq-main' })).toMatchObject({ ok: true })
    expect(resolveEmailAccount(s, {})).toMatchObject({ ok: true })
    expect(resolveEmailAccount(settings({ accounts: [account({ allowCccs: ['X'] })] }), {})).toMatchObject({ ok: false, code: 'ACCOUNT_FORBIDDEN' })
    expect(resolveEmailAccount(settings({ accounts: [account({ auth: { kind: 'password', username: 'u', password: '' } })] }), {})).toMatchObject({ ok: false, code: 'ACCOUNT_NOT_BOUND' })
    expect(listBoundAccounts(s)[0]).toMatchObject({ accountId: 'qq-main', bound: true, enabled: true })
  })

  it('emailSettingsFromConfig：缺省、坏行跳过、poll 最小 15、字段归一', () => {
    expect(emailSettingsFromConfig(undefined)).toEqual(defaultEmailSettings())
    const raw = {
      enabled: true,
      pollIntervalSec: 5,
      accounts: [
        {
          accountId: 'a1', address: 'a@x.com', name: 'A', enabled: true,
          imap: { host: 'imap.x.com', port: 993 },
          smtp: { host: 'smtp.x.com', port: 587, security: 'starttls' },
          auth: { kind: 'password', username: 'a@x.com', password: 'p' },
          folders: ['INBOX', ''], allowCccs: ['*'],
        },
        { accountId: '', address: 'bad@x.com' },
        { accountId: 'noauth', address: 'n@x.com', imap: { host: 'h', port: 1 }, smtp: { host: 'h', port: 1 }, auth: { kind: 'password' } },
      ],
      subscriptions: [{ ccc: 'A', trajectory: 'T', from: '*', account: '' }, { ccc: '', trajectory: 'T' }],
    }
    const out = emailSettingsFromConfig(raw as never)
    expect(out.enabled).toBe(true)
    expect(out.pollIntervalSec).toBe(15)
    expect(out.accounts).toHaveLength(1)
    expect(out.accounts[0]!.imap.security).toBe('tls')
    expect(out.accounts[0]!.folders).toEqual(['INBOX'])
    expect(out.subscriptions).toEqual([{ ccc: 'A', trajectory: 'T', from: '*' }])
  })
})
