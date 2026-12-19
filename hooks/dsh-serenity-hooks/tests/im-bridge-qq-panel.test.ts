import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * QQ 账号的**面板入口**与**读数面**静态判据
 *
 * 面板没有入口 ⇒ 用户只能手写 localstore，那不算"能配"。
 * 本文件钉住三件事：① 客户端有 QQ 三格表单（AppID / AppSecret / 账号名）；
 * ② 后端有 `add-qq-account` 动作且凭据落 localstore；③ 渠道二选一结构存在。
 */

const ROOT = dirname(fileURLToPath(import.meta.url))

/** 剥注释后再判（避免"注释里提过"假绿） */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
}

const clientCode = stripComments(readFileSync(join(ROOT, '../src/client/ImBridgeEditor.tsx'), 'utf-8'))
const httpCode = stripComments(readFileSync(join(ROOT, '../src/surface/http.ts'), 'utf-8'))
const routeCode = stripComments(readFileSync(join(ROOT, '../src/im/route.ts'), 'utf-8'))

describe('QQ 面板入口：在页面上能配 QQ 账号', () => {
  it('🔴 面板有 QQ 凭据表单的三格输入（qqAppId / qqAppSecret / qqName）', () => {
    expect(clientCode).toContain('qqAppId')
    expect(clientCode).toContain('qqAppSecret')
    expect(clientCode).toContain('qqName')
  })

  it('🔴 表单提交 `add-qq-account` 动作', () => {
    expect(clientCode).toContain("action: 'add-qq-account'")
  })

  it('🔴 后端处理 `add-qq-account`，凭据落 localstore（writeQqCredential）', () => {
    expect(httpCode).toContain("body.action === 'add-qq-account'")
    expect(httpCode).toContain('writeQqCredential')
    expect(httpCode).toContain("channel: 'qq'")
  })

  it('🔴 添加账号仍是**渠道二选一**结构（addChannel 三态 + qq 选中态）', () => {
    expect(clientCode).toMatch(/addChannel === 'qq'/)
    expect(clientCode).toMatch(/addChannel === 'weixin'/)
    expect(clientCode).toContain("'weixin' | 'qq' | null")
  })

  it('渠道显示名：qq → QQ', () => {
    expect(clientCode).toContain("if (c === 'qq') return 'QQ'")
  })

  it('🔴 飞书渠道入口与动作已移除（残留会教用户点一个不存在的入口）', () => {
    expect(clientCode.toLowerCase()).not.toContain('feishu')
    expect(httpCode).not.toContain('add-feishu-account')
    expect(httpCode).not.toContain('writeFeishuCredential')
  })
})

describe('QQ wire：`bound` 按渠道判', () => {
  it('🔴 `imCredentialBound` 对 QQ 走 readQqCredential（不是微信读法）', () => {
    expect(routeCode).toContain("=== 'qq'")
    expect(routeCode).toContain('readQqCredential(root, accountId)')
    expect(routeCode).toContain('QQ_${accountKeyPart(accountId)}_${field}')
  })
})
