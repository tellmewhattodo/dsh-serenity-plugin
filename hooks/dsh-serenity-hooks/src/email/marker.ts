/**
 * email/marker.ts — 邮件桥机制标记与回复命令模板（协议常量，单一真相源）。
 */

export const EMAIL_MANUAL_OUTPUT_MARKER = '[serenity:email-manual-output]'

export const EMAIL_INBOUND_MARKER = '[serenity:email-inbound]'

export const EMAIL_TEXT_MAX_CHARS = 32_000

function truncate(text: string, max: number): string {
  if (text.length <= max) return text
  return `${text.slice(0, max)}\n\n（正文超过 ${max} 字符，已截断）`
}

function oneLine(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim()
}

export function emailReplyCommand(input: {
  accountId: string
  to: string
  subject: string
  messageId?: string
}): string {
  const subject = oneLine(input.subject).startsWith('Re:') ? oneLine(input.subject) : `Re: ${oneLine(input.subject)}`
  const parts = [
    'email-bridge send',
    `--account ${JSON.stringify(input.accountId)}`,
    `--to ${JSON.stringify(input.to)}`,
    `--subject ${JSON.stringify(subject)}`,
    '--body "<reply>"',
  ]
  if (input.messageId) parts.push(`--in-reply-to ${JSON.stringify(input.messageId)}`)
  return parts.join(' ')
}

export interface InboundTextInput {
  accountId: string
  from: { name?: string; address: string } | null
  to: string[]
  subject: string
  date?: string
  messageId?: string
  text: string
  attachments: Array<{ name: string; size: number; relPath: string }>
  degradedNotes?: string[]
}

export function buildInboundEmailText(input: InboundTextInput): string {
  const from = input.from
    ? (input.from.name ? `${input.from.name} <${input.from.address}>` : input.from.address)
    : '(unknown sender)'
  const lines: string[] = [
    EMAIL_INBOUND_MARKER,
    `From: ${from}`,
    `To: ${input.to.join(', ')}`,
    `Subject: ${input.subject}`,
    ...(input.date ? [`Date: ${input.date}`] : []),
    ...(input.messageId ? [`Message-ID: ${input.messageId}`] : []),
    `Account: ${input.accountId}`,
    '',
    truncate(input.text, EMAIL_TEXT_MAX_CHARS),
  ]
  if (input.attachments.length > 0) {
    lines.push('')
    for (const a of input.attachments) {
      lines.push(`附件：${a.name} (${(a.size / 1024 / 1024).toFixed(2)} MB) → ${a.relPath}`)
    }
  }
  if (input.degradedNotes && input.degradedNotes.length > 0) {
    lines.push('')
    lines.push(...input.degradedNotes)
  }
  lines.push('')
  lines.push(EMAIL_MANUAL_OUTPUT_MARKER)
  lines.push(emailReplyCommand({
    accountId: input.accountId,
    to: input.from?.address ?? '',
    subject: input.subject,
    ...(input.messageId ? { messageId: input.messageId } : {}),
  }))
  return lines.join('\n')
}
