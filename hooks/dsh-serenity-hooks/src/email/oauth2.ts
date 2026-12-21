/**
 * email/oauth2.ts — OAuth2 refresh-token 换取 access token（XOAUTH2 用）。
 *
 * 只做 refresh（设备码/授权码首登在邮箱侧完成）；失败抛错，调用方把错误落到 status.lastError。
 */

import type { EmailAuth } from './types.js'

export interface OAuth2Token {
  accessToken: string
  expiresIn?: number
  tokenType?: string
}

export type FetchLike = typeof fetch

export async function refreshOAuth2Token(
  auth: Extract<EmailAuth, { kind: 'oauth2' }>,
  fetchFn: FetchLike = fetch,
): Promise<OAuth2Token> {
  if (!auth.tokenEndpoint) throw new Error('oauth2 auth requires tokenEndpoint')
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: auth.refreshToken,
    client_id: auth.clientId,
    ...(auth.scope ? { scope: auth.scope } : {}),
  })
  const res = await fetchFn(auth.tokenEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`oauth2 token endpoint ${res.status}: ${text.slice(0, 300)}`)
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw new Error('oauth2 token endpoint returned non-JSON')
  }
  const obj = json as { access_token?: unknown; expires_in?: unknown; token_type?: unknown }
  if (typeof obj.access_token !== 'string' || obj.access_token === '') {
    throw new Error('oauth2 token endpoint response missing access_token')
  }
  return {
    accessToken: obj.access_token,
    ...(typeof obj.expires_in === 'number' ? { expiresIn: obj.expires_in } : {}),
    ...(typeof obj.token_type === 'string' ? { tokenType: obj.token_type } : {}),
  }
}

/** XOAUTH2 初始响应：`user=<user>\\x01auth=Bearer <token>\\x01\\x01` 的 base64。 */
export function xoauth2Sasl(username: string, accessToken: string): string {
  return Buffer.from(`user=${username}\u0001auth=Bearer ${accessToken}\u0001\u0001`, 'utf-8').toString('base64')
}
