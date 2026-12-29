/**
 * trajectory-code-copy.test.ts — 轨迹行档号章「点击复制」（owner 2026-12-23 令）
 *
 * 判据两组：
 *  ① 行为：`copyTextToClipboard` 真的写入剪贴板；不可用/被拒时不假装成功。
 *  ② 形态（client 侧无 DOM 环境，同 trajectory-row-menu.test.ts 读源码）：
 *     档号章是 button、点击先 stopPropagation（⛔ 不打开会话）再复制 code、
 *     成功后约 1 秒显示「已复制」、卸载清计时器；CSS 有 button 复位/可点手势/hover/copied。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { copyTextToClipboard } from '../src/client/workspace/trajectory-actions.js'

const rowsDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'client', 'workspace', 'rows')
const rowsSrc = ['Rows.tsx', 'RowsProject.tsx', 'RowsSearchResult.tsx', 'RowsSession.tsx', 'row-text.ts']
  .map(file => readFileSync(join(rowsDir, file), 'utf-8')).join('\n')
const cssSrc = readFileSync(join(rowsDir, 'Rows.module.css'), 'utf-8')
const badgeBlock = rowsSrc.slice(
  rowsSrc.indexOf('function TrajectoryCodeBadge'),
  rowsSrc.indexOf('export function SessionNodeItem'),
)

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('copyTextToClipboard —— 复制行为', () => {
  it('① 可用时把编号写入剪贴板并返回 true', async () => {
    const written: string[] = []
    vi.stubGlobal('navigator', { clipboard: { writeText: async (text: string) => { written.push(text) } } })
    await expect(copyTextToClipboard('apaas-28056')).resolves.toBe(true)
    expect(written).toEqual(['apaas-28056'])
  })

  it('② 剪贴板不可用且无 DOM ⇒ false（⛔ 不假装成功）', async () => {
    vi.stubGlobal('navigator', {})
    await expect(copyTextToClipboard('apaas-28056')).resolves.toBe(false)
  })

  it('③ 写入被拒 ⇒ 回落失败返回 false', async () => {
    vi.stubGlobal('navigator', {
      clipboard: { writeText: async () => { throw new Error('denied') } },
    })
    await expect(copyTextToClipboard('apaas-28056')).resolves.toBe(false)
  })
})

describe('Rows.tsx —— 档号章点击复制形态', () => {
  it('① 档号章渲染为 TrajectoryCodeBadge（button），不再是纯 span', () => {
    expect(rowsSrc).toContain('{subtitle.code !== null && <TrajectoryCodeBadge code={subtitle.code} t={t} />}')
    expect(rowsSrc).not.toContain('<span className={css.rowSubtitleCode}>{subtitle.code}</span>')
    expect(badgeBlock).toMatch(/<button\s+type="button"/)
  })

  it('② 点击先 stopPropagation 再复制 code（⛔ 不冒泡打开会话）', () => {
    expect(rowsSrc).toContain("import { copyTextToClipboard } from '../trajectory-actions.ts'")
    const handler = badgeBlock.slice(badgeBlock.indexOf('const onCopy ='), badgeBlock.indexOf('return ('))
    expect(handler).toMatch(/e\.stopPropagation\(\)[\s\S]*copyTextToClipboard\(code\)/)
  })

  it('③ 成功反馈约 1 秒后复位；失败或已卸载不显示成功；卸载清计时器', () => {
    expect(rowsSrc).toContain('const CODE_COPY_FEEDBACK_MS = 1000')
    expect(badgeBlock).toContain('if (!ok || !mounted.current) return')
    expect(badgeBlock).toContain('setCopied(true)')
    expect(badgeBlock).toContain('setCopied(false)')
    expect(badgeBlock).toContain('clearTimeout(resetTimer.current)')
    expect(badgeBlock).toMatch(/\}, CODE_COPY_FEEDBACK_MS\)/)
  })

  it('④ 文案复用 locale：title=menu.copyTrajectoryId / 反馈=hover.copied / aria-label 含编号', () => {
    expect(badgeBlock).toContain("title={t('menu.copyTrajectoryId')}")
    expect(badgeBlock).toContain("aria-label={`${t('menu.copyTrajectoryId')} ${code}`}")
    expect(badgeBlock).toContain("{copied ? t('hover.copied') : code}")
    expect(badgeBlock).toContain('className={clsx(css.rowSubtitleCode, copied && css.rowSubtitleCodeCopied)}')
  })
})

describe('Rows.module.css —— 档号章可点样式', () => {
  it('⑤ button 复位 + 可点手势', () => {
    const base = cssSrc.match(/\.rowSubtitleCode\s*\{[^}]*\}/)?.[0] ?? ''
    expect(base).toContain('background: transparent')
    expect(base).toContain('border: 0')
    expect(base).toContain('padding: 0')
    expect(base).toContain('cursor: pointer')
  })

  it('⑥ hover 提亮边框一档；copied 用业务蓝（边框＋文字）', () => {
    expect(cssSrc).toMatch(/\.trajectoryRow \.rowSubtitleCode:hover\s*\{[^}]*border-color: var\(--dsw-alias-border-l3\)/)
    const copied = cssSrc.match(/\.trajectoryRow \.rowSubtitleCodeCopied\s*\{[^}]*\}/)?.[0] ?? ''
    expect(copied).toContain('border-color: var(--dsw-alias-state-business-primary)')
    expect(copied).toContain('color: var(--dsw-alias-state-business-primary)')
  })
})
