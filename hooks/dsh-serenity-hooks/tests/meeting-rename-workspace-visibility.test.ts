/**
 * meeting-rename-workspace-visibility.test.ts — owner 2027-01-01 反馈：
 *  ① 功能从「会议记录」改叫「语音记录」（面板/设置/注入消息/文档可见面统一）；
 *  ② 认知容器是工作区的升级概念 ⇒ 会话绑定了轨迹时，环境面板不显示宿主的工作区/目录行。
 * 判据在源码层（client 无 DOM 测试环境）：文案常量与隐藏规则的选择器守卫必须成对存在。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const testsDir = dirname(fileURLToPath(import.meta.url))
const pkgRoot = join(testsDir, '..')
const repoRoot = join(pkgRoot, '..', '..')
const readPkg = (...parts: string[]) => readFileSync(join(pkgRoot, ...parts), 'utf8')

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '')
}

function parseBlocks(css: string): { selector: string; body: string }[] {
  const src = stripComments(css)
  const out: { selector: string; body: string }[] = []
  const re = /([^{}]+)\{([^{}]*)\}/g
  let m: RegExpExecArray | null
  while ((m = re.exec(src)) !== null) {
    const selector = m[1].trim()
    if (!selector || selector.startsWith('@')) continue
    out.push({ selector, body: m[2] })
  }
  return out
}

describe('语音记录：可见文案统一（不再叫会议记录）', () => {
  it('环境区块标题 / 设置组都叫语音记录；按钮只写开始/结束，不挂静态解释', () => {
    const rows = readPkg('src', 'client', 'serenity-ui', 'EnvironmentRows.tsx')
    expect(rows).toContain('aria-label="语音记录"')
    expect(rows).toContain('<b>语音记录</b>')
    expect(rows).not.toContain('会议记录')
    const control = readPkg('src', 'client', 'meeting', 'MeetingControl.tsx')
    expect(control).toContain("{starting ? '启动中…' : '开始'}")
    expect(control).toContain("{busy ? '处理中…' : '结束'}")
    expect(control).not.toContain('使用本机麦克风')
    expect(control).not.toContain('会议记录')
    const settings = readPkg('src', 'client', 'SettingsSection.tsx')
    expect(settings).toContain('<Group title="语音记录">')
    expect(settings).not.toContain('会议记录')
  })

  it('注入消息用 [语音记录 …] 标签；文档同步改名并写 1 分钟阈值', () => {
    const compose = readPkg('src', 'meeting', 'compose.ts')
    expect(compose).toContain('[语音记录 开始')
    expect(compose).toContain('[语音记录 内容更新')
    expect(compose).toContain('[语音记录 结束')
    expect(compose).not.toContain('[会议记录')
    const doc = readFileSync(join(repoRoot, 'docs', '06-meeting-recording.md'), 'utf8')
    expect(doc).toContain('语音记录')
    expect(doc).toContain('不足 1 分钟')
    expect(doc).not.toContain('会议记录')
    const index = readFileSync(join(repoRoot, 'docs', 'README.md'), 'utf8')
    expect(index).toContain('语音记录')
    expect(index).not.toContain('会议记录')
    const readme = readFileSync(join(repoRoot, 'README.md'), 'utf8')
    expect(readme).toContain('语音记录')
    expect(readme).not.toContain('会议记录')
  })
})

describe('认知容器环境面板隐藏宿主工作区/目录行', () => {
  it('环境行根节点带绑定标记（已绑定轨迹 = true）', () => {
    const rows = readPkg('src', 'client', 'serenity-ui', 'EnvironmentRows.tsx')
    expect(rows).toMatch(/<div className="sui-env" data-bound=\{bound \? 'true' : 'false'\}>/)
  })

  it('styles.css 只在环境区且已绑定轨迹时隐藏宿主行（守卫不可省）', () => {
    const css = readPkg('src', 'client', 'serenity-ui', 'styles.css')
    const blocks = parseBlocks(css)
    const hostRowRules = blocks.filter((b) => b.selector.includes('[data-session-panel-row]'))
    expect(hostRowRules.length).toBeGreaterThan(0)
    const hideRule = hostRowRules.find((b) =>
      b.selector.includes('[data-session-panel-section="environment"]')
      && b.selector.includes(':has(.sui-env[data-bound="true"])'))
    expect(hideRule, '缺少「环境区 + 已绑定轨迹」守卫的隐藏规则').toBeDefined()
    expect(hideRule!.body).toMatch(/display:\s*none/)
    for (const rule of hostRowRules) {
      expect(rule.selector).toContain(':has(.sui-env[data-bound="true"])')
    }
  })
})
