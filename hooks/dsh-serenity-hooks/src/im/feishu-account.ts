/**
 * im/feishu-account.ts — 飞书账号实现（官方 SDK 长连接收 + im.v1 发送）
 *
 * 与微信/QQ 同构，只提供三样：① 怎么建长连接并收消息 ② 一条飞书事件长什么样
 * ③ 怎么把文本发回去。路由/会话/记账/媒体落盘在中立层（`inbound-event.ts`）。
 *
 * 三条官方约束（照抄会坏）：
 * 1. 🔴 回调须 3 秒内返回（超时重推）⇒ 回调里只入队，处理全异步。
 * 2. 🔴 超时会重推 ⇒ 按 `message_id` 去重，否则同一句话答两遍。
 * 3. 🔴 用户标识：单聊用 open_id（`ou_…`，与旧配置/别名兼容），群聊用 `group:<chat_id>`
 *    （出站按 `receive_id_type=chat_id`）；群消息正文首行带发言人 open_id。
 */
import type { ImAccountImpl, ImAccountCredential, ImAccountLoop, ImAccountLoopInput } from './accounts.js'
import { registerImAccountImpl } from './accounts.js'
import type { ImInboundEvent, ImAccountIo } from './inbound-event.js'
import { handleInboundEvent, resolveInboundTarget } from './inbound-event.js'
import { markdownToPlainText } from './ilink.js'

/** 去重集合上限（飞书重推窗口有限；限量防内存无界增长） */
const SEEN_LIMIT = 2000

/** 已处理过的 message_id（超时重推去重；按账号隔离） */
const seenByAccount = new Map<string, Set<string>>()

/** 群会话用户标识前缀（`group:<chat_id>`，仿 QQ 的 `group:<group_openid>`） */
export const FEISHU_GROUP_PREFIX = 'group:'

/** 单聊用户标识前缀（飞书 open_id 官方形态 `ou_`） */
export const FEISHU_OPEN_ID_PREFIX = 'ou_'

export interface FeishuSendParams {
  params: { receive_id_type: 'open_id' | 'chat_id' }
  data: { receive_id: string; msg_type: 'text'; content: string }
}

/** 官方 SDK 的最小面（注入而非硬 import；理由同 QQ：pnpm 外置依赖下动态 import 拦不住） */
export interface FeishuSdk {
  Client: new (p: { appId: string; appSecret: string }) => {
    im?: { v1?: { message?: { create?: (p: FeishuSendParams) => Promise<unknown> } } }
  }
  EventDispatcher: new (p?: unknown) => {
    register: (h: Record<string, (d: never) => unknown>) => unknown
  }
  WSClient: new (p: { appId: string; appSecret: string }) => {
    start: (p: { eventDispatcher: unknown }) => Promise<void>
    close: (p?: { force?: boolean }) => void
  }
}

let sdkLoader: (() => Promise<FeishuSdk>) | null = null

/**
 * 接入 SDK 加载器（缺省 = 动态 import 真包）。
 * 🔴 入站与出站共用这一个加载器 —— 否则测试注入的替身只挡住一边，
 * 另一边会去加载真 SDK 并打真网络日志。
 */
export function installFeishuSdk(loader: (() => Promise<FeishuSdk>) | null): void {
  sdkLoader = loader
}

export async function loadFeishuSdk(): Promise<FeishuSdk> {
  if (sdkLoader) return sdkLoader()
  const mod = await import('@larksuiteoapi/node-sdk')
  return mod as unknown as FeishuSdk
}

/** 账号 → 长连接客户端（`stopped` 置位后能真正 close） */
const wsByAccount = new Map<string, { close: (p?: { force?: boolean }) => void }>()

/** 测试辅助：关掉并清空全部长连接（生产零调用） */
export function __closeAllFeishuConnectionsForTest(): void {
  for (const ws of wsByAccount.values()) {
    try { ws.close({ force: true }) } catch { /* 关闭失败不影响清理 */ }
  }
  wsByAccount.clear()
}

function seenSet(accountId: string): Set<string> {
  let s = seenByAccount.get(accountId)
  if (!s) { s = new Set(); seenByAccount.set(accountId, s) }
  return s
}

/** 测试辅助：清空去重表（生产零调用） */
export function __resetFeishuSeenForTest(): void {
  seenByAccount.clear()
}

/** 凭据就绪判据：appId 与 appSecret 都非空（appSecret 复用 `ImAccountCredential.token`） */
function feishuCredentialReady(cred: ImAccountCredential): boolean {
  const appId = typeof cred.appId === 'string' ? cred.appId.trim() : ''
  const secret = typeof cred.token === 'string' ? cred.token.trim() : ''
  return appId !== '' && secret !== ''
}

/** 入站事件的字段形状（只列本文件读到的字段） */
export interface FeishuEventData {
  sender?: {
    sender_id?: { open_id?: string; union_id?: string; user_id?: string }
    sender_type?: string
  }
  message?: {
    message_id?: string
    chat_id?: string
    chat_type?: string
    message_type?: string
    content?: string
    mentions?: Array<{ key?: string; name?: string; id?: { open_id?: string } }>
  }
}

/**
 * 从飞书 `im.message.receive_v1` 事件取出中立入站事件。
 *
 * 🔴 用户标识：单聊 = `open_id`（`ou_…`）；群聊 = `group:<chat_id>`（路由指向"这个群"，
 *    发言人 open_id 写进正文首行）。应用/机器人自己发出的事件丢弃（防自激）。
 *
 * @returns 缺发送者/消息 id（或群聊缺 chat_id）⇒ `null`（调用方出声，不静默）
 */
export function feishuEventToInbound(data: FeishuEventData): ImInboundEvent | null {
  const sender = data.sender
  // 应用身份（含机器人自己）发的消息不进入对话
  if (sender?.sender_type === 'app' || sender?.sender_type === 'bot') return null
  const openId = sender?.sender_id?.open_id
  const message = data.message
  if (!openId || !message?.message_id) return null

  const isGroup = message.chat_type === 'group'
  const chatId = message.chat_id
  if (isGroup && !chatId) return null
  const userId = isGroup ? `${FEISHU_GROUP_PREFIX}${chatId}` : openId

  let text: string | null = null
  if (message.message_type === 'text' && typeof message.content === 'string') {
    try {
      const parsed = JSON.parse(message.content) as { text?: string }
      const raw = typeof parsed.text === 'string' ? parsed.text.trim() : ''
      // 飞书 @提及 在正文里是 @_user_N 占位；尽量换回可读的 @名字，换不回来就剔除
      let t = raw
      for (const m of message.mentions ?? []) {
        if (typeof m.key === 'string' && typeof m.name === 'string' && m.key !== '') {
          t = t.split(m.key).join(`@${m.name}`)
        }
      }
      t = t.replace(/@_user_\d+/g, '').replace(/\s{2,}/g, ' ').trim()
      text = t === '' ? null : t
    } catch {
      text = null
    }
  }

  // 群消息首行带发言人（群聊 user 是群本身，不写发言人分不清谁在说）
  if (isGroup && text !== null) {
    text = `（飞书群成员：open_id=${openId}）\n${text}`
  }

  return {
    userId,
    text,
    media: [],
    hasVoice: false,
    replyRef: undefined,
  }
}

/** 出站目标解析：`group:<chat_id>` → chat_id；否则 open_id */
export function feishuTargetFromUserId(userId: string): {
  receiveIdType: 'open_id' | 'chat_id'
  receiveId: string
} {
  const raw = userId.trim()
  if (raw.startsWith(FEISHU_GROUP_PREFIX)) {
    return { receiveIdType: 'chat_id', receiveId: raw.slice(FEISHU_GROUP_PREFIX.length) }
  }
  return { receiveIdType: 'open_id', receiveId: raw }
}

/** 造出站动作面（文本消息；`content` 必须是 JSON 字符串） */
function feishuIo(client: unknown): ImAccountIo {
  const c = client as {
    im?: { v1?: { message?: { create?: (p: FeishuSendParams) => Promise<unknown> } } }
  }
  return {
    sendText: async ({ toUserId, text }) => {
      const create = c.im?.v1?.message?.create
      if (typeof create !== 'function') throw new Error('飞书 SDK 缺少 im.v1.message.create')
      const target = feishuTargetFromUserId(toUserId)
      await create({
        params: { receive_id_type: target.receiveIdType },
        data: {
          receive_id: target.receiveId,
          msg_type: 'text',
          content: JSON.stringify({ text: markdownToPlainText(text) }),
        },
      })
    },
    // 飞书没有"正在输入"能力 ⇒ typingStart/typingStop 刻意不提供
  }
}

/** 单账号的飞书长连接循环（建连一次等事件；`stopped` 置位后真正 close） */
async function runFeishuAccountLoop(input: ImAccountLoopInput, loop: ImAccountLoop): Promise<void> {
  const cred = input.cred as { appId?: string; token?: string }
  const appId = cred.appId ?? ''
  const appSecret = cred.token ?? ''
  if (!appId || !appSecret) {
    loop.lastError = '飞书凭据不全（缺 appId 或 appSecret）'
    return
  }

  const Lark = await loadFeishuSdk()
  const client = new Lark.Client({ appId, appSecret })
  const dispatcher = new Lark.EventDispatcher({})

  const queue: FeishuEventData[] = []
  let draining = false

  const drain = async (): Promise<void> => {
    if (draining) return
    draining = true
    try {
      while (queue.length > 0 && !loop.stopped) {
        const data = queue.shift()!
        loop.lastPollAt = Date.now()
        try {
          const msgId = data.message?.message_id ?? ''
          if (msgId !== '') {
            const seen = seenSet(input.accountId)
            if (seen.has(msgId)) continue // 超时重推 ⇒ 丢弃
            seen.add(msgId)
            if (seen.size > SEEN_LIMIT) {
              const oldest = seen.values().next().value
              if (oldest !== undefined) seen.delete(oldest)
            }
          }
          const event = feishuEventToInbound(data)
          if (!event) {
            loop.lastError = '收到飞书事件但取不出发送者/消息体'
            continue
          }
          const ctx = input.ctx as never
          const io = feishuIo(client)
          if (input.machine) {
            const target = await resolveInboundTarget(ctx, {
              account: input.accountId,
              user: event.userId,
              cccFallback: null,
            })
            if (!target) continue
            await handleInboundEvent(ctx, target.root, input.accountId, io, event, { target, channel: 'feishu' })
          } else {
            await handleInboundEvent(ctx, input.root, input.accountId, io, event, { channel: 'feishu' })
          }
        } catch (err) {
          loop.lastError = err instanceof Error ? err.message : String(err)
        }
      }
    } finally {
      draining = false
    }
  }

  dispatcher.register({
    'im.message.receive_v1': (data: FeishuEventData) => {
      // 回调里只入队（3 秒约束）—— 任何 await 都可能超时导致重推
      queue.push(data)
      void drain()
      return undefined
    },
  })

  const ws = new Lark.WSClient({ appId, appSecret })
  wsByAccount.set(input.accountId, ws)

  // `loop.stopped` 由装配处置位；每 250ms 检查一次并真正 close 连接（只置标志位 = 假停止）
  let stopped = false
  let poll: ReturnType<typeof setTimeout> | undefined
  const watchStop = (): void => {
    if (stopped) return
    if (loop.stopped) {
      stopped = true
      try { ws.close({ force: true }) } catch { /* 关闭失败不影响循环收尾 */ }
      wsByAccount.delete(input.accountId)
      return
    }
    poll = setTimeout(watchStop, 250)
    poll.unref?.()
  }
  poll = setTimeout(watchStop, 250)
  poll.unref?.()

  try {
    await ws.start({ eventDispatcher: dispatcher })
  } catch (err) {
    loop.lastError = `飞书长连接建立失败: ${err instanceof Error ? err.message : String(err)}`
  }
}

/** 飞书账号实现（登记名 = `feishu`；与配置里的 `channel` 取值一致） */
export const feishuAccountImpl: ImAccountImpl = {
  channel: 'feishu',
  isReady: feishuCredentialReady,
  notReadyReason: () => '**缺 appId 或 appSecret**（未绑定）',
  startLoop(input: ImAccountLoopInput): ImAccountLoop {
    const loop: ImAccountLoop = { stopped: false, lastPollAt: 0 }
    void runFeishuAccountLoop(input, loop)
    return loop
  },
}

/** 注册飞书实现（`bridge.ts` 在模块求值时调用；测试与面板会直接调 syncCccBridge） */
export function installFeishuAccountImpl(): void {
  registerImAccountImpl(feishuAccountImpl)
}
