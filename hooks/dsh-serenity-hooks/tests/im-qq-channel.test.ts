import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { makeTempCcc, type TempDir } from './helpers/temp-dir.js'

/**
 * QQ **出站**通道（官方 QQ Bot）的判据
 *
 * ✅ **证明**：通道注册与分发、可见性三态、作用域前缀与形状校验、别名跨渠道拒绝、
 *    主动发送（不带 msgId）、sendFile、记录 hook 带 `channel:"qq"`、各类失败码。
 * ⛔ **不证明**：真能连上 QQ、真能发出去 —— 那要真 AppID/AppSecret（D141 同族）。
 */

const fakeState = {
  sent: [] as Array<{ target: unknown; text: string }>,
  sentMarkdown: [] as Array<{ target: unknown; content: string }>,
  markdownError: null as unknown,
  sentFiles: [] as Array<{ target: unknown; source: unknown; opts: unknown }>,
  created: [] as Array<{ appId: string; appSecret: string }>,
}

const fakeSdk = {
  QQBot: class {
    constructor(opts: { appId: string; appSecret: string }) { fakeState.created.push(opts) }
    on() { return this }
    async start() {}
    stop() {}
    async sendText(target: unknown, text: string) {
      fakeState.sent.push({ target, text })
      return { id: 'msg-out' }
    }
    async sendMarkdown(target: unknown, content: string) {
      if (fakeState.markdownError) throw fakeState.markdownError
      fakeState.sentMarkdown.push({ target, content })
      return { id: 'msg-out' }
    }
    async sendFile(target: unknown, source: unknown, opts: unknown) {
      fakeState.sentFiles.push({ target, source, opts })
      return {}
    }
  },
}

const invokeWeixinHook = vi.fn()
const buildOutgoingHookEvent = vi.fn()
vi.mock('../src/im/hook.js', () => ({
  invokeWeixinHook: (...a: unknown[]) => invokeWeixinHook(...a),
  buildOutgoingHookEvent: (...a: unknown[]) => buildOutgoingHookEvent(...a),
}))

let tcc: TempDir
let dir = ''
let channels: typeof import('../src/im/channels.js')

/** 写该 CCC 的 serenity.json（统一 `im` 段形态） */
function writeConfig(im: Record<string, unknown>): void {
  tcc.writeJSON('.opencode/serenity.json', { im })
}

/** 走真正的写入函数写凭据（不手搓 JSON） */
async function writeCredential(key: string, value: string): Promise<void> {
  const { writeEntry } = await import('../src/tools/localstore/service.js')
  writeEntry(dir, 'credential', key, value)
}

/** 写 QQ 账号凭据（accountId → appId/appSecret） */
async function writeQqCred(accountId: string, appId: string, appSecret: string): Promise<void> {
  const key = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]+/g, '_')
  await writeCredential(`QQ_${key(accountId)}_APPID`, appId)
  await writeCredential(`QQ_${key(accountId)}_SECRET`, appSecret)
}

beforeEach(async () => {
  fakeState.sent = []
  fakeState.sentMarkdown = []
  fakeState.markdownError = null
  fakeState.sentFiles = []
  fakeState.created = []
  invokeWeixinHook.mockReset().mockResolvedValue(undefined)
  buildOutgoingHookEvent.mockReset().mockReturnValue({ event: 'outgoing' })
  tcc = makeTempCcc('im-qq-channel-')
  dir = tcc.path
  tcc.mkdir('.opencode')
  channels = await import('../src/im/channels.js')
  channels.__resetImChannelsForTest()
  const { installQqSdk } = await import('../src/im/qq-account.js')
  installQqSdk(async () => fakeSdk as never)
})

afterEach(async () => {
  const { installQqSdk } = await import('../src/im/qq-account.js')
  installQqSdk(null)
  const { __resetQqGroupRecentForTest } = await import('../src/im/qq-group-recent.js')
  __resetQqGroupRecentForTest()
  channels.__resetImChannelsForTest()
  tcc.cleanup()
  vi.restoreAllMocks()
})

/** 装好一个可用的 QQ 环境（配置 + 凭据） */
async function readyEnv(): Promise<void> {
  writeConfig({
    enabled: true,
    accounts: [{ accountId: 'qq-1', channel: 'qq', enabled: true }],
    routes: [{ user: 'c2c:OPENID_A', trajectory: 'probe' }],
  })
  await writeQqCred('qq-1', 'APP_X', 'SEC_X')
}

describe('QQ 出站通道：ID 与可见性判据', () => {
  it('id 是 `qq`（= 配置里 accounts[].channel 的取值）', async () => {
    const { qqChannel } = await import('../src/im/qq-channel.js')
    expect(qqChannel.id).toBe('qq')
  })

  it('🔴 可见性三态：无 QQ 账号 → false；有但禁用 → false；有且启用 → true', async () => {
    const { qqChannel } = await import('../src/im/qq-channel.js')
    // ① 只有微信账号 ⇒ QQ 不可见（渠道无关的 enabled 开关不许把它点亮）
    writeConfig({ enabled: true, accounts: [{ accountId: 'wechat-1', channel: 'weixin', enabled: true }] })
    expect(qqChannel.isEnabled(dir)).toBe(false)
    // ② 有 QQ 账号但禁用 ⇒ false
    writeConfig({ enabled: true, accounts: [{ accountId: 'qq-1', channel: 'qq', enabled: false }] })
    expect(qqChannel.isEnabled(dir)).toBe(false)
    // ③ 有 QQ 账号且启用 ⇒ true
    writeConfig({ enabled: true, accounts: [{ accountId: 'qq-1', channel: 'qq', enabled: true }] })
    expect(qqChannel.isEnabled(dir)).toBe(true)
  })

  it('总开关关闭 ⇒ false（两半都缺时，notEnabledReason 说总开关）', async () => {
    const { qqChannel } = await import('../src/im/qq-channel.js')
    writeConfig({ enabled: false, accounts: [{ accountId: 'qq-1', channel: 'qq', enabled: true }] })
    expect(qqChannel.isEnabled(dir)).toBe(false)
    expect(qqChannel.notEnabledReason?.(dir)).toContain('IM switch')
  })

  it('桥开但没 QQ 账号 ⇒ 提示指向"加 QQ 账号"，不指向 weixin.enabled', async () => {
    const { qqChannel } = await import('../src/im/qq-channel.js')
    writeConfig({ enabled: true, accounts: [] })
    expect(qqChannel.notEnabledReason?.(dir)).toMatch(/qq account/i)
  })
})

describe('QQ 出站通道：用户解析（作用域前缀 + 形状校验）', () => {
  it('带前缀的 id 直接透传', async () => {
    const { qqChannel } = await import('../src/im/qq-channel.js')
    expect(qqChannel.resolveUser(dir, 'c2c:OPENID_A')).toEqual({ alias: 'c2c:OPENID_A', id: 'c2c:OPENID_A' })
    expect(qqChannel.resolveUser(dir, 'group:GROUP_1')).toEqual({ alias: 'group:GROUP_1', id: 'group:GROUP_1' })
    expect(qqChannel.resolveUser(dir, '')).toBeNull()
  })

  it('裸 QQ openid（十六进制）⇒ 归一到 `c2c:`', async () => {
    const { qqChannel } = await import('../src/im/qq-channel.js')
    const hex = 'E65A0000000000000000000000000000'
    expect(qqChannel.resolveUser(dir, hex)).toEqual({ alias: hex, id: `c2c:${hex}` })
  })

  it('跨渠道形状拒绝：微信 id / 飞书式 id / 别名指向别的渠道', async () => {
    const { qqChannel } = await import('../src/im/qq-channel.js')
    expect(qqChannel.resolveUser(dir, 'someone@im.wechat')).toBeNull()
    expect(qqChannel.resolveUser(dir, 'ou_abc')).toBeNull()
    writeConfig({ enabled: true, accounts: [], aliases: { yh: 'WEIXIN_USER_YH' } })
    await writeCredential('WEIXIN_USER_YH', 'someone@im.wechat')
    expect(qqChannel.resolveUser(dir, 'yh')).toBeNull()
    expect(qqChannel.listUsers(dir)).toEqual([])
  })

  it('别名指向 QQ openid ⇒ 解析成功且 listUsers 能列出（归一为带前缀）', async () => {
    const { qqChannel } = await import('../src/im/qq-channel.js')
    writeConfig({ enabled: true, accounts: [], aliases: { qq_yh: 'QQ_USER_YH' } })
    await writeCredential('QQ_USER_YH', 'c2c:OPENID_A')
    expect(qqChannel.resolveUser(dir, 'qq_yh')).toEqual({ alias: 'qq_yh', id: 'c2c:OPENID_A' })
    expect(qqChannel.listUsers(dir)).toEqual([{ alias: 'qq_yh', id: 'c2c:OPENID_A' }])
  })
})

describe('QQ 出站通道：发送', () => {
  it('文本发送：按 scope 构造目标（主动消息，无 msgId），原生 markdown 发出（不转纯文本）', async () => {
    await readyEnv()
    const { qqChannel } = await import('../src/im/qq-channel.js')
    const result = await qqChannel.send({ root: dir, userId: 'c2c:OPENID_A', text: '**答案**是 42' })
    expect(fakeState.created).toEqual([{ appId: 'APP_X', appSecret: 'SEC_X' }])
    expect(fakeState.sentMarkdown).toHaveLength(1)
    expect(fakeState.sentMarkdown[0]!.target).toEqual({ scope: 'c2c', targetId: 'OPENID_A' })
    expect(fakeState.sentMarkdown[0]!.content).toBe('**答案**是 42')
    expect(fakeState.sent).toHaveLength(0)
    expect(result.accountId).toBe('qq-1')
    expect(result.userId).toBe('c2c:OPENID_A')
  })

  it('平台拒绝 markdown（err_code 50056）⇒ 回落纯文本重发，消息仍可达', async () => {
    await readyEnv()
    fakeState.markdownError = Object.assign(new Error('不允许发送 markdown content'), { bizCode: 50056 })
    const { qqChannel } = await import('../src/im/qq-channel.js')
    const result = await qqChannel.send({ root: dir, userId: 'c2c:OPENID_A', text: '**答案**是 42' })
    expect(fakeState.sentMarkdown).toHaveLength(0)
    expect(fakeState.sent).toHaveLength(1)
    expect(fakeState.sent[0]!.text).toBe('答案是 42')
    expect(result.accountId).toBe('qq-1')
  })

  it('markdown 被拒回落 ⇒ hook 的 reply 记的是实际发出的纯文本', async () => {
    await readyEnv()
    writeConfig({
      enabled: true,
      accounts: [{ accountId: 'qq-1', channel: 'qq', enabled: true }],
      routes: [{ user: 'c2c:OPENID_A', trajectory: 'probe' }],
      hook: 'scripts/hook.ts',
    })
    fakeState.markdownError = Object.assign(new Error('不允许发送原生 markdown'), { bizCode: 40034012 })
    const { qqChannel } = await import('../src/im/qq-channel.js')
    await qqChannel.send({ root: dir, userId: 'c2c:OPENID_A', text: '**答案**是 42' })
    expect(buildOutgoingHookEvent).toHaveBeenCalledWith(expect.objectContaining({ reply: '答案是 42' }))
  })

  it('平台判内容无效 Markdown（err_code 40034011）⇒ 不回落，报 INVALID_MARKDOWN 要求改写', async () => {
    await readyEnv()
    fakeState.markdownError = Object.assign(new Error('invalid markdown content'), { bizCode: 40034011 })
    const { qqChannel } = await import('../src/im/qq-channel.js')
    await expect(qqChannel.send({ root: dir, userId: 'c2c:OPENID_A', text: '# 标题\n- 没有空行' }))
      .rejects.toThrow(/INVALID_MARKDOWN.*--text-file.*--plain/)
    expect(fakeState.sentMarkdown).toHaveLength(0)
    expect(fakeState.sent).toHaveLength(0)
  })

  it('平台判无效 Markdown（err_code 50055）⇒ 同样不回落纯文本', async () => {
    await readyEnv()
    fakeState.markdownError = Object.assign(new Error('无效的 markdown content'), { bizCode: 50055 })
    const { qqChannel } = await import('../src/im/qq-channel.js')
    await expect(qqChannel.send({ root: dir, userId: 'c2c:OPENID_A', text: '**hi**' }))
      .rejects.toThrow(/INVALID_MARKDOWN/)
    expect(fakeState.sent).toHaveLength(0)
  })

  it('发送前自动补齐 QQ 列表空行：普通文本后紧跟列表 ⇒ 空行隔开', async () => {
    await readyEnv()
    const { qqChannel } = await import('../src/im/qq-channel.js')
    await qqChannel.send({ root: dir, userId: 'c2c:OPENID_A', text: '说明：\n- 第一条\n- 第二条' })
    expect(fakeState.sentMarkdown).toHaveLength(1)
    expect(fakeState.sentMarkdown[0]!.content).toBe('说明：\n\n- 第一条\n- 第二条')
  })

  it('plain: true ⇒ 不发 Markdown，直接发纯文本', async () => {
    await readyEnv()
    const { qqChannel } = await import('../src/im/qq-channel.js')
    await qqChannel.send({ root: dir, userId: 'c2c:OPENID_A', text: '**答案**是 42', plain: true })
    expect(fakeState.sentMarkdown).toHaveLength(0)
    expect(fakeState.sent[0]!.text).toBe('答案是 42')
  })

  it('非 markdown 类错误（如 40034105 群主动消息开关未开）⇒ 不回落，原样 SEND_FAILED', async () => {
    await readyEnv()
    fakeState.markdownError = Object.assign(new Error('群聊主动消息需要群主打开开关'), { bizCode: 40034105 })
    const { qqChannel } = await import('../src/im/qq-channel.js')
    await expect(qqChannel.send({ root: dir, userId: 'group:GROUP_1', text: '**hi**' }))
      .rejects.toThrow(/SEND_FAILED: 群聊主动消息需要群主打开开关/)
    expect(fakeState.sent).toHaveLength(0)
  })

  it('群聊目标：`group:` 前缀 ⇒ scope=group, targetId=群 openid', async () => {
    await readyEnv()
    const { qqChannel } = await import('../src/im/qq-channel.js')
    await qqChannel.send({ root: dir, userId: 'group:GROUP_1', text: '群消息' })
    expect(fakeState.sentMarkdown[0]!.target).toEqual({ scope: 'group', targetId: 'GROUP_1' })
  })

  it('🔴 发送成功 ⇒ fire 记录 hook，且事件带 `channel:"qq"`', async () => {
    await readyEnv()
    writeConfig({
      enabled: true,
      accounts: [{ accountId: 'qq-1', channel: 'qq', enabled: true }],
      routes: [{ user: 'c2c:OPENID_A', trajectory: 'probe' }],
      hook: 'scripts/hook.ts',
    })
    const { qqChannel } = await import('../src/im/qq-channel.js')
    await qqChannel.send({ root: dir, userId: 'c2c:OPENID_A', text: 'hello' })
    expect(buildOutgoingHookEvent).toHaveBeenCalledWith(expect.objectContaining({
      channel: 'qq',
      accountId: 'qq-1',
      userId: 'c2c:OPENID_A',
      role: 'probe',
      source: 'proactive',
    }))
    expect(invokeWeixinHook).toHaveBeenCalledWith(dir, 'scripts/hook.ts', { event: 'outgoing' })
  })

  it('无可用账号 / 未绑定 / 指定账号不存在 → 各自稳定码（不触达 SDK）', async () => {
    const { qqChannel } = await import('../src/im/qq-channel.js')
    writeConfig({ enabled: false, accounts: [] })
    await expect(qqChannel.send({ root: dir, userId: 'c2c:OPENID_A', text: 'x' }))
      .rejects.toThrow(/BRIDGE_DISABLED/)
    writeConfig({ enabled: true, accounts: [] })
    await expect(qqChannel.send({ root: dir, userId: 'c2c:OPENID_A', text: 'x' }))
      .rejects.toThrow(/NO_ACCOUNT/)
    writeConfig({ enabled: true, accounts: [{ accountId: 'qq-1', channel: 'qq', enabled: true }] })
    await expect(qqChannel.send({ root: dir, userId: 'c2c:OPENID_A', text: 'x' }))
      .rejects.toThrow(/ACCOUNT_NOT_BOUND/)
    await writeQqCred('qq-1', 'APP_X', 'SEC_X')
    await expect(qqChannel.send({ root: dir, userId: 'c2c:OPENID_A', text: 'x', accountId: 'qq-9' }))
      .rejects.toThrow(/ACCOUNT_NOT_FOUND/)
    expect(fakeState.sent).toHaveLength(0)
  })

  it('sendFile 走 SDK sendFile（buffer + fileName + caption）', async () => {
    await readyEnv()
    const { qqChannel } = await import('../src/im/qq-channel.js')
    const data = Buffer.from('hello-file')
    const r = await qqChannel.sendFile!({ root: dir, userId: 'c2c:OPENID_A', data, fileName: 'a.txt', caption: '**说明**' })
    expect(fakeState.sentFiles).toHaveLength(1)
    expect(fakeState.sentFiles[0]!.target).toEqual({ scope: 'c2c', targetId: 'OPENID_A' })
    expect(fakeState.sentFiles[0]!.source).toEqual({ buffer: data })
    expect(fakeState.sentFiles[0]!.opts).toEqual({ fileName: 'a.txt', content: '说明' })
    expect(r).toEqual({ fileName: 'a.txt', size: data.length })
  })

  it('SDK 抛错 ⇒ SEND_FAILED（不吞）', async () => {
    await readyEnv()
    const { installQqSdk } = await import('../src/im/qq-account.js')
    installQqSdk(async () => ({
      QQBot: class {
        on() { return this }
        async start() {}
        stop() {}
        async sendText() { throw new Error('主动消息被用户关闭') }
      },
    }) as never)
    const { qqChannel } = await import('../src/im/qq-channel.js')
    await expect(qqChannel.send({ root: dir, userId: 'c2c:OPENID_A', text: 'x' }))
      .rejects.toThrow(/SEND_FAILED: 主动消息被用户关闭/)
  })
})

describe('QQ 出站通道：经 im-bridge 工具面分发', () => {
  it('🔴 `channel:"qq"` 真的分发到本通道', async () => {
    await readyEnv()
    const { qqChannel } = await import('../src/im/qq-channel.js')
    channels.registerImChannel(qqChannel)
    const r = await channels.runImBridge(dir, { channel: 'qq', action: 'send', user: 'c2c:OPENID_A', text: '你好' })
    expect(r).toMatchObject({ ok: true, channel: 'qq' })
    if (!r.ok) throw new Error('unexpected')
    expect(r.detail).toMatchObject({ accountId: 'qq-1', userId: 'c2c:OPENID_A' })
  })

  it('别名解析后发到 QQ openid', async () => {
    await readyEnv()
    writeConfig({
      enabled: true,
      accounts: [{ accountId: 'qq-1', channel: 'qq', enabled: true }],
      aliases: { yh: 'QQ_USER_YH' },
    })
    await writeCredential('QQ_USER_YH', 'c2c:OPENID_A')
    const { qqChannel } = await import('../src/im/qq-channel.js')
    channels.registerImChannel(qqChannel)
    const r = await channels.runImBridge(dir, { channel: 'qq', action: 'send', user: 'yh', text: 'hi' })
    expect(r.ok).toBe(true)
    expect(fakeState.sentMarkdown[0]!.target).toEqual({ scope: 'c2c', targetId: 'OPENID_A' })
  })

  it('send-file 分发成功；users 动作返回别名表', async () => {
    await readyEnv()
    const { qqChannel } = await import('../src/im/qq-channel.js')
    channels.registerImChannel(qqChannel)
    tcc.write('file.txt', 'abc')
    const r = await channels.runImBridge(dir, { channel: 'qq', action: 'send-file', user: 'c2c:OPENID_A', file: 'file.txt' })
    expect(r.ok).toBe(true)
    const u = await channels.runImBridge(dir, { channel: 'qq', action: 'users' })
    expect(u).toMatchObject({ ok: true, action: 'users' })
  })

  it('注册后通道枚举含 qq', async () => {
    const { qqChannel } = await import('../src/im/qq-channel.js')
    channels.registerImChannel(qqChannel)
    expect(channels.imChannelIds()).toContain('qq')
  })
})

describe('QQ 出站通道：status 的 targetExists 自检列', () => {
  it('status 的 routes[] 带 targetExists（轨迹存在 true / 写错 false）', async () => {
    await readyEnv()
    tcc.write('AGENT_SESSIONS/2026-12-19--probe-code--探针/SESSION.md', '# SESSION: probe\n- ID: probe-code\n')
    writeConfig({
      enabled: true,
      accounts: [{ accountId: 'qq-1', channel: 'qq', enabled: true }],
      routes: [
        { user: 'c2c:OPENID_A', trajectory: 'probe-code' },
        { user: 'group:GROUP_1', trajectory: 'no-such-code' },
      ],
    })
    const { qqChannel } = await import('../src/im/qq-channel.js')
    const s = qqChannel.status(dir) as { routes: Array<{ user: string; role: string; targetExists: boolean }> }
    expect(s.routes).toEqual([
      { user: 'c2c:OPENID_A', role: 'probe-code', targetExists: true },
      { user: 'group:GROUP_1', role: 'no-such-code', targetExists: false },
    ])
  })
})

describe('QQ 通道：recent（最近群消息）', () => {
  it('群消息缓冲 → runImBridge recent 返回最近 N 条 + total + 官方来源说明', async () => {
    await readyEnv()
    const { qqChannel } = await import('../src/im/qq-channel.js')
    const { recordQqGroupMessage } = await import('../src/im/qq-group-recent.js')
    const base = { ts: 1, senderId: 'S', senderName: '甲', role: 'member', event: 'GROUP_MESSAGE_CREATE' }
    recordQqGroupMessage(dir, 'qq-1', 'GROUP_1', { ...base, messageId: 'm1', ts: 1, text: '第一句' })
    recordQqGroupMessage(dir, 'qq-1', 'GROUP_1', { ...base, messageId: 'm2', ts: 2, text: '第二句' })
    channels.registerImChannel(qqChannel)
    const r = await channels.runImBridge(dir, { channel: 'qq', action: 'recent', user: 'group:GROUP_1', limit: 1 })
    expect(r.ok).toBe(true)
    if (!r.ok) throw new Error('unexpected')
    const d = r.detail as {
      user: string; accountId: string; limit: number; total: number
      messages: Array<{ text: string }>; source: string
    }
    expect(d.user).toBe('group:GROUP_1')
    expect(d.accountId).toBe('qq-1')
    expect(d.total).toBe(2)
    expect(d.limit).toBe(1)
    expect(d.messages.map((m) => m.text)).toEqual(['第二句'])
    expect(d.source).toContain('GROUP_MESSAGE_CREATE')
    expect(d.source).toContain('官方平台没有历史消息查询接口')
  })

  it('limit 缺省 20；user 是单聊 c2c ⇒ RECENT_FAILED（不返回空数组假装没有消息）', async () => {
    await readyEnv()
    const { qqChannel } = await import('../src/im/qq-channel.js')
    channels.registerImChannel(qqChannel)
    const ok = await channels.runImBridge(dir, { channel: 'qq', action: 'recent', user: 'group:GROUP_1' })
    expect(ok.ok).toBe(true)
    if (ok.ok) expect((ok.detail as { limit: number }).limit).toBe(20)
    const c2c = await channels.runImBridge(dir, { channel: 'qq', action: 'recent', user: 'c2c:OPENID_A' })
    expect(c2c).toMatchObject({ ok: false, code: 'RECENT_FAILED' })
    if (!c2c.ok) expect(c2c.error).toContain('NOT_A_GROUP')
  })

  it('未实现 recent 的通道 ⇒ ACTION_UNSUPPORTED', async () => {
    await readyEnv()
    channels.registerImChannel({
      id: 'fake-no-recent',
      isEnabled: () => true,
      resolveUser: (_r, input) => ({ alias: input, id: input }),
      listUsers: () => [],
      send: async () => ({ accountId: 'a', userId: 'u', sessionId: 's', role: 'r' }),
      status: () => ({}),
    })
    const r = await channels.runImBridge(dir, { channel: 'fake-no-recent', action: 'recent', user: 'u' })
    expect(r).toMatchObject({ ok: false, code: 'ACTION_UNSUPPORTED' })
  })
})
