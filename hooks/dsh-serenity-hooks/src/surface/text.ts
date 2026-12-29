/**
 * surface/text.ts — 输出文本清洗（**纯函数，零 listener、零宿主依赖**，可独立单测）
 *
 * 唯一生产出口 = `stripThink`（`im/inbound-event.ts`：微信桥回复前剥掉 ` thinking` 块）。
 * 曾同址的 markdown 渲染 / JSC JSON 转义 / HTML 转义只服务已退役的 3099 调试页，
 * 2026-12-29 随调试页一并删除（生产零调用）。
 */

/**
 * 剥离 ` thinking…</think>` 块（v1.27.1，微信桥用户反馈："过微信桥回复给用户的消息，
 * 要去掉 think 标签，用户不应看到"）。用状态机提取（v1.26.8，弃正则）后**只保留正文**
 * （占位符替换为空，think 内容丢弃），未闭合 think 优雅截断。
 */
export function stripThink(raw: string): string {
  const { body } = extractThinkBlocks(raw)
  return body.replace(/\u0001T(\d+)\u0001/g, '')
}

/**
 * 提取 ` thinking…</think>` 块（v1.26.8：**状态机扫描，弃正则**——用户批评"老用正则不是个办法"）。
 *
 * 逐字符扫描识别开/闭标签（大小写不敏感；`<think ...>` 允许属性变体；`</think >` 允许尾随空格），
 * 不依赖正则回溯，天然处理：
 *  - **嵌套 ` thinking`**（内层按内容处理，不递归——DeepSeek think 不会嵌套）
 *  - **未闭合 ` thinking`**（优雅截断：剩余全部作为 think 内容，不泄漏标记）
 *  - **占位符冲突**（用 \u0001T<idx>\u0001——ASCII 控制字符，正文几乎不可能出现）
 *
 * @returns body（占位符替换后的正文）+ thinks（提取的 think 内容数组，保序）
 */
function extractThinkBlocks(raw: string): { body: string; thinks: string[] } {
  const thinks: string[] = []
  const parts: string[] = []
  let i = 0
  while (i < raw.length) {
    const openTag = matchOpenThink(raw, i) // { tagStart, contentStart } 或 null
    if (!openTag) break
    parts.push(raw.slice(i, openTag.tagStart)) // 开标签前正文
    const closeTag = matchCloseThink(raw, openTag.contentStart) // 闭合标签起点或 -1
    if (closeTag < 0) {
      // 未闭合：剩余全部作为 think 内容（不泄漏标记）
      const inner = raw.slice(openTag.contentStart)
      thinks.push(inner.trim())
      parts.push(`\u0001T${thinks.length - 1}\u0001`)
      i = raw.length
      break
    }
    const inner = raw.slice(openTag.contentStart, closeTag)
    thinks.push(inner.trim())
    parts.push(`\u0001T${thinks.length - 1}\u0001`)
    // 跳到闭合标签的 `>` 之后（处理 `</think>` 与 `</think >` 变体）
    let j = closeTag + 7 // `</think` 后
    while (j < raw.length && (raw[j] === ' ' || raw[j] === '\t' || raw[j] === '\n' || raw[j] === '\r')) j++
    i = raw[j] === '>' ? j + 1 : closeTag + 8
  }
  if (i < raw.length) parts.push(raw.slice(i)) // 尾部正文
  return { body: parts.join(''), thinks }
}

/** 从 from 起找 `<think` 开标签（大小写不敏感，允许属性）；返回标签起点与内容起点，或 null */
function matchOpenThink(s: string, from: number): { tagStart: number; contentStart: number } | null {
  for (let i = from; i <= s.length - 7; i++) {
    if (s[i] !== '<' || (s[i + 1] !== 't' && s[i + 1] !== 'T')) continue
    if (s.slice(i + 1, i + 6).toLowerCase() !== 'think') continue // `<think`：t 在 i+1，5 字符到 i+5
    const after = s[i + 6]
    if (after === '>') return { tagStart: i, contentStart: i + 7 } // ` thinking` 内容起点
    if (after === ' ' || after === '\t' || after === '\n' || after === '\r') {
      // `<think attr...>`：跳到 `>` 后
      const gt = s.indexOf('>', i + 7)
      if (gt < 0) return null // 无 `>`，非合法标签
      return { tagStart: i, contentStart: gt + 1 }
    }
  }
  return null
}

/** 从 contentStart 起找 `</think>` 闭合标签（大小写不敏感，允许 `</think >` 尾随空格）；返回闭合标签起点或 -1 */
function matchCloseThink(s: string, contentStart: number): number {
  for (let i = contentStart; i <= s.length - 8; i++) {
    if (s[i] !== '<' || s[i + 1] !== '/') continue
    if (s.slice(i + 2, i + 7).toLowerCase() !== 'think') continue // `</think`：t 在 i+2，5 字符到 i+6
    const after = s[i + 7]
    if (after === '>') return i
    if (after === ' ' || after === '\t' || after === '\n' || after === '\r') {
      // `</think >`：跳过空白到 `>`
      let j = i + 8
      while (j < s.length && (s[j] === ' ' || s[j] === '\t' || s[j] === '\n' || s[j] === '\r')) j++
      if (s[j] === '>') return i
    }
  }
  return -1
}
