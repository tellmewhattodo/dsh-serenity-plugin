/**
 * im/feishu-channel.ts — 飞书**出站**通道实现（`im-bridge` 的通道之一）
 *
 * 把飞书机器人（官方 SDK）的发送能力挂到 `im/channels.ts` 的通道注册表上：
 * `im-bridge({channel:"feishu", …})` 能主动发文本，并暴露可见性、别名与健康快照。
 * 入站在 `feishu-account.ts`；路由/会话在中立层（`inbound-event.ts`）。
 *
 * 用户标识（与 QQ 同构的"带作用域"形态）：
 * - 单聊：`ou_<open_id>`（飞书 open_id 原生前缀）
 * - 群聊：`group:<chat_id>` ⇒ 出站 `receive_id_type=chat_id`
 *
 * 🔴 别名表跨渠道危险：`im.aliases` 是全体渠道共用的一张表；值不是飞书 id 形状时
 * 在解析处就失败（`ALIAS_UNKNOWN`），不把错误 id 送进 API。
 */
import { readStore } from '../tools/localstore/service.js'
import {
  readFeishuCredential, readWeixinSettings, weixinSessionIdForTrajectory, imTrajectoryForOutbound,
  listImBindingRows, sanitizeFileName,
} from './route.js'
import { weixinBridgeStatus } from './bridge.js'
import { markdownToPlainText } from './ilink.js'
import { invokeWeixinHook, buildOutgoingHookEvent } from './hook.js'
import { loadFeishuSdk, feishuTargetFromUserId } from './feishu-account.js'
import type { ImChannel, ImUserEntry, ImJson } from './channels.js'
import { findDirNameByCode } from '../trajectory/policy/profile.js'

/** 群 chat_id 的形状（飞书群 id 以 `oc_` 开头；也允许裸 `group:xxx` 由 API 判） */
const FEISHU_GROUP_ID = /^group:\S+$/

/** 单聊 open_id 的形状：`ou_` + 非空白 */
const FEISHU_OPEN_ID = /^ou_\S+$/

/** 形状判据：是不是飞书渠道的用户标识（别名值 / 裸输入用） */
export function isFeishuUserId(raw: string): boolean {
  const v = raw.trim()
  if (FEISHU_GROUP_ID.test(v)) return true
  return FEISHU_OPEN_ID.test(v)
}

/** 该账号行是否是飞书账号（`channel` 缺省归一为 weixin） */
function isFeishuAccount(row: { channel?: string }): boolean {
  return (row.channel ?? '').trim() === 'feishu'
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

/** 该 CCC 里**形状对得上飞书**的别名 → id（形状不符的不出现，免得教模型一个用不了的别名） */
function feishuUsers(root: string): ImUserEntry[] {
  const aliases = readWeixinSettings(root).aliases ?? {}
  const out: ImUserEntry[] = []
  for (const [alias, key] of Object.entries(aliases)) {
    const id = credentialValue(root, key)
    if (id && isFeishuUserId(id)) out.push({ alias, id })
  }
  return out
}

/** 解析结果（与微信/QQ 侧同构） */
type FeishuAccountResolution =
  | { ok: true; accountId: string; appId: string; appSecret: string }
  | { ok: false; code: string; error: string; remediation?: string }

/**
 * 解析该 CCC 的飞书发送账号 ＋ 凭据。
 * 顺序与微信/QQ 侧同构（桥启用 → 有启用账号 → 指定账号存在且是飞书 → 凭据已绑）。
 */
export function resolveFeishuAccount(root: string, accountId?: string): FeishuAccountResolution {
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
    (a) => a.enabled !== false && isFeishuAccount(a as { channel?: string }),
  )
  if (accounts.length === 0) {
    return {
      ok: false,
      code: 'NO_ACCOUNT',
      error: '未配置任何启用中的飞书账号',
      remediation: '在设置面板「IM 桥」用 App ID + App Secret 添加一个飞书账号',
    }
  }
  const id = accountId ?? accounts[0]!.accountId
  if (!accounts.some((a) => a.accountId === id)) {
    return {
      ok: false,
      code: 'ACCOUNT_NOT_FOUND',
      error: `飞书账号不存在或未启用: ${id}`,
      remediation: `可用的飞书账号: ${accounts.map((a) => a.accountId).join(', ')}`,
    }
  }
  const cred = readFeishuCredential(root, id)
  if (!cred) {
    return {
      ok: false,
      code: 'ACCOUNT_NOT_BOUND',
      error: `飞书账号未绑定（缺 appId 或 appSecret）: ${id}`,
      remediation: '在设置面板「IM 桥」重新添加该飞书账号',
    }
  }
  return { ok: true, accountId: id, appId: cred.appId, appSecret: cred.appSecret }
}

/** 把通道层失败码转成一句可读错误（工具面统一映射为 SEND_FAILED） */
function channelError(code: string, error: string, remediation?: string): Error {
  return new Error(`${code}: ${error}${remediation ? ` — ${remediation}` : ''}`)
}

/** 路由目标轨迹是否存在（`status` 自检列；复用既有判据） */
function trajectoryDirExists(root: string, code: string): boolean {
  if (typeof code !== 'string' || code.trim() === '') return false
  try {
    return findDirNameByCode(root, code.trim()) !== null
  } catch {
    return false
  }
}

export const feishuChannel: ImChannel = {
  id: 'feishu',

  /** 可见性判据：本 CCC 有一条能用的飞书账号（不只看渠道无关的 enabled） */
  isEnabled(root: string): boolean {
    const settings = readWeixinSettings(root)
    if (settings.enabled !== true) return false
    return (settings.accounts ?? []).some(
      (a) => a.enabled !== false && isFeishuAccount(a as { channel?: string }),
    )
  },

  /** 启用判据不成立时说清是哪一半（总开关 vs 缺账号，改法不同） */
  notEnabledReason(root: string): string | undefined {
    const settings = readWeixinSettings(root)
    if (settings.enabled !== true) {
      return 'This CCC has no IM bridge enabled — turn on the IM switch in .opencode/serenity.json (im.enabled, or the legacy weixin.enabled) or in the settings panel'
    }
    return 'The IM bridge is on, but this CCC has no enabled feishu account — add one (App ID + App Secret) in the settings panel, or add a row with channel:"feishu" to im.accounts'
  },

  resolveUser(root: string, input: string): ImUserEntry | null {
    const raw = input.trim()
    if (raw === '') return null
    const alias = raw.toLowerCase()
    const key = (readWeixinSettings(root).aliases ?? {})[alias]
    if (key) {
      const id = credentialValue(root, key)
      // 形状校验：别名指向别的渠道的 id ⇒ 拒绝（不把错误 id 送到 API）
      if (!id || !isFeishuUserId(id)) return null
      return { alias, id }
    }
    if (isFeishuUserId(raw)) return { alias: raw, id: raw }
    return null
  },

  listUsers(root: string): ImUserEntry[] {
    return feishuUsers(root)
  },

  async send(input) {
    const account = resolveFeishuAccount(input.root, input.accountId)
    if (!account.ok) throw channelError(account.code, account.error, account.remediation)

    const Lark = await loadFeishuSdk()
    const client = new Lark.Client({ appId: account.appId, appSecret: account.appSecret })
    const create = client.im?.v1?.message?.create
    if (typeof create !== 'function') throw channelError('SEND_FAILED', '飞书 SDK 缺少 im.v1.message.create')

    const target = feishuTargetFromUserId(input.userId)
    if (target.receiveId === '') throw channelError('SEND_FAILED', `飞书用户标识为空: ${input.userId}`)
    try {
      await create({
        params: { receive_id_type: target.receiveIdType },
        data: {
          receive_id: target.receiveId,
          msg_type: 'text',
          // 官方硬要求：content 是 JSON 字符串（裸文本会被服务端拒且错误码不直观）
          content: JSON.stringify({ text: markdownToPlainText(input.text) }),
        },
      })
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
        channel: 'feishu',
        accountId: account.accountId,
        userId: input.userId,
        sessionId,
        role: trajectory,
        reply: markdownToPlainText(input.text),
        source: 'proactive',
      })).catch((err) => {
        console.log(`[serenity-hooks] im hook outgoing(feishu) error: ${err instanceof Error ? err.message : String(err)}`)
      })
    }
    return { accountId: account.accountId, userId: input.userId, sessionId, role: trajectory }
  },

  // ⛔ 刻意不实现 sendFile：飞书文件要先 im.v1.file.create 上传再发 msg_type=file（要 im:resource 权限）；
  //    不实现 ⇒ 工具如实返回 ACTION_UNSUPPORTED，比假装支持好。

  /** 通道健康快照（与微信/QQ 同源；长连接生命周期归账号实现） */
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
    const bindings: ImJson[] = listImBindingRows(root, 'feishu').map((b) => ({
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
