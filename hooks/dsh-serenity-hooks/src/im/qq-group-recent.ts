/**
 * im/qq-group-recent.ts — QQ 群最近消息缓冲（`im-bridge qq recent` 的数据源）
 *
 * QQ 开放平台**没有**历史消息查询接口（官方接口索引里群消息只有发送 / 撤回）；
 * 官方唯一能拿到群消息的通道是网关事件：`GROUP_AT_MESSAGE_CREATE`（@机器人）与
 * `GROUP_MESSAGE_CREATE`（群主在手机 QQ 开启「接收所有消息」后的全量消息，同一个 intent）。
 * ⇒ 本模块把网关推来的群消息按 (CCC 根, 账号, 群) 保留最近 N 条，供轨迹查看群上下文。
 *
 * 落盘位置 `<CCC 根>/_tmp/qq-group-recent/<hash>.json`（gitignored 的 _tmp 约定，重启不丢）。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** 每个群保留的最近消息条数上限 */
export const QQ_GROUP_RECENT_LIMIT = 200

/** `recent` 动作允许的最大 limit */
export const QQ_GROUP_RECENT_MAX_QUERY = 100

/** 一条群消息（全部字段可 JSON 化；type 别名才会有隐式索引签名，可赋给 ImJson） */
export type QqGroupRecentMessage = {
  ts: number
  messageId: string
  senderName: string
  senderId: string
  role: string
  text: string
  /** 官方事件类型：GROUP_MESSAGE_CREATE（全量） / GROUP_AT_MESSAGE_CREATE（@） */
  event: string
}

/** 内存缓冲：key = root \0 accountId \0 groupOpenid；值按到达顺序（旧 → 新） */
const buffers = new Map<string, QqGroupRecentMessage[]>()

function bufferKey(root: string, accountId: string, groupOpenid: string): string {
  return `${root}\u0000${accountId}\u0000${groupOpenid}`
}

/** 落盘文件路径（相对 CCC 根唯一；文件名用账号+群的哈希，避免 openid 字符问题） */
export function qqGroupRecentFile(root: string, accountId: string, groupOpenid: string): string {
  const hash = createHash('sha256').update(`${accountId}\u0000${groupOpenid}`).digest('hex').slice(0, 16)
  return join(root, '_tmp', 'qq-group-recent', `${hash}.json`)
}

function readFromDisk(root: string, accountId: string, groupOpenid: string): QqGroupRecentMessage[] {
  const file = qqGroupRecentFile(root, accountId, groupOpenid)
  if (!existsSync(file)) return []
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter((m): m is QqGroupRecentMessage =>
      typeof m === 'object' && m !== null
      && typeof (m as Record<string, unknown>).ts === 'number'
      && typeof (m as Record<string, unknown>).text === 'string')
  } catch {
    return []
  }
}

/** 取该群的缓冲（内存优先，首次读盘；空 → []） */
function bufferOf(root: string, accountId: string, groupOpenid: string): QqGroupRecentMessage[] {
  const key = bufferKey(root, accountId, groupOpenid)
  let buf = buffers.get(key)
  if (!buf) {
    buf = readFromDisk(root, accountId, groupOpenid)
    buffers.set(key, buf)
  }
  return buf
}

/** 记一条群消息（截到上限并落盘；落盘失败不抛——内存缓冲仍可用） */
export function recordQqGroupMessage(
  root: string,
  accountId: string,
  groupOpenid: string,
  message: QqGroupRecentMessage,
): void {
  const buf = bufferOf(root, accountId, groupOpenid)
  buf.push(message)
  if (buf.length > QQ_GROUP_RECENT_LIMIT) buf.splice(0, buf.length - QQ_GROUP_RECENT_LIMIT)
  try {
    const file = qqGroupRecentFile(root, accountId, groupOpenid)
    mkdirSync(join(root, '_tmp', 'qq-group-recent'), { recursive: true })
    writeFileSync(file, JSON.stringify(buf), 'utf8')
  } catch (err) {
    console.log(`[serenity-hooks] qq-group-recent 落盘失败（内存缓冲仍可用）: ${err instanceof Error ? err.message : String(err)}`)
  }
}

/** 读该群最近 limit 条（旧 → 新）；total = 缓冲总数（便于调用方知道被截了多少） */
export function readQqGroupRecent(
  root: string,
  accountId: string,
  groupOpenid: string,
  limit: number,
): { messages: QqGroupRecentMessage[]; total: number } {
  const buf = bufferOf(root, accountId, groupOpenid)
  const n = Math.max(1, Math.min(QQ_GROUP_RECENT_MAX_QUERY, Math.floor(limit)))
  return { messages: buf.slice(-n), total: buf.length }
}

/** 测试辅助：清空内存缓冲（生产零调用；磁盘文件不删） */
export function __resetQqGroupRecentForTest(): void {
  buffers.clear()
}
