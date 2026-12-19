import { describe, expect, it } from 'vitest'
import { IM_MANUAL_OUTPUT_MARKER } from '../../src/im/marker.js'

describe('im/marker: 出站标记渠道中立', () => {
  it('固定为 [serenity:im-manual-output]，不含渠道字样', () => {
    expect(IM_MANUAL_OUTPUT_MARKER).toBe('[serenity:im-manual-output]')
    expect(IM_MANUAL_OUTPUT_MARKER).not.toContain('weixin')
  })
})
