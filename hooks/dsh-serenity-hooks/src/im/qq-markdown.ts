/**
 * im/qq-markdown.ts — QQ 原生 Markdown（msg_type=2）的规范化与规则文案。
 *
 * QQ 官方文档的两条硬约束：
 * - 列表前是普通文本时，必须用空行隔开，否则列表无法识别；
 * - 嵌套列表项前面需要空 4 个空格。
 * 这里只做这两类安全修复（代码围栏内原样保留）；其他语法问题交给平台报错回给 LLM。
 */

/** 给 LLM 看的 QQ Markdown 规则摘要（报错文案与手册共用一份）。 */
export const QQ_MARKDOWN_RULES =
  'QQ Markdown supports headings, bold/italic/underline/strikethrough, links, images, '
  + 'ordered/unordered lists, blockquotes, horizontal rules and blank-line breaks. '
  + 'A list after plain text needs a blank line before it; nested list items need a 4-space indent. '
  + 'Tables, code fences and raw HTML are not in QQ\'s documented subset.'

const LIST_ITEM = /^(\s*)([-+*]|\d+[.)])\s+/
const FENCE_LINE = /^\s*(```|~~~)/
const HEADING = /^\s{0,3}#{1,6}\s/
const QUOTE = /^\s*>/
const HR = /^\s*(?:-\s*){3,}$|^\s*(?:\*\s*){3,}$|^\s*(?:_\s*){3,}$/
const TABLE = /^\s*\|.*\|\s*$/

function notPlainLine(line: string): boolean {
  return LIST_ITEM.test(line) || HEADING.test(line) || QUOTE.test(line)
    || HR.test(line) || TABLE.test(line)
}

/**
 * 把 LLM 写出的普通 Markdown 修成 QQ 能识别的形态。
 * 幂等；普通段落、标题、引用、代码围栏内的内容保持原样。
 */
export function normalizeQqMarkdown(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const out: string[] = []
  let inFence = false
  for (const line of lines) {
    if (FENCE_LINE.test(line)) {
      inFence = !inFence
      out.push(line)
      continue
    }
    if (inFence) {
      out.push(line)
      continue
    }
    const match = LIST_ITEM.exec(line)
    if (!match) {
      out.push(line)
      continue
    }
    const indent = match[1]!.length
    const fixedIndent = indent === 0 ? 0 : Math.max(4, Math.ceil(indent / 4) * 4)
    const fixedLine = `${' '.repeat(fixedIndent)}${line.slice(indent)}`
    const previous = out.length === 0 ? '' : out[out.length - 1]!
    if (previous.trim() !== '' && fixedIndent === 0 && !notPlainLine(previous)) out.push('')
    out.push(fixedLine)
  }
  return out.join('\n')
}
