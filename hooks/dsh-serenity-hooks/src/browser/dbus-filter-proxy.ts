/**
 * browser/dbus-filter-proxy.ts — browser slot Chrome 专用的 D-Bus 过滤代理
 *
 * ## 为什么需要它（2026-12-28 owner 令，方案1）
 *
 * Chrome 在 WebContents 有 capturer 附着时会取 "Capturing" wake lock
 * （`services/device/wake_lock/power_save_blocker/power_save_blocker_linux.cc`），
 * 走 `org.gnome.SessionManager.Inhibit(..., flags=8)` 在 GNOME 会话总线上挂一个
 * idle inhibitor ⇒ `idle-delay=300` 的自动熄屏永远等不到空闲。
 *
 * ACC 不能关 Chrome 的捕获/截图（那正是浏览器槽位的用途），也不动 GNOME 设置。
 * 方案是让 slot Chrome 的 `DBUS_SESSION_BUS_ADDRESS` 指向本代理：
 *   · 只丢弃 `org.gnome.SessionManager.Inhibit` / `Uninhibit`（并对调用方回一个合成的成功应答，
 *     免得 Chrome 走到「GNOME 不可用 ⇒ 回落 org.freedesktop.ScreenSaver」那条路）；
 *   · 其余所有 D-Bus 消息原样透传（通知 / portal / 名称查询…）。
 *
 * ## 实现边界
 *
 * · 每个客户端连接对上一条独立的真实会话总线连接（各自认证、各自 Hello）；
 * · 代理自己做两端的 SASL EXTERNAL 认证，**不支持 fd 传递**（`NEGOTIATE_UNIX_FD` 回 ERROR）：
 *   经过代理的 portal/文件对话框类 fd 通道因此不可用 —— 属已登记的影响面；
 * · 代理本人不实现任何 D-Bus 服务语义，过滤只看消息头的 destination + member。
 */
import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, rmSync } from 'node:fs'
import { createConnection, createServer, type Server, type Socket } from 'node:net'

/** 被过滤的服务名 */
export const FILTERED_DBUS_SERVICE = 'org.gnome.SessionManager'
/** 被丢弃的方法名（只有这两个；其它 SessionManager 方法照常透传） */
export const FILTERED_DBUS_MEMBERS = ['Inhibit', 'Uninhibit'] as const

const DBUS_METHOD_CALL = 1
const DBUS_METHOD_RETURN = 2
const DBUS_FLAG_NO_REPLY_EXPECTED = 0x1
const DBUS_VERSION = 1
const ENDIAN_LITTLE = 0x6c // 'l'
const ENDIAN_BIG = 0x42 // 'B'

export function parseUnixBusPath(address: string): string | null {
  if (!address) return null
  for (const part of address.split(';')) {
    if (!part.startsWith('unix:')) continue
    for (const kv of part.slice('unix:'.length).split(',')) {
      if (kv.startsWith('path=')) {
        const raw = kv.slice('path='.length)
        try {
          return decodeURIComponent(raw)
        } catch {
          return raw
        }
      }
    }
  }
  return null
}

export interface DbusMessageInfo {
  endian: 'l' | 'B'
  type: number
  flags: number
  version: number
  bodyLength: number
  serial: number
  fieldsLength: number
  totalLength: number
  path?: string
  iface?: string
  member?: string
  errorName?: string
  replySerial?: number
  destination?: string
  sender?: string
  signature?: string
  unixFds?: number
}

function align(n: number, a: number): number {
  return a <= 1 ? n : Math.ceil(n / a) * a
}

function readU32(buf: Buffer, o: number, endian: 'l' | 'B'): number {
  return endian === 'l' ? buf.readUInt32LE(o) : buf.readUInt32BE(o)
}

/**
 * 从 `buf[start]` 起解析一条完整的 D-Bus 消息（只看消息头）。
 * 数据不够一条完整消息时返回 null（调用方保留缓冲，等下一个 chunk）。
 * 无法识别的头（非 l/B 端序或版本）也返回 null —— 这种情况调用方按「不是可过滤消息」透传。
 */
export function parseDbusMessage(buf: Buffer, start = 0): DbusMessageInfo | null {
  if (buf.length - start < 16) return null
  const eb = buf[start]
  if (eb !== ENDIAN_LITTLE && eb !== ENDIAN_BIG) return null
  const endian: 'l' | 'B' = eb === ENDIAN_LITTLE ? 'l' : 'B'
  const bodyLength = readU32(buf, start + 4, endian)
  const serial = readU32(buf, start + 8, endian)
  const fieldsLength = readU32(buf, start + 12, endian)
  const headerEnd = align(16 + fieldsLength, 8)
  const totalLength = headerEnd + bodyLength
  if (!Number.isFinite(totalLength) || totalLength < 16) return null
  if (buf.length - start < totalLength) return null

  const out: DbusMessageInfo = {
    endian,
    type: buf[start + 1] ?? 0,
    flags: buf[start + 2] ?? 0,
    version: buf[start + 3] ?? 0,
    bodyLength,
    serial,
    fieldsLength,
    totalLength,
  }
  if (out.version !== DBUS_VERSION) return null

  const fieldsEnd = 16 + fieldsLength
  let rel = 16
  const A = (n: number): number => start + n
  while (rel < fieldsEnd) {
    rel = align(rel, 8)
    if (rel >= fieldsEnd) break
    const code = buf[A(rel)] ?? 0
    rel += 1
    if (rel >= fieldsEnd) break
    const sigLen = buf[A(rel)] ?? 0
    rel += 1
    const sig = buf.toString('latin1', A(rel), A(rel + sigLen))
    rel += sigLen + 1

    const readStringValue = (): string => {
      rel = align(rel, 4)
      const len = readU32(buf, A(rel), endian)
      rel += 4
      const s = buf.toString('utf8', A(rel), A(rel + len))
      rel += len + 1
      return s
    }
    const readU32Value = (): number => {
      rel = align(rel, 4)
      const v = readU32(buf, A(rel), endian)
      rel += 4
      return v
    }
    const readSigValue = (): string => {
      const len = buf[A(rel)] ?? 0
      rel += 1
      const s = buf.toString('latin1', A(rel), A(rel + len))
      rel += len + 1
      return s
    }

    // 只认识本代理需要的那几种头字段（其余跳过整条消息的解析风险太大 ⇒ 直接放弃返回 null）
    if (sig === 's' || sig === 'o') {
      const val = readStringValue()
      if (code === 1) out.path = val
      else if (code === 2) out.iface = val
      else if (code === 3) out.member = val
      else if (code === 4) out.errorName = val
      else if (code === 6) out.destination = val
      else if (code === 7) out.sender = val
    } else if (sig === 'u') {
      const val = readU32Value()
      if (code === 5) out.replySerial = val
      else if (code === 9) out.unixFds = val
    } else if (sig === 'g') {
      const val = readSigValue()
      if (code === 8) out.signature = val
    } else {
      // 未知头字段类型：不猜，整条消息按不可解析处理（调用方会把它原样透传）
      return null
    }
  }
  return out
}

/** 是不是要丢弃的消息：**只**丢 org.gnome.SessionManager 的 Inhibit/Uninhibit */
export function isFilteredDbusCall(info: DbusMessageInfo): boolean {
  if (info.type !== DBUS_METHOD_CALL) return false
  if (info.destination !== FILTERED_DBUS_SERVICE) return false
  if (!info.member) return false
  if (!(FILTERED_DBUS_MEMBERS as readonly string[]).includes(info.member)) return false
  if (info.iface && info.iface !== FILTERED_DBUS_SERVICE) return false
  return true
}

/** D-Bus 消息头的变长写器（小端；偏移从消息起点算，对齐按 D-Bus 规范） */
class ByteWriter {
  private parts: Buffer[] = []
  private _len = 0

  get length(): number {
    return this._len
  }

  align(a: number): void {
    if (a <= 1) return
    const pad = (a - (this._len % a)) % a
    if (pad > 0) this.push(Buffer.alloc(pad))
  }

  push(b: Buffer): void {
    if (b.length === 0) return
    this.parts.push(b)
    this._len += b.length
  }

  u8(v: number): void {
    this.push(Buffer.from([v & 0xff]))
  }

  u32(v: number): void {
    const b = Buffer.alloc(4)
    b.writeUInt32LE(v >>> 0)
    this.push(b)
  }

  str(s: string): void {
    const b = Buffer.from(s, 'utf8')
    this.u32(b.length)
    this.push(b)
    this.u8(0)
  }

  sig(s: string): void {
    const b = Buffer.from(s, 'ascii')
    this.u8(b.length)
    this.push(b)
    this.u8(0)
  }

  toBuffer(): Buffer {
    return Buffer.concat(this.parts)
  }
}

/** 一条小端 METHOD_RETURN 消息的构造参数 */
export interface MethodReturnOptions {
  /** 对应客户端 METHOD_CALL 的 serial */
  replySerial: number
  /** 本条消息自己的 serial（非 0 即可） */
  serial: number
  /** 回复体签名（空/缺省 = 无回复体） */
  signature?: string
  /** 回复体（已按 D-Bus 规则编码） */
  body?: Buffer
}

/** 构造 METHOD_RETURN 消息（只带 REPLY_SERIAL + 可选 SIGNATURE；无 DESTINATION/SENDER） */
export function buildMethodReturn(opts: MethodReturnOptions): Buffer {
  const w = new ByteWriter()
  w.push(Buffer.alloc(16)) // 头部占位（固定 16 字节含头字段数组长度）
  const fieldsStart = w.length

  w.align(8)
  w.u8(5) // REPLY_SERIAL
  w.sig('u')
  w.align(4)
  w.u32(opts.replySerial)

  if (opts.signature !== undefined && opts.signature !== '') {
    w.align(8)
    w.u8(8) // SIGNATURE
    w.sig('g')
    w.sig(opts.signature)
  }

  const fieldsLength = w.length - fieldsStart
  w.align(8)
  const body = opts.body ?? Buffer.alloc(0)
  w.push(body)

  const buf = w.toBuffer()
  buf[0] = ENDIAN_LITTLE
  buf[1] = DBUS_METHOD_RETURN
  buf[2] = 0
  buf[3] = DBUS_VERSION
  buf.writeUInt32LE(body.length, 4)
  buf.writeUInt32LE(opts.serial >>> 0, 8)
  buf.writeUInt32LE(fieldsLength, 12)
  return buf
}

/** 构造小端 uint32 的回复体 */
export function u32Body(v: number): Buffer {
  const b = Buffer.alloc(4)
  b.writeUInt32LE(v >>> 0)
  return b
}

/** 解析一条完整的 D-Bus 消息头（暴露给测试与上层诊断） */
export function readDbusMessageHeader(buf: Buffer, start = 0): DbusMessageInfo | null {
  return parseDbusMessage(buf, start)
}

export interface DbusFilterProxy {
  /** 监听 socket 路径（DBUS_SESSION_BUS_ADDRESS 的 unix:path= 目标） */
  socketPath: string
  /** 设置给子进程的 `DBUS_SESSION_BUS_ADDRESS` 值 */
  address: string
  stats: { dropped: number; clients: number; forwarded: number }
  close(): Promise<void>
}

export interface StartDbusFilterProxyOptions {
  /** 真实会话总线 socket 路径（如 /run/user/1000/bus） */
  upstreamPath: string
  /** 本代理监听的 socket 路径 */
  socketPath: string
  /** 丢弃/错误记录的回调（可选；生产里写 slot 的 dbus-proxy.log） */
  log?: (line: string) => void
}

/** 一次客户端连接的会话上下文 */
interface ClientSession {
  client: Socket
  upstream: Socket | null
  closed: boolean
  inbuf: Buffer
  serialSeq: number
  cookieSeq: number
}

/**
 * 启动一个 D-Bus 过滤代理。
 *
 * 返回的 handle 的 `close()` 会关服务器、销毁所有在途连接、删除 socket 文件。
 */
export async function startDbusFilterProxy(opts: StartDbusFilterProxyOptions): Promise<DbusFilterProxy> {
  const log = opts.log ?? (() => {})
  const stats = { dropped: 0, clients: 0, forwarded: 0 }
  const sessions = new Set<ClientSession>()

  try {
    rmSync(opts.socketPath, { force: true })
  } catch {
    /* 僵尸 socket 删不掉也无所谓，listen 会给出真实错误 */
  }

  const server: Server = createServer((client) => {
    stats.clients += 1
    const session: ClientSession = {
      client,
      upstream: null,
      closed: false,
      inbuf: Buffer.alloc(0),
      serialSeq: 0x40000000,
      cookieSeq: 1,
    }
    sessions.add(session)
    setupSession(session).catch((err) => {
      log(`session error: ${String((err as Error)?.message ?? err)}`)
      endSession(session)
    })
  })

  const endSession = (s: ClientSession): void => {
    if (s.closed) return
    s.closed = true
    sessions.delete(s)
    try { s.client.destroy() } catch { /* ignore */ }
    try { s.upstream?.destroy() } catch { /* ignore */ }
  }

  const setupSession = async (s: ClientSession): Promise<void> => {
    const client = s.client
    client.on('error', () => endSession(s))
    client.on('close', () => endSession(s))

    // ① 客户端侧 SASL 认证：我们自己应答（不转发给真实总线）
    let clientLeftover: Buffer = Buffer.alloc(0)
    // 客户端发完 BEGIN 就会立刻发首条 D-Bus 消息（Hello 等），而上游认证还没完成：
    // 这段窗口里到达的字节必须缓存，否则丢一条 Hello 客户端就会挂死在等应答。
    let bufferingClientData = false
    const earlyClientChunks: Buffer[] = []
    let onAuthData: ((chunk: Buffer) => void) | undefined
    let onAuthClose: (() => void) | undefined
    await new Promise<void>((resolve, reject) => {
      const guid = randomBytes(16).toString('hex')
      let acc: Buffer = Buffer.alloc(0)
      let sawNul = false
      let lastLine = ''
      const onData = (chunk: Buffer): void => {
        if (bufferingClientData) {
          earlyClientChunks.push(chunk)
          return
        }
        acc = acc.length === 0 ? chunk : Buffer.concat([acc, chunk])
        if (!sawNul && acc.length > 0 && acc[0] === 0) {
          sawNul = true
          acc = acc.subarray(1)
        }
        for (;;) {
          const idx = acc.indexOf('\r\n')
          if (idx < 0) break
          const line = acc.toString('latin1', 0, idx)
          const rest = acc.subarray(idx + 2)
          lastLine = line
          if (line === 'BEGIN') {
            clientLeftover = rest
            bufferingClientData = true
            resolve()
            return
          }
          acc = rest
          if (line === 'AUTH') {
            client.write('REJECTED EXTERNAL\r\n')
          } else if (line === 'AUTH EXTERNAL') {
            // No initial response: ask the client for its identity line.
            client.write('DATA\r\n')
          } else if (line.startsWith('DATA')) {
            client.write(`OK ${guid}\r\n`)
          } else if (line.startsWith('AUTH ')) {
            client.write(`OK ${guid}\r\n`)
          } else if (line === 'NEGOTIATE_UNIX_FD') {
            client.write('ERROR\r\n') // 本代理不传递文件描述符
          } else if (line === 'CANCEL') {
            client.write('REJECTED EXTERNAL\r\n')
          } else {
            client.write('ERROR\r\n')
          }
        }
      }
      const onClose = (): void => reject(new Error(`client closed during auth (last line: ${JSON.stringify(lastLine)})`))
      onAuthData = onData
      onAuthClose = onClose
      client.on('data', onData)
      client.once('error', (e) => reject(e))
      client.once('close', onClose)
    })

    // ② 上游（真实会话总线）认证：我们作为客户端
    const upstream = createConnection(opts.upstreamPath)
    s.upstream = upstream
    upstream.on('error', (err) => {
      log(`upstream error: ${String(err?.message ?? err)}`)
      endSession(s)
    })
    upstream.on('close', () => endSession(s))
    await new Promise<void>((resolve, reject) => {
      upstream.once('connect', () => resolve())
      upstream.once('error', reject)
      upstream.once('close', () => reject(new Error('upstream closed during connect')))
    })

    const uidHex = Buffer.from(String(process.getuid?.() ?? 0)).toString('hex')
    await authUpstream(upstream, uidHex)
    if (onAuthData) client.off('data', onAuthData)
    if (onAuthClose) client.off('close', onAuthClose)

    // ③ 进入消息流：客户端→上游（过滤），上游→客户端（原样）
    const handleClientData = (chunk: Buffer): void => {
      s.inbuf = s.inbuf.length === 0 ? chunk : Buffer.concat([s.inbuf, chunk])
      let off = 0
      for (;;) {
        const info = parseDbusMessage(s.inbuf, off)
        if (!info) break
        const raw = s.inbuf.subarray(off, off + info.totalLength)
        off += info.totalLength
        if (isFilteredDbusCall(info)) {
          stats.dropped += 1
          log(`drop ${FILTERED_DBUS_SERVICE}.${info.member ?? '?'} (serial=${info.serial})`)
          if ((info.flags & DBUS_FLAG_NO_REPLY_EXPECTED) === 0) {
            const isInhibit = info.member === 'Inhibit'
            const serial = s.serialSeq++
            const reply = isInhibit
              ? buildMethodReturn({ replySerial: info.serial, serial, signature: 'u', body: u32Body(s.cookieSeq++) })
              : buildMethodReturn({ replySerial: info.serial, serial })
            try {
              client.write(reply)
            } catch { /* client 已走 */ }
          }
          continue
        }
        stats.forwarded += 1
        try {
          upstream.write(raw)
        } catch { /* upstream 已走 */ }
      }
      if (off > 0) s.inbuf = s.inbuf.subarray(off)
    }

    if (clientLeftover.length > 0) handleClientData(clientLeftover)
    for (const chunk of earlyClientChunks.splice(0)) handleClientData(chunk)
    client.on('data', handleClientData)
    upstream.on('data', (chunk: Buffer) => {
      try {
        client.write(chunk)
      } catch { /* client 已走 */ }
    })
    client.on('end', () => { try { upstream.end() } catch { /* */ } })
    upstream.on('end', () => { try { client.end() } catch { /* */ } })
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(opts.socketPath, () => {
      server.off('error', reject)
      resolve()
    })
  })

  const handle: DbusFilterProxy = {
    socketPath: opts.socketPath,
    address: `unix:path=${opts.socketPath}`,
    stats,
    async close(): Promise<void> {
      for (const s of [...sessions]) endSession(s)
      await new Promise<void>((resolve) => server.close(() => resolve()))
      try {
        rmSync(opts.socketPath, { force: true })
      } catch {
        /* ignore */
      }
    },
  }
  return handle
}

/** 槽位 → 当前代理（本进程内唯一；按槽位号索引） */
const slotProxies = new Map<number, DbusFilterProxy>()

export interface EnsureSlotProxyOptions {
  slot: number
  env: Record<string, string | undefined>
  /** 代理监听的 socket 路径（一般放槽位家目录） */
  socketPath: string
  /** 丢弃/错误日志落盘路径（可选） */
  logPath?: string
  /** 仅测试注入：平台与路径存在性 */
  platform?: string
  exists?: (p: string) => boolean
}

/**
 * 解析本机会话总线 socket 路径：优先 `DBUS_SESSION_BUS_ADDRESS`（unix:path=），
 * 否则回落 `$XDG_RUNTIME_DIR/bus`（存在才算）。返回 null = 本机没有会话总线（或非 Linux）
 * ⇒ 不启代理、不改 env。
 */
export function resolveSessionBusPath(
  env: Record<string, string | undefined>,
  platform: string = process.platform,
  exists: (p: string) => boolean = existsSync,
): string | null {
  if (platform === 'darwin' || platform === 'win32') return null
  const fromAddress = parseUnixBusPath(env.DBUS_SESSION_BUS_ADDRESS ?? '')
  if (fromAddress && exists(fromAddress)) return fromAddress
  const runtime = env.XDG_RUNTIME_DIR
  if (runtime) {
    const p = `${runtime}/bus`
    if (exists(p)) return p
  }
  return null
}

export function getSlotDbusProxy(slot: number): DbusFilterProxy | undefined {
  return slotProxies.get(slot)
}

/**
 * 为某槽位确保一个 D-Bus 过滤代理（已有旧的就先关掉）。
 * 返回 null = 本机没有会话总线（或非 Linux）⇒ 调用方按原样启动 Chrome。
 */
export async function ensureSlotDbusProxy(opts: EnsureSlotProxyOptions): Promise<DbusFilterProxy | null> {
  const upstreamPath = resolveSessionBusPath(opts.env, opts.platform ?? process.platform, opts.exists ?? existsSync)
  if (!upstreamPath) return null
  await stopSlotDbusProxy(opts.slot)
  const logPath = opts.logPath
  const proxy = await startDbusFilterProxy({
    upstreamPath,
    socketPath: opts.socketPath,
    log: logPath
      ? (line) => {
          try {
            appendFileSync(logPath, `${new Date().toISOString()} ${line}\n`)
          } catch {
            /* 日志写不了不影响代理 */
          }
        }
      : undefined,
  })
  slotProxies.set(opts.slot, proxy)
  return proxy
}

/**
 * 停掉某槽位的代理并删 socket 文件。
 * `only` 给了就只停「就是这一个」—— 避免旧 Chrome 的 exit 事件误停新租约的代理。
 */
export async function stopSlotDbusProxy(slot: number, only?: DbusFilterProxy): Promise<void> {
  const cur = slotProxies.get(slot)
  if (!cur) return
  if (only && cur !== only) return
  slotProxies.delete(slot)
  await cur.close()
}

/** 上游 D-Bus 客户端侧 SASL 认证（EXTERNAL） */
async function authUpstream(upstream: Socket, uidHex: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let buf = ''
    const cleanup = (): void => {
      upstream.off('data', onData)
      upstream.off('error', onError)
      upstream.off('close', onClose)
    }
    const onError = (err: Error): void => {
      cleanup()
      reject(err)
    }
    const onClose = (): void => {
      cleanup()
      reject(new Error('upstream closed during auth'))
    }
    const onData = (chunk: Buffer): void => {
      buf += chunk.toString('latin1')
      for (;;) {
        const idx = buf.indexOf('\r\n')
        if (idx < 0) break
        const line = buf.slice(0, idx)
        buf = buf.slice(idx + 2)
        if (line.startsWith('OK')) {
          cleanup()
          upstream.write('BEGIN\r\n')
          resolve()
          return
        }
        if (line.startsWith('REJECTED')) {
          cleanup()
          reject(new Error(`upstream auth rejected: ${line}`))
          return
        }
        // DATA / ERROR 等：继续等下一行
      }
    }
    upstream.on('data', onData)
    upstream.on('error', onError)
    upstream.on('close', onClose)
    upstream.write('\0')
    upstream.write(`AUTH EXTERNAL ${uidHex}\r\n`)
  })
}
