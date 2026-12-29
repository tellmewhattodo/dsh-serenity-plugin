import { describe, expect, test } from 'vitest'
import { RELAY_GUIDE } from '../../src/relay/guide.js'

describe('relay guide 文案', () => {
  test('覆盖边界/启用/绑定/key/协议/与 sidecar 合并/流式面/失败面关键句', () => {
    for (const needle of [
      'Relay 数据收发通道指南',
      'enabled',
      '127.0.0.1',
      'RELAY_KEY_',
      'Authorization: Bearer',
      'trajectory.json',
      'relay.peers',
      '/relay/v1/stream',
      'NO_STREAM_PROCESSOR',
      'channel.onRelay',
      'channel.relaySend',
      'channel.onStream',
      '可选处理',
      'at-least-once',
      'docs/03-tools-and-commands.md',
      'CHECKSUM_MISMATCH',
      '4404',
    ]) {
      expect(RELAY_GUIDE, `guide 缺: ${needle}`).toContain(needle)
    }
  })
})
