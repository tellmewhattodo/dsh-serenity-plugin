import { describe, it, expect, beforeEach, afterEach, vi, type Mock } from 'vitest'
import {
  __closeAllFeishuConnectionsForTest,
  __resetFeishuSeenForTest,
  FEISHU_GROUP_PREFIX,
  FEISHU_OPEN_ID_PREFIX,
  feishuAccountImpl,
  feishuEventToInbound,
  feishuTargetFromUserId,
  installFeishuAccountImpl,
  installFeishuSdk,
  loadFeishuSdk,
  type FeishuEventData,
  type FeishuSdk,
} from '../../src/im/feishu-account.js'
import { __resetImAccountImplsForTest, getImAccountImpl } from '../../src/im/accounts.js'

/**
 * 飞书账号实现（入站事件转译 + 长连接循环 + 出站 io）。
 * ⛔ 不证明能连上真飞书 —— SDK 全程注入替身（真网络要真 App ID/Secret）。
 */

vi.mock('../../src/im/inbound-event.js', () => ({
  handleInboundEvent: vi.fn(async () => {}),
  resolveInboundTarget: vi.fn(async () => ({ root: '/target-root' })),
}))

const fake = {
  handlers: {} as Record<string, (d: unknown) => unknown>,
  created: [] as Array<{ appId: string; appSecret: string }>,
  createCalls: [] as unknown[],
  started: 0,
  closed: 0,
}

const fakeSdk = {
  Client: class {
    im = {
      v1: {
        message: {
          create: async (p: unknown) => {
            fake.createCalls.push(p)
            return {}
          },
        },
      },
    }
    constructor(p: { appId: string; appSecret: string }) {
      fake.created.push(p)
    }
  },
  EventDispatcher: class {
    register(h: Record<string, (d: never) => unknown>) {
      fake.handlers = h as unknown as Record<string, (d: unknown) => unknown>
      return h
    }
  },
  WSClient: class {
    async start() {
      fake.started++
    }
    close() {
      fake.closed++
    }
  },
} as unknown as FeishuSdk

function tick(ms = 10): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

const p2pEvent = (over: Partial<FeishuEventData> = {}): FeishuEventData => ({
  sender: { sender_id: { open_id: 'ou_SENDER' }, sender_type: 'user' },
  message: {
    message_id: 'om_MSG_1',
    chat_type: 'p2p',
    message_type: 'text',
    content: JSON.stringify({ text: '你好' }),
  },
  ...over,
})

beforeEach(async () => {
  fake.handlers = {}
  fake.created = []
  fake.createCalls = []
  fake.started = 0
  fake.closed = 0
  __resetFeishuSeenForTest()
  const { handleInboundEvent, resolveInboundTarget } = await import('../../src/im/inbound-event.js')
  ;(handleInboundEvent as unknown as Mock).mockClear()
  ;(resolveInboundTarget as unknown as Mock).mockClear()
  installFeishuSdk(async () => fakeSdk)
})

afterEach(() => {
  __closeAllFeishuConnectionsForTest()
  __resetFeishuSeenForTest()
  installFeishuSdk(null)
  __resetImAccountImplsForTest()
})

describe('飞书事件转译（feishuEventToInbound）', () => {
  it('单聊文本：userId = open_id，正文解析出文本', () => {
    expect(feishuEventToInbound(p2pEvent())).toEqual({
      userId: 'ou_SENDER',
      text: '你好',
      media: [],
      hasVoice: false,
      replyRef: undefined,
    })
  })

  it('@提及占位符 @_user_N 换回 @名字；未登记的占位符剔除', () => {
    const ev = p2pEvent({
      message: {
        message_id: 'om_2',
        chat_type: 'p2p',
        message_type: 'text',
        content: JSON.stringify({ text: '@_user_1 帮我看下 @_user_2' }),
        mentions: [{ key: '@_user_1', name: '小明' }],
      },
    })
    expect(feishuEventToInbound(ev)?.text).toBe('@小明 帮我看下')
  })

  it('群聊：userId = group:<chat_id>，正文首行带发言人 open_id', () => {
    const ev = feishuEventToInbound(
      p2pEvent({
        message: {
          message_id: 'om_3',
          chat_id: 'oc_GROUP',
          chat_type: 'group',
          message_type: 'text',
          content: JSON.stringify({ text: '群里好' }),
        },
      }),
    )
    expect(ev?.userId).toBe(`${FEISHU_GROUP_PREFIX}oc_GROUP`)
    expect(ev?.text).toBe('（飞书群成员：open_id=ou_SENDER）\n群里好')
  })

  it('群聊缺 chat_id ⇒ null（不造半个群标识）', () => {
    const ev = p2pEvent({
      message: { message_id: 'om_4', chat_type: 'group', message_type: 'text', content: '{"text":"x"}' },
    })
    expect(feishuEventToInbound(ev)).toBeNull()
  })

  it('应用/机器人自己发的消息丢弃（防自激）', () => {
    expect(feishuEventToInbound(p2pEvent({ sender: { sender_id: { open_id: 'ou_BOT' }, sender_type: 'app' } }))).toBeNull()
    expect(feishuEventToInbound(p2pEvent({ sender: { sender_id: { open_id: 'ou_BOT' }, sender_type: 'bot' } }))).toBeNull()
  })

  it('缺发送者 / 缺 message_id ⇒ null', () => {
    expect(feishuEventToInbound({ message: p2pEvent().message })).toBeNull()
    expect(
      feishuEventToInbound({
        sender: { sender_id: { open_id: 'ou_SENDER' } },
        message: { chat_type: 'p2p', message_type: 'text', content: '{"text":"x"}' },
      }),
    ).toBeNull()
  })

  it('非文本消息 / 非法 JSON / 空文本 ⇒ text 为 null 但事件仍成立', () => {
    const img = p2pEvent({
      message: { message_id: 'om_5', chat_type: 'p2p', message_type: 'image', content: '{"image_key":"x"}' },
    })
    expect(feishuEventToInbound(img)?.text).toBeNull()
    const bad = p2pEvent({
      message: { message_id: 'om_6', chat_type: 'p2p', message_type: 'text', content: 'not-json' },
    })
    expect(feishuEventToInbound(bad)?.text).toBeNull()
    const blank = p2pEvent({
      message: { message_id: 'om_7', chat_type: 'p2p', message_type: 'text', content: '{"text":"   "}' },
    })
    expect(feishuEventToInbound(blank)?.text).toBeNull()
  })
})

describe('出站目标解析（feishuTargetFromUserId）', () => {
  it('group:<chat_id> ⇒ chat_id；纯 open_id ⇒ open_id', () => {
    expect(feishuTargetFromUserId('group:oc_1')).toEqual({ receiveIdType: 'chat_id', receiveId: 'oc_1' })
    expect(feishuTargetFromUserId(` ${FEISHU_OPEN_ID_PREFIX}abc `)).toEqual({
      receiveIdType: 'open_id',
      receiveId: `${FEISHU_OPEN_ID_PREFIX}abc`,
    })
  })
})

describe('账号实现登记（feishuAccountImpl）', () => {
  it('channel 是 feishu；凭据需 appId 与 token(appSecret) 都非空', () => {
    expect(feishuAccountImpl.channel).toBe('feishu')
    expect(feishuAccountImpl.isReady({ appId: 'a', token: 's' })).toBe(true)
    expect(feishuAccountImpl.isReady({ appId: 'a' })).toBe(false)
    expect(feishuAccountImpl.isReady({ token: 's' })).toBe(false)
    expect(feishuAccountImpl.notReadyReason?.({})).toContain('appId 或 appSecret')
  })

  it('installFeishuAccountImpl 后派发表能取到 feishu 实现', () => {
    expect(getImAccountImpl('feishu')).toBeNull()
    installFeishuAccountImpl()
    expect(getImAccountImpl('feishu')?.channel).toBe('feishu')
  })
})

describe('长连接接收循环（SDK 注入）', () => {
  it('凭据不全 ⇒ loop.lastError 说明原因，不起连接', async () => {
    const loop = feishuAccountImpl.startLoop({
      ctx: {},
      root: '/ccc',
      accountId: 'feishu-1',
      cred: {},
      machine: false,
    })
    await tick()
    expect(loop.lastError).toContain('飞书凭据不全')
    expect(fake.started).toBe(0)
  })

  it('收到消息 ⇒ 走 handleInboundEvent（CCC 根）、重推同 message_id 只处理一次；stopped 后关连接', async () => {
    const ctx = { tag: 'ctx' }
    const loop = feishuAccountImpl.startLoop({
      ctx,
      root: '/ccc',
      accountId: 'feishu-1',
      cred: { appId: 'APP', token: 'SEC' },
      machine: false,
    })
    await tick()
    expect(fake.started).toBe(1)
    expect(fake.created[0]).toEqual({ appId: 'APP', appSecret: 'SEC' })
    const handler = fake.handlers['im.message.receive_v1']!
    handler(p2pEvent())
    await tick()
    const { handleInboundEvent } = await import('../../src/im/inbound-event.js')
    const h = handleInboundEvent as unknown as Mock
    expect(h).toHaveBeenCalledTimes(1)
    const [c0, c1, c2, io, ev, opts] = h.mock.calls[0]!
    expect(c0).toBe(ctx)
    expect(c1).toBe('/ccc')
    expect(c2).toBe('feishu-1')
    expect(ev).toMatchObject({ userId: 'ou_SENDER', text: '你好' })
    expect(opts).toEqual({ channel: 'feishu' })

    // 出站 io：按目标前缀选 receive_id_type，content 是 JSON 字符串且去 Markdown
    await (io as { sendText: (x: { toUserId: string; text: string }) => Promise<void> }).sendText({
      toUserId: 'ou_SENDER',
      text: '**回复**',
    })
    expect(fake.createCalls[0]).toEqual({
      params: { receive_id_type: 'open_id' },
      data: { receive_id: 'ou_SENDER', msg_type: 'text', content: JSON.stringify({ text: '回复' }) },
    })

    // 同 message_id 重推（飞书超时重推）⇒ 丢弃
    handler(p2pEvent())
    await tick()
    expect(h).toHaveBeenCalledTimes(1)

    loop.stopped = true
    await tick(320)
    expect(fake.closed).toBeGreaterThanOrEqual(1)
  })

  it('机器级模式（machine=true）⇒ 先 resolveInboundTarget，再投到目标 CCC', async () => {
    feishuAccountImpl.startLoop({
      ctx: {},
      root: '/machine',
      accountId: 'feishu-2',
      cred: { appId: 'A2', token: 'S2' },
      machine: true,
    })
    await tick()
    const handler = fake.handlers['im.message.receive_v1']!
    handler(p2pEvent())
    await tick()
    const { handleInboundEvent, resolveInboundTarget } = await import('../../src/im/inbound-event.js')
    const r = resolveInboundTarget as unknown as Mock
    const h = handleInboundEvent as unknown as Mock
    expect(r).toHaveBeenCalledWith({}, { account: 'feishu-2', user: 'ou_SENDER', cccFallback: null })
    expect(h).toHaveBeenCalledTimes(1)
    expect(h.mock.calls[0]![1]).toBe('/target-root')
    expect(h.mock.calls[0]![5]).toEqual({ target: { root: '/target-root' }, channel: 'feishu' })
  })
})

describe('SDK 加载器可注入', () => {
  it('installFeishuSdk 装上后 loadFeishuSdk 返回它；传 null 还原', async () => {
    const custom = { marker: true } as unknown as FeishuSdk
    installFeishuSdk(async () => custom)
    expect(await loadFeishuSdk()).toBe(custom)
    installFeishuSdk(null)
  })
})
