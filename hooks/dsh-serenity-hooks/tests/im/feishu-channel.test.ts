import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { makeTempCcc, type TempDir } from '../helpers/temp-dir.js'
import {
  feishuChannel,
  isFeishuUserId,
  resolveFeishuAccount,
} from '../../src/im/feishu-channel.js'
import { installFeishuSdk, type FeishuSdk } from '../../src/im/feishu-account.js'
import { writeFeishuCredential } from '../../src/im/route.js'
import { writeEntry } from '../../src/tools/localstore/service.js'

/**
 * 飞书出站通道（im-bridge channel=feishu）：可见性三态、用户解析（形状校验 + 别名隔离）、
 * 账号解析失败码、主动发送（open_id / chat_id）、hook 记录。SDK 注入替身。
 */

const fakeState = {
  created: [] as Array<{ appId: string; appSecret: string }>,
  calls: [] as Array<{
    params: { receive_id_type: 'open_id' | 'chat_id' }
    data: { receive_id: string; msg_type: 'text'; content: string }
  }>,
  error: null as unknown,
}

const fakeSdk = {
  Client: class {
    im = {
      v1: {
        message: {
          create: async (p: {
            params: { receive_id_type: 'open_id' | 'chat_id' }
            data: { receive_id: string; msg_type: 'text'; content: string }
          }) => {
            if (fakeState.error) throw fakeState.error
            fakeState.calls.push(p)
            return {}
          },
        },
      },
    }
    constructor(p: { appId: string; appSecret: string }) {
      fakeState.created.push(p)
    }
  },
  EventDispatcher: class {
    register() {
      return {}
    }
  },
  WSClient: class {
    async start() {}
    close() {}
  },
} as unknown as FeishuSdk

const invokeWeixinHook = vi.fn()
const buildOutgoingHookEvent = vi.fn()
vi.mock('../../src/im/hook.js', () => ({
  invokeWeixinHook: (...a: unknown[]) => invokeWeixinHook(...a),
  buildOutgoingHookEvent: (...a: unknown[]) => buildOutgoingHookEvent(...a),
}))

let tcc: TempDir
let dir = ''

function writeConfig(im: Record<string, unknown>): void {
  tcc.writeJSON('.opencode/serenity.json', { im })
}

async function readyEnv(extra: Record<string, unknown> = {}): Promise<void> {
  writeConfig({
    enabled: true,
    accounts: [{ accountId: 'feishu-1', channel: 'feishu', enabled: true }],
    routes: [{ user: 'ou_user', trajectory: 'probe' }],
    ...extra,
  })
  writeFeishuCredential(dir, 'feishu-1', { appId: 'APP_X', appSecret: 'SEC_X' })
}

beforeEach(() => {
  fakeState.created = []
  fakeState.calls = []
  fakeState.error = null
  invokeWeixinHook.mockReset().mockResolvedValue(undefined)
  buildOutgoingHookEvent.mockReset().mockReturnValue({ event: 'outgoing' })
  installFeishuSdk(async () => fakeSdk)
  tcc = makeTempCcc('im-feishu-channel-')
  dir = tcc.path
  tcc.mkdir('.opencode')
})

afterEach(() => {
  installFeishuSdk(null)
  tcc.cleanup()
})

describe('飞书出站通道：ID 与可见性判据', () => {
  it('id 是 feishu', () => {
    expect(feishuChannel.id).toBe('feishu')
  })

  it('🔴 可见性三态：无飞书账号 → false；有但禁用 → false；有且启用 → true', () => {
    writeConfig({ enabled: true, accounts: [{ accountId: 'wechat-1', channel: 'weixin', enabled: true }] })
    expect(feishuChannel.isEnabled(dir)).toBe(false)
    writeConfig({ enabled: true, accounts: [{ accountId: 'feishu-1', channel: 'feishu', enabled: false }] })
    expect(feishuChannel.isEnabled(dir)).toBe(false)
    writeConfig({ enabled: true, accounts: [{ accountId: 'feishu-1', channel: 'feishu', enabled: true }] })
    expect(feishuChannel.isEnabled(dir)).toBe(true)
  })

  it('总开关关闭 ⇒ false，notEnabledReason 说 IM 总开关；桥开无账号 ⇒ 指向"加 feishu 账号"', () => {
    writeConfig({ enabled: false, accounts: [{ accountId: 'feishu-1', channel: 'feishu', enabled: true }] })
    expect(feishuChannel.isEnabled(dir)).toBe(false)
    expect(feishuChannel.notEnabledReason?.(dir)).toContain('IM bridge')
    writeConfig({ enabled: true, accounts: [] })
    expect(feishuChannel.notEnabledReason?.(dir)).toMatch(/feishu account/i)
  })
})

describe('飞书出站通道：用户解析（形状校验 + 别名隔离）', () => {
  it('isFeishuUserId：ou_ 前缀与 group: 前缀为真，微信/QQ 形状为假', () => {
    expect(isFeishuUserId('ou_abc')).toBe(true)
    expect(isFeishuUserId('group:oc_1')).toBe(true)
    expect(isFeishuUserId('someone@im.wechat')).toBe(false)
    expect(isFeishuUserId('c2c:OPENID')).toBe(false)
    expect(isFeishuUserId('ou_')).toBe(false)
    expect(isFeishuUserId('')).toBe(false)
  })

  it('裸 id 透传；别名大小写不敏感；指向别的渠道形状的别名被拒', async () => {
    writeConfig({
      enabled: true,
      accounts: [],
      aliases: { fs: 'FEISHU_USER_FS', wx: 'WEIXIN_USER_WX' },
    })
    await writeEntry(dir, 'credential', 'FEISHU_USER_FS', 'ou_ALIAS')
    await writeEntry(dir, 'credential', 'WEIXIN_USER_WX', 'someone@im.wechat')
    expect(feishuChannel.resolveUser(dir, 'ou_RAW')).toEqual({ alias: 'ou_RAW', id: 'ou_RAW' })
    expect(feishuChannel.resolveUser(dir, 'group:oc_RAW')).toEqual({
      alias: 'group:oc_RAW',
      id: 'group:oc_RAW',
    })
    expect(feishuChannel.resolveUser(dir, 'fs')).toEqual({ alias: 'fs', id: 'ou_ALIAS' })
    expect(feishuChannel.resolveUser(dir, 'FS')).toEqual({ alias: 'fs', id: 'ou_ALIAS' })
    expect(feishuChannel.resolveUser(dir, 'wx')).toBeNull()
    expect(feishuChannel.resolveUser(dir, 'someone@im.wechat')).toBeNull()
    expect(feishuChannel.resolveUser(dir, '')).toBeNull()
    expect(feishuChannel.listUsers(dir)).toEqual([{ alias: 'fs', id: 'ou_ALIAS' }])
  })
})

describe('飞书账号解析（resolveFeishuAccount）', () => {
  it('桥未启用 ⇒ BRIDGE_DISABLED', () => {
    writeConfig({ enabled: false, accounts: [] })
    expect(resolveFeishuAccount(dir)).toMatchObject({ ok: false, code: 'BRIDGE_DISABLED' })
  })

  it('只有微信账号 ⇒ NO_ACCOUNT', () => {
    writeConfig({ enabled: true, accounts: [{ accountId: 'wechat-1', channel: 'weixin', enabled: true }] })
    expect(resolveFeishuAccount(dir)).toMatchObject({ ok: false, code: 'NO_ACCOUNT' })
  })

  it('账号 id 不存在 ⇒ ACCOUNT_NOT_FOUND；未绑凭据 ⇒ ACCOUNT_NOT_BOUND', () => {
    writeConfig({ enabled: true, accounts: [{ accountId: 'feishu-1', channel: 'feishu', enabled: true }] })
    expect(resolveFeishuAccount(dir, 'feishu-9')).toMatchObject({ ok: false, code: 'ACCOUNT_NOT_FOUND' })
    expect(resolveFeishuAccount(dir, 'feishu-1')).toMatchObject({ ok: false, code: 'ACCOUNT_NOT_BOUND' })
  })

  it('凭据齐 ⇒ ok，回 appId/appSecret', async () => {
    await readyEnv()
    expect(resolveFeishuAccount(dir)).toEqual({
      ok: true,
      accountId: 'feishu-1',
      appId: 'APP_X',
      appSecret: 'SEC_X',
    })
  })
})

describe('飞书出站通道：发送', () => {
  it('单聊：receive_id_type=open_id，content 是 JSON 字符串且去 Markdown', async () => {
    await readyEnv()
    const result = await feishuChannel.send({ root: dir, userId: 'ou_user', text: '**答案**是 42' })
    expect(fakeState.created).toEqual([{ appId: 'APP_X', appSecret: 'SEC_X' }])
    expect(fakeState.calls).toHaveLength(1)
    expect(fakeState.calls[0]).toEqual({
      params: { receive_id_type: 'open_id' },
      data: {
        receive_id: 'ou_user',
        msg_type: 'text',
        content: JSON.stringify({ text: '答案是 42' }),
      },
    })
    expect(result).toMatchObject({ accountId: 'feishu-1', userId: 'ou_user' })
  })

  it('群聊：group:<chat_id> ⇒ receive_id_type=chat_id', async () => {
    await readyEnv()
    await feishuChannel.send({ root: dir, userId: 'group:oc_GROUP', text: '群里好' })
    expect(fakeState.calls[0]!.params).toEqual({ receive_id_type: 'chat_id' })
    expect(fakeState.calls[0]!.data.receive_id).toBe('oc_GROUP')
  })

  it('SDK 抛错 ⇒ 折成 SEND_FAILED（带原文）', async () => {
    await readyEnv()
    fakeState.error = new Error('network down')
    await expect(
      feishuChannel.send({ root: dir, userId: 'ou_user', text: 'x' }),
    ).rejects.toThrow(/SEND_FAILED: network down/)
  })

  it('无可用账号 ⇒ 抛带失败码的可读错误', async () => {
    writeConfig({ enabled: true, accounts: [] })
    await expect(
      feishuChannel.send({ root: dir, userId: 'ou_user', text: 'x' }),
    ).rejects.toThrow(/NO_ACCOUNT/)
  })

  it('配了 hook ⇒ 出站记录事件带 channel:feishu 与实发纯文本', async () => {
    await readyEnv({ hook: 'scripts/hook.ts' })
    await feishuChannel.send({ root: dir, userId: 'ou_user', text: '**粗** 正文' })
    expect(buildOutgoingHookEvent).toHaveBeenCalledTimes(1)
    expect(buildOutgoingHookEvent.mock.calls[0]![0]).toMatchObject({
      cccRoot: dir,
      channel: 'feishu',
      accountId: 'feishu-1',
      userId: 'ou_user',
      reply: '粗 正文',
      source: 'proactive',
    })
    expect(invokeWeixinHook).toHaveBeenCalledTimes(1)
  })

  it('不实现 sendFile（官方要上传远再发，如实返回 ACTION_UNSUPPORTED）', () => {
    expect(feishuChannel.sendFile).toBeUndefined()
  })

  it('status 快照：enabled / accounts / routes / bindings 可 JSON 化', async () => {
    await readyEnv({ accounts: [{ accountId: 'feishu-1', channel: 'feishu', enabled: true }] })
    const status = feishuChannel.status(dir)
    expect(status).toMatchObject({ enabled: true, accounts: [] })
    expect(Array.isArray(status.routes)).toBe(true)
    expect(Array.isArray(status.bindings)).toBe(true)
  })
})
