import { describe, it, expect } from 'vitest'
import { normalizeQqMarkdown } from '../src/im/qq-markdown.js'

describe('QQ Markdown 规范化（列表空行 / 嵌套缩进 / 围栏保护）', () => {
  it('普通文本后紧跟列表 ⇒ 插入空行', () => {
    expect(normalizeQqMarkdown('说明：\n- 第一条\n- 第二条')).toBe('说明：\n\n- 第一条\n- 第二条')
    expect(normalizeQqMarkdown('结果如下\n1. 一\n2. 二\n后续')).toBe('结果如下\n\n1. 一\n2. 二\n后续')
  })

  it('标题/已有空行/列表接列表/引用后 ⇒ 不重复插空行', () => {
    expect(normalizeQqMarkdown('# 标题\n- 项')).toBe('# 标题\n- 项')
    expect(normalizeQqMarkdown('说明：\n\n- 项')).toBe('说明：\n\n- 项')
    expect(normalizeQqMarkdown('- a\n- b')).toBe('- a\n- b')
    expect(normalizeQqMarkdown('> 引用\n- 项')).toBe('> 引用\n- 项')
  })

  it('嵌套列表缩进补齐到 4 的倍数', () => {
    expect(normalizeQqMarkdown('- 一层\n  - 二层')).toBe('- 一层\n    - 二层')
    expect(normalizeQqMarkdown('- 一层\n       - 深')).toBe('- 一层\n        - 深')
  })

  it('代码围栏内的列表行原样保留（不改写示例内容）', () => {
    const input = '说明：\n```\n- 示例\n  - 嵌套\n```\n- 真实列表'
    expect(normalizeQqMarkdown(input)).toBe('说明：\n```\n- 示例\n  - 嵌套\n```\n\n- 真实列表')
  })

  it('CRLF 归一为 LF；重复调用结果不变（幂等）', () => {
    const normalized = normalizeQqMarkdown('说明：\r\n- a\r\n')
    expect(normalized).toBe('说明：\n\n- a\n')
    expect(normalizeQqMarkdown(normalized)).toBe(normalized)
  })
})
