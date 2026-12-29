import { describe, it, expect } from 'vitest'
import { buildSidecarInjectText } from '../src/wake/scheduler.js'

describe('Sidecar 注入正文：头部只留 [Sidecar] 标记', () => {
  it('无说明句、无当前时间；理由与正文保留', () => {
    const text = buildSidecarInjectText('dir-1', '[电话] 用户语音转写：hello', '崩崩的小盒子 电话语音')
    expect(text.split('\n')).toEqual([
      '[Sidecar]',
      '',
      '理由：崩崩的小盒子 电话语音',
      '',
      '[电话] 用户语音转写：hello',
    ])
    expect(text).not.toContain('当前时间')
    expect(text).not.toContain('发来一条消息')
  })

  it('理由缺失时不输出理由行（owner 2026-12-29 令）', () => {
    const text = buildSidecarInjectText('dir-1', 'body', null)
    expect(text.split('\n')).toEqual(['[Sidecar]', '', 'body'])
    expect(text).not.toContain('理由：')
  })

  it('空白理由同样不输出理由行', () => {
    const text = buildSidecarInjectText('dir-1', 'body', '   ')
    expect(text).not.toContain('理由：')
  })
})
