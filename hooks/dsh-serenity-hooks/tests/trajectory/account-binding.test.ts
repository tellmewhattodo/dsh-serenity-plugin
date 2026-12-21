import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeTempCcc, makeTempDir, type TempDir } from '../helpers/temp-dir.js'
import {
  parseAccountBinding,
  readAccountBindings,
  lookupAccountBinding,
  bindingForTrajectoryCode,
} from '../../src/trajectory/account-binding.js'
import {
  resolveImInboundTrajectory,
  imTrajectoryForOutbound,
  listImBindingRows,
} from '../../src/im/route.js'
import { isImWiredTrajectory } from '../../src/im/channels.js'
import { decideEmailRoute, type EmailRouteMatchInput } from '../../src/email/route.js'

let root = ''
let ccc: TempDir

function makeTrajectory(dirName: string, kind?: 'im' | 'email', content?: string): string {
  const dir = join(root, 'AGENT_SESSIONS', dirName)
  mkdirSync(dir, { recursive: true })
  if (kind !== undefined && content !== undefined) {
    writeFileSync(join(dir, kind === 'im' ? 'im-account' : 'email-account'), content, 'utf-8')
  }
  return dir
}

function writeConfig(im: Record<string, unknown>, email?: Record<string, unknown>): void {
  mkdirSync(join(root, '.opencode'), { recursive: true })
  writeFileSync(join(root, '.opencode', 'serenity.json'), JSON.stringify({ im, ...(email ? { email } : {}) }), 'utf-8')
}

beforeEach(() => {
  ccc = makeTempCcc('account-binding-')
  root = ccc.path
  ccc.mkdir('AGENT_SESSIONS')
})

afterEach(() => {
  ccc.cleanup()
})

describe('parseAccountBinding（单行文件）', () => {
  it('跳过空行与 # 注释，取第一条有效行', () => {
    expect(parseAccountBinding('# 注释\n\n  wechat-1  \n')).toEqual({ accountId: 'wechat-1', extra: [] })
  })

  it('多余的有效行进 extra（1:1 只认一条，不悄悄吞掉）', () => {
    expect(parseAccountBinding('wechat-1\nwechat-2\n')).toEqual({ accountId: 'wechat-1', extra: ['wechat-2'] })
  })

  it('全空/全注释 ⇒ null', () => {
    expect(parseAccountBinding('# only comment\n\n')).toEqual({ accountId: null, extra: [] })
  })
})

describe('readAccountBindings（扫活跃轨迹）', () => {
  it('读取 im-account，跳过 _ / . 前缀目录，按目录名排序', () => {
    makeTrajectory('2026-12-20--T2--b', 'im', 'wechat-2\n')
    makeTrajectory('2026-12-19--T1--a', 'im', 'wechat-1\n')
    makeTrajectory('_archived', 'im', 'wechat-9\n')
    makeTrajectory('.hidden', 'im', 'wechat-8\n')
    const scan = readAccountBindings(root, 'im')
    expect(scan.bindings.map((b) => ({ code: b.code, accountId: b.accountId }))).toEqual([
      { code: 'T1', accountId: 'wechat-1' },
      { code: 'T2', accountId: 'wechat-2' },
    ])
    expect(scan.defects).toEqual([])
  })

  it('文件存在但无有效行 / 多余有效行 ⇒ defects 响亮（不静默跳过）', () => {
    makeTrajectory('2026-12-19--T1--empty', 'im', '# nothing\n')
    makeTrajectory('2026-12-19--T2--extra', 'im', 'wechat-1\nwechat-2\n')
    const scan = readAccountBindings(root, 'im')
    expect(scan.bindings).toHaveLength(1)
    expect(scan.bindings[0]!.accountId).toBe('wechat-1')
    expect(scan.defects.some((d) => d.includes('T1') && d.includes('no account id'))).toBe(true)
    expect(scan.defects.some((d) => d.includes('T2') && d.includes('extra active line'))).toBe(true)
  })

  it('没有 AGENT_SESSIONS 目录 ⇒ 空且不抛', () => {
    const bareT = makeTempDir('account-binding-bare-')
    try {
      expect(readAccountBindings(bareT.path, 'email')).toEqual({ bindings: [], defects: [] })
    } finally {
      bareT.cleanup()
    }
  })

  it('email-account 与 im-account 互不串读', () => {
    makeTrajectory('2026-12-19--T1--a', 'email', 'qq-main\n')
    expect(readAccountBindings(root, 'im').bindings).toEqual([])
    expect(readAccountBindings(root, 'email').bindings[0]!.accountId).toBe('qq-main')
  })
})

describe('lookupAccountBinding / bindingForTrajectoryCode', () => {
  const bindings = [
    { dirName: '2026-12-19--T1--a', code: 'T1', accountId: 'wechat-1', defects: [] },
    { dirName: '2026-12-19--T2--b', code: 'T2', accountId: 'wechat-1', defects: [] },
    { dirName: '2026-12-19--T3--c', code: 'T3', accountId: 'wechat-2', defects: [] },
  ]

  it('无命中 ⇒ none；唯一 ⇒ unique；多绑 ⇒ conflict 且不替调用方任选', () => {
    expect(lookupAccountBinding(bindings, 'wechat-9')).toEqual({ kind: 'none' })
    expect(lookupAccountBinding(bindings, 'wechat-2').kind).toBe('unique')
    const conflict = lookupAccountBinding(bindings, 'wechat-1')
    expect(conflict.kind).toBe('conflict')
    if (conflict.kind === 'conflict') expect(conflict.bindings).toHaveLength(2)
  })

  it('bindingForTrajectoryCode 按编码找到绑定；无绑定 ⇒ null', () => {
    makeTrajectory('2026-12-19--T1--a', 'email', 'qq-main\n')
    expect(bindingForTrajectoryCode(root, 'T1', 'email')?.accountId).toBe('qq-main')
    expect(bindingForTrajectoryCode(root, 'T2', 'email')).toBeNull()
  })
})

describe('IM 入站解析：绑定优先 → 旧 routes 回退', () => {
  it('绑定文件命中 ⇒ 用绑定（即使旧 routes 指向另一条轨迹）', () => {
    makeTrajectory('2026-12-19--T1--a', 'im', 'wechat-1\n')
    writeConfig({ enabled: true, accounts: [{ accountId: 'wechat-1', channel: 'weixin', enabled: true }], routes: [{ user: '*', trajectory: 'OLD' }] })
    const res = resolveImInboundTrajectory(root, 'wechat-1', 'u@im.wechat')
    expect(res).toEqual({ trajectory: 'T1', source: 'binding', defects: [] })
  })

  it('无绑定文件 ⇒ 回退旧 routes（向前兼容）', () => {
    makeTrajectory('2026-12-19--T1--a')
    writeConfig({ enabled: true, accounts: [{ accountId: 'wechat-1', channel: 'weixin', enabled: true }], routes: [{ user: '*', trajectory: 'T1' }] })
    expect(resolveImInboundTrajectory(root, 'wechat-1', 'u@im.wechat')).toEqual({ trajectory: 'T1', source: 'routes', defects: [] })
  })

  it('多轨迹绑同一账号 ⇒ conflict（trajectory null + defects 指名冲突）', () => {
    makeTrajectory('2026-12-19--T1--a', 'im', 'wechat-1\n')
    makeTrajectory('2026-12-19--T2--b', 'im', 'wechat-1\n')
    writeConfig({ enabled: true, accounts: [{ accountId: 'wechat-1', channel: 'weixin', enabled: true }], routes: [] })
    const res = resolveImInboundTrajectory(root, 'wechat-1', 'u@im.wechat')
    expect(res.trajectory).toBeNull()
    expect(res.source).toBe('conflict')
    expect(res.defects.some((d) => d.includes('wechat-1') && d.includes('1:1'))).toBe(true)
  })

  it('既无绑定也无 routes ⇒ none', () => {
    writeConfig({ enabled: true, accounts: [], routes: [] })
    expect(resolveImInboundTrajectory(root, 'wechat-1', 'u@im.wechat')).toEqual({ trajectory: null, source: 'none', defects: [] })
  })
})

describe('IM 接线判据与 status 绑定行', () => {
  it('isImWiredTrajectory：绑定账号存在且启用 ⇒ true；账号不存在 ⇒ false', () => {
    makeTrajectory('2026-12-19--T1--a', 'im', 'wechat-1\n')
    makeTrajectory('2026-12-19--T2--b', 'im', 'ghost\n')
    writeConfig({ enabled: true, accounts: [{ accountId: 'wechat-1', channel: 'weixin', enabled: true }], routes: [] })
    expect(isImWiredTrajectory(root, 'T1')).toBe(true)
    expect(isImWiredTrajectory(root, 'T2')).toBe(false)
  })

  it('isImWiredTrajectory：旧 routes 点名仍算接线（回退）', () => {
    makeTrajectory('2026-12-19--T1--a')
    writeConfig({ enabled: true, accounts: [{ accountId: 'wechat-1', channel: 'weixin', enabled: true }], routes: [{ user: '*', trajectory: 'T1' }] })
    expect(isImWiredTrajectory(root, 'T1')).toBe(true)
  })

  it('imTrajectoryForOutbound：账号绑定优先，否则回退旧 routes，都无 ⇒ 空串', () => {
    makeTrajectory('2026-12-19--T1--a', 'im', 'wechat-1\n')
    writeConfig({ enabled: true, accounts: [{ accountId: 'wechat-1', channel: 'weixin', enabled: true }], routes: [{ user: 'u@im.wechat', trajectory: 'TOLD' }] })
    expect(imTrajectoryForOutbound(root, 'wechat-1', 'u@im.wechat')).toBe('T1')
    expect(imTrajectoryForOutbound(root, 'wechat-2', 'u@im.wechat')).toBe('TOLD')
    expect(imTrajectoryForOutbound(root, 'wechat-3', 'nobody@im.wechat')).toBe('')
  })

  it('listImBindingRows 只列存在性读数（accountExists）', () => {
    makeTrajectory('2026-12-19--T1--a', 'im', 'wechat-1\n')
    makeTrajectory('2026-12-19--T2--b', 'im', 'ghost\n')
    writeConfig({ enabled: true, accounts: [{ accountId: 'wechat-1', channel: 'weixin', enabled: true }], routes: [] })
    const rows = listImBindingRows(root, 'weixin')
    expect(rows.map((r) => ({ trajectory: r.trajectory, accountId: r.accountId, accountExists: r.accountExists }))).toEqual([
      { trajectory: 'T1', accountId: 'wechat-1', accountExists: true },
      { trajectory: 'T2', accountId: 'ghost', accountExists: false },
    ])
  })
})

describe('邮箱路由：绑定优先 → 旧路由回退', () => {
  function input(overrides: Partial<EmailRouteMatchInput> = {}): EmailRouteMatchInput {
    return {
      accountId: 'qq-main',
      account: {
        accountId: 'qq-main',
        address: 'serenity@example.com',
        enabled: true,
        imap: { host: 'imap.example.com', port: 993, security: 'tls' },
        smtp: { host: 'smtp.example.com', port: 465, security: 'tls' },
        auth: { kind: 'password', username: 'serenity@example.com', password: 'x' },
      } as never,
      from: 'boss@example.com',
      to: ['serenity@example.com'],
      cc: [],
      deliveredTo: [],
      subject: 'hi',
      subscriptions: [],
      cccs: [{ name: 'home-serenity', root, settings: { enabled: true, routes: [{ from: '*', trajectory: 'OLD' }] } }],
      ...overrides,
    }
  }

  it('绑定文件命中 ⇒ kind=binding，优先于旧 routes', () => {
    makeTrajectory('2026-12-19--T1--a', 'email', 'qq-main\n')
    const d = decideEmailRoute(input())
    expect(d.kind).toBe('binding')
    if (d.kind === 'binding') expect(d.target).toEqual({ ccc: 'home-serenity', trajectory: 'T1' })
  })

  it('无绑定 ⇒ 回退旧 routes（kind=ccc）', () => {
    makeTrajectory('2026-12-19--T1--a')
    const d = decideEmailRoute(input())
    expect(d.kind).toBe('ccc')
  })

  it('多轨迹绑同一账号 ⇒ conflict（不投递）', () => {
    makeTrajectory('2026-12-19--T1--a', 'email', 'qq-main\n')
    makeTrajectory('2026-12-19--T2--b', 'email', 'qq-main\n')
    const d = decideEmailRoute(input())
    expect(d.kind).toBe('conflict')
    expect(d.defects.some((x) => x.includes('multiple trajectories'))).toBe(true)
  })

  it('CCC email.enabled=false ⇒ 绑定文件不生效（回退旧逻辑/不命中）', () => {
    makeTrajectory('2026-12-19--T1--a', 'email', 'qq-main\n')
    const d = decideEmailRoute(input({ cccs: [{ name: 'home-serenity', root, settings: { enabled: false, routes: [] } }] }))
    expect(d.kind).toBe('none')
  })
})
