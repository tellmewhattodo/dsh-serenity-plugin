/**
 * email/types.ts — email-bridge 的共享类型（ACC 全局配置 / CCC 路由 / 协议层）。
 *
 * 配置形状与设计稿 `docs/email-bridge-design.md` §4 逐字对应；所有跨模块的形状只在这里定义一次，
 * 避免 index.ts 的 schemastery、surface/settings.ts 的归一、以及协议层各写一份。
 */

export type EmailSecurity = 'tls' | 'starttls' | 'none'

export type EmailAuth =
  | { kind: 'password'; username: string; password: string }
  | {
      kind: 'oauth2'
      username: string
      clientId: string
      refreshToken: string
      tokenEndpoint?: string
      scope?: string
    }

export type EmailEndpoint = {
  host: string
  port: number
  security: EmailSecurity
}

/** ACC 全局账号行（凭据在账号行；status 只回 bound 布尔，不回凭据值） */
export type EmailAccountSettings = {
  accountId: string
  address: string
  name?: string
  enabled?: boolean
  imap: EmailEndpoint
  smtp: EmailEndpoint
  auth: EmailAuth
  folders?: string[]
  allowCccs?: string[]
  markRead?: boolean
  maxAttachmentMB?: number
}

/** 机器级订阅行（优先于 CCC 级 routes） */
export type EmailSubscriptionSettings = {
  account?: string
  from?: string
  to?: string
  subject?: string
  ccc: string
  trajectory: string
}

/** ACC 全局 email 段（plugin Config，机器级一份） */
export type EmailSettings = {
  enabled: boolean
  pollIntervalSec: number
  accounts: EmailAccountSettings[]
  subscriptions: EmailSubscriptionSettings[]
}

/** CCC 级 email 段（.opencode/serenity.json） */
export interface EmailRouteConfig {
  account?: string
  from?: string
  to?: string
  subject?: string
  trajectory: string
}

export interface EmailCccSettings {
  enabled: boolean
  routes: EmailRouteConfig[]
  hook?: string
}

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
