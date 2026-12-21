/**
 * email/smtp.ts — 最小 SMTP 客户端（TLS 465 / STARTTLS 587 / none）。
 *
 * 支持 AUTH LOGIN / PLAIN / XOAUTH2；发送前用 buildMessage 组装 MIME（含线程头与 X-Serenity-Origin）。
 */

import net from 'node:net'
import tls from 'node:tls'
import type { EmailAuth, EmailEndpoint, OutgoingEmailInput } from './types.js'
import { buildMessage } from './mime.js'
import { refreshOAuth2Token, xoauth2Sasl } from './oauth2.js'

export interface SmtpEndpoint extends EmailEndpoint {
  rejectUnauthorized?: boolean
}

interface SmtpReply {
  code: number
  lines: string[]
  text: string
}

export class SmtpClient {
  private socket: net.Socket | tls.TLSSocket | null = null
  private buffer = ''
  private lines: string[] = []
  private waiters: Array<() => void> = []
  private closed = false

  constructor(
    private readonly endpoint: SmtpEndpoint,
    private readonly opts: { timeoutMs?: number } = {},
  ) {}

  private notify(): void {
    const ws = this.waiters
    this.waiters = []
    for (const w of ws) w()
  }

  private attach(socket: net.Socket | tls.TLSSocket): void {
    this.socket = socket
    socket.on('data', (chunk: Buffer) => {
      this.buffer += chunk.toString('utf-8')
      for (;;) {
        const idx = this.buffer.indexOf('\r\n')
        if (idx < 0) break
        this.lines.push(this.buffer.slice(0, idx))
        this.buffer = this.buffer.slice(idx + 2)
      }
      this.notify()
    })
    socket.on('error', () => {
      this.closed = true
      this.notify()
    })
    socket.on('close', () => {
      this.closed = true
      this.notify()
    })
  }

  private async readReply(): Promise<SmtpReply> {
    const collected: string[] = []
    for (;;) {
      while (this.lines.length === 0) {
        if (this.closed) throw new Error('SMTP connection closed')
        await new Promise<void>((resolve) => this.waiters.push(resolve))
      }
      const line = this.lines.shift()!
      collected.push(line)
      if (/^\d{3} /.test(line)) {
        const code = Number(line.slice(0, 3))
        return { code, lines: collected, text: collected.join('\n') }
      }
    }
  }

  private async send(line: string): Promise<SmtpReply> {
    if (!this.socket || this.closed) throw new Error('SMTP not connected')
    this.socket.write(`${line}\r\n`)
    return this.readReply()
  }

  private expect(reply: SmtpReply, codes: number[], what: string): void {
    if (!codes.includes(reply.code)) throw new Error(`SMTP ${what} failed (${reply.code}): ${reply.text}`)
  }

  async connect(): Promise<void> {
    const { host, port, security } = this.endpoint
    const timeoutMs = this.opts.timeoutMs ?? 30_000
    const socket = await new Promise<net.Socket | tls.TLSSocket>((resolve, reject) => {
      const s = security === 'tls'
        ? tls.connect({ host, port, servername: host, rejectUnauthorized: this.endpoint.rejectUnauthorized ?? true })
        : net.connect({ host, port })
      const timer = setTimeout(() => {
        s.destroy()
        reject(new Error(`SMTP connect timeout after ${timeoutMs}ms`))
      }, timeoutMs)
      const okEvent = security === 'tls' ? 'secureConnect' : 'connect'
      s.once(okEvent, () => {
        clearTimeout(timer)
        resolve(s)
      })
      s.once('error', (err) => {
        clearTimeout(timer)
        reject(err)
      })
    })
    this.attach(socket)
    const greeting = await this.readReply()
    this.expect(greeting, [220], 'greeting')
  }

  private async upgradeStartTls(): Promise<void> {
    const reply = await this.send('STARTTLS')
    this.expect(reply, [220], 'STARTTLS')
    const old = this.socket
    if (!old) throw new Error('SMTP STARTTLS: no socket')
    old.removeAllListeners('data')
    old.removeAllListeners('error')
    old.removeAllListeners('close')
    const secured = await new Promise<tls.TLSSocket>((resolve, reject) => {
      const s = tls.connect({
        socket: old,
        servername: this.endpoint.host,
        rejectUnauthorized: this.endpoint.rejectUnauthorized ?? true,
      })
      s.once('secureConnect', () => resolve(s))
      s.once('error', reject)
    })
    this.attach(secured)
  }

  async ehlo(hostname = 'serenity.local'): Promise<void> {
    if (this.endpoint.security === 'starttls') await this.upgradeStartTls()
    const reply = await this.send(`EHLO ${hostname}`)
    this.expect(reply, [250], 'EHLO')
  }

  async authenticate(auth: EmailAuth): Promise<void> {
    if (auth.kind === 'password') {
      let reply = await this.send('AUTH LOGIN')
      this.expect(reply, [334], 'AUTH LOGIN')
      reply = await this.send(Buffer.from(auth.username, 'utf-8').toString('base64'))
      this.expect(reply, [334], 'AUTH LOGIN username')
      reply = await this.send(Buffer.from(auth.password, 'utf-8').toString('base64'))
      this.expect(reply, [235], 'AUTH LOGIN password')
      return
    }
    const token = await refreshOAuth2Token(auth)
    let reply = await this.send(`AUTH XOAUTH2 ${xoauth2Sasl(auth.username, token.accessToken)}`)
    if (reply.code === 334) {
      reply = await this.send('')
    }
    this.expect(reply, [235], 'AUTH XOAUTH2')
  }

  async verify(auth: EmailAuth): Promise<void> {
    await this.connect()
    await this.ehlo()
    await this.authenticate(auth)
    try {
      await this.send('QUIT')
    } catch {
      /* 忽略 */
    }
    this.close()
  }

  async sendMail(input: OutgoingEmailInput, auth: EmailAuth): Promise<void> {
    await this.connect()
    await this.ehlo()
    await this.authenticate(auth)
    const from = input.from.address.replace(/[\r\n<>]/g, '')
    let reply = await this.send(`MAIL FROM:<${from}>`)
    this.expect(reply, [250], 'MAIL FROM')
    for (const addr of [...input.to, ...(input.cc ?? []), ...(input.bcc ?? [])]) {
      const rcpt = addr.address.replace(/[\r\n<>]/g, '')
      reply = await this.send(`RCPT TO:<${rcpt}>`)
      this.expect(reply, [250, 251], 'RCPT TO')
    }
    reply = await this.send('DATA')
    this.expect(reply, [354], 'DATA')
    const raw = buildMessage(input)
    const dotStuffed = raw.replace(/(^|\r\n)\./g, '$1..')
    this.socket!.write(`${dotStuffed}\r\n.\r\n`)
    const done = await this.readReply()
    this.expect(done, [250], 'DATA end')
    try {
      await this.send('QUIT')
    } catch {
      /* 忽略 */
    }
    this.close()
  }

  close(): void {
    this.closed = true
    try {
      this.socket?.destroy()
    } catch {
      /* 忽略 */
    }
    this.socket = null
    this.notify()
  }
}
