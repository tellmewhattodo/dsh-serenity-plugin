/**
 * relay/http.ts — `/relay/v1/*` HTTP 协议层（路由 / Bearer key 鉴权 / 任意二进制搬运 / 限流）。
 *
 * 依赖注入便于 port=0 真 HTTP 测试。数据面字节透明（不解析/不改写 body）；
 * 元数据 JSON + 错误 JSON；`/relay/v1/` 以外一律 404（不认证、不路由）。
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  ackUpTo,
  appendAudit,
  finishUpload,
  listOutbound,
  readOutboundContent,
  startUpload,
  submitInlineItem,
  writeChunk,
} from './store.js'
import { verifyKey, resolvePeerTrajectory } from './peers.js'
import { checkRateLimit } from './runtime.js'
import { validateItemId } from './paths.js'
import { RELAY_OUTBOX_CURSOR_LIMIT_DEFAULT, RELAY_PROTOCOL, type RelayLimits } from './types.js'

export interface RelayHttpDeps {
  roots: () => string[] | Promise<string[]>
  limits: () => RelayLimits
  /** 限流时钟（测试可注入） */
  now?: () => number
}

export type RelayHandler = (req: IncomingMessage, res: ServerResponse) => Promise<void>

const MAX_JSON_BODY = 1024 * 1024

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  if (res.headersSent) {
    res.end()
    return
  }
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(Buffer.byteLength(payload)),
    ...headers,
  })
  res.end(payload)
}

function sendError(res: ServerResponse, status: number, code: string, message: string, detail?: string, headers: Record<string, string> = {}): void {
  sendJson(res, status, { ok: false, error: { code, message, ...(detail === undefined ? {} : { detail }) } }, headers)
}

class BodyTooLarge extends Error {}

function readBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    let done = false
    const finish = (fn: () => void): void => {
      if (done) return
      done = true
      fn()
    }
    const declared = Number(req.headers['content-length'])
    if (Number.isFinite(declared) && declared > maxBytes) {
      req.resume()
      reject(new BodyTooLarge())
      return
    }
    req.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
      total += buf.length
      if (total > maxBytes) {
        req.pause()
        finish(() => reject(new BodyTooLarge()))
        return
      }
      chunks.push(buf)
    })
    req.on('end', () => finish(() => resolve(Buffer.concat(chunks))))
    req.on('error', (err) => finish(() => reject(err)))
  })
}

function bearerOf(req: IncomingMessage): string | null {
  const raw = req.headers['authorization']
  const value = Array.isArray(raw) ? raw[0] : raw
  if (typeof value !== 'string') return null
  const m = /^Bearer\s+(.+)$/i.exec(value.trim())
  return m === null ? null : m[1]!.trim()
}

function parseMetaFromQueryOrHeader(url: URL, req: IncomingMessage): { ok: true; meta: unknown } | { ok: false; detail: string } {
  const header = req.headers['x-relay-meta']
  const headerVal = Array.isArray(header) ? header[0] : header
  const fromQuery = url.searchParams.get('meta')
  const raw = typeof headerVal === 'string' && headerVal !== '' ? headerVal : fromQuery
  if (raw === null || raw === '') return { ok: true, meta: undefined }
  try {
    if (typeof headerVal === 'string' && headerVal !== '') return { ok: true, meta: JSON.parse(raw) as unknown }
    const decoded = Buffer.from(raw, 'base64url').toString('utf-8')
    return { ok: true, meta: JSON.parse(decoded) as unknown }
  } catch {
    return { ok: false, detail: 'meta is not valid JSON (base64url in ?meta= or raw JSON in X-Relay-Meta header)' }
  }
}

function intParam(url: URL, name: string): number | undefined | null {
  const raw = url.searchParams.get(name)
  if (raw === null || raw === '') return undefined
  if (!/^\d+$/.test(raw)) return null
  return Number(raw)
}

export function createRelayHandler(deps: RelayHttpDeps): RelayHandler {
  const now = deps.now ?? (() => Date.now())

  return async (req, res): Promise<void> => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const path = url.pathname
    if (!path.startsWith('/relay/v1/')) {
      sendError(res, 404, 'NOT_FOUND', 'not found')
      return
    }
    const method = (req.method ?? 'GET').toUpperCase()
    const limits = deps.limits()

    // ── 鉴权 ──
    const key = bearerOf(req)
    if (key === null) {
      sendError(res, 401, 'AUTH_REQUIRED', 'Authorization: Bearer <key> is required')
      return
    }
    const roots = await deps.roots()
    let matched: { root: string; peerId: string } | null = null
    for (const root of roots) {
      const v = verifyKey(root, key)
      if (v.ok) {
        matched = { root, peerId: v.peerId }
        break
      }
    }
    if (matched === null) {
      sendError(res, 401, 'AUTH_INVALID', 'invalid key')
      return
    }
    const { root, peerId } = matched

    const rate = checkRateLimit(`${root}\u0000${peerId}`, limits.maxRequestsPerMinutePerPeer, now())
    if (!rate.ok) {
      sendError(res, 429, 'RATE_LIMITED', 'too many requests', undefined, { 'retry-after': String(rate.retryAfterSec) })
      return
    }

    try {
      // ── health ──
      if (path === '/relay/v1/health') {
        if (method !== 'GET') return sendError(res, 405, 'BAD_REQUEST', 'method not allowed')
        sendJson(res, 200, { ok: true, protocol: RELAY_PROTOCOL, server_time: new Date(now()).toISOString() })
        return
      }

      // ── 一步提交 ──
      if (path === '/relay/v1/items' && method === 'POST') {
        const itemId = url.searchParams.get('item_id') ?? ''
        if (!validateItemId(itemId)) return sendError(res, 400, 'BAD_REQUEST', 'missing or invalid item_id query parameter')
        const metaRes = parseMetaFromQueryOrHeader(url, req)
        if (!metaRes.ok) return sendError(res, 400, 'BAD_REQUEST', metaRes.detail)
        let body: Buffer
        try {
          body = await readBody(req, limits.maxItemBytes)
        } catch (err) {
          if (err instanceof BodyTooLarge) return sendError(res, 413, 'TOO_LARGE', `body exceeds maxItemBytes (${limits.maxItemBytes})`)
          throw err
        }
        const contentType = url.searchParams.get('content_type') ?? (typeof req.headers['content-type'] === 'string' ? req.headers['content-type'] : undefined)
        const kind = url.searchParams.get('kind') ?? undefined
        const r = submitInlineItem(root, peerId, { itemId, bytes: body, contentType, kind, meta: metaRes.meta }, limits)
        if (!r.ok) {
          appendAudit(root, { peer_id: peerId, action: 'inline', item_id: itemId, bytes: body.length, result: 'fail', error: r.code }, limits, now())
          return sendError(res, r.code === 'TOO_LARGE' ? 413 : 400, r.code, r.detail)
        }
        appendAudit(root, { peer_id: peerId, action: 'inline', item_id: itemId, bytes: r.item.bytes, result: 'ok' }, limits, now())
        sendJson(res, 200, { ok: true, item_id: itemId, bytes: r.item.bytes, sha256: r.item.sha256, target: r.target, ...(r.duplicate === true ? { duplicate: true } : {}) })
        return
      }

      // ── 上传 start ──
      if (path === '/relay/v1/upload/start' && method === 'POST') {
        let body: Buffer
        try {
          body = await readBody(req, MAX_JSON_BODY)
        } catch (err) {
          if (err instanceof BodyTooLarge) return sendError(res, 413, 'TOO_LARGE', 'start payload too large')
          throw err
        }
        let obj: Record<string, unknown>
        try {
          const parsed = JSON.parse(body.toString('utf-8')) as unknown
          if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object')
          obj = parsed as Record<string, unknown>
        } catch {
          return sendError(res, 400, 'BAD_REQUEST', 'upload/start body must be a JSON object')
        }
        const r = startUpload(root, peerId, {
          itemId: String(obj.item_id ?? ''),
          bytes: typeof obj.bytes === 'number' ? obj.bytes : NaN,
          sha256: typeof obj.sha256 === 'string' ? obj.sha256 : '',
          ...(typeof obj.content_type === 'string' ? { contentType: obj.content_type } : {}),
          ...(typeof obj.kind === 'string' ? { kind: obj.kind } : {}),
          ...(obj.meta !== undefined ? { meta: obj.meta } : {}),
        }, limits)
        if (!r.ok) return sendError(res, r.code === 'TOO_LARGE' ? 413 : r.code === 'CONFLICT' ? 409 : 400, r.code, r.detail)
        appendAudit(root, { peer_id: peerId, action: 'upload_start', item_id: r.item_id, bytes: obj.bytes as number | undefined, result: 'ok' }, limits, now())
        sendJson(res, 200, { ok: true, status: r.status, item_id: r.item_id, ...(r.offset === undefined ? {} : { offset: r.offset }), ...(r.target === undefined ? {} : { target: r.target }) })
        return
      }

      // ── 上传 chunk ──
      if (path === '/relay/v1/upload/chunk' && method === 'PUT') {
        const itemId = url.searchParams.get('item_id') ?? ''
        const offset = intParam(url, 'offset')
        if (offset === undefined || offset === null) return sendError(res, 400, 'BAD_REQUEST', 'offset query parameter must be a non-negative integer')
        let body: Buffer
        try {
          body = await readBody(req, limits.maxChunkBytes)
        } catch (err) {
          if (err instanceof BodyTooLarge) return sendError(res, 413, 'TOO_LARGE', `chunk exceeds maxChunkBytes (${limits.maxChunkBytes})`)
          throw err
        }
        const r = writeChunk(root, peerId, itemId, offset, body, limits)
        if (!r.ok) {
          const status = r.code === 'OFFSET_CONFLICT' ? 409 : r.code === 'TOO_LARGE' ? 413 : r.code === 'NOT_FOUND' ? 404 : 400
          return sendError(res, status, r.code, r.detail, r.expected_offset === undefined ? undefined : `expected_offset=${r.expected_offset}`)
        }
        sendJson(res, 200, { ok: true, offset: r.offset })
        return
      }

      // ── 上传 end ──
      if (path === '/relay/v1/upload/end' && method === 'POST') {
        let itemId = url.searchParams.get('item_id') ?? ''
        if (itemId === '') {
          try {
            const body = await readBody(req, MAX_JSON_BODY)
            if (body.length > 0) {
              const parsed = JSON.parse(body.toString('utf-8')) as { item_id?: unknown }
              if (typeof parsed?.item_id === 'string') itemId = parsed.item_id
            }
          } catch {
            /* 空 body 或坏 JSON 走下面报错 */
          }
        }
        const r = finishUpload(root, peerId, itemId)
        if (!r.ok) {
          const status = r.code === 'CHECKSUM_MISMATCH' ? 422 : r.code === 'NOT_FOUND' ? 404 : 400
          appendAudit(root, { peer_id: peerId, action: 'upload_end', item_id: itemId, result: 'fail', error: r.code }, limits, now())
          return sendError(res, status, r.code, r.detail)
        }
        appendAudit(root, { peer_id: peerId, action: 'upload_end', item_id: itemId, bytes: r.item.bytes, result: 'ok' }, limits, now())
        sendJson(res, 200, { ok: true, status: 'stored', item_id: itemId, bytes: r.item.bytes, sha256: r.item.sha256, target: r.target, ...(r.duplicate === true ? { duplicate: true } : {}) })
        return
      }

      // ── 下行 pull ──
      if (path === '/relay/v1/items' && method === 'GET') {
        const binding = resolvePeerTrajectory(root, peerId)
        if (binding.state === 'conflict') return sendError(res, 409, 'CONFLICT', `peer binding conflict: ${binding.dirs.join(', ')}`)
        if (binding.state === 'unbound') return sendJson(res, 200, { ok: true, items: [], next_cursor: 0 })
        const rawCursor = intParam(url, 'cursor')
        const rawLimit = intParam(url, 'limit')
        if (rawCursor === null || rawLimit === null) return sendError(res, 400, 'BAD_REQUEST', 'cursor/limit must be non-negative integers')
        const cursor = rawCursor ?? 0
        const limit = rawLimit ?? RELAY_OUTBOX_CURSOR_LIMIT_DEFAULT
        const r = listOutbound(root, binding.dir, peerId, cursor, limit)
        appendAudit(root, { peer_id: peerId, action: 'pull', result: 'ok' }, limits, now())
        sendJson(res, 200, { ok: true, items: r.items, next_cursor: r.next_cursor })
        return
      }

      // ── 下行下载 ──
      const contentMatch = /^\/relay\/v1\/items\/([^/]+)\/content$/.exec(path)
      if (contentMatch !== null && method === 'GET') {
        const binding = resolvePeerTrajectory(root, peerId)
        if (binding.state !== 'bound') return sendError(res, binding.state === 'conflict' ? 409 : 404, binding.state === 'conflict' ? 'CONFLICT' : 'NOT_FOUND', 'peer is not bound to a trajectory')
        const itemId = decodeURIComponent(contentMatch[1]!)
        const offset = intParam(url, 'offset')
        const limit = intParam(url, 'limit')
        if (offset === null || limit === null) return sendError(res, 400, 'BAD_REQUEST', 'offset/limit must be non-negative integers')
        const r = readOutboundContent(root, binding.dir, peerId, itemId, {
          ...(offset === undefined ? {} : { offset }),
          ...(limit === undefined ? {} : { limit }),
        })
        if (r === null) return sendError(res, 404, 'NOT_FOUND', 'item not found')
        appendAudit(root, { peer_id: peerId, action: 'download', item_id: itemId, bytes: r.bytes.length, result: 'ok' }, limits, now())
        res.writeHead(200, {
          'content-type': 'application/octet-stream',
          'content-length': String(r.bytes.length),
          'x-relay-sha256': r.meta.sha256,
          'x-relay-total-bytes': String(r.meta.bytes),
        })
        res.end(r.bytes)
        return
      }

      // ── ack ──
      if (path === '/relay/v1/ack' && method === 'POST') {
        const binding = resolvePeerTrajectory(root, peerId)
        if (binding.state !== 'bound') return sendError(res, binding.state === 'conflict' ? 409 : 404, binding.state === 'conflict' ? 'CONFLICT' : 'NOT_FOUND', 'peer is not bound to a trajectory')
        let body: Buffer
        try {
          body = await readBody(req, MAX_JSON_BODY)
        } catch (err) {
          if (err instanceof BodyTooLarge) return sendError(res, 413, 'TOO_LARGE', 'ack payload too large')
          throw err
        }
        let upTo: number
        try {
          const parsed = JSON.parse(body.toString('utf-8')) as { up_to?: unknown }
          if (typeof parsed?.up_to !== 'number') throw new Error('up_to missing')
          upTo = parsed.up_to
        } catch {
          return sendError(res, 400, 'BAD_REQUEST', 'ack body must be JSON {up_to: number}')
        }
        const r = await ackUpTo(root, binding.dir, peerId, upTo)
        if (!r.ok) return sendError(res, r.code === 'CONFLICT' ? 409 : 400, r.code, r.detail)
        appendAudit(root, { peer_id: peerId, action: 'ack', result: 'ok' }, limits, now())
        sendJson(res, 200, { ok: true, ack_up_to: r.ack_up_to })
        return
      }

      // /upload/chunk 之外路径的方法错误
      sendError(res, path === '/relay/v1/items' || path === '/relay/v1/ack' || path === '/relay/v1/upload/start' || path === '/relay/v1/upload/end' || contentMatch !== null || path === '/relay/v1/health'
        ? 405
        : 404,
      path === '/relay/v1/items' || path === '/relay/v1/ack' || path === '/relay/v1/upload/start' || path === '/relay/v1/upload/end' || contentMatch !== null || path === '/relay/v1/health'
        ? 'BAD_REQUEST'
        : 'NOT_FOUND',
      'unknown route or method')
    } catch (err) {
      appendAudit(root, { peer_id: peerId, action: 'unhandled', result: 'fail', error: String((err as Error)?.message ?? err) }, limits, now())
      sendError(res, 500, 'UNAVAILABLE', 'internal error')
    }
  }
}
