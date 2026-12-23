/**
 * im/qq-channel.ts — QQ **出站**通道实现（`im-bridge` 的通道之二）
 *
 * ## 职责
 *
 * 把 QQ 官方机器人（QQ Bot API v2）的发送能力挂到 `im/channels.ts` 的通道注册表上：
 * `im-bridge({channel:"qq", …})` 能主动发文本/文件，并暴露可见性、别名与健康快照。
 * 入站那半在 `qq-account.ts`；路由与会话在中立层（`inbound-event.ts`）。
 *
 * ## 与 `weixin-channel.ts` 的差异（各有理由）
 *
 * 1. **`sendFile` 实现**：官方 SDK 提供 `sendFile`（上传 + 富媒体发送），不是假装支持。
 * 2. **`resolveUser` 做形状校验**：QQ 用户标识带作用域前缀（`c2c:` / `group:`）或裸 openid（十六进制）。
 * 3. **出站全是主动消息**：agent 主动调 `im-bridge` 不在入站上下文里 ⇒ 不带 `msgId`。
 *    ⚠️ 用户可在客户端关闭「允许主动发送」、群主要开「允许主动发言」，否则服务端拒绝。
 *
 * ## 🔴 别名表的跨渠道危险
 *
 * `im.aliases` 是一张表服务所有渠道（`{ "<别名>": "<localstore 凭据键>" }`）。
 * 把映射到微信 id（`…@im.wechat`）的别名喂给 QQ 通道，会把别人的 id 当成 QQ openid 发出去
 * —— API 只会回一个读不懂的错误码。⇒ 校验值的形状，错配在解析处就失败（`ALIAS_UNKNOWN`）。
 */
import { readStore } from '../tools/localstore/service.js'
import {
  readQqCredential, readWeixinSettings, weixinSessionIdForTrajectory, imTrajectoryForOutbound, listImBindingRows, sanitizeFileName,
} from './route.js'
import { weixinBridgeStatus } from './bridge.js'
import { markdownToPlainText } from './ilink.js'
import { invokeWeixinHook, buildOutgoingHookEvent } from './hook.js'
import { loadQqSdk, qqTargetFromUserId, sendQqText } from './qq-account.js'
import { normalizeQqMarkdown } from './qq-markdown.js'
import type { ImChannel, ImUserEntry, ImJson } from './channels.js'
import { findDirNameByCode } from '../trajectory/policy/profile.js'
import { readQqGroupRecent } from './qq-group-recent.js'

/** 带作用域前缀的 QQ 用户标识：`c2c:<openid>` / `group:<group_openid>` */
const QQ_PREFIXED_ID = /^(?:c2c|group):\S+$/

/** 裸 QQ openid 的形状（十六进制串；与微信 `…@im.wechat` 不重叠） */
const QQ_BARE_OPENID = /^[0-9A-Fa-f]{16,}$/

/** 形状判据：是不是一个 QQ 用户标识（别名值 / 裸输入用） */
export function isQqUserId(raw: string): boolean {
  const v = raw.trim()
  if (QQ_PREFIXED_ID.test(v)) return true
  return QQ_BARE_OPENID.test(v)
}

/** 归一为带前缀的形态（裸 openid 按单聊 `c2c:` 处理） */
export function normalizeQqUserId(raw: string): string {
  const v = raw.trim()
  if (v.startsWith('c2c:') || v.startsWith('group:')) return v
  return `c2c:${v}`
}

/** 该账号行是否是 QQ 账号（`channel` 缺省归一为 weixin） */
function isQqAccount(row: { channel?: string }): boolean {
  return (row.channel ?? '').trim() === 'qq'
}

/** 读该 CCC 的一个凭据值（空/缺失 → null；与微信通道同款读法） */
function credentialValue(root: string, key: string): string | null {
  try {
    const store = readStore(root, 'credential') as Record<string, string>
    const value = store[key]
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
  } catch {
    return null
  }
}

/** 该 CCC 里**形状对得上 QQ** 的别名 → id */
function qqUsers(root: string): ImUserEntry[] {
  const aliases = readWeixinSettings(root).aliases ?? {}
  const out: ImUserEntry[] = []
  for (const [alias, key] of Object.entries(aliases)) {
    const id = credentialValue(root, key)
    if (id && isQqUserId(id)) out.push({ alias, id: normalizeQqUserId(id) })
  }
  return out
}

/** 解析结果（与微信侧同构） */
type QqAccountResolution =
  | { ok: true; accountId: string; appId: string; appSecret: string }
  | { ok: false; code: string; error: string; remediation?: string }

/**
 * 解析该 CCC 的 QQ 发送账号 ＋ 凭据。
 * 顺序与微信侧 `resolveWeixinAccount` 同构（桥启用 → 有启用账号 → 指定账号存在且是 QQ → 凭据已绑）。
 */
export function resolveQqAccount(root: string, accountId?: string): QqAccountResolution {
  const settings = readWeixinSettings(root)
  if (settings.enabled !== true) {
    return {
      ok: false,
      code: 'BRIDGE_DISABLED',
      error: `IM 桥未启用（ccc=${root}）`,
      remediation: '在 .opencode/serenity.json 的 im（或 weixin）.enabled 打开',
    }
  }
  const accounts = (settings.accounts ?? []).filter(
    (a) => a.enabled !== false && isQqAccount(a as { channel?: string }),
  )
  if (accounts.length === 0) {
    return {
      ok: false,
      code: 'NO_ACCOUNT',
      error: '未配置任何启用中的 QQ 账号',
      remediation: '在设置面板「IM 桥」用 App ID + App Secret 添加一个 QQ 账号',
    }
  }
  const id = accountId ?? accounts[0]!.accountId
  if (!accounts.some((a) => a.accountId === id)) {
    return {
      ok: false,
      code: 'ACCOUNT_NOT_FOUND',
      error: `QQ 账号不存在或未启用: ${id}`,
      remediation: `可用的 QQ 账号: ${accounts.map((a) => a.accountId).join(', ')}`,
    }
  }
  const cred = readQqCredential(root, id)
  if (!cred) {
    return {
      ok: false,
      code: 'ACCOUNT_NOT_BOUND',
      error: `QQ 账号未绑定（缺 appId 或 appSecret）: ${id}`,
      remediation: '在设置面板「IM 桥」重新添加该 QQ 账号',
    }
  }
  return { ok: true, accountId: id, appId: cred.appId, appSecret: cred.appSecret }
}

/** 把通道层的失败码转成一句可读错误（工具面统一映射为 SEND_FAILED） */
function channelError(code: string, error: string, remediation?: string): Error {
  return new Error(`${code}: ${error}${remediation ? ` — ${remediation}` : ''}`)
}

/** 路由目标轨迹是否存在（`status` 的自检列；复用既有判据，不另写目录扫描） */
function trajectoryDirExists(root: string, code: string): boolean {
  if (typeof code !== 'string' || code.trim() === '') return false
  try {
    return findDirNameByCode(root, code.trim()) !== null
  } catch {
    return false
  }
}

export const qqChannel: ImChannel = {
  id: 'qq',

  /** 可见性判据：本 CCC 有一条能用的 QQ 账号（不只看渠道无关的 enabled） */
  isEnabled(root: string): boolean {
    const settings = readWeixinSettings(root)
    if (settings.enabled !== true) return false
    return (settings.accounts ?? []).some(
      (a) => a.enabled !== false && isQqAccount(a as { channel?: string }),
    )
  },

  /** 启用判据不成立时说清是哪一半（总开关 vs 缺账号，改法不同） */
  notEnabledReason(root: string): string | undefined {
    const settings = readWeixinSettings(root)
    if (settings.enabled !== true) {
      return 'This CCC has no IM bridge enabled — turn on the IM switch in .opencode/serenity.json (im.enabled, or the legacy weixin.enabled) or in the settings panel'
    }
    return 'The IM bridge is on, but this CCC has no enabled qq account — add one (App ID + App Secret) in the settings panel, or add a row with channel:"qq" to im.accounts'
  },

  resolveUser(root: string, input: string): ImUserEntry | null {
    const raw = input.trim()
    if (raw === '') return null
    const alias = raw.toLowerCase()
    const key = (readWeixinSettings(root).aliases ?? {})[alias]
    if (key) {
      const id = credentialValue(root, key)
      // 🔴 形状校验：这个别名指向的是**别的渠道**的 id ⇒ 拒绝，不把错误送到 API
      if (!id || !isQqUserId(id)) return null
      return { alias, id: normalizeQqUserId(id) }
    }
    // 裸 QQ openid / 带前缀 id 直接透传（形状对才透传）
    if (isQqUserId(raw)) return { alias: raw, id: normalizeQqUserId(raw) }
    return null
  },

  listUsers(root: string): ImUserEntry[] {
    return qqUsers(root)
  },

  async send(input) {
    const account = resolveQqAccount(input.root, input.accountId)
    if (!account.ok) throw channelError(account.code, account.error, account.remediation)

    const sdk = await loadQqSdk()
    const bot = new sdk.QQBot({ appId: account.appId, appSecret: account.appSecret })
    const target = qqTargetFromUserId(input.userId)
    if (!target.targetId) throw channelError('SEND_FAILED', `QQ 用户标识为空: ${input.userId}`)

    let deliveredAsMarkdown = false
    const content = input.plain === true ? input.text : normalizeQqMarkdown(input.text)
    try {
      // 不带 msgId ⇒ 主动消息（用户/群主开关关闭时服务端会拒绝，错误码原样上抛）；
      // 优先原生 markdown（先补齐 QQ 的列表空行/缩进约束）；无效 markdown 报错回给 LLM。
      deliveredAsMarkdown = (await sendQqText(bot, target, content, input.plain === true ? { plain: true } : undefined)).markdown
    } catch (err) {
      throw channelError('SEND_FAILED', err instanceof Error ? err.message : String(err))
    }

    // 记录用的会话 id / 轨迹编码：与该用户平时对话同一条轨迹
    const settings = readWeixinSettings(input.root)
    const trajectory = imTrajectoryForOutbound(input.root, account.accountId, input.userId)
    const sessionId = weixinSessionIdForTrajectory(
      trajectory !== '' ? trajectory : sanitizeFileName(input.userId) || 'unknown',
    )
    if (settings.hook) {
      void invokeWeixinHook(input.root, settings.hook, buildOutgoingHookEvent({
        cccRoot: input.root,
        // 🔴 渠道显式声明，不从 accountId 名字推断
        channel: 'qq',
        accountId: account.accountId,
        userId: input.userId,
        sessionId,
        role: trajectory,
        reply: deliveredAsMarkdown ? content : markdownToPlainText(input.text),
        source: 'proactive',
      })).catch((err) => {
        console.log(`[serenity-hooks] im hook outgoing(qq) error: ${err instanceof Error ? err.message : String(err)}`)
      })
    }
    return { accountId: account.accountId, userId: input.userId, sessionId, role: trajectory }
  },

  async sendFile(input) {
    const account = resolveQqAccount(input.root, input.accountId)
    if (!account.ok) throw channelError(account.code, account.error, account.remediation)

    const sdk = await loadQqSdk()
    const bot = new sdk.QQBot({ appId: account.appId, appSecret: account.appSecret })
    if (typeof bot.sendFile !== 'function') throw channelError('SEND_FAILED', 'QQ SDK 缺少 sendFile')
    const target = qqTargetFromUserId(input.userId)
    if (!target.targetId) throw channelError('SEND_FAILED', `QQ 用户标识为空: ${input.userId}`)

    try {
      await bot.sendFile(
        target,
        { buffer: input.data },
        {
          fileName: input.fileName,
          ...(input.caption ? { content: markdownToPlainText(input.caption) } : {}),
        },
      )
    } catch (err) {
      throw channelError('SEND_FAILED', err instanceof Error ? err.message : String(err))
    }
    return { fileName: input.fileName, size: input.data.length }
  },

  /**
   * 最近群消息（`recent` 动作）——只有 QQ 群有数据源（官方网关事件流缓冲）。
   * 单聊没有官方历史接口 ⇒ 明确报错，不返回空数组假装"没有消息"。
   */
  recent(input) {
    const account = resolveQqAccount(input.root, input.accountId)
    if (!account.ok) throw channelError(account.code, account.error, account.remediation)
    const target = qqTargetFromUserId(input.userId)
    if (target.scope !== 'group') {
      throw channelError(
        'NOT_A_GROUP',
        `recent 只支持 QQ 群会话（user 须是 group:<group_openid>，收到的是 ${input.userId}）`,
        'QQ 官方平台没有单聊历史消息接口，只能看群聊最近消息',
      )
    }
    const { messages, total } = readQqGroupRecent(input.root, account.accountId, target.targetId, input.limit)
    return {
      user: input.userId,
      accountId: account.accountId,
      limit: input.limit,
      total,
      messages,
      source: 'QQ 官方网关事件流（GROUP_AT_MESSAGE_CREATE / GROUP_MESSAGE_CREATE）；官方平台没有历史消息查询接口，只有机器人连接期间收到的消息；群里未开启「接收所有消息」时只会出现 @机器人 的消息',
    }
  },

  /** 通道健康快照（与微信通道同一数据源；长连接生命周期归账号实现） */
  status(root: string): ImJson {
    const settings = readWeixinSettings(root)
    const accounts: ImJson[] = weixinBridgeStatus()
      .filter((entry) => entry.ccc === root)
      .flatMap((entry) => entry.accounts.map((account) => ({
        accountId: account.accountId,
        lastPollAt: account.lastPollAt,
        ...(account.lastError ? { lastError: account.lastError } : {}),
      })))
    const routes: ImJson[] = (settings.routes ?? []).map((route) => ({
      user: route.user,
      role: route.trajectory,
      targetExists: trajectoryDirExists(root, route.trajectory),
    }))
    const bindings: ImJson[] = listImBindingRows(root, 'qq').map((b) => ({
      trajectory: b.trajectory,
      dirName: b.dirName,
      accountId: b.accountId,
      targetExists: trajectoryDirExists(root, b.trajectory),
      accountExists: b.accountExists,
    }))
    return {
      enabled: settings.enabled === true,
      routes,
      bindings,
      accounts,
    }
  },
}
