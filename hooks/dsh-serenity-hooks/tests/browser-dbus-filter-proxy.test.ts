import { describe, expect, it } from 'vitest'
import { existsSync } from 'node:fs'
import { createConnection, createServer, type Server, type Socket } from 'node:net'
import {
  buildMethodReturn,
  isFilteredDbusCall,
  parseDbusMessage,
  parseUnixBusPath,
  resolveSessionBusPath,
  startDbusFilterProxy,
  u32Body,
  FILTERED_DBUS_SERVICE,
  type DbusMessageInfo,
} from '../src/browser/dbus-filter-proxy.js'
import { withTempDir } from './helpers/temp-dir.js'

/**
 * browser slot Chrome 的 D-Bus 过滤代理（2026-12-28 owner 方案1）。
 * 判据：只丢 org.gnome.SessionManager 的 Inhibit/Uninhibit（并合成成功应答），
 * 其余消息透传；两端 SASL 由代理自己做；按消息边界切分（含半包/粘包）。
 */

// ── 测试用的 D-Bus 编码器（只构造 METHOD_CALL 输入） ────────────────────────

function align(n: number, a: number): number {
  return a <= 1 ? n : Math.ceil(n / a) * a
}

class TestWriter {
  private bufs: Buffer[] = []
  len = 0
  raw(b: Buffer): void {
    if (b.length === 0) return
    this.bufs.push(b)
    this.len += b.length
  }
  align(a: number): void {
    const p = (a - (this.len % a)) % a
    if (p > 0) this.raw(Buffer.alloc(p))
  }
  u8(v: number): void {
    this.raw(Buffer.from([v & 0xff]))
  }
  u32(v: number): void {
    const b = Buffer.alloc(4)
    b.writeUInt32LE(v >>> 0)
    this.raw(b)
  }
  str(s: string): void {
    const b = Buffer.from(s, 'utf8')
    this.u32(b.length)
    this.raw(b)
    this.u8(0)
  }
  sig(s: string): void {
    const b = Buffer.from(s, 'ascii')
    this.u8(b.length)
    this.raw(b)
    this.u8(0)
  }
  done(): Buffer {
    return Buffer.concat(this.bufs)
  }
}

interface MethodCallInput {
  serial: number
  destination?: string
  path?: string
  iface?: string
  member: string
  signature?: string
  body?: Buffer
  flags?: number
}

function buildMethodCall(o: MethodCallInput): Buffer {
  const w = new TestWriter()
  w.raw(Buffer.alloc(16))
  const fieldStr = (code: number, sig: string, val: string): void => {
    w.align(8)
    w.u8(code)
    w.sig(sig)
    w.align(4)
    w.str(val)
  }
  if (o.path !== undefined) fieldStr(1, 'o', o.path)
  if (o.iface !== undefined) fieldStr(2, 's', o.iface)
  fieldStr(3, 's', o.member)
  if (o.destination !== undefined) fieldStr(6, 's', o.destination)
  if (o.signature !== undefined) {
    w.align(8)
    w.u8(8)
    w.sig('g')
    w.sig(o.signature)
  }
  const fieldsLength = w.len - 16
  w.align(8)
  if (o.body) w.raw(o.body)
  const buf = w.done()
  buf[0] = 0x6c
  buf[1] = 1 // METHOD_CALL
  buf[2] = o.flags ?? 0
  buf[3] = 1
  buf.writeUInt32LE(o.body?.length ?? 0, 4)
  buf.writeUInt32LE(o.serial, 8)
  buf.writeUInt32LE(fieldsLength, 12)
  return buf
}

function strBody(s: string): Buffer {
  const b = Buffer.from(s, 'utf8')
  const out = Buffer.alloc(4 + b.length + 1)
  out.writeUInt32LE(b.length, 0)
  b.copy(out, 4)
  return out
}

/** 行读取 + 消息队列（测试客户端与假上游共用） */
class Peer {
  sock: Socket
  buf: Buffer = Buffer.alloc(0)
  phase: 'auth' | 'stream' = 'auth'
  lines: string[] = []
  messages: Array<{ info: DbusMessageInfo; raw: Buffer }> = []
  closed = false
  private sawNul = false
  private wake: Array<() => void> = []

  constructor(sock: Socket) {
    this.sock = sock
    sock.on('error', () => {})
    sock.on('close', () => {
      this.closed = true
      this.poke()
    })
    sock.on('data', (chunk: Buffer) => {
      this.buf = Buffer.concat([this.buf, chunk])
      this.pump()
    })
  }

  private pump(): void {
    if (!this.sawNul && this.buf.length > 0) {
      this.sawNul = true
      if (this.buf[0] === 0) this.buf = this.buf.subarray(1)
    }
    if (this.phase === 'auth') {
      for (;;) {
        const i = this.buf.indexOf('\r\n')
        if (i < 0) break
        const line = this.buf.toString('latin1', 0, i)
        this.buf = this.buf.subarray(i + 2)
        this.lines.push(line)
      }
    }
    if (this.phase === 'stream') {
      for (;;) {
        const info = parseDbusMessage(this.buf, 0)
        if (!info) break
        this.messages.push({ info, raw: this.buf.subarray(0, info.totalLength) })
        this.buf = this.buf.subarray(info.totalLength)
      }
    }
    this.poke()
  }

  /** 只对 auth 阶段的剩余数据再跑一次（相位刚切换时） */
  repump(): void {
    this.pump()
  }

  private poke(): void {
    const ws = this.wake
    this.wake = []
    for (const w of ws) w()
  }

  async waitFor(pred: () => boolean, ms = 3000): Promise<void> {
    if (pred()) return
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('waitFor timeout')), ms)
      const check = (): void => {
        if (pred()) {
          clearTimeout(t)
          resolve()
        } else {
          this.wake.push(check)
        }
      }
      this.wake.push(check)
    })
  }
}

interface FakeUpstream {
  messages: DbusMessageInfo[]
  setOnMessage(cb: ((info: DbusMessageInfo, sock: Socket) => void) | undefined): void
  close(): Promise<void>
}

/** 假的上游会话总线：完成 SASL 应答，然后记录每条消息（可回调自动应答） */
async function startFakeUpstream(path: string): Promise<FakeUpstream> {
  const messages: DbusMessageInfo[] = []
  let onMessage: ((info: DbusMessageInfo, sock: Socket) => void) | undefined
  const sockets = new Set<Socket>()
  const server: Server = createServer((sock) => {
    sockets.add(sock)
    sock.on('close', () => sockets.delete(sock))
    const peer = new Peer(sock)
    sock.on('data', () => {
      if (peer.phase === 'auth') {
        for (const line of peer.lines.splice(0)) {
          if (line.startsWith('AUTH')) sock.write('OK 0123456789abcdef0123456789abcdef\r\n')
          else if (line === 'BEGIN') peer.phase = 'stream'
        }
        peer.repump()
      }
      while (peer.messages.length > 0) {
        const m = peer.messages.shift()!
        messages.push(m.info)
        onMessage?.(m.info, sock)
      }
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(path, () => resolve())
  })
  return {
    messages,
    setOnMessage(cb) {
      onMessage = cb
    },
    async close() {
      for (const s of sockets) s.destroy()
      await new Promise<void>((r) => server.close(() => r()))
    },
  }
}

/** 连上代理并完成客户端 SASL（含 NEGOTIATE_UNIX_FD → ERROR 的验证） */
async function connectClient(proxyPath: string): Promise<Peer> {
  const sock = createConnection(proxyPath)
  await new Promise<void>((resolve, reject) => {
    sock.once('connect', () => resolve())
    sock.once('error', reject)
  })
  const peer = new Peer(sock)
  sock.write('\0')
  sock.write('AUTH EXTERNAL 31303030\r\n')
  await peer.waitFor(() => peer.lines.some((l) => l.startsWith('OK ')))
  sock.write('NEGOTIATE_UNIX_FD\r\n')
  await peer.waitFor(() => peer.lines.includes('ERROR'))
  sock.write('BEGIN\r\n')
  peer.phase = 'stream'
  peer.repump()
  return peer
}

async function waitUntil(pred: () => boolean, ms = 3000): Promise<void> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (pred()) return
    await new Promise((r) => setTimeout(r, 10))
  }
  if (!pred()) throw new Error('waitUntil timeout')
}

// ── 纯函数 ─────────────────────────────────────────────────────────────

describe('parseUnixBusPath / resolveSessionBusPath', () => {
  it('解析 unix:path= 地址（含 guid 后缀 / 多个地址）', () => {
    expect(parseUnixBusPath('unix:path=/run/user/1000/bus')).toBe('/run/user/1000/bus')
    expect(parseUnixBusPath('unix:path=/run/user/1000/bus,guid=abc')).toBe('/run/user/1000/bus')
    expect(parseUnixBusPath('unix:abstract=/tmp/x;unix:path=/a/b')).toBe('/a/b')
    expect(parseUnixBusPath('tcp:host=127.0.0.1,port=1')).toBeNull()
    expect(parseUnixBusPath('')).toBeNull()
  })

  it('resolveSessionBusPath：优先 env 地址，回落 XDG_RUNTIME_DIR/bus；非 Linux 返回 null', () => {
    const has = (p: string): boolean => p === '/run/user/1000/bus'
    expect(resolveSessionBusPath({ DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' }, 'linux', has)).toBe(
      '/run/user/1000/bus',
    )
    expect(resolveSessionBusPath({ XDG_RUNTIME_DIR: '/run/user/1000' }, 'linux', has)).toBe('/run/user/1000/bus')
    expect(resolveSessionBusPath({}, 'linux', has)).toBeNull()
    expect(resolveSessionBusPath({ DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' }, 'darwin', has)).toBeNull()
    expect(resolveSessionBusPath({ DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' }, 'win32', has)).toBeNull()
    expect(resolveSessionBusPath({ XDG_RUNTIME_DIR: '/nope' }, 'linux', () => false)).toBeNull()
  })
})

describe('parseDbusMessage + buildMethodReturn', () => {
  it('解析 METHOD_CALL 头字段（含对齐：path/iface/member/destination/signature）', () => {
    const msg = buildMethodCall({
      serial: 42,
      destination: FILTERED_DBUS_SERVICE,
      path: '/org/gnome/SessionManager',
      iface: FILTERED_DBUS_SERVICE,
      member: 'Inhibit',
      signature: 'susu',
      body: Buffer.alloc(16),
    })
    const info = parseDbusMessage(msg)
    expect(info).not.toBeNull()
    expect(info!.type).toBe(1)
    expect(info!.serial).toBe(42)
    expect(info!.destination).toBe(FILTERED_DBUS_SERVICE)
    expect(info!.path).toBe('/org/gnome/SessionManager')
    expect(info!.iface).toBe(FILTERED_DBUS_SERVICE)
    expect(info!.member).toBe('Inhibit')
    expect(info!.signature).toBe('susu')
    expect(info!.totalLength).toBe(msg.length)
  })

  it('半包返回 null（等下一 chunk）；再补齐后解析成功', () => {
    const msg = buildMethodCall({
      serial: 7,
      destination: FILTERED_DBUS_SERVICE,
      member: 'Uninhibit',
      signature: 'u',
      body: u32Body(1),
    })
    expect(parseDbusMessage(msg.subarray(0, 10))).toBeNull()
    expect(parseDbusMessage(msg.subarray(0, msg.length - 1))).toBeNull()
    const info = parseDbusMessage(msg)
    expect(info?.member).toBe('Uninhibit')
    expect(info?.totalLength).toBe(msg.length)
  })

  it('多字节 body 的 totalLength 计算（header 按 8 对齐后接 body）', () => {
    const msg = buildMethodCall({
      serial: 8,
      destination: FILTERED_DBUS_SERVICE,
      member: 'Inhibit',
      signature: 'u',
      body: u32Body(1).subarray(0, 4),
    })
    const info = parseDbusMessage(msg)
    expect(info?.totalLength).toBe(msg.length)
    expect(info?.bodyLength).toBe(4)
  })

  it('buildMethodReturn：REPLY_SERIAL + SIGNATURE + body 正确；无签名时不写 SIGNATURE 字段', () => {
    const withU = buildMethodReturn({ replySerial: 9, serial: 0x40000001, signature: 'u', body: u32Body(3) })
    const info = parseDbusMessage(withU)
    expect(info).not.toBeNull()
    expect(info!.type).toBe(2)
    expect(info!.replySerial).toBe(9)
    expect(info!.serial).toBe(0x40000001)
    expect(info!.signature).toBe('u')
    expect(info!.bodyLength).toBe(4)
    expect(withU.readUInt32LE(withU.length - 4)).toBe(3)

    const empty = buildMethodReturn({ replySerial: 10, serial: 0x40000002 })
    const info2 = parseDbusMessage(empty)
    expect(info2?.type).toBe(2)
    expect(info2?.replySerial).toBe(10)
    expect(info2?.signature).toBeUndefined()
    expect(info2?.bodyLength).toBe(0)
  })

  it('isFilteredDbusCall 判定表', () => {
    const base: DbusMessageInfo = {
      endian: 'l',
      type: 1,
      flags: 0,
      version: 1,
      bodyLength: 0,
      serial: 1,
      fieldsLength: 0,
      totalLength: 16,
      destination: FILTERED_DBUS_SERVICE,
      iface: FILTERED_DBUS_SERVICE,
      member: 'Inhibit',
    }
    expect(isFilteredDbusCall(base)).toBe(true)
    expect(isFilteredDbusCall({ ...base, member: 'Uninhibit' })).toBe(true)
    expect(isFilteredDbusCall({ ...base, member: 'IsInhibited' })).toBe(false)
    expect(isFilteredDbusCall({ ...base, member: 'GetInhibitors' })).toBe(false)
    expect(isFilteredDbusCall({ ...base, destination: 'org.freedesktop.DBus' })).toBe(false)
    expect(isFilteredDbusCall({ ...base, type: 4 })).toBe(false)
    expect(isFilteredDbusCall({ ...base, iface: 'org.gnome.SessionManager.Other' })).toBe(false)
    expect(isFilteredDbusCall({ ...base, iface: undefined })).toBe(true)
    expect(isFilteredDbusCall({ ...base, member: undefined })).toBe(false)
  })
})

// ── 端到端（假上游 + 真 Unix socket） ───────────────────────────────────

describe('startDbusFilterProxy：过滤 + 透传（假上游）', () => {
  it('Inhibit / Uninhibit 丢弃并合成成功应答；其它透传；半包/粘包/NO_REPLY 正确', async () => {
    await withTempDir('dbus-proxy-', async (t) => {
      const upPath = t.join('upstream.sock')
      const proxyPath = t.join('proxy.sock')
      const up = await startFakeUpstream(upPath)
      const logs: string[] = []
      const proxy = await startDbusFilterProxy({
        upstreamPath: upPath,
        socketPath: proxyPath,
        log: (l) => logs.push(l),
      })
      try {
        const client = await connectClient(proxyPath)
        expect(proxy.stats.clients).toBe(1)

        // ① Inhibit：丢弃 + 合成 uint32 cookie 应答
        client.sock.write(
          buildMethodCall({
            serial: 11,
            destination: FILTERED_DBUS_SERVICE,
            path: '/org/gnome/SessionManager',
            iface: FILTERED_DBUS_SERVICE,
            member: 'Inhibit',
            signature: 'susu',
            body: Buffer.alloc(16),
          }),
        )
        await client.waitFor(() => client.messages.length === 1)
        const r1 = client.messages[0]!.info
        expect(r1.type).toBe(2)
        expect(r1.replySerial).toBe(11)
        expect(r1.signature).toBe('u')
        expect(r1.bodyLength).toBe(4)
        await new Promise((r) => setTimeout(r, 80))
        expect(up.messages.filter((m) => m.member === 'Inhibit').length).toBe(0)
        expect(proxy.stats.dropped).toBe(1)

        // ② Uninhibit：丢弃 + 空应答
        client.sock.write(
          buildMethodCall({
            serial: 12,
            destination: FILTERED_DBUS_SERVICE,
            path: '/org/gnome/SessionManager',
            iface: FILTERED_DBUS_SERVICE,
            member: 'Uninhibit',
            signature: 'u',
            body: u32Body(1),
          }),
        )
        await client.waitFor(() => client.messages.length === 2)
        expect(client.messages[1]!.info.replySerial).toBe(12)
        expect(client.messages[1]!.info.signature).toBeUndefined()
        expect(proxy.stats.dropped).toBe(2)

        // ③ 其它 SessionManager 方法透传 + 上游应答穿回
        up.setOnMessage((info, sock) => {
          if (info.member === 'IsInhibited') {
            sock.write(buildMethodReturn({ replySerial: info.serial, serial: 500, signature: 'b', body: u32Body(0) }))
          } else if (info.member === 'ListNames') {
            sock.write(buildMethodReturn({ replySerial: info.serial, serial: 501, signature: 's', body: strBody('ok') }))
          }
        })
        client.sock.write(
          buildMethodCall({
            serial: 13,
            destination: FILTERED_DBUS_SERVICE,
            path: '/org/gnome/SessionManager',
            iface: FILTERED_DBUS_SERVICE,
            member: 'IsInhibited',
            signature: 'u',
            body: u32Body(8),
          }),
        )
        await waitUntil(() => up.messages.some((m) => m.serial === 13))
        expect(up.messages.find((m) => m.serial === 13)!.member).toBe('IsInhibited')
        await client.waitFor(() => client.messages.length === 3)
        expect(client.messages[2]!.info.replySerial).toBe(13)
        expect(client.messages[2]!.info.signature).toBe('b')

        // ④ 其它服务透传
        client.sock.write(
          buildMethodCall({
            serial: 14,
            destination: 'org.freedesktop.DBus',
            path: '/org/freedesktop/DBus',
            iface: 'org.freedesktop.DBus',
            member: 'ListNames',
          }),
        )
        await waitUntil(() => up.messages.some((m) => m.serial === 14))
        await client.waitFor(() => client.messages.length === 4)
        expect(client.messages[3]!.info.replySerial).toBe(14)
        expect(client.messages[3]!.info.signature).toBe('s')

        // ⑤ 半包：一条消息分两次写
        const half = buildMethodCall({
          serial: 16,
          destination: 'org.example.Foo',
          path: '/x',
          iface: 'org.example.Foo',
          member: 'Bar',
        })
        const cut = Math.floor(half.length / 2)
        client.sock.write(half.subarray(0, cut))
        await new Promise((r) => setTimeout(r, 40))
        client.sock.write(half.subarray(cut))
        await waitUntil(() => up.messages.some((m) => m.serial === 16))

        // ⑥ 粘包：Inhibit + 透传同 chunk
        const coalesced = Buffer.concat([
          buildMethodCall({
            serial: 17,
            destination: FILTERED_DBUS_SERVICE,
            iface: FILTERED_DBUS_SERVICE,
            member: 'Inhibit',
            signature: 'susu',
            body: Buffer.alloc(16),
          }),
          buildMethodCall({ serial: 18, destination: 'org.example.Baz', member: 'Qux', iface: 'org.example.Baz' }),
        ])
        client.sock.write(coalesced)
        await waitUntil(() => up.messages.some((m) => m.serial === 18))
        await client.waitFor(() => client.messages.length === 5)
        expect(client.messages[4]!.info.replySerial).toBe(17)
        expect(proxy.stats.dropped).toBe(3)

        // ⑦ NO_REPLY_EXPECTED 的 Inhibit：丢弃且不回任何消息
        const before = client.messages.length
        client.sock.write(
          buildMethodCall({
            serial: 19,
            destination: FILTERED_DBUS_SERVICE,
            iface: FILTERED_DBUS_SERVICE,
            member: 'Inhibit',
            signature: 'susu',
            body: Buffer.alloc(16),
            flags: 0x1,
          }),
        )
        await new Promise((r) => setTimeout(r, 100))
        expect(client.messages.length).toBe(before)
        expect(up.messages.some((m) => m.serial === 19)).toBe(false)
        expect(proxy.stats.dropped).toBe(4)
        expect(logs.some((l) => l.includes('Inhibit'))).toBe(true)

        client.sock.destroy()
      } finally {
        await proxy.close()
        await up.close()
      }
    })
  })

  it('裸 AUTH 查询回 REJECTED EXTERNAL（再发 AUTH EXTERNAL 仍可完成认证）', async () => {
    await withTempDir('dbus-proxy-auth-', async (t) => {
      const upPath = t.join('upstream.sock')
      const proxyPath = t.join('proxy.sock')
      const up = await startFakeUpstream(upPath)
      const proxy = await startDbusFilterProxy({ upstreamPath: upPath, socketPath: proxyPath })
      try {
        const sock = createConnection(proxyPath)
        await new Promise<void>((resolve, reject) => {
          sock.once('connect', () => resolve())
          sock.once('error', reject)
        })
        const peer = new Peer(sock)
        sock.write('\0AUTH\r\n')
        await peer.waitFor(() => peer.lines.includes('REJECTED EXTERNAL'))
        sock.write('AUTH EXTERNAL 31303030\r\n')
        await peer.waitFor(() => peer.lines.some((l) => l.startsWith('OK ')))
        sock.write('BEGIN\r\n')
        peer.phase = 'stream'
        peer.repump()
        sock.write(buildMethodCall({ serial: 31, destination: 'org.freedesktop.DBus', member: 'Hello' }))
        await waitUntil(() => up.messages.length > 0)
        sock.destroy()
      } finally {
        await proxy.close()
        await up.close()
      }
    })
  })

  it('AUTH EXTERNAL 无初始应答：先回 DATA 再收 DATA <hex> 后 OK', async () => {
    await withTempDir('dbus-proxy-auth-data-', async (t) => {
      const upPath = t.join('upstream.sock')
      const proxyPath = t.join('proxy.sock')
      const up = await startFakeUpstream(upPath)
      const proxy = await startDbusFilterProxy({ upstreamPath: upPath, socketPath: proxyPath })
      try {
        const sock = createConnection(proxyPath)
        await new Promise<void>((resolve, reject) => {
          sock.once('connect', () => resolve())
          sock.once('error', reject)
        })
        const peer = new Peer(sock)
        sock.write('\0AUTH EXTERNAL\r\n')
        await peer.waitFor(() => peer.lines.includes('DATA'))
        expect(peer.lines.some((l) => l.startsWith('OK '))).toBe(false)
        sock.write('DATA 31303030\r\n')
        await peer.waitFor(() => peer.lines.some((l) => l.startsWith('OK ')))
        sock.write('BEGIN\r\n')
        peer.phase = 'stream'
        peer.repump()
        sock.write(buildMethodCall({ serial: 32, destination: 'org.freedesktop.DBus', member: 'Hello' }))
        await waitUntil(() => up.messages.length > 0)
        sock.destroy()
      } finally {
        await proxy.close()
        await up.close()
      }
    })
  })

  it('BEGIN 之后、上游认证完成前到达的客户端消息不丢（缓冲）', async () => {
    await withTempDir('dbus-proxy-early-', async (t) => {
      const upPath = t.join('upstream.sock')
      const proxyPath = t.join('proxy.sock')
      const received: Buffer[] = []
      const srv = createServer((sock) => {
        let seenAuth = false
        sock.on('data', (chunk) => {
          received.push(chunk)
          if (!seenAuth && chunk.toString('latin1').includes('AUTH EXTERNAL')) {
            seenAuth = true
            // 延迟应答，制造代理等待上游认证的窗口
            setTimeout(() => { try { sock.write('OK 0123456789abcdef0123456789abcdef\r\n') } catch { /* */ } }, 150)
          }
        })
        sock.on('error', () => {})
      })
      await new Promise<void>((resolve, reject) => {
        srv.once('error', reject)
        srv.listen(upPath, () => resolve())
      })
      const proxy = await startDbusFilterProxy({ upstreamPath: upPath, socketPath: proxyPath })
      try {
        const sock = createConnection(proxyPath)
        await new Promise<void>((resolve, reject) => {
          sock.once('connect', () => resolve())
          sock.once('error', reject)
        })
        const peer = new Peer(sock)
        sock.write('\0AUTH EXTERNAL 31303030\r\n')
        await peer.waitFor(() => peer.lines.some((l) => l.startsWith('OK ')))
        sock.write('BEGIN\r\n')
        peer.phase = 'stream'
        peer.repump()
        // 等 BEGIN 处理完再发（此刻代理仍在等上游认证，延迟 150ms）
        await new Promise((r) => setTimeout(r, 30))
        sock.write(buildMethodCall({ serial: 41, destination: 'org.freedesktop.DBus', member: 'Hello' }))
        await waitUntil(() => Buffer.concat(received).includes(Buffer.from('org.freedesktop.DBus')), 3000)
        sock.destroy()
      } finally {
        await proxy.close()
        await new Promise<void>((r) => srv.close(() => r()))
      }
    })
  })

  it('close() 删 socket 文件、停掉监听', async () => {
    await withTempDir('dbus-proxy-close-', async (t) => {
      const upPath = t.join('upstream.sock')
      const proxyPath = t.join('proxy.sock')
      const up = await startFakeUpstream(upPath)
      const proxy = await startDbusFilterProxy({ upstreamPath: upPath, socketPath: proxyPath })
      expect(proxy.address).toBe(`unix:path=${proxyPath}`)
      expect(existsSync(proxyPath)).toBe(true)
      await proxy.close()
      expect(existsSync(proxyPath)).toBe(false)
      await up.close()
    })
  })
})
