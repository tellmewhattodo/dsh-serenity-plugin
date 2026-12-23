import { describe, it, expect, afterEach } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { makeTempCcc, type TempDir } from '../helpers/temp-dir.js'
import {
  QQ_GROUP_RECENT_LIMIT,
  QQ_GROUP_RECENT_MAX_QUERY,
  __resetQqGroupRecentForTest,
  qqGroupRecentFile,
  readQqGroupRecent,
  recordQqGroupMessage,
  type QqGroupRecentMessage,
} from '../../src/im/qq-group-recent.js'
import { qqGroupMessageRecord } from '../../src/im/qq-account.js'
import { imGroupContextHint, imRecentCommand } from '../../src/im/marker.js'

let tcc: TempDir

afterEach(() => {
  __resetQqGroupRecentForTest()
  tcc?.cleanup()
})

function rec(text: string, i = 1): QqGroupRecentMessage {
  return {
    ts: i,
    messageId: `m${i}`,
    senderName: '甲',
    senderId: 'S',
    role: 'member',
    text,
    event: 'GROUP_MESSAGE_CREATE',
  }
}

describe('QQ 群消息记录：SDK 消息 → 缓冲条目', () => {
  it('群消息：取群 openid / 发言人 / 角色 / 正文 / 事件类型 / 时间戳', () => {
    const r = qqGroupMessageRecord({
      kind: 'group',
      rawEventType: 'GROUP_MESSAGE_CREATE',
      author: { id: 'SENDER', name: '小明' },
      groupOpenid: 'GROUP_1',
      content: '  群里讨论  ',
      messageId: 'm1',
      timestamp: '2026-12-23T22:00:00.000Z',
      raw: { author: { member_openid: 'SENDER', username: '小明', member_nickname: '明明', member_role: 'owner' } },
    })
    expect(r?.groupOpenid).toBe('GROUP_1')
    expect(r?.record).toEqual({
      ts: Date.parse('2026-12-23T22:00:00.000Z'),
      messageId: 'm1',
      senderName: '明明',
      senderId: 'SENDER',
      role: 'owner',
      text: '群里讨论',
      event: 'GROUP_MESSAGE_CREATE',
    })
  })

  it('语音转写进正文；机器人自己 / 单聊 / 缺群 id ⇒ null', () => {
    const r = qqGroupMessageRecord({
      kind: 'group',
      author: { id: 'S' },
      groupOpenid: 'GROUP_1',
      content: '',
      messageId: 'm2',
      attachments: [{ content_type: 'voice', asr_refer_text: '语音转写' }],
    })
    expect(r?.record.text).toBe('语音转写')
    expect(qqGroupMessageRecord({
      kind: 'group', author: { id: 'BOT', isBot: true }, groupOpenid: 'G', content: 'x', messageId: 'm',
    })).toBeNull()
    expect(qqGroupMessageRecord({
      kind: 'c2c', author: { id: 'U' }, content: 'x', messageId: 'm',
    })).toBeNull()
    expect(qqGroupMessageRecord({
      kind: 'group', author: { id: 'S' }, content: 'x', messageId: 'm',
    })).toBeNull()
  })
})

describe('QQ 群最近消息缓冲：保留条数 / 截断 / 落盘重启不丢', () => {
  it('read 返回最近 limit 条（旧→新）与总数 total', () => {
    tcc = makeTempCcc('qq-recent-')
    for (let i = 1; i <= 5; i++) recordQqGroupMessage(tcc.path, 'qq-1', 'GROUP_1', rec(`msg-${i}`, i))
    const r = readQqGroupRecent(tcc.path, 'qq-1', 'GROUP_1', 2)
    expect(r.total).toBe(5)
    expect(r.messages.map((m) => m.text)).toEqual(['msg-4', 'msg-5'])
  })

  it('超过上限 ⇒ 只留最近 QQ_GROUP_RECENT_LIMIT 条', () => {
    tcc = makeTempCcc('qq-recent-')
    for (let i = 1; i <= QQ_GROUP_RECENT_LIMIT + 5; i++) {
      recordQqGroupMessage(tcc.path, 'qq-1', 'GROUP_1', rec(`msg-${i}`, i))
    }
    // 查询上限 QQ_GROUP_RECENT_MAX_QUERY（100）小于保留上限（200）⇒ 只能取回最近 100 条
    const r = readQqGroupRecent(tcc.path, 'qq-1', 'GROUP_1', 200)
    expect(r.total).toBe(QQ_GROUP_RECENT_LIMIT)
    expect(r.messages).toHaveLength(QQ_GROUP_RECENT_MAX_QUERY)
    expect(r.messages[0]!.text).toBe(`msg-${QQ_GROUP_RECENT_LIMIT + 5 - QQ_GROUP_RECENT_MAX_QUERY + 1}`)
    expect(r.messages[r.messages.length - 1]!.text).toBe(`msg-${QQ_GROUP_RECENT_LIMIT + 5}`)
  })

  it('落盘 _tmp/qq-group-recent/<hash>.json；清内存后（模拟重启）仍能读回', () => {
    tcc = makeTempCcc('qq-recent-')
    recordQqGroupMessage(tcc.path, 'qq-1', 'GROUP_1', rec('before restart', 1))
    const file = qqGroupRecentFile(tcc.path, 'qq-1', 'GROUP_1')
    expect(existsSync(file)).toBe(true)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toHaveLength(1)
    __resetQqGroupRecentForTest()
    const r = readQqGroupRecent(tcc.path, 'qq-1', 'GROUP_1', 20)
    expect(r.total).toBe(1)
    expect(r.messages[0]!.text).toBe('before restart')
  })

  it('不同群 / 不同账号互不串（key 分开）', () => {
    tcc = makeTempCcc('qq-recent-')
    recordQqGroupMessage(tcc.path, 'qq-1', 'GROUP_1', rec('g1'))
    recordQqGroupMessage(tcc.path, 'qq-1', 'GROUP_2', rec('g2'))
    expect(readQqGroupRecent(tcc.path, 'qq-1', 'GROUP_1', 20).messages.map((m) => m.text)).toEqual(['g1'])
    expect(readQqGroupRecent(tcc.path, 'qq-1', 'GROUP_2', 20).messages.map((m) => m.text)).toEqual(['g2'])
    expect(readQqGroupRecent(tcc.path, 'qq-2', 'GROUP_1', 20).total).toBe(0)
  })
})

describe('群上下文提示（注入用）', () => {
  it('命令与提示行包含已填好的 channel / account / user 与 limit', () => {
    expect(imRecentCommand('qq', 'qq-1', 'group:GROUP_1')).toBe(
      'im-bridge qq recent --account "qq-1" --user "group:GROUP_1" --limit 20',
    )
    const hint = imGroupContextHint('qq', 'qq-1', 'group:GROUP_1')
    expect(hint).toContain('QQ 群')
    expect(hint).toContain('im-bridge qq recent')
    expect(hint).toContain('group:GROUP_1')
  })
})
