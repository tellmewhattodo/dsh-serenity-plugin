/**
 * surface/http-io.ts — `/serenity/*` 端点共用的 JSON 响应写出（唯一份）。
 *
 * 为什么合并：`surface/http.ts` 与 `surface/voyage/page.ts` 曾各写一份同名 `sendJson`，
 * 后者少了 `cache-control: no-store` ⇒ 同一个 `/serenity/*` 命名空间两套缓存语义。
 */
import type { ServerResponse } from 'node:http'

export function sendJson(res: ServerResponse, code: number, body: unknown): void {
  res.statusCode = code
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(body))
}
