import { describe, it, expect } from 'vitest'
import { imReplyFormHint, flattenLineBreaks } from '../../src/im/text-form.js'
import { markdownToPlainText, weixinOutboundText, sendTextMessage, __setWeixinFetchForTest } from '../../src/im/ilink.js'
import { normalizeQqMarkdown } from '../../src/im/qq-markdown.js'
import { manualOutputMarker } from '../../src/im/inbound-event.js'
import { buildManualOutputRebuke } from '../../src/im/guard.js'

describe('im 渠道文本形态分流（owner 2026-12-22 经 zhaocai-xingzai 令）', () => {
  it('微信形态提示：单行纯文本，无 Markdown、无换行', () => {
    const hint = imReplyFormHint('weixin')
    expect(hint).toContain('Reply form (WeChat)')
    expect(hint).toContain('one line of plain text only')
    expect(hint).toContain('no Markdown')
    expect(hint).toContain('no line breaks')
  })

  it('QQ 形态提示：支持 Markdown 与换行', () => {
    const hint = imReplyFormHint('qq')
    expect(hint).toContain('Reply form (QQ)')
    expect(hint).toContain('Markdown and line breaks are supported')
    expect(hint).not.toContain('Reply form (WeChat)')
  })

  it('flattenLineBreaks：多行压成单行（空行丢弃、行内 trim、单空格连接）', () => {
    expect(flattenLineBreaks('第一行\n第二行')).toBe('第一行 第二行')
    expect(flattenLineBreaks(' a \r\n\r\n b \n c ')).toBe('a b c')
    expect(flattenLineBreaks('单行')).toBe('单行')
  })

  it('weixinOutboundText：去 Markdown 并把换行压成空格', () => {
    expect(weixinOutboundText('# 标题\n**加粗** 文本\n- 一\n- 二')).toBe('标题 加粗 文本 - 一 - 二')
    expect(weixinOutboundText('[链接](http://x)\n`code`')).toBe('链接 code')
  })

  it('微信出站体实际发出的是单行纯文本（sendTextMessage 内生效）', async () => {
    let bodyText = ''
    __setWeixinFetchForTest(async (_input, init) => {
      bodyText = String(init?.body ?? '')
      return new Response(JSON.stringify({ ret: 0 }), { status: 200, headers: { 'content-type': 'application/json' } })
    })
    try {
      await sendTextMessage({ baseUrl: 'https://ilinkai.weixin.qq.com', token: 't', toUserId: 'u@im.wechat', text: '**一**\n二\n\n三' })
    } finally {
      __setWeixinFetchForTest(null)
    }
    const parsed = JSON.parse(bodyText) as { msg: { item_list: Array<{ text_item: { text: string } }> } }
    expect(parsed.msg.item_list[0]!.text_item.text).toBe('一 二 三')
  })

  it('QQ 侧仍保留 Markdown 与换行（正控）', () => {
    const md = '**加粗**\n\n- 一\n- 二'
    expect(normalizeQqMarkdown(md)).toBe(md)
    expect(markdownToPlainText('a\nb')).toBe('a\nb')
  })

  it('每轮出站标记：微信轨迹带微信形态提示，QQ 轨迹带 QQ 形态提示，且标记行仍是末尾', () => {
    const wx = manualOutputMarker('wechat-1', 'u1', 'weixin')
    expect(wx).toContain('Reply form (WeChat)')
    expect(wx).toContain('im-bridge weixin send')
    expect(wx.trimEnd().endsWith('"]')).toBe(true)
    expect(wx.indexOf('[serenity:im-manual-output]')).toBeGreaterThan(wx.indexOf('Reply form (WeChat)'))

    const qq = manualOutputMarker('qq-1', 'u1', 'qq')
    expect(qq).toContain('Reply form (QQ)')
    expect(qq).not.toContain('Reply form (WeChat)')
  })

  it('打回文案按渠道带形态提示', () => {
    const base = { root: '/ccc', accountId: 'acct-a', userId: 'u1', role: 'r', channel: 'weixin' }
    const wx = buildManualOutputRebuke(base)
    expect(wx).toContain('Reply form (WeChat)')
    const qq = buildManualOutputRebuke({ ...base, channel: 'qq' })
    expect(qq).toContain('Reply form (QQ)')
    expect(qq).not.toContain('Reply form (WeChat)')
  })
})
