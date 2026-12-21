/**
 * email-panel-global-accounts.test.ts — 设置面板「全局账号直接配置」的存在性判据
 *
 * owner 2026-12-21 令：「全局账号直接在 Serenity 面板配置」。
 * 判据（静态源码级，同 settings-section-panel.test.ts 口径 —— client 侧无 DOM 测试环境）：
 *  ① 数据面：SettingsSection 的 wire 声明 `email`，并把 `value?.email` 传给编辑器；
 *  ② 控件面：编辑器里每个账号字段都有输入控件，保存/删除接到 `setEmail`；
 *  ③ 写回面：SettingsSection 用 `set('email', …)`（host configForms 只收 volatile 路径）；
 *  ④ 面板位置：全局设置区有「邮箱桥（ACC 全局）」组；按 CCC 区仍是「邮箱桥（本 CCC）」。
 * 断言前剥注释（注释里提到字段名不得算数）。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const clientDir = join(here, '..', 'src', 'client')

function stripComments(code: string): string {
  const lineComment = new RegExp('/' + '/.*$', 'gm')
  const blockComment = new RegExp('/' + '\\*[\\s\\S]*?\\*' + '/', 'g')
  return code.replace(blockComment, '').replace(lineComment, '')
}

const section = stripComments(readFileSync(join(clientDir, 'SettingsSection.tsx'), 'utf8'))
const accounts = stripComments(readFileSync(join(clientDir, 'EmailAccountsEditor.tsx'), 'utf8'))
const cccEditor = stripComments(readFileSync(join(clientDir, 'EmailBridgeEditor.tsx'), 'utf8'))

describe('设置面板：全局邮箱账号可直接配置（owner 2026-12-21 令）', () => {
  it('🔴 数据面：SerenitySimpleWire 声明 email，并把 value?.email 传给 EmailAccountsEditor', () => {
    const at = section.indexOf('interface SerenitySimpleWire')
    expect(at, '找不到 SerenitySimpleWire 接口').toBeGreaterThan(-1)
    const block = section.slice(at, section.indexOf('}', at))
    expect(block).toContain('email')
    expect(section).toContain('EmailAccountsEditor')
    expect(section).toContain('emailValue={value?.email}')
  })

  it('🔴 写回面：经 set(\'email\', …) 写回 plugin Config（host configForms 只收 volatile 路径）', () => {
    expect(section).toContain("set('email'")
    expect(section).toContain('setEmail={(next) =>')
  })

  it('🔴 面板位置：全局设置区有「邮箱桥（ACC 全局）」组；按 CCC 区有「邮箱桥（本 CCC）」组', () => {
    expect(section).toContain('<Group title="邮箱桥（ACC 全局）">')
    expect(section).toContain('<Group title="邮箱桥（本 CCC）">')
    // 全局组在「按 CCC 设置」作用域标题之前
    const globalGroup = section.indexOf('<Group title="邮箱桥（ACC 全局）">')
    const perCccHead = section.indexOf('按 CCC 设置')
    expect(globalGroup).toBeGreaterThan(-1)
    expect(perCccHead).toBeGreaterThan(-1)
    expect(globalGroup).toBeLessThan(perCccHead)
  })

  it('🔴 控件面：账号表单每个字段都有输入控件（accountId/address/主机/端口/安全/认证/allowCccs/folders/附件/标记已读）', () => {
    for (const field of [
      'accountId', 'address', 'imapHost', 'imapPort', 'imapSecurity',
      'smtpHost', 'smtpPort', 'smtpSecurity', 'authKind', 'authUsername', 'authPassword',
      'oauthClientId', 'oauthRefreshToken', 'oauthTokenEndpoint', 'oauthScope',
      'allowCccsText', 'foldersText', 'maxAttachmentMB', 'markRead', 'enabled',
    ]) {
      expect(accounts, `账号表单缺字段 ${field} 的控件`).toContain(`draft.${field}`)
    }
  })

  it('🔴 控件面：新建 / 编辑 / 删除 / 保存 都接到 setEmail（经 planAccountSave 校验）', () => {
    expect(accounts).toContain('新建账号')
    expect(accounts).toContain('编辑')
    expect(accounts).toContain('删除')
    expect(accounts).toContain('保存账号')
    expect(accounts).toContain('planAccountSave(')
    expect(accounts).toContain('setEmail(next)')
  })

  it('🔴 按 CCC 的邮箱桥文案指向全局设置区（不再叫用户去改 plugin Config 文件）', () => {
    expect(cccEditor).toContain('全局设置 → 邮箱桥（ACC 全局）')
    expect(cccEditor).not.toContain('在 ACC 插件配置 email 段开启并填账号')
  })

  it('对照（防假绿）：stripComments 真的会剥注释', () => {
    const sample = "const a = 1 // emailValue={value?.email}\n/* set('email' */ const b = 2"
    const out = stripComments(sample)
    expect(out).not.toContain('emailValue')
    expect(out).not.toContain("set('email'")
    expect(out).toContain('const a = 1')
  })
})
