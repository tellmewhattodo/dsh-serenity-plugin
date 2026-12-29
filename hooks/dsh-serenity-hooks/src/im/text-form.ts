/**
 * im/text-form.ts — 每个 IM 渠道的文本形态（owner 2026-12-22 经 zhaocai-xingzai 令）。
 *
 * 微信不支持 Markdown、也不渲染换行；QQ 两者都支持。⇒ im-bridge 按**轨迹绑定的渠道**
 * 呈现不同形态：给模型的每轮回复提示写明该渠道的形态，出站也按渠道规范化。
 * 未知渠道按最保守形态（单行纯文本）处理——宁可多压平，不让对方收到看不懂的符号。
 */

/** 给模型看的回复形态要求（一行；拼进每轮出站标记与打回文案） */
export function imReplyFormHint(channel: string): string {
  if (channel === 'qq') {
    return 'Reply form (QQ): Markdown and line breaks are supported (headings, lists, bold, links); '
      + 'use --text-file for long or multi-line replies, or --plain to force plain text.'
  }
  if (channel === 'feishu') {
    return 'Reply form (Feishu): plain text with line breaks; Markdown syntax is stripped before sending '
      + '— write plain text, use --text-file for long or multi-line replies.'
  }
  return 'Reply form (WeChat): one line of plain text only — no Markdown syntax and no line breaks; '
    + 'the bridge strips Markdown and joins line breaks with spaces.'
}

/** 换行压成单行（去空行、每行 trim、单空格连接）；微信侧出站用 */
export function flattenLineBreaks(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .join(' ')
}
