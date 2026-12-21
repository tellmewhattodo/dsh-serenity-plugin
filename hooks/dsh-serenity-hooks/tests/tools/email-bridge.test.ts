import { describe, it, expect, afterEach } from 'vitest'
import { makeTempDir } from '../helpers/temp-dir.js'
import { EMAIL_BRIDGE_CAPABILITY } from '../../src/tools/email-bridge.js'
import { __setSimpleSourceForTest, defaultSimpleSettings } from '../../src/surface/settings.js'

afterEach(() => __setSimpleSourceForTest(null))

describe('tools/email-bridge 能力壳', () => {
  it('doc 说明动作与接线限制；run 在未配置时抛稳定错误码', async () => {
    expect(EMAIL_BRIDGE_CAPABILITY.doc.details).toContain('email-bridge')
    expect(EMAIL_BRIDGE_CAPABILITY.doc.parameters?.action?.enum).toContain('send')
    __setSimpleSourceForTest(() => defaultSimpleSettings())
    const tmp = makeTempDir('email-tool-')
    try {
      await expect(EMAIL_BRIDGE_CAPABILITY.run({ action: 'status' }, {
        root: tmp.path, exec: { agent: { session: { id: 's1' } } } as never, ctx: {} as never,
      })).rejects.toThrow('EMAIL_NOT_CONFIGURED')
    } finally {
      tmp.cleanup()
    }
  })

  it('run 成功返回 { ok, action, detail }', async () => {
    const settings = defaultSimpleSettings()
    settings.email = {
      enabled: true, pollIntervalSec: 60, subscriptions: [],
      accounts: [{
        accountId: 'qq-main', address: 'me@qq.com', enabled: true,
        imap: { host: 'imap.qq.com', port: 993, security: 'tls' },
        smtp: { host: 'smtp.qq.com', port: 465, security: 'tls' },
        auth: { kind: 'password', username: 'me@qq.com', password: 'p' },
      }],
    }
    __setSimpleSourceForTest(() => settings)
    const tmp = makeTempDir('email-tool-')
    try {
      const res = await EMAIL_BRIDGE_CAPABILITY.run({ action: 'status' }, {
        root: tmp.path, exec: { agent: { session: { id: 's1' } } } as never, ctx: {} as never,
      }) as { ok: boolean; action: string }
      expect(res.ok).toBe(true)
      expect(res.action).toBe('status')
    } finally {
      tmp.cleanup()
    }
  })
})
