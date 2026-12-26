/**
 * relay/stream.ts — WebSocket 流式面（同端口 `/relay/v1/stream`，RFC 6455）。
 *
 * 瞬态：不落盘、不生成 item/seq/ack、不重放；全双工任意二进制字节流；
 * 同一 key→peer→绑定轨迹→sidecar 处理器解析；无在线且订阅 stream 的 sidecar
 * ⇒ 升级前 503 NO_STREAM_PROCESSOR。字节经 sidecar stream 帧（base64 ≤16KiB）过桥。
 */

import type { IncomingMessage } from 'node:http'
import type { Duplex } from 'node:stream'
import { randomBytes } from 'node:crypto'
import { WebSocketServer, WebSocket } from 'ws'
import { isoLocal } from '../kernel/time.js'
import { verifyKey, resolvePeerTrajectory } from './peers.js'
import { isStreamProcessorAvailable, writeStreamFrame } from './stream-handoff.js'
import { appendAudit } from './store.js'
import { SIDECAR_VERSION, type SidecarChildFrame } from '../sidecar/protocol.js'
import { RELAY_STREAM_MAX_CHUNK_BYTES, type RelayLimits } from './types.js'

export interface RelayStreamDeps {
  roots: () => string[] | Promise<string[]>
  limits: () => RelayLimits
  now?: () => number
}

export interface RelayStreamController {
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void
  activeStreamCount(root?: string, peerId?: string): number
  closeStreamsForPeer(root: string, peerId: string, code: number, reason: string): void
  closeStreamsOfSlot(root: string, dirName: string, code: number, reason: string): void
  closeAllStreams(code?: number, reason?: string): void
  handleChildFrame(root: string, dirName: string, frame: SidecarChildFrame): void
}

interface StreamSession {
  id: string
  root: string
  dirName: string
  peerId: string
  ws: WebSocket
  authed: boolean
  closed: boolean
  createdAt: number
  bytesIn: number
  bytesOut: number
  openSent: boolean
  openInfo: { kind?: string; contentType?: string; meta?: unknown }
  pingTimer: NodeJS.Timeout | null
  idleTimer: NodeJS.Timeout | null
  authTimer: NodeJS.Timeout | null
  missedPongs: number
  highWaterSent: boolean
}

const STATUS_TEXT: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  405: 'Method Not Allowed',
  409: 'Conflict',
  426: 'Upgrade Required',
  429: 'Too Many Requests',
  503: 'Service Unavailable',
}

function rejectUpgrade(socket: Duplex, status: number, code: string, message: string, extraHeaders: Record<string, string> = {}): void {
  const body = JSON.stringify({ ok: false, error: { code, message } })
  const headers = [
    `HTTP/1.1 ${status} ${STATUS_TEXT[status] ?? 'Error'}`,
    'Content-Type: application/json; charset=utf-8',
    `Content-Length: ${Buffer.byteLength(body)}`,
    'Connection: close',
    ...Object.entries(extraHeaders).map(([k, v]) => `${k}: ${v}`),
    '',
    body,
  ].join('\r\n')
  try {
    socket.end(headers)
  } catch {
    /* socket 已断 */
  }
}

function bearerOf(req: IncomingMessage): string | null {
  const raw = req.headers['authorization']
  const value = Array.isArray(raw) ? raw[0] : raw
  if (typeof value !== 'string') return null
  const m = /^Bearer\s+(.+)$/i.exec(value.trim())
  return m === null ? null : m[1]!.trim()
}

function newStreamId(now: number): string {
  return `s-${now.toString(36)}-${randomBytes(4).toString('hex')}`
}

export function createRelayStreamController(deps: RelayStreamDeps): RelayStreamController {
  const now = deps.now ?? (() => Date.now())
  const sessions = new Map<string, StreamSession>()
  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 1024 * 1024 })

  const clearTimers = (s: StreamSession): void => {
    for (const key of ['pingTimer', 'idleTimer', 'authTimer'] as const) {
      const t = s[key]
      if (t !== null) {
        clearTimeout(t)
        clearInterval(t)
        s[key] = null
      }
    }
  }

  const touchIdle = (s: StreamSession): void => {
    if (s.closed) return
    if (s.idleTimer !== null) clearTimeout(s.idleTimer)
    const limits = deps.limits()
    s.idleTimer = setTimeout(() => {
      closeSession(s, 4408, 'idle_timeout')
    }, Math.max(1, limits.streamIdleTimeoutSec) * 1000)
    s.idleTimer.unref?.()
  }

  const auditClose = (s: StreamSession, reason: string): void => {
    const limits = deps.limits()
    appendAudit(s.root, {
      peer_id: s.peerId,
      action: 'stream_close',
      stream_id: s.id,
      dir: s.dirName,
      bytes_in: s.bytesIn,
      bytes_out: s.bytesOut,
      duration_ms: Math.max(0, now() - s.createdAt),
      reason,
      result: 'ok',
    }, limits, now())
  }

  const closeSession = (s: StreamSession, code: number, reason: string, opts: { sendSidecarEnd?: boolean } = {}): void => {
    if (s.closed) return
    s.closed = true
    clearTimers(s)
    sessions.delete(s.id)
    if (opts.sendSidecarEnd !== false) {
      writeStreamFrame(s.root, s.dirName, { v: SIDECAR_VERSION, type: 'stream_end', id: s.id, reason })
    }
    try {
      if (s.ws.readyState === WebSocket.OPEN) {
        if (code !== 1000) {
          try {
            s.ws.send(JSON.stringify({ type: 'end', reason }))
          } catch {
            /* 发送失败直接关 */
          }
        }
        s.ws.close(code, reason.slice(0, 120))
      } else if (s.ws.readyState === WebSocket.CONNECTING) {
        s.ws.terminate()
      }
    } catch {
      /* 关流失败不影响清理 */
    }
    if (s.root !== '') auditClose(s, reason)
  }

  const ensureOpen = (s: StreamSession, info?: { kind?: string; contentType?: string; meta?: unknown }): void => {
    if (s.openSent || s.closed) return
    if (info !== undefined) s.openInfo = { ...s.openInfo, ...info }
    s.openSent = true
    writeStreamFrame(s.root, s.dirName, {
      v: SIDECAR_VERSION,
      type: 'stream_open',
      id: s.id,
      peer_id: s.peerId,
      ...(s.openInfo.kind === undefined ? {} : { kind: s.openInfo.kind }),
      ...(s.openInfo.contentType === undefined ? {} : { content_type: s.openInfo.contentType }),
      ...(s.openInfo.meta === undefined ? {} : { meta: s.openInfo.meta }),
      created_at: isoLocal(s.createdAt),
    })
  }

  const countForPeer = (root: string, peerId: string): number => {
    let n = 0
    for (const s of sessions.values()) if (s.root === root && s.peerId === peerId) n += 1
    return n
  }

  const startTimers = (s: StreamSession): void => {
    const limits = deps.limits()
    touchIdle(s)
    const interval = Math.max(1, limits.streamPingIntervalSec) * 1000
    s.pingTimer = setInterval(() => {
      if (s.closed) return
      if (s.missedPongs >= 2) {
        closeSession(s, 4408, 'heartbeat_timeout')
        return
      }
      s.missedPongs += 1
      try {
        s.ws.ping()
      } catch {
        /* ping 失败由 close 处理 */
      }
    }, interval)
    s.pingTimer.unref?.()
  }

  const finalizeAuth = (
    s: StreamSession,
    matched: { root: string; peerId: string },
  ): { ok: true; dir: string } | { ok: false; closeCode: number; reason: string } => {
    s.root = matched.root
    s.peerId = matched.peerId
    const binding = resolvePeerTrajectory(matched.root, matched.peerId)
    if (binding.state === 'conflict') return { ok: false, closeCode: 4403, reason: 'binding_conflict' }
    if (binding.state === 'unbound') return { ok: false, closeCode: 4404, reason: 'NOT_BOUND' }
    if (!isStreamProcessorAvailable(matched.root, binding.dir)) {
      return { ok: false, closeCode: 4404, reason: 'NO_STREAM_PROCESSOR' }
    }
    if (countForPeer(matched.root, matched.peerId) >= deps.limits().maxStreamsPerPeer) {
      return { ok: false, closeCode: 4429, reason: 'too_many_streams' }
    }
    s.dirName = binding.dir
    s.authed = true
    return { ok: true, dir: binding.dir }
  }

  const setupWs = (ws: WebSocket, preauthed: { root: string; peerId: string; dir: string } | null): void => {
    const limits = deps.limits()
    const createdAt = now()
    const s: StreamSession = {
      id: newStreamId(createdAt),
      root: preauthed?.root ?? '',
      dirName: preauthed?.dir ?? '',
      peerId: preauthed?.peerId ?? '',
      ws,
      authed: preauthed !== null,
      closed: false,
      createdAt,
      bytesIn: 0,
      bytesOut: 0,
      openSent: false,
      openInfo: {},
      pingTimer: null,
      idleTimer: null,
      authTimer: null,
      missedPongs: 0,
      highWaterSent: false,
    }
    sessions.set(s.id, s)

    ws.on('close', () => {
      if (s.closed) return
      s.closed = true
      clearTimers(s)
      sessions.delete(s.id)
      if (s.authed) {
        writeStreamFrame(s.root, s.dirName, { v: SIDECAR_VERSION, type: 'stream_end', id: s.id, reason: 'peer_closed' })
        auditClose(s, 'peer_closed')
      }
    })
    ws.on('error', () => {
      if (s.closed) return
      s.closed = true
      clearTimers(s)
      sessions.delete(s.id)
      if (s.authed) {
        writeStreamFrame(s.root, s.dirName, { v: SIDECAR_VERSION, type: 'stream_end', id: s.id, reason: 'ws_error' })
        auditClose(s, 'ws_error')
      }
    })
    ws.on('pong', () => {
      s.missedPongs = 0
    })

    if (s.authed) {
      ws.send(JSON.stringify({ type: 'ready' }))
      appendAudit(s.root, { peer_id: s.peerId, action: 'stream_open', stream_id: s.id, dir: s.dirName, result: 'ok' }, limits, createdAt)
      startTimers(s)
      // 等 20ms 看对端是否先发 open（把元数据并进 stream_open）；否则立即开流
      const t = setTimeout(() => {
        if (!s.closed && s.authed) ensureOpen(s)
      }, 20)
      t.unref?.()
    } else {
      s.authTimer = setTimeout(() => {
        closeSession(s, 4401, 'auth_timeout', { sendSidecarEnd: false })
      }, 3000)
      s.authTimer.unref?.()
    }

    ws.on('message', (data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => {
      if (s.closed) return
      touchIdle(s)
      const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer)
      if (!s.authed) {
        if (isBinary) {
          closeSession(s, 4401, 'auth_required', { sendSidecarEnd: false })
          return
        }
        let obj: Record<string, unknown>
        try {
          obj = JSON.parse(buf.toString('utf-8')) as Record<string, unknown>
        } catch {
          return
        }
        if (obj?.type !== 'auth' || typeof obj.key !== 'string') return
        if (s.authTimer !== null) {
          clearTimeout(s.authTimer)
          s.authTimer = null
        }
        void (async () => {
          const roots = await deps.roots()
          let matched: { root: string; peerId: string } | null = null
          for (const root of roots) {
            const v = verifyKey(root, obj.key as string)
            if (v.ok) {
              matched = { root, peerId: v.peerId }
              break
            }
          }
          if (matched === null) {
            closeSession(s, 4401, 'auth_failed', { sendSidecarEnd: false })
            return
          }
          const res = finalizeAuth(s, matched)
          if (!res.ok) {
            closeSession(s, res.closeCode, res.reason, { sendSidecarEnd: false })
            return
          }
          ws.send(JSON.stringify({ type: 'ready' }))
          appendAudit(s.root, { peer_id: s.peerId, action: 'stream_open', stream_id: s.id, dir: s.dirName, result: 'ok' }, limits, now())
          startTimers(s)
          const t = setTimeout(() => {
            if (!s.closed && s.authed) ensureOpen(s)
          }, 20)
          t.unref?.()
        })()
        return
      }
      if (isBinary) {
        if (buf.length > limits.streamMaxFrameBytes) {
          closeSession(s, 1009, 'frame_too_large')
          return
        }
        s.bytesIn += buf.length
        ensureOpen(s)
        const ok = writeStreamFrame(s.root, s.dirName, {
          v: SIDECAR_VERSION,
          type: 'stream_data',
          id: s.id,
          data: buf.toString('base64'),
          bytes: buf.length,
        })
        if (!ok) closeSession(s, 4404, 'processor_gone')
        return
      }
      let obj: Record<string, unknown>
      try {
        obj = JSON.parse(buf.toString('utf-8')) as Record<string, unknown>
      } catch {
        return
      }
      const type = typeof obj?.type === 'string' ? obj.type : ''
      if (type === 'open') {
        const info: { kind?: string; contentType?: string; meta?: unknown } = {
          ...(typeof obj.kind === 'string' ? { kind: obj.kind } : {}),
          ...(typeof obj.content_type === 'string' ? { contentType: obj.content_type } : {}),
          ...(obj.meta !== undefined ? { meta: obj.meta } : {}),
        }
        if (!s.openSent) {
          ensureOpen(s, info)
        } else {
          writeStreamFrame(s.root, s.dirName, {
            v: SIDECAR_VERSION,
            type: 'stream_control',
            id: s.id,
            control: { type: 'open', ...obj },
          })
        }
        return
      }
      if (type === 'end') {
        closeSession(s, 1000, 'peer_end')
        return
      }
      ensureOpen(s)
      writeStreamFrame(s.root, s.dirName, { v: SIDECAR_VERSION, type: 'stream_control', id: s.id, control: obj })
    })
  }

  const handleUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (url.pathname !== '/relay/v1/stream') {
      rejectUpgrade(socket, 404, 'NOT_FOUND', 'not found')
      return
    }
    const upgrade = req.headers['upgrade']
    if ((req.method ?? '').toUpperCase() !== 'GET' || typeof upgrade !== 'string' || upgrade.toLowerCase() !== 'websocket') {
      rejectUpgrade(socket, 426, 'BAD_REQUEST', 'WebSocket upgrade required on /relay/v1/stream')
      return
    }
    const key = bearerOf(req)
    if (key === null) {
      // 无头升级：101 后 3 秒内首帧 auth 兜底
      wss.handleUpgrade(req, socket, head, (ws) => {
        setupWs(ws, null)
      })
      return
    }
    void (async () => {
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
        rejectUpgrade(socket, 401, 'AUTH_INVALID', 'invalid key')
        return
      }
      const binding = resolvePeerTrajectory(matched.root, matched.peerId)
      if (binding.state === 'conflict') {
        rejectUpgrade(socket, 409, 'CONFLICT', `peer binding conflict: ${binding.dirs.join(', ')}`)
        return
      }
      if (binding.state === 'unbound') {
        rejectUpgrade(socket, 403, 'NOT_BOUND', 'peer is not bound to a trajectory')
        return
      }
      if (!isStreamProcessorAvailable(matched.root, binding.dir)) {
        rejectUpgrade(socket, 503, 'NO_STREAM_PROCESSOR', 'bound trajectory has no sidecar subscribed to stream')
        return
      }
      if (countForPeer(matched.root, matched.peerId) >= deps.limits().maxStreamsPerPeer) {
        rejectUpgrade(socket, 429, 'RATE_LIMITED', 'too many concurrent streams for this peer', { 'Retry-After': '1' })
        return
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        setupWs(ws, { root: matched!.root, peerId: matched!.peerId, dir: binding.dir })
      })
    })().catch(() => {
      rejectUpgrade(socket, 500 as number, 'UNAVAILABLE', 'internal error')
    })
  }

  const handleChildFrame = (root: string, dirName: string, frame: SidecarChildFrame): void => {
    if (frame.type === 'stream_send') {
      const s = sessions.get(frame.id)
      if (s === undefined || s.closed || !s.authed || s.root !== root || s.dirName !== dirName) return
      if (s.ws.readyState !== WebSocket.OPEN) return
      const buf = Buffer.from(frame.data, 'base64')
      const limited = buf.length > deps.limits().streamMaxFrameBytes
        ? buf.subarray(0, Math.min(deps.limits().streamMaxFrameBytes, RELAY_STREAM_MAX_CHUNK_BYTES))
        : buf
      s.ws.send(limited, { binary: true })
      s.bytesOut += limited.length
      touchIdle(s)
      const limits = deps.limits()
      const buffered = s.ws.bufferedAmount
      if (buffered > limits.streamMaxBufferBytes) {
        writeStreamFrame(s.root, s.dirName, { v: SIDECAR_VERSION, type: 'stream_end', id: s.id, reason: 'slow_consumer' })
        closeSession(s, 4413, 'slow_consumer')
        return
      }
      if (buffered > limits.streamHighWaterBytes && !s.highWaterSent) {
        s.highWaterSent = true
        writeStreamFrame(s.root, s.dirName, { v: SIDECAR_VERSION, type: 'stream_pause', id: s.id })
      } else if (s.highWaterSent && buffered < Math.floor(limits.streamHighWaterBytes / 2)) {
        s.highWaterSent = false
        writeStreamFrame(s.root, s.dirName, { v: SIDECAR_VERSION, type: 'stream_resume', id: s.id })
      }
      return
    }
    if (frame.type === 'stream_control') {
      const s = sessions.get(frame.id)
      if (s === undefined || s.closed || s.ws.readyState !== WebSocket.OPEN) return
      const c = frame.control
      const text = c !== null && typeof c === 'object' && typeof (c as { type?: unknown }).type === 'string'
        ? JSON.stringify(c)
        : JSON.stringify({ type: 'control', value: c })
      s.ws.send(text)
      return
    }
    if (frame.type === 'stream_end') {
      const s = sessions.get(frame.id)
      if (s === undefined || s.closed) return
      try {
        if (s.ws.readyState === WebSocket.OPEN) s.ws.send(JSON.stringify({ type: 'end', reason: frame.reason ?? 'sidecar_end' }))
      } catch {
        /* 发送失败直接关 */
      }
      closeSession(s, 1000, frame.reason ?? 'sidecar_end', { sendSidecarEnd: false })
    }
  }

  return {
    handleUpgrade,
    activeStreamCount(root?: string, peerId?: string): number {
      let n = 0
      for (const s of sessions.values()) {
        if (root !== undefined && s.root !== root) continue
        if (peerId !== undefined && s.peerId !== peerId) continue
        n += 1
      }
      return n
    },
    closeStreamsForPeer(root: string, peerId: string, code: number, reason: string): void {
      for (const s of [...sessions.values()]) {
        if (s.root === root && s.peerId === peerId) closeSession(s, code, reason)
      }
    },
    closeStreamsOfSlot(root: string, dirName: string, code: number, reason: string): void {
      for (const s of [...sessions.values()]) {
        if (s.root === root && s.dirName === dirName) closeSession(s, code, reason)
      }
    },
    closeAllStreams(code = 1001, reason = 'plugin_dispose'): void {
      for (const s of [...sessions.values()]) closeSession(s, code, reason)
      try {
        wss.close()
      } catch {
        /* 已关闭 */
      }
    },
    handleChildFrame,
  }
}

// ── 进程内活动控制器（供 manager / relay 命令调用；无控制器时 no-op） ──

let activeController: RelayStreamController | null = null

export function setActiveRelayStreamController(controller: RelayStreamController | null): void {
  activeController = controller
}

export function getActiveRelayStreamController(): RelayStreamController | null {
  return activeController
}

export function relayStreamHandleChildFrame(root: string, dirName: string, frame: SidecarChildFrame): boolean {
  if (activeController === null) return false
  activeController.handleChildFrame(root, dirName, frame)
  return true
}

export function relayStreamSlotClosed(root: string, dirName: string, code = 4404, reason = 'processor_gone'): void {
  activeController?.closeStreamsOfSlot(root, dirName, code, reason)
}

export function relayStreamClosePeer(root: string, peerId: string, code = 4401, reason = 'peer_revoked'): void {
  activeController?.closeStreamsForPeer(root, peerId, code, reason)
}

export function relayStreamActiveCount(): number {
  return activeController?.activeStreamCount() ?? 0
}
