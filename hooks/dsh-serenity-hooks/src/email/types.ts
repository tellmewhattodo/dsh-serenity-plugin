/**
 * email/types.ts — email-bridge 的共享类型（ACC 全局配置 / CCC 路由 / 协议层）。
 *
 * 配置形状与设计稿 `docs/03-tools-and-commands.md` §4 逐字对应；所有跨模块的形状只在这里定义一次，
 * 避免 index.ts 的 schemastery、surface/settings.ts 的归一、以及协议层各写一份。
 */

// 配置形状（无 Node 依赖，client 侧面板也导入）在 config-types.ts；此处原样 re-export 保持旧导入路径
export type {
  EmailSecurity,
  EmailAuth,
  EmailEndpoint,
  EmailAccountSettings,
  EmailSubscriptionSettings,
  EmailSettings,
  EmailRouteConfig,
  EmailCccSettings,
} from './config-types.js'

/** 归一后的收件地址/摘要（mime.ts 产出） */
export interface EmailAddress {
  name?: string
  address: string
}

export interface EmailAttachment {
  name: string
  contentType?: string
  size: number
  data: Buffer
}

export interface ParsedEmail {
  messageId?: string
  inReplyTo?: string
  references: string[]
  subject: string
  from: EmailAddress | null
  to: EmailAddress[]
  cc: EmailAddress[]
  deliveredTo: string[]
  date?: string
  text: string
  attachments: EmailAttachment[]
}

export interface OutgoingEmailInput {
  from: EmailAddress
  to: EmailAddress[]
  cc?: EmailAddress[]
  bcc?: EmailAddress[]
  subject: string
  text: string
  messageId: string
  inReplyTo?: string
  references?: string[]
  origin?: string
  attachments?: Array<{ name: string; contentType?: string; data: Buffer }>
}
