/**
 * email/config-types.ts — email-bridge 的**配置形状**（ACC 全局配置 / CCC 路由）。
 *
 * 独立成文件的原因：这些类型被 client 侧面板导入，而 `email/types.ts` 还带着协议层类型
 * （含 Node `Buffer`）⇒ client tsconfig 无 node types，引 types.ts 会把 Buffer 带进 client 编译。
 * 本文件保持零 Node 依赖；`email/types.ts` 原样 re-export，服务端导入路径不变。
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
