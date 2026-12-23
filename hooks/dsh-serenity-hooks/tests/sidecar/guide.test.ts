/**
 * sidecar/guide.test.ts — Sidecar 编写指南的内容判据（ACC 内置）
 *
 * 钉的不是文风，是「少一条就写不出对的 sidecar.ts / 判不出失败」的硬事实：
 * 启用文件、channel 三个方法、投递缺省、无连接错误码、日志文件、dispose 行为。
 */
import { describe, expect, it } from 'vitest'
import { SIDECAR_GUIDE } from '../../src/sidecar/guide.js'

describe('Sidecar 编写指南', () => {
  it('给出启用位置与程序形态（sidecar.ts / export default / channel）', () => {
    expect(SIDECAR_GUIDE).toContain('AGENT_SESSIONS/<轨迹目录>/sidecar.ts')
    expect(SIDECAR_GUIDE).toContain('export default')
    expect(SIDECAR_GUIDE).toContain('channel')
  })

  it('列出 channel 的全部三个方法（onMessage / inject / note）', () => {
    expect(SIDECAR_GUIDE).toContain('channel.onMessage')
    expect(SIDECAR_GUIDE).toContain('channel.inject')
    expect(SIDECAR_GUIDE).toContain('channel.note')
  })

  it('投递语义：缺省 wake-now、可选 next-turn；注入正文带 [Sidecar] 标记', () => {
    expect(SIDECAR_GUIDE).toContain('wake-now')
    expect(SIDECAR_GUIDE).toContain('next-turn')
    expect(SIDECAR_GUIDE).toContain('[Sidecar]')
  })

  it('命令面与错误码：sidecar status / send / guide、SIDECAR_NOT_CONNECTED', () => {
    expect(SIDECAR_GUIDE).toContain('sidecar status')
    expect(SIDECAR_GUIDE).toContain('sidecar send')
    expect(SIDECAR_GUIDE).toContain('sidecar guide')
    expect(SIDECAR_GUIDE).toContain('SIDECAR_NOT_CONNECTED')
  })

  it('失败面与日志：退避重启、早退停、sidecar-log.log', () => {
    expect(SIDECAR_GUIDE).toContain('连续 5 次')
    expect(SIDECAR_GUIDE).toContain('64 KiB')
    expect(SIDECAR_GUIDE).toContain('sidecar-log.log')
    expect(SIDECAR_GUIDE).toContain('dispose')
  })
})
