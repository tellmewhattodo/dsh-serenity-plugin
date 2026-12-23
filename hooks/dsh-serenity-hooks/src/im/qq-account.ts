/**
 * im/qq-account.ts — QQ 官方机器人账号实现（QQ Bot API v2，官方 Node SDK）
 *
 * ## 与微信同构，只差三样
 *
 * 路由/会话/提问/记账/媒体落盘都在中立层（`im/inbound-event.ts`）—— 本文件只提供：
 *   ① 怎么建连接并收消息（官方 SDK 的 WebSocket Gateway）
 *   ② 一条 QQ 消息长什么样（`qqMessageToInbound`）
 *   ③ 怎么把文本发回去（`qqIo`）
 *
 * ## 关键约束（照抄会坏）
 *
 * 1. 🔴 **出站端点按 scope 分流**（单聊 `/v2/users/{openid}`、群聊 `/v2/groups/{group_openid}`）
 *    ⇒ 用户标识必须带作用域前缀（`c2c:<openid>` / `group:<group_openid>`），不能只有裸 openid。
 * 2. 🔴 **网关事件会重推** ⇒ 按 `messageId` 去重，否则同一句话答两遍。
 * 3. 🔴 **用户标识是 openid，不是 QQ 号**——路由表要写 openid。
 *
 * ## 边界（R↓）
 *
 * - ⛔ 不做路由判断、不做会话管理 —— 那是中立层的。
 * - ⛔ 不解析富媒体/附件（本期）：只取 `msg.content` 文本；其它类型当作「有消息但没文本」。
 * - ⛔ 不支持频道（guild/dm）场景：家庭用不需要，翻译函数对它返回 null。
 */
import type { ImAccountImpl, ImAccountCredential, ImAccountLoop, ImAccountLoopInput } from './accounts.js'
import { registerImAccountImpl } from './accounts.js'
import type { ImInboundEvent, ImAccountIo, ImMediaItem } from './inbound-event.js'
import { handleInboundEvent, resolveInboundTarget } from './inbound-event.js'
import { markdownToPlainText } from './ilink.js'
import { normalizeQqMarkdown, QQ_MARKDOWN_RULES } from './qq-markdown.js'
import { recordQqGroupMessage, type QqGroupRecentMessage } from './qq-group-recent.js'

/** 去重集合上限（防内存无界增长） */
const SEEN_LIMIT = 2000

/** 已处理过的消息 id（按账号隔离） */
const seenByAccount = new Map<string, Set<string>>()

/** QQ 会话作用域（官方 API 的两种可发送目标） */
export type QqScope = 'c2c' | 'group'

export interface QqReplyTarget {
  scope: QqScope
  targetId: string
  /** 入站消息 id —— 带上它 = 被动回复；不带 = 主动消息 */
  msgId?: string
  eventId?: string
}

/** 官方事件的入站附件（只列本文件读到的字段） */
export interface QqInboundAttachmentLike {
  content_type?: string
  url?: string
  filename?: string
  size?: number
  voice_wav_url?: string
  asr_refer_text?: string
}

/** 官方 SDK 的入站消息形状（只列本文件读到的字段） */
export interface QqInboundMessageLike {
  rawEventType?: string
  kind?: string
  author?: { id?: string; name?: string; isBot?: boolean }
  senderId?: string
  content?: string
  messageId?: string
  timestamp?: string
  groupOpenid?: string
  attachments?: QqInboundAttachmentLike[]
  mentions?: Array<{ is_you?: boolean; bot?: boolean; username?: string; member_nickname?: string; member_openid?: string }>
  /** 官方原始事件（SDK 透传；群昵称/角色只有这里有） */
  raw?: {
    author?: { member_openid?: string; username?: string; member_nickname?: string; member_role?: string; bot?: boolean }
    [key: string]: unknown
  }
  replyTarget?: QqReplyTarget
}

/** 官方 SDK 的最小面（只列本文件用到的动作；注入而非硬 import） */
export interface QqBotLike {
  on(event: 'message', handler: (ctx: unknown, msg: QqInboundMessageLike) => unknown): unknown
  on(event: 'error', handler: (err: Error) => unknown): unknown
  on(event: 'ready' | 'resumed' | 'disconnected', handler: (...args: unknown[]) => unknown): unknown
  start(signal?: AbortSignal): Promise<void>
  stop(): void
  sendText(target: QqReplyTarget, content: string): Promise<unknown>
  /** 发原生 markdown（`msg_type=2`）。官方 SDK ≥1.1.0 提供；缺失时发送侧回落纯文本。 */
  sendMarkdown?(target: QqReplyTarget, content: string): Promise<unknown>
  sendFile?(
    target: QqReplyTarget,
    source: { buffer: Buffer },
    opts?: { fileName?: string; content?: string },
  ): Promise<unknown>
}

/**
 * QQ markdown 被平台拒绝且应回落纯文本的错误码（权限/能力/语法类）。
 * 其它错误（如用户拒收、主动消息开关未开）原样上抛——换纯文本也救不了。
 */
const QQ_MARKDOWN_FALLBACK_CODES = new Set<number>([
  50037, 50041, 50042, 50056, 50057,
  304014, 304036,
  40034012, 40034013, 40034124, 40034127,
])

/** 平台明确说「内容不是合法 Markdown」的错误码：不再静默回落纯文本，必须让 LLM 改写。 */
export const QQ_INVALID_MARKDOWN_CODES = new Set<number>([40034011, 50055])

/** 从 SDK 抛出的 ApiError 里取业务错误码（`bizCode` ／ 旧字段 `code` / `err_code`） */
export function qqErrorBizCode(err: unknown): number | undefined {
  if (typeof err !== 'object' || err === null) return undefined
  const rec = err as { bizCode?: unknown; code?: unknown; err_code?: unknown }
  const raw = rec.bizCode ?? rec.code ?? rec.err_code
  return typeof raw === 'number' ? raw : undefined
}

/**
 * 发一条文本给 QQ：优先**原生 markdown（`msg_type=2`）**，平台拒绝 markdown 时回落纯文本。
 * 返回实际走的方式（hook 记录「真正发出去的那份」要用）。
 * 平台判定内容为无效 Markdown 时抛错回给 LLM（要求改写为合法 QQ Markdown），
 * 不再静默降级；`plain: true` 则明确走纯文本。
 */
export async function sendQqText(
  bot: QqBotLike,
  target: QqReplyTarget,
  text: string,
  opts?: { plain?: boolean },
): Promise<{ markdown: boolean }> {
  if (opts?.plain === true) {
    await bot.sendText(target, markdownToPlainText(text))
    return { markdown: false }
  }
  if (typeof bot.sendMarkdown === 'function') {
    try {
      await bot.sendMarkdown(target, text)
      return { markdown: true }
    } catch (err) {
      const code = qqErrorBizCode(err)
      if (code !== undefined && QQ_INVALID_MARKDOWN_CODES.has(code)) {
        const detail = err instanceof Error ? err.message : String(err)
        throw new Error(
          `INVALID_MARKDOWN: QQ rejected the message as invalid Markdown (err_code=${code}: ${detail}). `
          + `${QQ_MARKDOWN_RULES} Rewrite the text as valid QQ Markdown and retry `
          + '(for long or multi-line Markdown use --text-file <path>), or pass --plain to send plain text.',
        )
      }
      if (code === undefined || !QQ_MARKDOWN_FALLBACK_CODES.has(code)) throw err
      console.log(
        `[serenity-hooks] qq markdown 被平台拒绝（err_code=${code}）→ 回落纯文本：${err instanceof Error ? err.message : String(err)}`,
      )
    }
  }
  await bot.sendText(target, markdownToPlainText(text))
  return { markdown: false }
}

export interface QqSdk {
  QQBot: new (options: { appId: string; appSecret: string }) => QqBotLike
}

let sdkLoader: (() => Promise<QqSdk>) | null = null

/**
 * 接入 SDK 加载器（测试注入替身；缺省 = 动态 import 真包）。
 *
 * 🔴 入站与出站必须共用这一个加载器：否则测试里注入的替身只挡住一边，
 * 另一边会去加载真 SDK 并打真网络日志（本轨实测过的坑）。
 */
export function installQqSdk(loader: (() => Promise<QqSdk>) | null): void {
  sdkLoader = loader
}

export async function loadQqSdk(): Promise<QqSdk> {
  if (sdkLoader) return sdkLoader()
  const mod = await import('@tencent-connect/qqbot-nodejs')
  return mod as unknown as QqSdk
}

/** 账号 → 运行中的 bot（`stopped` 置位后能真正 `stop()` 掉连接） */
const botsByAccount = new Map<string, QqBotLike>()

/** 测试辅助：停掉并清空全部 bot（生产零调用） */
export function __closeAllQqConnectionsForTest(): void {
  for (const bot of botsByAccount.values()) {
    try { bot.stop() } catch { /* 关闭失败不影响清理 */ }
  }
  botsByAccount.clear()
}

function seenSet(accountId: string): Set<string> {
  let s = seenByAccount.get(accountId)
  if (!s) { s = new Set(); seenByAccount.set(accountId, s) }
  return s
}

/** 测试辅助：清空去重表（生产零调用） */
export function __resetQqSeenForTest(): void {
  seenByAccount.clear()
}

/**
 * QQ 凭据就绪判据：**appId 与 appSecret 都非空**。
 * （`ImAccountCredential` 复用既有 `token` 字段装载 appSecret。）
 */
function qqCredentialReady(cred: ImAccountCredential): boolean {
  const appId = typeof cred.appId === 'string' ? cred.appId.trim() : ''
  const secret = typeof cred.token === 'string' ? cred.token.trim() : ''
  return appId !== '' && secret !== ''
}

/** 附件 MIME → 中立媒体种类（语音单独走 ASR 文本，不在这里） */
function mediaKindOf(contentType: string): 'image' | 'file' | 'video' | null {
  const ct = contentType.trim().toLowerCase()
  if (ct.startsWith('image/')) return 'image'
  if (ct.startsWith('video/')) return 'video'
  if (ct === 'voice' || ct.startsWith('audio/')) return null
  return 'file'
}

/** 把一个 QQ 附件包装成中立媒体项（取字节 = 直接 GET 官方给的下载 URL） */
function attachmentToMedia(att: QqInboundAttachmentLike, kind: 'image' | 'file' | 'video'): ImMediaItem {
  const url = typeof att.url === 'string' ? att.url : ''
  const fileName = typeof att.filename === 'string' && att.filename.trim() !== '' ? att.filename : undefined
  return {
    kind,
    ...(fileName ? { fileName } : {}),
    async fetch() {
      if (url === '') return null
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(30_000) })
        if (!res.ok) return null
        const data = Buffer.from(await res.arrayBuffer())
        return { data, ...(fileName ? { fileName } : {}) }
      } catch {
        return null
      }
    },
  }
}

/**
 * 从官方 SDK 的入站消息里取出**中立入站事件**。
 *
 * 🔴 用户标识带作用域前缀：`c2c:<openid>` / `group:<group_openid>`。
 *    出站单聊与群聊走不同端点，不带前缀就分不出该往哪个端点发。
 * ⚠️ 群里 `userId` 是**群 openid**（路由指向「这个群」），不是发言人 openid
 *    ⇒ 发言人昵称与 member_openid 写进正文首行（同群多人说话时必须能分辨谁在说）。
 * 🔴 机器人自己的消息一律丢弃（全量群消息模式下会推自己的，不丢就自激循环）。
 *
 * @returns 不支持的场景（guild/dm）/ 缺目标或缺消息 id / 机器人自己 ⇒ `null`
 */
export function qqMessageToInbound(msg: QqInboundMessageLike): ImInboundEvent | null {
  const kind: QqScope | null = msg.kind === 'group' ? 'group' : msg.kind === 'c2c' ? 'c2c' : null
  if (!kind) return null
  if (msg.author?.isBot === true || msg.raw?.author?.bot === true) return null
  const target = msg.replyTarget
  const targetId = kind === 'group'
    ? (msg.groupOpenid ?? (target?.scope === 'group' ? target.targetId : '') ?? '')
    : (msg.author?.id ?? msg.senderId ?? (target?.scope === 'c2c' ? target.targetId : '') ?? '')
  if (!targetId || !msg.messageId) return null

  const attachments = Array.isArray(msg.attachments) ? msg.attachments : []
  const media: ImMediaItem[] = []
  const voiceTexts: string[] = []
  let hasVoice = false
  for (const att of attachments) {
    const ct = typeof att.content_type === 'string' ? att.content_type : ''
    if (ct.trim().toLowerCase() === 'voice' || ct.trim().toLowerCase().startsWith('audio/')) {
      const asr = typeof att.asr_refer_text === 'string' ? att.asr_refer_text.trim() : ''
      if (asr !== '') voiceTexts.push(asr)
      else hasVoice = true
      continue
    }
    const mediaKind = mediaKindOf(ct)
    if (mediaKind) media.push(attachmentToMedia(att, mediaKind))
  }

  const raw = typeof msg.content === 'string' ? msg.content.trim() : ''
  const body = [raw, ...voiceTexts].filter((s) => s !== '').join('\n')

  // 群消息正文首行带发言人：群昵称（回退 QQ 昵称/member_openid）、member_openid、群内角色
  let prefix = ''
  if (kind === 'group') {
    const nick = (msg.raw?.author?.member_nickname ?? '').trim()
    const name = (msg.author?.name ?? msg.raw?.author?.username ?? '').trim()
    const senderId = (msg.author?.id ?? msg.raw?.author?.member_openid ?? '').trim()
    const role = (msg.raw?.author?.member_role ?? '').trim()
    const who = nick || name || senderId
    if (who !== '' || senderId !== '') {
      const bits = [who]
      if (senderId !== '' && senderId !== who) bits.push(`member_openid=${senderId}`)
      if (role !== '') bits.push(role)
      prefix = `（QQ 群成员：${bits.join(' · ')}）`
    }
  }

  // 纯语音未转写：交给中立层走「语音无法解析」降级（不要让群成员前缀把它变成一条正文）
  const text = hasVoice && body === '' && media.length === 0
    ? null
    : [prefix, body].filter((s) => s !== '').join('\n')
  return {
    userId: `${kind}:${targetId}`,
    text: text === null || text === '' ? null : text,
    media,
    hasVoice,
    replyRef: msg.messageId,
  }
}

/**
 * 把 SDK 的群消息压成一条可存入最近群消息缓冲的记录。
 * 非群聊 / 机器人自己 / 取不出群 openid ⇒ null。
 */
export function qqGroupMessageRecord(msg: QqInboundMessageLike): { groupOpenid: string; record: QqGroupRecentMessage } | null {
  if (msg.kind !== 'group') return null
  if (msg.author?.isBot === true || msg.raw?.author?.bot === true) return null
  const groupOpenid = msg.groupOpenid ?? (msg.replyTarget?.scope === 'group' ? msg.replyTarget.targetId : '') ?? ''
  if (!groupOpenid) return null
  const senderId = (msg.author?.id ?? msg.raw?.author?.member_openid ?? '').trim()
  const senderName = (
    msg.raw?.author?.member_nickname
    ?? msg.author?.name
    ?? msg.raw?.author?.username
    ?? senderId
  ).trim()
  const role = (msg.raw?.author?.member_role ?? '').trim()
  const voiceTexts: string[] = []
  for (const att of Array.isArray(msg.attachments) ? msg.attachments : []) {
    const ct = typeof att.content_type === 'string' ? att.content_type.trim().toLowerCase() : ''
    if (ct === 'voice' || ct.startsWith('audio/')) {
      const asr = typeof att.asr_refer_text === 'string' ? att.asr_refer_text.trim() : ''
      if (asr !== '') voiceTexts.push(asr)
    }
  }
  const raw = typeof msg.content === 'string' ? msg.content.trim() : ''
  const text = [raw, ...voiceTexts].filter((s) => s !== '').join('\n')
  const parsedTs = typeof msg.timestamp === 'string' ? Date.parse(msg.timestamp) : NaN
  return {
    groupOpenid,
    record: {
      ts: Number.isFinite(parsedTs) ? parsedTs : Date.now(),
      messageId: msg.messageId ?? '',
      senderName,
      senderId,
      role,
      text,
      event: msg.rawEventType ?? '',
    },
  }
}

/** 从 `userId` 拆出出站目标（`c2c:x` / `group:x`；不带前缀按 c2c） */
export function qqTargetFromUserId(userId: string, msgId?: string): QqReplyTarget {
  const raw = userId.trim()
  if (raw.startsWith('group:')) {
    return { scope: 'group', targetId: raw.slice('group:'.length), ...(msgId ? { msgId } : {}) }
  }
  const rest = raw.startsWith('c2c:') ? raw.slice('c2c:'.length) : raw
  return { scope: 'c2c', targetId: rest, ...(msgId ? { msgId } : {}) }
}

/** 造出站动作面（回复锚点 = 触发这条消息的 replyTarget） */
function qqIo(bot: QqBotLike, target: QqReplyTarget): ImAccountIo {
  return {
    sendText: async ({ text }) => {
      await sendQqText(bot, target, normalizeQqMarkdown(text))
    },
    // QQ 打字态只在单聊可用；中立层是可选调用 ⇒ 本期不提供（不实现就是正确用法）
  }
}

/** 单账号的 QQ 长连接循环（建连一次，然后等 message 事件；`stopped` 靠 stop 兑现） */
async function runQqAccountLoop(input: ImAccountLoopInput, loop: ImAccountLoop): Promise<void> {
  const cred = input.cred as { appId?: string; token?: string }
  const appId = cred.appId ?? ''
  const appSecret = cred.token ?? ''
  if (!appId || !appSecret) {
    loop.lastError = 'QQ 凭据不全（缺 appId 或 appSecret）'
    return
  }

  const sdk = await loadQqSdk()
  const bot = new sdk.QQBot({ appId, appSecret })
  botsByAccount.set(input.accountId, bot)

  const queue: QqInboundMessageLike[] = []
  let draining = false

  const drain = async (): Promise<void> => {
    if (draining) return
    draining = true
    try {
      while (queue.length > 0 && !loop.stopped) {
        const msg = queue.shift()!
        loop.lastPollAt = Date.now()
        try {
          // 机器人自己的消息（全量群消息模式会推自己）⇒ 静默跳过，不记 lastError
          if (msg.author?.isBot === true || msg.raw?.author?.bot === true) continue
          const event = qqMessageToInbound(msg)
          if (!event) {
            loop.lastError = '收到 QQ 消息但取不出发送者/目标/消息 id'
            continue
          }
          const msgId = msg.messageId ?? ''
          if (msgId !== '') {
            const seen = seenSet(input.accountId)
            if (seen.has(msgId)) continue // 🔴 网关重推 ⇒ 丢弃
            seen.add(msgId)
            if (seen.size > SEEN_LIMIT) {
              const oldest = seen.values().next().value
              if (oldest !== undefined) seen.delete(oldest)
            }
          }
          const ctx = input.ctx as never
          const target = msg.replyTarget ?? qqTargetFromUserId(event.userId, msgId)
          const io = qqIo(bot, target)
          const groupRec = qqGroupMessageRecord(msg)
          if (input.machine) {
            const resolved = await resolveInboundTarget(ctx, {
              account: input.accountId,
              user: event.userId,
              cccFallback: null,
            })
            if (!resolved) continue // 未命中／目标不存在 ⇒ 中立层已留痕／已出声
            if (groupRec) recordQqGroupMessage(resolved.root, input.accountId, groupRec.groupOpenid, groupRec.record)
            await handleInboundEvent(ctx, resolved.root, input.accountId, io, event, { target: resolved, channel: 'qq' })
          } else {
            if (groupRec) recordQqGroupMessage(input.root, input.accountId, groupRec.groupOpenid, groupRec.record)
            await handleInboundEvent(ctx, input.root, input.accountId, io, event, { channel: 'qq' })
          }
        } catch (err) {
          loop.lastError = err instanceof Error ? err.message : String(err)
        }
      }
    } finally {
      draining = false
    }
  }

  bot.on('message', (_ctx, msg) => {
    queue.push(msg)
    void drain()
    return undefined
  })
  bot.on('error', (err) => {
    loop.lastError = err instanceof Error ? err.message : String(err)
  })
  bot.on('ready', () => {
    loop.lastPollAt = Date.now()
  })

  // `loop.stopped` 由装配处置位；每 250ms 检查一次并真正停连接（只置标志位 = 假停止）
  const controller = new AbortController()
  let stopped = false
  let poll: ReturnType<typeof setTimeout> | undefined
  const watchStop = (): void => {
    if (stopped) return
    if (loop.stopped) {
      stopped = true
      controller.abort()
      try { bot.stop() } catch { /* 停连接失败不影响循环收尾 */ }
      return
    }
    poll = setTimeout(watchStop, 250)
    poll.unref?.()
  }
  poll = setTimeout(watchStop, 250)
  poll.unref?.()
  try {
    await bot.start(controller.signal)
  } catch (err) {
    loop.lastError = `QQ 长连接建立失败: ${err instanceof Error ? err.message : String(err)}`
  } finally {
    if (poll) clearTimeout(poll)
    botsByAccount.delete(input.accountId)
  }
}

/** QQ 账号实现（登记名 = `qq`；与配置里的 `channel` 取值一致） */
export const qqAccountImpl: ImAccountImpl = {
  channel: 'qq',
  isReady: qqCredentialReady,
  notReadyReason: () => '**缺 appId 或 appSecret**（未绑定）',
  startLoop(input: ImAccountLoopInput): ImAccountLoop {
    const loop: ImAccountLoop = { stopped: false, lastPollAt: 0 }
    void runQqAccountLoop(input, loop)
    return loop
  },
}

/**
 * 注册 QQ 实现（`bridge.ts` 在**模块求值时**调用）。
 * 与微信同款教训：测试与面板会直接调 `syncCccBridge`，注册不能等 `apply`。
 */
export function installQqAccountImpl(): void {
  registerImAccountImpl(qqAccountImpl)
}
