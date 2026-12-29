import { describe, it, expect, afterEach, vi } from 'vitest'
import { makeTempDir } from '../helpers/temp-dir.js'
import { __setSimpleSourceForTest, defaultSimpleSettings } from '../../src/surface/settings.js'
import {
  emailPollerStatus,
  registerEmailBridge,
  stopAllEmailPollers,
  syncEmailPollers,
} from '../../src/email/poller.js'
import type { EmailInboundDeps, EmailImapLike } from '../../src/email/inbound.js'
import type { EmailSettings } from '../../src/email/types.js'

function account(): EmailSettings['accounts'][number] {
  return {
    accountId: 'qq-main', address: 'me@qq.com', enabled: true,
    imap: { host: 'imap.qq.com', port: 993, security: 'tls' },
    smtp: { host: 'smtp.qq.com', port: 465, security: 'tls' },
    auth: { kind: 'password', username: 'me@qq.com', password: 'p' },
  }
}

function fakeImap(): EmailImapLike {
  return {
    async select() { return { uidValidity: '1', exists: 0 } },
    async uidSearch() { return [] },
    async uidFetch(uid) { return { uid } },
    async list() { return ['INBOX'] },
    async logout() {},
  }
}

afterEach(() => {
  stopAllEmailPollers()
  __setSimpleSourceForTest(null)
  vi.useRealTimers()
})

describe('email/poller', () => {
  it('未启用/无账号 ⇒ 不起循环；停用后循环被移除', () => {
    __setSimpleSourceForTest(() => defaultSimpleSettings())
    syncEmailPollers({} as never)
    expect(emailPollerStatus()).toEqual([])
  })

  it('启用且有绑定账号 ⇒ 起循环、轮询一次后记录 lastPollAt；停用后移除', async () => {
    vi.useFakeTimers()
    const tmp = makeTempDir('email-poller-')
    try {
      const settings: EmailSettings = { enabled: true, pollIntervalSec: 15, accounts: [account()], subscriptions: [] }
      __setSimpleSourceForTest(() => ({ ...defaultSimpleSettings(), email: settings }))
      const deps: EmailInboundDeps = { statePath: tmp.join('state.json'), cccs: [], imapFactory: async () => fakeImap() }
      syncEmailPollers({} as never, deps)
      expect(emailPollerStatus().map((s) => s.accountId)).toEqual(['qq-main'])
      await vi.advanceTimersByTimeAsync(0)
      expect(emailPollerStatus()[0]!.lastPollAt).not.toBeNull()
      expect(emailPollerStatus()[0]!.lastError).toBeNull()

      settings.enabled = false
      syncEmailPollers({} as never, deps)
      expect(emailPollerStatus()).toEqual([])
    } finally {
      tmp.cleanup()
    }
  })

  it('未绑定账号不启动；registerEmailBridge 装配后可 stopAllEmailPollers 清理', () => {
    vi.useFakeTimers()
    const unbound: EmailSettings = {
      enabled: true, pollIntervalSec: 60,
      accounts: [{ ...account(), auth: { kind: 'password', username: 'u', password: '' } }],
      subscriptions: [],
    }
    __setSimpleSourceForTest(() => ({ ...defaultSimpleSettings(), email: unbound }))
    syncEmailPollers({} as never)
    expect(emailPollerStatus()).toEqual([])

    __setSimpleSourceForTest(() => defaultSimpleSettings())
    registerEmailBridge({} as never)
    stopAllEmailPollers()
    expect(emailPollerStatus()).toEqual([])
  })
})
