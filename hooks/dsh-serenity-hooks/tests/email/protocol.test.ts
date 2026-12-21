import { describe, it, expect } from 'vitest'
import net from 'node:net'
import { ImapClient } from '../../src/email/imap.js'
import { SmtpClient } from '../../src/email/smtp.js'
import { refreshOAuth2Token, xoauth2Sasl } from '../../src/email/oauth2.js'

function listen(server: net.Server): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as net.AddressInfo
      resolve(addr.port)
    })
  })
}

function startImapFake(): Promise<{ server: net.Server; port: number; commands: string[] }> {
  const commands: string[] = []
  const server = net.createServer((socket) => {
    socket.write('* OK fake IMAP ready\r\n')
    let buf = ''
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf-8')
      for (;;) {
        const idx = buf.indexOf('\r\n')
        if (idx < 0) break
        const line = buf.slice(0, idx)
        buf = buf.slice(idx + 2)
        commands.push(line)
        const m = /^(\S+)\s+(.*)$/.exec(line)
        if (!m) continue
        const [, tag, cmd] = m
        if (/^ID\b/i.test(cmd!)) socket.write(`${tag} OK ID completed\r\n`)
        else if (/^LOGIN\b/i.test(cmd!)) socket.write(`${tag} OK LOGIN completed\r\n`)
        else if (/^EXAMINE\b/i.test(cmd!)) socket.write(`* 2 EXISTS\r\n* OK [UIDVALIDITY 12345] UIDs\r\n${tag} OK [READ-ONLY] EXAMINE completed\r\n`)
        else if (/^UID SEARCH/i.test(cmd!)) socket.write(`* SEARCH 6 7\r\n${tag} OK SEARCH completed\r\n`)
        else if (/^UID FETCH/i.test(cmd!)) {
          const uid = /UID FETCH (\d+)/i.exec(cmd!)?.[1] ?? '6'
          const body = 'hello'
          socket.write(`* 1 FETCH (UID ${uid} INTERNALDATE "21-Dec-2026 10:00:00 +0800" RFC822.SIZE ${body.length} BODY[] {${body.length}}\r\n${body})\r\n${tag} OK FETCH completed\r\n`)
        } else if (/^LIST\b/i.test(cmd!)) socket.write(`* LIST (\\HasNoChildren) "/" "INBOX"\r\n${tag} OK LIST completed\r\n`)
        else if (/^NOOP\b/i.test(cmd!)) socket.write(`${tag} OK NOOP completed\r\n`)
        else if (/^LOGOUT\b/i.test(cmd!)) {
          socket.write(`* BYE bye\r\n${tag} OK LOGOUT completed\r\n`)
          socket.end()
        } else if (/^CAPABILITY\b/i.test(cmd!)) socket.write(`* CAPABILITY IMAP4rev1 AUTH=XOAUTH2\r\n${tag} OK CAPABILITY completed\r\n`)
        else socket.write(`${tag} BAD unknown command\r\n`)
      }
    })
  })
  return listen(server).then((port) => ({ server, port, commands }))
}

function startSmtpFake(): Promise<{ server: net.Server; port: number; received: string[]; auth: string[] }> {
  const received: string[] = []
  const auth: string[] = []
  const server = net.createServer((socket) => {
    socket.write('220 fake SMTP ready\r\n')
    let buf = ''
    let inData = false
    let dataBuf = ''
    let stage = 0
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf-8')
      for (;;) {
        const idx = buf.indexOf('\r\n')
        if (idx < 0) break
        const line = buf.slice(0, idx)
        buf = buf.slice(idx + 2)
        if (inData) {
          if (line === '.') {
            inData = false
            received.push(dataBuf)
            dataBuf = ''
            socket.write('250 queued\r\n')
          } else {
            dataBuf += `${line}\r\n`
          }
          continue
        }
        if (/^EHLO\b/i.test(line)) socket.write('250-fake\r\n250 AUTH LOGIN\r\n')
        else if (/^AUTH LOGIN/i.test(line)) {
          stage = 1
          socket.write('334 VXNlcm5hbWU6\r\n')
        } else if (stage === 1) {
          auth.push(Buffer.from(line, 'base64').toString())
          stage = 2
          socket.write('334 UGFzc3dvcmQ6\r\n')
        } else if (stage === 2) {
          auth.push(Buffer.from(line, 'base64').toString())
          stage = 0
          socket.write('235 authenticated\r\n')
        } else if (/^MAIL FROM/i.test(line)) socket.write('250 ok\r\n')
        else if (/^RCPT TO/i.test(line)) socket.write('250 ok\r\n')
        else if (/^DATA/i.test(line)) {
          inData = true
          socket.write('354 end with .\r\n')
        } else if (/^QUIT/i.test(line)) {
          socket.write('221 bye\r\n')
          socket.end()
        } else socket.write('250 ok\r\n')
      }
    })
  })
  return listen(server).then((port) => ({ server, port, received, auth }))
}

describe('email/imap 客户端', () => {
  it('connect → ID/LOGIN → EXAMINE(UIDVALIDITY) → UID SEARCH → UID FETCH(含 literal) → LIST → LOGOUT', async () => {
    const fake = await startImapFake()
    try {
      const c = new ImapClient({ host: '127.0.0.1', port: fake.port, security: 'none' })
      await c.connect()
      await c.login({ kind: 'password', username: 'u@x.com', password: 'secret' })
      const sel = await c.select('INBOX', true)
      expect(sel).toEqual({ uidValidity: '12345', exists: 2 })
      expect(await c.uidSearch('UID 5:*')).toEqual([6, 7])
      const fetched = await c.uidFetch(6, 'UID INTERNALDATE RFC822.SIZE BODY.PEEK[]')
      expect(fetched.uid).toBe(6)
      expect(fetched.raw?.toString()).toBe('hello')
      expect(fetched.size).toBe(5)
      expect(await c.list()).toEqual(['INBOX'])
      expect(await c.capability()).toContain('IMAP4rev1')
      await c.noop()
      await c.logout()
      expect(fake.commands.some((l) => l.includes('LOGIN "u@x.com" "secret"'))).toBe(true)
    } finally {
      await new Promise<void>((r) => fake.server.close(() => r()))
    }
  })

  it('连接被拒/命令失败 ⇒ 抛错', async () => {
    const c = new ImapClient({ host: '127.0.0.1', port: 1, security: 'none' }, { timeoutMs: 500 })
    await expect(c.connect()).rejects.toThrow()
  })
})

describe('email/smtp 客户端', () => {
  it('EHLO → AUTH LOGIN → MAIL/RCPT/DATA → QUIT，原始邮件含主题与正文', async () => {
    const fake = await startSmtpFake()
    try {
      const c = new SmtpClient({ host: '127.0.0.1', port: fake.port, security: 'none' })
      await c.sendMail({
        from: { name: '宁静号', address: 'me@qq.com' },
        to: [{ address: 'boss@example.com' }],
        subject: '报告',
        text: '正文',
        messageId: '<m@qq.com>',
        attachments: [{ name: 'a.txt', contentType: 'text/plain', data: Buffer.from('att') }],
      }, { kind: 'password', username: 'me@qq.com', password: 'code' })
      expect(fake.auth).toEqual(['me@qq.com', 'code'])
      expect(fake.received).toHaveLength(1)
      expect(fake.received[0]).toContain('To: boss@example.com')
      expect(fake.received[0]).toContain('multipart/mixed')
      expect(fake.received[0]).toContain('a.txt')
    } finally {
      await new Promise<void>((r) => fake.server.close(() => r()))
    }
  })

  it('verify(auth) 登录成功；端口不可达抛错', async () => {
    const fake = await startSmtpFake()
    try {
      const c = new SmtpClient({ host: '127.0.0.1', port: fake.port, security: 'none' })
      await c.verify({ kind: 'password', username: 'u', password: 'p' })
      expect(fake.auth).toEqual(['u', 'p'])
    } finally {
      await new Promise<void>((r) => fake.server.close(() => r()))
    }
    const bad = new SmtpClient({ host: '127.0.0.1', port: 1, security: 'none' }, { timeoutMs: 500 })
    await expect(bad.connect()).rejects.toThrow()
  })
})

describe('email/oauth2', () => {
  it('refresh token 交换成功；错误响应/缺 token/缺 endpoint 抛错', async () => {
    const okFetch = (async () => new Response(JSON.stringify({ access_token: 'at', expires_in: 3600, token_type: 'Bearer' }), { status: 200 })) as unknown as typeof fetch
    const token = await refreshOAuth2Token({ kind: 'oauth2', username: 'u', clientId: 'c', refreshToken: 'r', tokenEndpoint: 'https://example.com/token' }, okFetch)
    expect(token).toEqual({ accessToken: 'at', expiresIn: 3600, tokenType: 'Bearer' })
    expect(xoauth2Sasl('u', 'at')).toBe(Buffer.from('user=u\u0001auth=Bearer at\u0001\u0001').toString('base64'))
    const badFetch = (async () => new Response('nope', { status: 400 })) as unknown as typeof fetch
    await expect(refreshOAuth2Token({ kind: 'oauth2', username: 'u', clientId: 'c', refreshToken: 'r', tokenEndpoint: 'https://example.com/token' }, badFetch)).rejects.toThrow('oauth2 token endpoint 400')
    const noTokenFetch = (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch
    await expect(refreshOAuth2Token({ kind: 'oauth2', username: 'u', clientId: 'c', refreshToken: 'r', tokenEndpoint: 'https://example.com/token' }, noTokenFetch)).rejects.toThrow('missing access_token')
    await expect(refreshOAuth2Token({ kind: 'oauth2', username: 'u', clientId: 'c', refreshToken: 'r' }, okFetch)).rejects.toThrow('tokenEndpoint')
  })
})
