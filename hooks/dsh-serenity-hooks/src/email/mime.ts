/**
 * email/mime.ts — RFC 5322/2045/2047 的最小完整编解码（无第三方依赖）。
 *
 * 只实现 email-bridge 用得到的部分：地址/头部编码、multipart 树、base64/QP、HTML→纯文本、附件抽取。
 * 刻意不做 HTML 渲染、PGP/S/MIME、日历等（设计稿 §2.2）。
 */

import type { EmailAddress, OutgoingEmailInput, ParsedEmail, EmailAttachment } from './types.js'

const CRLF = '\r\n'

export function encodeHeaderWord(value: string): string {
  if (/^[\x20-\x7e]*$/.test(value)) return value
  const bytes = Buffer.from(value, 'utf-8')
  const words: string[] = []
  const chunk = 42
  for (let i = 0; i < bytes.length; i += chunk) {
    words.push(`=?UTF-8?B?${bytes.subarray(i, i + chunk).toString('base64')}?=`)
  }
  return words.join(CRLF + ' ')
}

function decodeCharset(bytes: Buffer, charset: string): string {
  const cs = charset.trim().toLowerCase() || 'utf-8'
  try {
    return new TextDecoder(cs).decode(bytes)
  } catch {
    return bytes.toString('utf-8')
  }
}

export function decodeHeaderValue(value: string): string {
  const decoded = value.replace(/=\?([^?]+)\?([BbQq])\?([^?]*)\?=/g, (_m, charset: string, enc: string, text: string) => {
    if (enc.toLowerCase() === 'b') {
      try {
        return decodeCharset(Buffer.from(text, 'base64'), charset)
      } catch {
        return text
      }
    }
    const bytes: number[] = []
    const s = text.replace(/_/g, ' ')
    for (let i = 0; i < s.length; i += 1) {
      if (s[i] === '=' && i + 2 < s.length) {
        const hex = s.slice(i + 1, i + 3)
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          bytes.push(parseInt(hex, 16))
          i += 2
          continue
        }
      }
      bytes.push(s.charCodeAt(i))
    }
    return decodeCharset(Buffer.from(bytes), charset)
  })
  // RFC 2047: whitespace between adjacent encoded words is not part of the value
  return decoded.replace(/\?=\s+=\?/g, '?==?')
}

export function splitHeadersBody(raw: string): { headerText: string; body: string } {
  const text = raw.replace(/\r\n/g, '\n')
  const idx = text.indexOf('\n\n')
  if (idx < 0) return { headerText: text, body: '' }
  return { headerText: text.slice(0, idx), body: text.slice(idx + 2) }
}

export function parseHeaders(headerText: string): Array<[string, string]> {
  const out: Array<[string, string]> = []
  const lines = headerText.split(/\r?\n/)
  let current: [string, string] | null = null
  for (const line of lines) {
    if (/^[ \t]/.test(line) && current) {
      current[1] += ` ${line.trim()}`
      continue
    }
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    if (current) out.push(current)
    current = [line.slice(0, idx).trim().toLowerCase(), line.slice(idx + 1).trim()]
  }
  if (current) out.push(current)
  return out
}

export function headerMap(raw: string): Map<string, string> {
  const map = new Map<string, string>()
  for (const [k, v] of parseHeaders(splitHeadersBody(raw).headerText)) {
    if (!map.has(k)) map.set(k, v)
  }
  return map
}

export function parseAddress(input: string): EmailAddress | null {
  const s = input.trim()
  if (s === '') return null
  const angle = /^(.*)<([^<>]+)>$/.exec(s)
  if (angle) {
    const name = angle[1]!.trim().replace(/^"|"$/g, '')
    const address = angle[2]!.trim()
    if (!address.includes('@')) return null
    return { address, ...(name === '' ? {} : { name: decodeHeaderValue(name) }) }
  }
  const bare = s.replace(/^"|"$/g, '').trim()
  return bare.includes('@') ? { address: bare } : null
}

export function parseAddressList(input: string | undefined): EmailAddress[] {
  if (!input) return []
  const parts: string[] = []
  let cur = ''
  let quote = false
  let angle = false
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!
    if (ch === '"') quote = !quote
    else if (ch === '<') angle = true
    else if (ch === '>') angle = false
    if (ch === ',' && !quote && !angle) {
      parts.push(cur)
      cur = ''
      continue
    }
    cur += ch
  }
  if (cur.trim() !== '') parts.push(cur)
  return parts.map((p) => parseAddress(p)).filter((a): a is EmailAddress => a !== null)
}

export function formatAddress(a: EmailAddress): string {
  if (!a.name) return a.address
  const name = /^[\x20-\x7e]*$/.test(a.name) && !/[()<>@,;:\\".[\]]/.test(a.name)
    ? a.name
    : encodeHeaderWord(a.name)
  return `${name} <${a.address}>`
}

function parseParams(value: string): { main: string; params: Record<string, string> } {
  const parts: string[] = []
  let cur = ''
  let quote = false
  for (const ch of value) {
    if (ch === '"') quote = !quote
    if (ch === ';' && !quote) {
      parts.push(cur)
      cur = ''
    } else cur += ch
  }
  parts.push(cur)
  const main = (parts.shift() ?? '').trim().toLowerCase()
  const params: Record<string, string> = {}
  for (const p of parts) {
    const idx = p.indexOf('=')
    if (idx <= 0) continue
    const key = p.slice(0, idx).trim().toLowerCase()
    let val = p.slice(idx + 1).trim()
    if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1).replace(/\\(.)/g, '$1')
    params[key] = decodeHeaderValue(val)
  }
  return { main, params }
}

function decodeTransfer(body: string, encoding: string): Buffer {
  const enc = encoding.trim().toLowerCase()
  if (enc === 'base64') {
    return Buffer.from(body.replace(/[^A-Za-z0-9+/=]/g, ''), 'base64')
  }
  if (enc === 'quoted-printable') {
    const bytes: number[] = []
    const text = body.replace(/=\r?\n/g, '')
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i]!
      if (ch === '=' && i + 2 < text.length) {
        const hex = text.slice(i + 1, i + 3)
        if (/^[0-9a-fA-F]{2}$/.test(hex)) {
          bytes.push(parseInt(hex, 16))
          i += 2
          continue
        }
      }
      const code = ch.charCodeAt(0)
      if (code < 128) bytes.push(code)
      else for (const b of Buffer.from(ch, 'utf-8')) bytes.push(b)
    }
    return Buffer.from(bytes)
  }
  return Buffer.from(body, 'utf-8')
}

export function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s+/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function splitMultipart(body: string, boundary: string): string[] {
  const marker = `--${boundary}`
  const parts: string[] = []
  const lines = body.split(/\r?\n/)
  let current: string[] | null = null
  for (const line of lines) {
    if (line.trim() === marker || line.trim() === `${marker}--`) {
      if (current) parts.push(current.join('\r\n'))
      if (line.trim() === `${marker}--`) {
        current = null
        break
      }
      current = []
      continue
    }
    if (current) current.push(line)
  }
  if (current) parts.push(current.join('\r\n'))
  return parts
}

function decodeDispositionFilename(params: Record<string, string>): string | undefined {
  if (params['filename*']) {
    const m = /^([^']*)'[^']*'(.*)$/.exec(params['filename*']!)
    if (m) {
      try {
        return decodeURIComponent(m[2]!)
      } catch {
        return params['filename*']
      }
    }
  }
  return params.filename ?? params.name
}

export function parseMessage(raw: string): ParsedEmail {
  const headers = headerMap(raw)
  const { body } = splitHeadersBody(raw)
  const fromList = parseAddressList(headers.get('from'))
  const references = (headers.get('references') ?? '')
    .split(/\s+/)
    .map((s) => s.trim())
    .filter((s) => s !== '')
  const deliveredTo = (headers.get('delivered-to') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '')
    .map((s) => parseAddress(s)?.address ?? s)
  const result: ParsedEmail = {
    ...(headers.get('message-id') ? { messageId: headers.get('message-id')!.trim() } : {}),
    ...(headers.get('in-reply-to') ? { inReplyTo: headers.get('in-reply-to')!.trim() } : {}),
    references,
    subject: decodeHeaderValue(headers.get('subject') ?? ''),
    from: fromList[0] ?? null,
    to: parseAddressList(headers.get('to')),
    cc: parseAddressList(headers.get('cc')),
    deliveredTo,
    ...(headers.get('date') ? { date: headers.get('date')!.trim() } : {}),
    text: '',
    attachments: [],
  }

  let plainText = ''
  let htmlText = ''
  const walk = (rawPart: string, depth: number): void => {
    if (depth > 8) return
    const h = headerMap(rawPart)
    const { body: partBody } = splitHeadersBody(rawPart)
    const ct = parseParams(h.get('content-type') ?? 'text/plain')
    const disp = parseParams(h.get('content-disposition') ?? '')
    const filename = decodeDispositionFilename({ ...ct.params, ...disp.params })
    const encoding = h.get('content-transfer-encoding') ?? ''
    if (ct.main.startsWith('multipart/') && ct.params.boundary) {
      for (const part of splitMultipart(partBody, ct.params.boundary)) walk(part, depth + 1)
      return
    }
    const data = decodeTransfer(partBody, encoding)
    if (disp.main === 'attachment' || filename) {
      result.attachments.push({
        name: filename ?? 'attachment.bin',
        ...(ct.main ? { contentType: ct.main } : {}),
        size: data.length,
        data,
      })
      return
    }
    if (ct.main === 'text/plain' && plainText === '') {
      plainText = decodeCharset(data, ct.params.charset ?? 'utf-8')
    } else if (ct.main === 'text/html' && htmlText === '') {
      htmlText = decodeCharset(data, ct.params.charset ?? 'utf-8')
    }
  }
  walk(raw, 0)
  result.text = plainText.trim() !== '' ? plainText : htmlToText(htmlText)
  return result
}

function base64Lines(buf: Buffer): string {
  const s = buf.toString('base64')
  const lines: string[] = []
  for (let i = 0; i < s.length; i += 76) lines.push(s.slice(i, i + 76))
  return lines.join(CRLF)
}

function headerLine(name: string, value: string): string {
  return `${name}: ${value}`
}

export function buildMessage(input: OutgoingEmailInput): string {
  const lines: string[] = []
  lines.push(headerLine('From', formatAddress(input.from)))
  lines.push(headerLine('To', input.to.map(formatAddress).join(', ')))
  if (input.cc && input.cc.length > 0) lines.push(headerLine('Cc', input.cc.map(formatAddress).join(', ')))
  lines.push(headerLine('Subject', encodeHeaderWord(input.subject)))
  lines.push(headerLine('Date', new Date().toUTCString()))
  lines.push(headerLine('Message-ID', input.messageId))
  if (input.inReplyTo) lines.push(headerLine('In-Reply-To', input.inReplyTo))
  if (input.references && input.references.length > 0) lines.push(headerLine('References', input.references.join(' ')))
  if (input.origin) lines.push(headerLine('X-Serenity-Origin', input.origin))
  lines.push(headerLine('MIME-Version', '1.0'))

  const bodyPart = [
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: base64',
    '',
    base64Lines(Buffer.from(input.text, 'utf-8')),
  ].join(CRLF)

  if (!input.attachments || input.attachments.length === 0) {
    lines.push('Content-Type: text/plain; charset=utf-8')
    lines.push('Content-Transfer-Encoding: base64')
    lines.push('')
    lines.push(base64Lines(Buffer.from(input.text, 'utf-8')))
    return lines.join(CRLF)
  }

  const boundary = `----=_serenity_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`
  lines.push(`Content-Type: multipart/mixed; boundary="${boundary}"`)
  lines.push('')
  lines.push(`--${boundary}`)
  lines.push(bodyPart)
  for (const att of input.attachments) {
    lines.push(`--${boundary}`)
    lines.push(`Content-Type: ${att.contentType ?? 'application/octet-stream'}; name="${encodeHeaderWord(att.name)}"`)
    lines.push(`Content-Disposition: attachment; filename="${encodeHeaderWord(att.name)}"`)
    lines.push('Content-Transfer-Encoding: base64')
    lines.push('')
    lines.push(base64Lines(att.data))
  }
  lines.push(`--${boundary}--`)
  return lines.join(CRLF)
}
