import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { basename } from 'node:path'
import { __setSimpleSourceForTest, defaultSimpleSettings, type SerenitySimpleSettings } from '../src/surface/settings.js'
import { makeTempCcc, type TempDir } from './helpers/temp-dir.js'

/**
 * QQ 账号实现（官方 QQ Bot SDK）的判据
 *
 * ✅ **证明**：凭据判据、QQ 消息 → 中立事件的翻译（含作用域前缀）、去重、回复目标形状、
 *    机器级/CCC 级两条入站路径、停止时真正停连接。
 * ⛔ **不证明**：真能连上 QQ、真能收发 —— 那要真 AppID/AppSecret 与真网络。
 *
 * 用**注入的 SDK 替身**（`installQqSdk`），与飞书旧例同一个理由：动态 import 的外部包
 * 在 pnpm 下拦不住 `vi.mock`，替身注入才没有魔法。
 */

const fakeState = {
  created: [] as Array<{ appId: string; appSecret: string }>,
  started: 0,
  stopped: 0,
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  sent: [] as Array<{ target: unknown; text: string }>,
  sentMarkdown: [] as Array<{ target: unknown; content: string }>,
  sentFiles: [] as Array<{ target: unknown; source: unknown; opts: unknown }>,
  /** 由 stop() 解决 start() 的挂起（模拟真实 SDK：start 在 stop/abort 后 resolve） */
  resolveStart: null as (() => void) | null,
}

const fakeSdk = {
  QQBot: class {
    constructor(opts: { appId: string; appSecret: string }) {
      fakeState.created.push(opts)
    }
    on(event: string, handler: (...args: unknown[]) => unknown) {
      fakeState.handlers.set(event, handler)
      return this
    }
    start(): Promise<void> {
      fakeState.started += 1
      return new Promise<void>((resolve) => { fakeState.resolveStart = resolve })
    }
    stop(): void {
      fakeState.stopped += 1
      fakeState.resolveStart?.()
    }
    async sendText(target: unknown, text: string) {
      fakeState.sent.push({ target, text })
      return { id: 'msg-out' }
    }
    async sendMarkdown(target: unknown, content: string) {
      fakeState.sentMarkdown.push({ target, content })
      return { id: 'msg-out' }
    }
    async sendFile(target: unknown, source: unknown, opts: unknown) {
      fakeState.sentFiles.push({ target, source, opts })
      return {}
    }
  },
}

let tcc: TempDir
let dir: string
let oldAuditEnv: string | undefined
let oldConfigEnv: string | undefined
let machineSubscriptions: Array<Record<string, unknown>>
const loops: Array<{ stopped: boolean }> = []

function emitMessage(msg: Record<string, unknown>): void {
  const handler = fakeState.handlers.get('message')
  if (handler) void handler({}, msg)
}

async function waitFor(pred: () => boolean, timeoutMs = 1500): Promise<void> {
  const start = Date.now()
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitFor timeout')
    await new Promise((r) => setTimeout(r, 10))
  }
}

/** 造一条普通轨迹（有 SESSION.md，无 trajectory-constraint.json） */
function makeTrajectory(code: string): void {
  tcc.write(`AGENT_SESSIONS/2026-12-19--${code}--probe/SESSION.md`, `# SESSION: probe\n- ID: ${code}\n`)
}

/** fake ctx：agents.create 造一个带 followup 的 agent */
function fakeCtx(): { ctx: unknown; questions: string[] } {
  const questions: string[] = []
  const agent = {
    session: { id: 'probe', events: [] as unknown[] },
    ctx: { systemPrompt: { section: () => {} } },
    followup: (msg?: { content?: Array<{ type?: string; text?: string }> }) => {
      const q = (msg?.content ?? []).filter((b) => b.type === 'text' && b.text).map((b) => b.text).join('\n')
      if (q) questions.push(q)
      agent.session.events.push(
        { type: 'user/message', data: { content: [{ type: 'text', text: 'q' }] } },
        { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '答' }] } } },
      )
    },
    interrupt: () => {},
  }
  const ctx = {
    get: (name: string) => (name === 'workspaceRegistry' ? { list: () => [{ path: dir }] } : undefined),
    agents: {
      create: async (opts: { sessionId: string; setup?: (c: unknown) => Promise<void> }) => {
        agent.session.id = opts.sessionId
        await opts.setup?.(agent as never)
        return { agent }
      },
      resume: async () => { throw Object.assign(new Error('not found'), { name: 'SessionPersistenceNotFoundError' }) },
    },
    on: (_e: string, cb: (p: { agent: unknown; status: string }) => void) => { cb({ agent, status: 'idle' }); return () => {} },
  }
  return { ctx, questions }
}

function writeCccIm(im: Record<string, unknown>): void {
  tcc.writeJSON('.opencode/serenity.json', { im })
}

function installFakeSdk(): Promise<void> {
  return (async () => {
    const { installQqSdk } = await import('../src/im/qq-account.js')
    installQqSdk(async () => fakeSdk as never)
  })()
}

beforeEach(async () => {
  fakeState.created = []
  fakeState.started = 0
  fakeState.stopped = 0
  fakeState.handlers.clear()
  fakeState.sent = []
  fakeState.sentMarkdown = []
  fakeState.sentFiles = []
  fakeState.resolveStart = null
  loops.length = 0
  tcc = makeTempCcc('qq-account-')
  dir = tcc.path
  tcc.mkdir('.opencode')
  oldConfigEnv = process.env.SERENITY_HOOKS_CONFIG
  process.env.SERENITY_HOOKS_CONFIG = tcc.join('serenity-hooks.json')
  oldAuditEnv = process.env.SERENITY_HUMAN_CHANNEL_AUDIT
  process.env.SERENITY_HUMAN_CHANNEL_AUDIT = tcc.join('audit.jsonl')
  machineSubscriptions = []
  __setSimpleSourceForTest((): SerenitySimpleSettings => ({
    ...defaultSimpleSettings(),
    humanChannel: { ...defaultSimpleSettings().humanChannel, subscriptions: machineSubscriptions },
  }))
  await installFakeSdk()
})

afterEach(async () => {
  __setSimpleSourceForTest(null)
  for (const l of loops) l.stopped = true
  const { __resetQqSeenForTest, __closeAllQqConnectionsForTest, installQqSdk } = await import('../src/im/qq-account.js')
  __resetQqSeenForTest()
  __closeAllQqConnectionsForTest()
  installQqSdk(null)
  const { __resetQqGroupRecentForTest } = await import('../src/im/qq-group-recent.js')
  __resetQqGroupRecentForTest()
  const { unregisterTrajectorySession, trajectorySessionSnapshot } = await import('../src/trajectory/session.js')
  for (const [id] of trajectorySessionSnapshot()) unregisterTrajectorySession(id)
  const { __resetWeixinOutputGuardForTest } = await import('../src/im/guard.js')
  __resetWeixinOutputGuardForTest()
  if (oldConfigEnv === undefined) delete process.env.SERENITY_HOOKS_CONFIG
  else process.env.SERENITY_HOOKS_CONFIG = oldConfigEnv
  if (oldAuditEnv === undefined) delete process.env.SERENITY_HUMAN_CHANNEL_AUDIT
  else process.env.SERENITY_HUMAN_CHANNEL_AUDIT = oldAuditEnv
  tcc.cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('QQ 账号：凭据就绪判据', () => {
  it('appId 与 appSecret 都非空才算就绪（缺一即未绑定）', async () => {
    const { qqAccountImpl } = await import('../src/im/qq-account.js')
    expect(qqAccountImpl.channel).toBe('qq')
    expect(qqAccountImpl.isReady({ appId: 'app-x', token: 'sec' })).toBe(true)
    expect(qqAccountImpl.isReady({ appId: 'app-x' })).toBe(false)
    expect(qqAccountImpl.isReady({ token: 'sec' })).toBe(false)
    expect(qqAccountImpl.isReady({ appId: '  ', token: 'sec' })).toBe(false)
    expect(qqAccountImpl.isReady({ appId: 'app-x', token: '' })).toBe(false)
    expect(qqAccountImpl.notReadyReason?.({ appId: '' })).toContain('appId')
  })
})

describe('QQ 账号：文本发送（原生 markdown 优先，被拒回落纯文本）', () => {
  it('sendQqText：markdown 成功 ⇒ { markdown: true }；被平台拒（50056）⇒ 转纯文本重发 { markdown: false }', async () => {
    const { sendQqText } = await import('../src/im/qq-account.js')
    const calls: string[] = []
    const okBot = {
      sendText: async (_t: unknown, text: string) => { calls.push(`text:${text}`) },
      sendMarkdown: async (_t: unknown, text: string) => { calls.push(`md:${text}`) },
    } as never
    const deniedBot = {
      sendText: async (_t: unknown, text: string) => { calls.push(`text:${text}`) },
      sendMarkdown: async () => { throw Object.assign(new Error('不允许发送 markdown content'), { bizCode: 50056 }) },
    } as never
    const target = { scope: 'c2c' as const, targetId: 'U' }
    expect(await sendQqText(okBot, target, '**hi**')).toEqual({ markdown: true })
    expect(await sendQqText(deniedBot, target, '**hi**')).toEqual({ markdown: false })
    expect(calls).toEqual(['md:**hi**', 'text:hi'])
  })

  it('sendQqText：平台判内容无效 Markdown（40034011/50055）⇒ 抛 INVALID_MARKDOWN（不回落纯文本）', async () => {
    const { sendQqText } = await import('../src/im/qq-account.js')
    const calls: string[] = []
    const invalid = {
      sendText: async (_t: unknown, text: string) => { calls.push(`text:${text}`) },
      sendMarkdown: async () => { throw Object.assign(new Error('invalid markdown content'), { bizCode: 40034011 }) },
    } as never
    await expect(sendQqText(invalid, { scope: 'c2c', targetId: 'U' }, '**hi**')).rejects.toThrow(/INVALID_MARKDOWN.*--text-file.*--plain/)
    expect(calls).toEqual([])
  })

  it('sendQqText：{ plain: true } ⇒ 直接走纯文本，不调用 sendMarkdown', async () => {
    const { sendQqText } = await import('../src/im/qq-account.js')
    const calls: string[] = []
    const bot = {
      sendText: async (_t: unknown, text: string) => { calls.push(`text:${text}`) },
      sendMarkdown: async (_t: unknown, text: string) => { calls.push(`md:${text}`) },
    } as never
    expect(await sendQqText(bot, { scope: 'c2c', targetId: 'U' }, '**hi**', { plain: true }))
      .toEqual({ markdown: false })
    expect(calls).toEqual(['text:hi'])
  })
})

describe('QQ 账号：消息 → 中立入站事件', () => {
  it('单聊：userId 带 `c2c:` 前缀，取发送者 openid', async () => {
    const { qqMessageToInbound } = await import('../src/im/qq-account.js')
    const ev = qqMessageToInbound({
      kind: 'c2c',
      author: { id: 'OPENID_A' },
      content: '  你好  ',
      messageId: 'm1',
      replyTarget: { scope: 'c2c', targetId: 'OPENID_A', msgId: 'm1' },
    })
    expect(ev).toMatchObject({
      userId: 'c2c:OPENID_A',
      text: '你好',
      media: [],
      hasVoice: false,
      replyRef: 'm1',
    })
  })

  it('群聊：userId 是 `group:` + 群 openid（不是发言人 openid）', async () => {
    const { qqMessageToInbound } = await import('../src/im/qq-account.js')
    const ev = qqMessageToInbound({
      kind: 'group',
      author: { id: 'SENDER', name: '小明' },
      groupOpenid: 'GROUP_1',
      content: '群里说',
      messageId: 'm2',
      replyTarget: { scope: 'group', targetId: 'GROUP_1', msgId: 'm2' },
      raw: { author: { member_openid: 'SENDER', username: '小明', member_nickname: '明明', member_role: 'owner' } },
    })
    expect(ev?.userId).toBe('group:GROUP_1')
    // 群报文首行带发言人（昵称 + member_openid + 群内角色），正文保持原样
    expect(ev?.text).toContain('QQ 群成员：明明')
    expect(ev?.text).toContain('member_openid=SENDER')
    expect(ev?.text).toContain('owner')
    expect(ev?.text).toContain('群里说')
  })

  it('空正文 ⇒ text = null（有消息但没文本）', async () => {
    const { qqMessageToInbound } = await import('../src/im/qq-account.js')
    const ev = qqMessageToInbound({ kind: 'c2c', author: { id: 'U' }, content: '   ', messageId: 'm3' })
    expect(ev?.text).toBeNull()
  })

  it('缺消息 id / 缺目标 / 不支持场景（guild）⇒ null', async () => {
    const { qqMessageToInbound } = await import('../src/im/qq-account.js')
    expect(qqMessageToInbound({ kind: 'c2c', author: { id: 'U' } })).toBeNull()
    expect(qqMessageToInbound({ kind: 'c2c', messageId: 'm' })).toBeNull()
    expect(qqMessageToInbound({ kind: 'guild', author: { id: 'U' }, messageId: 'm' })).toBeNull()
    expect(qqMessageToInbound({})).toBeNull()
  })

  it('机器人自己的消息 ⇒ null（全量群消息模式不自激）', async () => {
    const { qqMessageToInbound } = await import('../src/im/qq-account.js')
    expect(qqMessageToInbound({
      kind: 'group', author: { id: 'BOT', isBot: true }, groupOpenid: 'G', content: 'hi', messageId: 'm-bot',
    })).toBeNull()
    expect(qqMessageToInbound({
      kind: 'c2c', author: { id: 'U' }, content: 'hi', messageId: 'm-bot2', raw: { author: { bot: true } },
    })).toBeNull()
  })

  it('入站附件：图片/文件/视频进 media[]，语音用 asr_refer_text 转文本', async () => {
    const { qqMessageToInbound } = await import('../src/im/qq-account.js')
    const ev = qqMessageToInbound({
      kind: 'c2c',
      author: { id: 'U' },
      content: '看图',
      messageId: 'm4',
      attachments: [
        { content_type: 'image/jpeg', url: 'https://example.invalid/a.jpg', filename: 'a.jpg' },
        { content_type: 'file', url: 'https://example.invalid/b.pdf', filename: 'b.pdf' },
        { content_type: 'video/mp4', url: 'https://example.invalid/c.mp4' },
        { content_type: 'voice', asr_refer_text: '语音转写' },
      ],
    })
    expect(ev?.media.map((m) => m.kind)).toEqual(['image', 'file', 'video'])
    expect(ev?.media[1]?.fileName).toBe('b.pdf')
    expect(ev?.text).toBe('看图\n语音转写')
    expect(ev?.hasVoice).toBe(false)
  })

  it('纯语音无转写（且无文本/媒体）⇒ text = null + hasVoice = true（走降级告知）', async () => {
    const { qqMessageToInbound } = await import('../src/im/qq-account.js')
    const ev = qqMessageToInbound({
      kind: 'c2c',
      author: { id: 'U' },
      content: '',
      messageId: 'm5',
      attachments: [{ content_type: 'voice', voice_wav_url: 'https://example.invalid/v.wav' }],
    })
    expect(ev?.text).toBeNull()
    expect(ev?.hasVoice).toBe(true)
  })

  it('附件 fetch：用附件 URL GET 字节；失败返回 null（不抛）', async () => {
    const { qqMessageToInbound } = await import('../src/im/qq-account.js')
    const ev = qqMessageToInbound({
      kind: 'c2c',
      author: { id: 'U' },
      content: '图',
      messageId: 'm6',
      attachments: [{ content_type: 'image/png', url: 'https://example.invalid/a.png' }],
    })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200 })))
    const ok = await ev!.media[0]!.fetch()
    expect(ok?.data.toString('hex')).toBe('010203')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })))
    expect(await ev!.media[0]!.fetch()).toBeNull()
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('net down') }))
    expect(await ev!.media[0]!.fetch()).toBeNull()
  })
})

describe('QQ 账号：长连接行为（建连 / 注入 / 去重 / 回复目标 / 停止）', () => {
  it('按凭据建 QQBot 并 start；收到消息 ⇒ 注入会话，回复带原消息 msgId 的 replyTarget', async () => {
    makeTrajectory('probe-code')
    writeCccIm({
      enabled: true,
      accounts: [{ accountId: 'qq-1', channel: 'qq', enabled: true }],
      routes: [{ user: 'c2c:OPENID_A', trajectory: 'probe-code' }],
    })
    const { qqAccountImpl } = await import('../src/im/qq-account.js')
    const { ctx, questions } = fakeCtx()
    const loop = qqAccountImpl.startLoop({
      ctx, root: dir, accountId: 'qq-1',
      cred: { appId: 'APP_1', token: 'SEC_1' }, machine: false,
    })
    loops.push(loop)
    await waitFor(() => fakeState.started === 1)
    expect(fakeState.created).toEqual([{ appId: 'APP_1', appSecret: 'SEC_1' }])

    emitMessage({
      kind: 'c2c', author: { id: 'OPENID_A' }, content: '来自 QQ 的消息', messageId: 'm-1',
      replyTarget: { scope: 'c2c', targetId: 'OPENID_A', msgId: 'm-1' },
    })
    await waitFor(() => questions.length === 1)
    expect(questions.join('\n')).toContain('来自 QQ 的消息')
    expect(questions.join('\n')).not.toContain('im-bridge qq recent')
    // 新的对话提示走 io（被动回复：目标带 msgId；原生 markdown 发出）
    await waitFor(() => fakeState.sentMarkdown.length >= 1)
    const first = fakeState.sentMarkdown[0]!
    expect(first.target).toMatchObject({ scope: 'c2c', targetId: 'OPENID_A', msgId: 'm-1' })
  })

  it('同一 messageId 重推 ⇒ 只处理一次', async () => {
    makeTrajectory('probe-code')
    writeCccIm({
      enabled: true,
      accounts: [{ accountId: 'qq-1', channel: 'qq', enabled: true }],
      routes: [{ user: 'c2c:OPENID_A', trajectory: 'probe-code' }],
    })
    const { qqAccountImpl } = await import('../src/im/qq-account.js')
    const { ctx, questions } = fakeCtx()
    const loop = qqAccountImpl.startLoop({
      ctx, root: dir, accountId: 'qq-1',
      cred: { appId: 'APP_1', token: 'SEC_1' }, machine: false,
    })
    loops.push(loop)
    await waitFor(() => fakeState.started === 1)

    const msg = {
      kind: 'c2c', author: { id: 'OPENID_A' }, content: '只说一次', messageId: 'dup-1',
      replyTarget: { scope: 'c2c', targetId: 'OPENID_A', msgId: 'dup-1' },
    }
    emitMessage(msg)
    await waitFor(() => questions.length === 1)
    emitMessage(msg)
    await new Promise((r) => setTimeout(r, 80))
    expect(questions).toHaveLength(1)
  })

  it('机器级模式：按订阅表 (账号, 用户) 投到目标轨迹', async () => {
    makeTrajectory('probe-code')
    machineSubscriptions = [{ account: 'qq-1', user: 'c2c:OPENID_A', ccc: basename(dir), role: 'probe-code' }]
    const { qqAccountImpl } = await import('../src/im/qq-account.js')
    const { ctx, questions } = fakeCtx()
    const loop = qqAccountImpl.startLoop({
      ctx, root: '<machine>', accountId: 'qq-1',
      cred: { appId: 'APP_1', token: 'SEC_1' }, machine: true,
    })
    loops.push(loop)
    await waitFor(() => fakeState.started === 1)

    emitMessage({
      kind: 'c2c', author: { id: 'OPENID_A' }, content: '机器级消息', messageId: 'm-mach',
      replyTarget: { scope: 'c2c', targetId: 'OPENID_A', msgId: 'm-mach' },
    })
    await waitFor(() => questions.length === 1)
    expect(questions.join('\n')).toContain('机器级消息')
  })

  it('QQ 群消息 ⇒ 注入带群上下文提示（im-bridge qq recent），并进最近群消息缓冲', async () => {
    makeTrajectory('probe-code')
    writeCccIm({
      enabled: true,
      accounts: [{ accountId: 'qq-1', channel: 'qq', enabled: true }],
      routes: [{ user: 'group:GROUP_1', trajectory: 'probe-code' }],
    })
    const { qqAccountImpl } = await import('../src/im/qq-account.js')
    const { ctx, questions } = fakeCtx()
    const loop = qqAccountImpl.startLoop({
      ctx, root: dir, accountId: 'qq-1',
      cred: { appId: 'APP_1', token: 'SEC_1' }, machine: false,
    })
    loops.push(loop)
    await waitFor(() => fakeState.started === 1)

    emitMessage({
      kind: 'group', author: { id: 'SENDER', name: '小明' }, groupOpenid: 'GROUP_1', content: '群里讨论',
      messageId: 'mg-1', timestamp: '2026-12-23T22:00:00.000Z',
      replyTarget: { scope: 'group', targetId: 'GROUP_1', msgId: 'mg-1' },
      raw: { author: { member_openid: 'SENDER', username: '小明', member_nickname: '明明', member_role: 'member' } },
    })
    await waitFor(() => questions.length === 1)
    const q = questions.join('\n')
    expect(q).toContain('im-bridge qq recent')
    expect(q).toContain('group:GROUP_1')
    const { readQqGroupRecent } = await import('../src/im/qq-group-recent.js')
    const r = readQqGroupRecent(dir, 'qq-1', 'GROUP_1', 20)
    expect(r.total).toBe(1)
    expect(r.messages[0]).toMatchObject({
      messageId: 'mg-1', senderName: '明明', senderId: 'SENDER', role: 'member', text: '群里讨论',
    })
  })

  it('凭据不全 ⇒ lastError 说明缺什么，且不建 QQBot', async () => {
    const { qqAccountImpl } = await import('../src/im/qq-account.js')
    const loop = qqAccountImpl.startLoop({
      ctx: {} as never, root: dir, accountId: 'qq-2',
      cred: { appId: '', token: '' }, machine: false,
    })
    loops.push(loop)
    await waitFor(() => loop.lastError !== undefined)
    expect(loop.lastError).toContain('QQ 凭据不全')
    expect(fakeState.created).toEqual([])
  })

  it('loop.stopped 置位 ⇒ 真正停掉 bot（只置标志位 = 假停止）', async () => {
    const { qqAccountImpl } = await import('../src/im/qq-account.js')
    const loop = qqAccountImpl.startLoop({
      ctx: {} as never, root: dir, accountId: 'qq-3',
      cred: { appId: 'APP_1', token: 'SEC_1' }, machine: false,
    })
    loops.push(loop)
    await waitFor(() => fakeState.started === 1)
    loop.stopped = true
    await waitFor(() => fakeState.stopped >= 1)
    expect(fakeState.stopped).toBeGreaterThanOrEqual(1)
  })
})
