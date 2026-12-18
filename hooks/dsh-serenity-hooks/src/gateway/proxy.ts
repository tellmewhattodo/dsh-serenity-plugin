/**
 * gateway/proxy.ts — F1 双端口网关：代理辅助纯逻辑（v1.22.1-1.22.3 稳定性修复）
 *
 * 从 gateway/server.ts 拆分（S142 熵点治理，v1.22.8）：
 *  - crypto.randomUUID polyfill（非安全上下文修复，v1.22.0）
 *  - 反代请求头构造（信任栅栏修复：Host + Origin 同步改写 loopback，v1.22.1）
 *  - workspace 白名单过滤（响应 items 前缀过滤 + create 校验 + 403 RPC 响应，v1.22）
 *  - HTML polyfill 注入（幂等 marker）
 * 纯函数设计（可单测）；gateway/server.ts 装配层 import 使用。
 */

// ── crypto.randomUUID polyfill（浏览器 Web Crypto 仅安全上下文可用）──

/**
 * 经第二端口 http://LAN-IP:3081 访问 = 非安全上下文 → DSH client 的
 * `crypto.randomUUID()`（ui-conversation/service.ts 等）抛错，provider 目录加载失败。
 * 用 `crypto.getRandomValues` 实现（与 DSH 官方 random-uuid.ts 同算法），
 * 零改 DSH——gateway 反代 HTML 时注入。
 */
export const RANDOM_UUID_POLYFILL = `<script>
(function () {
  if (typeof crypto === 'undefined' || typeof crypto.randomUUID === 'function') return
  try {
    crypto.randomUUID = function () {
      var bytes = crypto.getRandomValues(new Uint8Array(16))
      bytes[6] = (bytes[6] & 0x0f) | 0x40
      bytes[8] = (bytes[8] & 0x3f) | 0x80
      var hex = Array.from(bytes, function (b) { return b.toString(16).padStart(2, '0') }).join('')
      return hex.slice(0, 8) + '-' + hex.slice(8, 12) + '-' + hex.slice(12, 16) + '-' + hex.slice(16, 20) + '-' + hex.slice(20)
    }
  } catch (e) { /* getRandomValues 也不可用则放弃 */ }
})()
</script>`

/** 注入标记（幂等：已注入的 HTML 不重复注入） */
const POLYFILL_MARKER = 'data-sp-randomuuid-polyfill'

/**
 * workspace.list 响应过滤（v1.22 白名单）：
 * DSH client→server RPC 全部走 HTTP JSON（`POST /api/workspace.list`，WS 仅下行推送）。
 * 白名单（workspaces 路径前缀）非空 → 只保留匹配前缀的 items；
 * 空 = 全部允许（默认，向后兼容）。
 */
export function filterWorkspaceList(
  body: string,
  allowPrefixes: readonly string[],
): string {
  if (allowPrefixes.length === 0) return body
  try {
    const parsed = JSON.parse(body) as {
      result?: { ok?: boolean; value?: { items?: Array<{ path?: string }> } }
    }
    const value = parsed?.result?.value
    if (parsed?.result?.ok !== true || !value || !Array.isArray(value.items)) return body
    const keep = (path: string | undefined): boolean =>
      typeof path === 'string' && allowPrefixes.some((p) => path.startsWith(p))
    value.items = value.items.filter((item) => keep(item.path))
    return JSON.stringify(parsed)
  } catch {
    return body // 非 JSON / 解析失败 → 原样透传
  }
}

/**
 * 校验 workspace.create 请求路径是否在白名单内（v1.22）：
 * 白名单非空且路径不匹配 → 拒绝（由调用方构造 403 RPC 响应）。
 */
export function workspaceAllowed(
  allowPrefixes: readonly string[],
  path: string | undefined,
): boolean {
  if (allowPrefixes.length === 0) return true
  return typeof path === 'string' && allowPrefixes.some((p) => path.startsWith(p))
}

/** 构造 workspace.create 拒绝的 JSON RPC 响应体（code=forbidden） */
export function workspaceDenyResponse(rpcId: string): string {
  return JSON.stringify({
    type: 'server-response',
    rpcId,
    result: { ok: false, error: { code: 'forbidden', message: 'workspace not in external allowlist', details: {} } },
  })
}

/**
 * 判定 workspace 创建请求的端点（v1.30.6，review F-03）。
 *
 * 宿主 rc.1 的 Remote 端点由 `typertEndpoint({namespace,method})` 派生为
 * `workspace/create`，因此浏览器实际请求 `POST /api/workspace/create`
 * （packages/typert/registry/src/service.ts:63-69；client/connection/src/client/rpc.ts:44）。
 * 旧实现只匹配 `/api/workspace.create` → 该分支从未命中，外部白名单与禁建校验失效。
 * 保留旧端点以兼容旧宿主。
 */
export function isWorkspaceCreatePath(pathname: string): boolean {
  return pathname === '/api/workspace/create' || pathname === '/api/workspace.create'
}

/**
 * 从 workspace 创建请求体解析 `{ rpcId, path }`（v1.30.6，review F-03）。
 *
 * rc.1 wire 信封：`{ type:'client-request', rpcId, method:'workspace/create',
 * payload:{ args:{ path } } }`（packages/api/gateway/src/index.ts:955 `args: payload.args`）；
 * 旧宿主为 `payload.path`。解析失败返回 rpcId='unknown' + path=undefined。
 */
export function parseWorkspaceCreateBody(body: string): { rpcId: string; path?: string } {
  try {
    const parsed = JSON.parse(body) as {
      rpcId?: unknown
      payload?: { path?: unknown; args?: { path?: unknown } }
    }
    const rpcId = typeof parsed.rpcId === 'string' ? parsed.rpcId : 'unknown'
    const raw = parsed.payload?.args?.path ?? parsed.payload?.path
    return typeof raw === 'string' ? { rpcId, path: raw } : { rpcId }
  } catch {
    return { rpcId: 'unknown' }
  }
}

import * as zlib from 'node:zlib'

/**
 * 在 HTML 的 </head> 前注入 polyfill（幂等：含 marker 则跳过）
 */
export function injectPolyfillHtml(html: string): string {
  if (html.includes(POLYFILL_MARKER)) return html
  const head = RANDOM_UUID_POLYFILL.replace('<script>', `<script ${POLYFILL_MARKER}="1">`)
  if (html.includes('</head>')) return html.replace('</head>', `${head}\n</head>`)
  return `${head}\n${html}` // 无 head → 前置
}

/**
 * 反代 HTML 响应注入变换（v1.28.2 修复，S142 白屏根因）：
 * 上游按 Accept-Encoding 可能返回 gzip/br/deflate 压缩的 HTML——注入必须在**明文**上进行，
 * 把压缩字节 toString 当文本注入会破坏压缩流（找不到 </head> → polyfill 前置 → HTML 损坏
 * → 浏览器白屏，用户实测 https://dsh.notfoundhome.cc 登录后白屏）。
 *
 * @param raw - 上游响应完整 body（可能压缩）
 * @param upstreamHeaders - 上游响应头（node IncomingHttpHeaders 形态）
 * @returns { body, headers } 注入后的明文 body + 修正后的响应头（去 content-encoding/transfer-encoding、
 *          重算 content-length）；解压失败返回 null（调用方应原样透传避免破坏）
 */
export function transformHtmlForProxy(
  raw: Buffer,
  upstreamHeaders: Record<string, unknown>,
): { body: string; headers: Record<string, string | number | string[]> } | null {
  let body = raw
  const enc = String(upstreamHeaders['content-encoding'] ?? '').toLowerCase().trim()
  const outHeaders: Record<string, unknown> = { ...upstreamHeaders }
  if (enc === 'gzip' || enc === 'x-gzip' || enc === 'deflate' || enc === 'br') {
    try {
      if (enc === 'br') body = zlib.brotliDecompressSync(body)
      else if (enc === 'deflate') body = zlib.inflateSync(body)
      else body = zlib.gunzipSync(body)
      delete outHeaders['content-encoding']
    } catch {
      // 解压失败 → 调用方原样透传（带原 encoding 头），不做注入——避免破坏
      return null
    }
  }
  const transformed = injectPolyfillHtml(body.toString('utf-8'))
  outHeaders['content-length'] = Buffer.byteLength(transformed)
  // 注入后按 content-length 发送（消除 chunked 与 content-length 并存歧义）
  delete outHeaders['transfer-encoding']
  return { body: transformed, headers: outHeaders as Record<string, string | number | string[]> }
}

/**
 * 客户端是否接受 gzip（`accept-encoding` 子串判定，纯函数）。
 *
 * 🔴 为什么要有这一步（owner 2026-12-18「开gzip」）：HTML 注入分支此前
 * `delete outHeaders['content-encoding']` ⇒ 经 3081 的首页恒明文（53.8 KB），
 * 而 3080 返回 gzip 9.3 KB。手机外网/中转下每次导航都多传 6 倍字节。
 * 注入必须在明文上做（白屏根因），所以做法是「解压→注入→**按客户端声明压回 gzip**」。
 */
export function acceptsGzip(acceptEncoding: unknown): boolean {
  const v = String(acceptEncoding ?? '').toLowerCase()
  return v.includes('gzip')
}

/**
 * 注入后的 HTML 重新 gzip（纯函数；headers 来自 `transformHtmlForProxy`）。
 * 同时重算 `content-length` 为压缩后字节数、带上 `content-encoding: gzip`。
 */
export function compressInjectedHtml(
  body: string,
  headers: Record<string, unknown>,
): { body: Buffer; headers: Record<string, string | number | string[]> } {
  const gz = zlib.gzipSync(Buffer.from(body, 'utf-8'))
  const out: Record<string, unknown> = { ...headers }
  out['content-encoding'] = 'gzip'
  out['content-length'] = gz.length
  delete out['transfer-encoding']
  return { body: gz, headers: out as Record<string, string | number | string[]> }
}

/**
 * 反代请求头构造（v1.22.1 信任栅栏修复，纯逻辑可测）：
 * DSH isTrustedApiRequest 要求 Origin.host === Host.host——Host 改写为 loopback 后
 * Origin 必须同步改写（浏览器 POST 必带 Origin，透传外部地址 → 403）。
 */
export function buildProxyHeaders(
  reqHeaders: Record<string, string | string[] | undefined>,
  mainPort: number,
  bodyOverride?: string,
): Record<string, string | number | string[]> {
  const headers: Record<string, string | number | string[]> = {
    ...reqHeaders as Record<string, string | string[]>,
    host: `127.0.0.1:${mainPort}`,
    origin: `http://127.0.0.1:${mainPort}`,
  }
  if (bodyOverride !== undefined) headers['content-length'] = Buffer.byteLength(bodyOverride)
  return headers
}
