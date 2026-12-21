import { describe, it, expect } from 'vitest'
import {
  buildMessage,
  decodeHeaderValue,
  encodeHeaderWord,
  htmlToText,
  parseAddress,
  parseAddressList,
  parseMessage,
} from '../../src/email/mime.js'

function makeRaw(parts: { headers: string; body: string }): string {
  return `${parts.headers}\r\n\r\n${parts.body}`
}

describe('email/mime', () => {
  it('RFC2047 头编码/解码：非 ASCII 往返，ASCII 原样', () => {
    expect(encodeHeaderWord('Hello')).toBe('Hello')
    const encoded = encodeHeaderWord('发票 通知')
    expect(encoded).toContain('=?UTF-8?B?')
    expect(decodeHeaderValue(encoded)).toBe('发票 通知')
    expect(decodeHeaderValue('=?UTF-8?Q?caf=C3=A9?=')).toBe('café')
    expect(decodeHeaderValue('=?ISO-8859-1?B?Y2Fm6Q==?=')).toContain('caf')
  })

  it('地址解析：显示名/裸地址/引号/列表/非法项', () => {
    expect(parseAddress('Boss <boss@example.com>')).toEqual({ name: 'Boss', address: 'boss@example.com' })
    expect(parseAddress('"Doe, John" <john@example.com>')).toEqual({ name: 'Doe, John', address: 'john@example.com' })
    expect(parseAddress('bare@example.com')).toEqual({ address: 'bare@example.com' })
    expect(parseAddress('not-an-address')).toBeNull()
    expect(parseAddress('')).toBeNull()
    expect(parseAddressList('A <a@x.com>, "B, C" <b@x.com>, bad')).toEqual([
      { name: 'A', address: 'a@x.com' },
      { name: 'B, C', address: 'b@x.com' },
    ])
    expect(parseAddressList(undefined)).toEqual([])
  })

  it('HTML→纯文本：去脚本/样式、块换行、实体解码', () => {
    const text = htmlToText('<html><style>x{}</style><body><p>Hello &amp; hi</p><script>bad()</script><div>line2</div></body></html>')
    expect(text).toContain('Hello & hi')
    expect(text).toContain('line2')
    expect(text).not.toContain('bad()')
    expect(text).not.toContain('<p>')
  })

  it('解析 multipart 邮件：正文 + base64 附件 + 引用头 + delivered-to', () => {
    const att = Buffer.from('pdf-bytes').toString('base64')
    const raw = makeRaw({
      headers: [
        'From: Boss <boss@example.com>',
        'To: me@example.com',
        'Cc: cc@example.com',
        'Subject: =?UTF-8?B?5Y+R56Wo?=',
        'Message-ID: <m1@example.com>',
        'In-Reply-To: <m0@example.com>',
        'References: <m0@example.com> <m-1@example.com>',
        'Delivered-To: me@example.com',
        'Date: Mon, 21 Dec 2026 10:00:00 +0800',
        'MIME-Version: 1.0',
        'Content-Type: multipart/mixed; boundary="b1"',
      ].join('\r\n'),
      body: [
        '--b1',
        'Content-Type: text/plain; charset=utf-8',
        'Content-Transfer-Encoding: quoted-printable',
        '',
        'Hello =E5=8F=91=E7=A5=A8',
        '--b1',
        'Content-Type: application/pdf; name="a.pdf"',
        'Content-Disposition: attachment; filename="a.pdf"',
        'Content-Transfer-Encoding: base64',
        '',
        att,
        '--b1--',
      ].join('\r\n'),
    })
    const parsed = parseMessage(raw)
    expect(parsed.subject).toBe('发票')
    expect(parsed.from).toEqual({ name: 'Boss', address: 'boss@example.com' })
    expect(parsed.to[0]?.address).toBe('me@example.com')
    expect(parsed.cc[0]?.address).toBe('cc@example.com')
    expect(parsed.deliveredTo).toEqual(['me@example.com'])
    expect(parsed.messageId).toBe('<m1@example.com>')
    expect(parsed.inReplyTo).toBe('<m0@example.com>')
    expect(parsed.references).toEqual(['<m0@example.com>', '<m-1@example.com>'])
    expect(parsed.text).toContain('Hello 发票')
    expect(parsed.attachments).toHaveLength(1)
    expect(parsed.attachments[0]!.name).toBe('a.pdf')
    expect(parsed.attachments[0]!.data.toString()).toBe('pdf-bytes')
  })

  it('无 text/plain 时用 HTML 转纯文本；解析失败容错（无分隔/坏 base64）', () => {
    const raw = makeRaw({
      headers: 'From: a@x.com\r\nSubject: html\r\nContent-Type: text/html; charset=utf-8',
      body: '<p>Only <b>HTML</b></p>',
    })
    const parsed = parseMessage(raw)
    expect(parsed.text).toBe('Only HTML')
    const noBody = parseMessage('From: a@x.com\r\nSubject: empty')
    expect(noBody.text).toBe('')
    expect(noBody.from?.address).toBe('a@x.com')
  })

  it('buildMessage：单文本/带附件，线程头、origin、Bcc 不进头、base64 正文可回读', () => {
    const msg = buildMessage({
      from: { name: '宁静号', address: 'me@example.com' },
      to: [{ address: 'boss@example.com' }],
      cc: [{ address: 'cc@example.com' }],
      bcc: [{ address: 'secret@example.com' }],
      subject: 'Re: 发票',
      text: '你好\n世界',
      messageId: '<new@example.com>',
      inReplyTo: '<old@example.com>',
      references: ['<old@example.com>'],
      origin: 'ccc=home-serenity;trajectory=S142;account=qq-main',
    })
    expect(msg).toContain('In-Reply-To: <old@example.com>')
    expect(msg).toContain('References: <old@example.com>')
    expect(msg).toContain('X-Serenity-Origin: ccc=home-serenity;trajectory=S142;account=qq-main')
    expect(msg).not.toContain('secret@example.com')
    expect(msg).toContain('Subject: =?UTF-8?B?')
    const parsed = parseMessage(msg)
    expect(parsed.text).toBe('你好\n世界')
    expect(parsed.from?.name).toBe('宁静号')
    expect(parsed.messageId).toBe('<new@example.com>')

    const withAtt = buildMessage({
      from: { address: 'me@example.com' },
      to: [{ address: 'boss@example.com' }],
      subject: 'report',
      text: 'see attached',
      messageId: '<m@example.com>',
      attachments: [{ name: 'r.txt', contentType: 'text/plain', data: Buffer.from('data') }],
    })
    expect(withAtt).toContain('multipart/mixed')
    const parsedAtt = parseMessage(withAtt)
    expect(parsedAtt.text).toBe('see attached')
    expect(parsedAtt.attachments[0]?.name).toBe('r.txt')
    expect(parsedAtt.attachments[0]?.data.toString()).toBe('data')
  })
})
