/**
 * panel-copy-eap.test.ts — 设置面板文案的 EAP 纪律（2026-12-19，owner「整个配置面板的 UI 和说明按 EAP
 * 重新做下吧，目前好啰嗦」）。
 *
 * 规范（一条事实只写一处）：
 *   · 行卡 = 标题（名词）+ desc（一句：做什么／生效后怎样）+ 右置控件；只有控件再展开 detail；
 *   · 不再有「?」帮助浮层（desc / detail 已经说过的，浮层再复述一遍 = 第二份真相）；
 *   · desc 字面量 ≤ 48 字（一句能说完才配做 desc；超了说明该拆或该删）；
 *   · 面板源码里不再有「\n· …」式多行要点说明（那是啰嗦的主要载体）。
 *
 * 判据是静态源码级的（client 侧无 DOM 测试环境，与 settings-section-panel.test.ts 同口径）；
 * 断言前剥注释 —— 否则注释里写过的词会把负向判据骗绿。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const clientDir = join(here, '..', 'src', 'client')

const PANEL_FILES = [
  'SettingsSection.tsx',
  'LifecycleEditor.tsx',
  'AccountsEditor.tsx',
  'PersonaEditor.tsx',
  'ImBridgeEditor.tsx',
  'EmailAccountsEditor.tsx',
] as const

function stripComments(code: string): string {
  const lineComment = new RegExp('/' + '/.*$', 'gm')
  const blockComment = new RegExp('/' + '\\*[\\s\\S]*?\\*' + '/', 'g')
  return code.replace(blockComment, '').replace(lineComment, '')
}

const sources = new Map(PANEL_FILES.map((f) => [f, stripComments(readFileSync(join(clientDir, f), 'utf8'))]))

describe('设置面板文案：一事实一处（EAP）', () => {
  it('🔴 不再有「?」帮助浮层 —— 同一件事不写两遍（desc/detail 之外不得再有第三份）', () => {
    for (const [file, code] of sources) {
      expect(code, `${file} 里还有帮助浮层`).not.toContain('ss-helpTip')
      expect(code, `${file} 里还有帮助浮层按钮`).not.toContain('ss-helpMark')
    }
  })

  it('🔴 desc 字面量必须是「一句能说完」的：每个 ≤ 48 字', () => {
    const rows: Array<{ file: string; desc: string }> = []
    for (const [file, code] of sources) {
      for (const m of code.matchAll(/desc="([^"]+)"/g)) rows.push({ file, desc: m[1]! })
    }
    expect(rows.length, '没扫到任何 desc 字面量 —— 判据取数域失效').toBeGreaterThan(5)
    const tooLong = rows.filter((r) => [...r.desc].length > 48)
    for (const r of tooLong) {
      expect(`${r.file}: ${[...r.desc].length} 字「${r.desc}」`).toBe('≤ 48 字')
    }
    expect(tooLong).toEqual([])
  })

  it('🔴 面板文案不再用「\\n· …」式多行要点说明（啰嗦的主要载体）', () => {
    for (const [file, code] of sources) {
      expect(code, `${file} 里还有多行要点式说明`).not.toMatch(/\\n·/)
    }
  })

  it('对照（防假绿）：stripComments 真的会剥注释，且确实读到了五份文件', () => {
    const sample = 'const a = 1 // ss-helpTip\n/* desc="xxx" */ const b = 2'
    const out = stripComments(sample)
    expect(out).not.toContain('ss-helpTip')
    expect(out).not.toContain('desc="xxx"')
    // 多行要点正则不是空转：真含 `\n·` 字样的源码字符串会被它抓到
    expect("'说明\\n· 要点'").toMatch(/\\n·/)
    for (const [file, code] of sources) {
      expect(code.length, `${file} 取数域为空`).toBeGreaterThan(200)
    }
  })
})
