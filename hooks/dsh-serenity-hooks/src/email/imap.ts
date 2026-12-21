/**
 * email/imap.ts — 最小 IMAP4rev1 客户端（TLS / STARTTLS / none）。
 *
 * 只覆盖 email-bridge 需要的动词：CAPABILITY / ID / LOGIN / AUTHENTICATE XOAUTH2 /
 * EXAMINE|SELECT / UID SEARCH / UID FETCH / LIST / NOOP / LOGOUT。
 * 收件一律 BODY.PEEK（不改已读/不删除/不移动）；QQ/163 登录前先发 ID（实测不发会静默挂起）。
 */

import net from 'node:net'
import tls from 'node:tls'
import type { EmailAuth, EmailEndpoint } from './types.js'
import { xoauth2Sasl, refreshOAuth2Token } from './oauth2.js'

export interface ImapToken {
  line: string
  literal?: Buffer
}

export interface ImapFetchResult {
  uid: number
  raw?: Buffer
  header?: Buffer
  internalDate?: string
  size?: number
}

export interface ImapEndpoint extends EmailEndpoint {
  rejectUnauthorized?: boolean
}

function quote(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

function parseUidValidity(tokens: ImapToken[]): string | null {
  for (const t of tokens) {
    const m = /\[UIDVALIDITY\s+(\d+)\]/i.exec(t.line)
    if (m) return m[1]!
  }
  return null
}

function parseSearchTokens(tokens: ImapToken[]): number[] {
  const out: number[] = []
  for (const t of tokens) {
    const m = /^\*\s+SEARCH(?:\s+(.*))?$/i.exec(t.line)
    if (!m) continue
    for (const part of (m[1] ?? '').trim().split(/\s+/)) {
      if (/^\d+$/.test(part)) out.push(Number(part))
    }
  }
  return out
}

export class ImapClient {
  private socket: net.Socket | tls.TLSSocket | null = null
  private buffer = Buffer.alloc(0)
  private tokens: ImapToken[] = []
  private waiters: Array<() => void> = []
  private tagSeq = 0
  private closed = false

  constructor(
    private readonly endpoint: ImapEndpoint,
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
      this.buffer = Buffer.concat([this.buffer, chunk])
      this.pump()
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

  private pump(): void {
    for (;;) {
      const idx = this.buffer.indexOf('\r\n')
      if (idx < 0) return
      const lineBuf = this.buffer.subarray(0, idx)
      const line = lineBuf.toString('utf-8')
      const literalMatch = /\{(\d+)\}$/.exec(line.trimEnd())
      if (literalMatch) {
        const n = Number(literalMatch[1])
        const rest = this.buffer.subarray(idx + 2)
        if (rest.length < n) return
        const literal = Buffer.from(rest.subarray(0, n))
        let next = rest.subarray(n)
        if (next.length >= 2 && next[0] === 13 && next[1] === 10) next = next.subarray(2)
        this.buffer = next
        this.tokens.push({ line, literal })
        continue
      }
      this.buffer = this.buffer.subarray(idx + 2)
      this.tokens.push({ line })
    }
  }

  private async readToken(): Promise<ImapToken> {
    for (;;) {
      const token = this.tokens.shift()
      if (token) return token
      if (this.closed) throw new Error('IMAP connection closed')
      await new Promise<void>((resolve) => this.waiters.push(resolve))
    }
  }

  private async readUntilTag(tag: string, onContinuation?: (line: string) => void): Promise<ImapToken[]> {
    const out: ImapToken[] = []
    for (;;) {
      const token = await this.readToken()
      if (onContinuation && !token.literal && token.line.startsWith('+')) {
        onContinuation(token.line)
        continue
      }
      out.push(token)
      if (!token.literal && (token.line.startsWith(`${tag} `) || token.line === tag)) return out
    }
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
        reject(new Error(`IMAP connect timeout after ${timeoutMs}ms`))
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
    const greeting = await this.readToken()
    if (!/^\*\s+(OK|PREAUTH)\b/i.test(greeting.line)) {
      throw new Error(`IMAP greeting failed: ${greeting.line}`)
    }
    if (security === 'starttls') {
      await this.startTls()
    }
  }

  private async startTls(): Promise<void> {
    const res = await this.command('STARTTLS')
    if (!res.ok) throw new Error(`IMAP STARTTLS failed: ${res.text}`)
    const old = this.socket
    if (!old) throw new Error('IMAP STARTTLS: no socket')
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

  async command(command: string, onContinuation?: (line: string) => void): Promise<{ ok: boolean; text: string; tokens: ImapToken[] }> {
    if (!this.socket || this.closed) throw new Error('IMAP not connected')
    const tag = `S${++this.tagSeq}`
    this.socket.write(`${tag} ${command}\r\n`)
    const tokens = await this.readUntilTag(tag, onContinuation)
    const last = tokens[tokens.length - 1]!
    const ok = new RegExp(`^${tag}\\s+OK\\b`, 'i').test(last.line)
    return { ok, text: tokens.map((t) => t.line).join('\n'), tokens }
  }

  async capability(): Promise<string[]> {
    const res = await this.command('CAPABILITY')
    const caps: string[] = []
    for (const t of res.tokens) {
      const m = /^\*\s+CAPABILITY\s+(.*)$/i.exec(t.line)
      if (m) caps.push(...m[1]!.trim().split(/\s+/))
    }
    return caps
  }

  async id(): Promise<void> {
    try {
      await this.command('ID ("name" "serenity-email" "version" "1.0" "vendor" "shgroup")')
    } catch {
      /* ID 失败不阻断登录（设计稿 §6.2） */
    }
  }

  async login(auth: EmailAuth): Promise<void> {
    await this.id()
    if (auth.kind === 'password') {
      const res = await this.command(`LOGIN ${quote(auth.username)} ${quote(auth.password)}`)
      if (!res.ok) throw new Error(`IMAP LOGIN failed: ${res.text}`)
      return
    }
    const token = await refreshOAuth2Token(auth)
    const res = await this.command(`AUTHENTICATE XOAUTH2 ${xoauth2Sasl(auth.username, token.accessToken)}`, () => {
      if (this.socket) this.socket.write('\r\n')
    })
    if (!res.ok) throw new Error(`IMAP XOAUTH2 failed: ${res.text}`)
  }

  async select(folder: string, readOnly = true): Promise<{ uidValidity: string | null; exists: number }> {
    const verb = readOnly ? 'EXAMINE' : 'SELECT'
    const res = await this.command(`${verb} ${quote(folder)}`)
    if (!res.ok) throw new Error(`IMAP ${verb} ${folder} failed: ${res.text}`)
    let exists = 0
    for (const t of res.tokens) {
      const m = /^\*\s+(\d+)\s+EXISTS\b/i.exec(t.line)
      if (m) exists = Number(m[1])
    }
    return { uidValidity: parseUidValidity(res.tokens), exists }
  }

  async uidSearch(criteria: string): Promise<number[]> {
    const res = await this.command(`UID SEARCH ${criteria}`)
    if (!res.ok) throw new Error(`IMAP UID SEARCH failed: ${res.text}`)
    return parseSearchTokens(res.tokens)
  }

  async uidFetch(uid: number, items: string): Promise<ImapFetchResult> {
    const res = await this.command(`UID FETCH ${uid} (${items})`)
    if (!res.ok) throw new Error(`IMAP UID FETCH failed: ${res.text}`)
    const out: ImapFetchResult = { uid }
    for (const t of res.tokens) {
      if (!t.line.includes('FETCH') && !t.literal) continue
      const uidMatch = /UID\s+(\d+)/i.exec(t.line)
      if (uidMatch) out.uid = Number(uidMatch[1])
      const sizeMatch = /RFC822\.SIZE\s+(\d+)/i.exec(t.line)
      if (sizeMatch) out.size = Number(sizeMatch[1])
      const dateMatch = /INTERNALDATE\s+"([^"]+)"/i.exec(t.line)
      if (dateMatch) out.internalDate = dateMatch[1]
      if (t.literal) {
        if (/BODY\[HEADER/i.test(t.line)) out.header = t.literal
        else if (/BODY\[\]|RFC822\s*$/i.test(t.line)) out.raw = t.literal
        else if (/BODY\[/i.test(t.line)) out.raw = t.literal
      }
    }
    return out
  }

  async list(): Promise<string[]> {
    const res = await this.command('LIST "" "*"')
    if (!res.ok) throw new Error(`IMAP LIST failed: ${res.text}`)
    const folders: string[] = []
    for (const t of res.tokens) {
      const m = /^\*\s+LIST\s+\([^)]*\)\s+(?:"[^"]*"|NIL)\s+(.*)$/i.exec(t.line)
      if (!m) continue
      let name = m[1]!.trim()
      if (name.startsWith('"') && name.endsWith('"')) name = name.slice(1, -1).replace(/\\(.)/g, '$1')
      if (name !== '') folders.push(name)
    }
    return folders
  }

  async noop(): Promise<void> {
    const res = await this.command('NOOP')
    if (!res.ok) throw new Error(`IMAP NOOP failed: ${res.text}`)
  }

  async logout(): Promise<void> {
    try {
      await this.command('LOGOUT')
    } catch {
      /* 断开时忽略 */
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
