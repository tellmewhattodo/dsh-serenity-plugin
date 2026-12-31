import { describe, it, expect } from 'vitest'
import { EMAIL_BRIDGE_GUIDE } from '../../src/tools/email-docs.js'
import { MANUALS, findManual, renderManualsIndex } from '../../src/tools/manuals.js'
import { EMAIL_MANUAL_OUTPUT_MARKER } from '../../src/email/marker.js'
import { EMAIL_BRIDGE_ACTIONS } from '../../src/email/bridge.js'

describe('tools/email-docs 手册', () => {
  it('覆盖七个动作、配置形状、新建轨迹配方与回复标记', () => {
    for (const action of EMAIL_BRIDGE_ACTIONS) expect(EMAIL_BRIDGE_GUIDE).toContain(action)
    expect(EMAIL_BRIDGE_GUIDE).toContain('trajectory.yaml')
    expect(EMAIL_BRIDGE_GUIDE).toContain('email.account')
    expect(EMAIL_BRIDGE_GUIDE).toContain('email-account')
    expect(EMAIL_BRIDGE_GUIDE).toContain('email.routes')
    expect(EMAIL_BRIDGE_GUIDE).toContain('向前兼容')
    expect(EMAIL_BRIDGE_GUIDE).toContain('allowCccs')
    expect(EMAIL_BRIDGE_GUIDE).toContain('email.hook')
    expect(EMAIL_BRIDGE_GUIDE).toContain('trajectory create --id')
    expect(EMAIL_BRIDGE_GUIDE).toContain(EMAIL_MANUAL_OUTPUT_MARKER)
    expect(EMAIL_BRIDGE_GUIDE).toContain('EMAIL_NOT_CONFIGURED')
    expect(EMAIL_BRIDGE_GUIDE).toContain('ACCOUNT_FORBIDDEN')
  })

  it('manuals 注册 email-bridge 章且目录可见', () => {
    const entry = findManual('email-bridge')
    expect(entry).not.toBeNull()
    expect(entry!.title).toContain('邮件桥')
    expect(MANUALS.some((m) => m.id === 'email-bridge')).toBe(true)
    expect(renderManualsIndex()).toContain('email-bridge')
  })
})
