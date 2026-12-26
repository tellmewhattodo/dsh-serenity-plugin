/**
 * serenity-bash-toolview.test.ts — serenity_bash 客户端工具视图（v1.166.0-dev.7）
 *
 * 两段：① 纯派生模型（src/client/serenity-bash-result.ts）真值测试；
 * ② 注册形态守卫（读源码，同 diagram-toolview.test.ts 的形态）。
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { PartialArguments } from '@deepseek-ai/dsh-util-values'
import type { ToolArgs } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { ToolResultNode } from '@deepseek-ai/dsh-client-ui-conversation/client'

import {
  SERENITY_BASH_TOOL_NAME,
  collapsedSummaryLines,
  commandLinesOfArgs,
  firstFailureExit,
  parseSerenityBashSections,
  serenityBashResultModel,
  sectionFailed,
  splitCommandLine,
} from '../src/client/serenity-bash-result.js'

const clientDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'client')
const viewSource = readFileSync(join(clientDir, 'SerenityBashToolView.tsx'), 'utf-8')
const entrySource = readFileSync(join(clientDir, 'index.ts'), 'utf-8')
const modelSource = readFileSync(join(clientDir, 'serenity-bash-result.ts'), 'utf-8')
const cssSource = readFileSync(join(clientDir, 'SerenityBashToolView.css'), 'utf-8')
const toolSource = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'tools', 'serenity-bash', 'index.ts'),
  'utf-8',
)

function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

function argsOf(commands: unknown): ToolArgs {
  return PartialArguments.fromObject({ commands }) as unknown as ToolArgs
}

function settled(
  content: readonly unknown[],
  commands: unknown = undefined,
  extra: { isError?: boolean; error?: unknown } = {},
): ToolResultNode {
  return {
    kind: 'tool-result',
    seq: 1,
    time: 0,
    callId: 'call-bash-1',
    name: SERENITY_BASH_TOOL_NAME,
    args: argsOf(commands),
    call: { name: SERENITY_BASH_TOOL_NAME, argsRaw: JSON.stringify({ commands }) },
    callTime: 0,
    content,
    isError: extra.isError ?? false,
    ...(extra.error === undefined ? {} : { error: extra.error }),
    subCalls: [],
  } as unknown as ToolResultNode
}

function attachment(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    attachmentId: 'sha256-deadbeef',
    mediaType: 'image/png',
    bytes: 4096,
    width: 1000,
    height: 600,
    ...overrides,
  }
}

describe('serenity-bash-result: commandLinesOfArgs', () => {
  it('换行分隔字符串 → 逐条 trim、忽略空行（CRLF 归一）', () => {
    expect(commandLinesOfArgs(argsOf('ls\r\n  pwd  \n\n   \ngit status'))).toEqual(['ls', 'pwd', 'git status'])
  })

  it('旧形态数组仍可读（非字符串条目丢弃、trim）', () => {
    expect(commandLinesOfArgs(argsOf(['ls', ' pwd ', 7, null, '']))).toEqual(['ls', 'pwd'])
  })

  it('缺字段 / 非字符串非数组 ⇒ 空数组', () => {
    expect(commandLinesOfArgs(argsOf(undefined))).toEqual([])
    expect(commandLinesOfArgs(argsOf(42))).toEqual([])
    expect(commandLinesOfArgs(argsOf({ nested: 'x' }))).toEqual([])
  })
})

describe('serenity-bash-result: parseSerenityBashSections 单命令', () => {
  it('无退出码标记 ⇒ exitCode 0；尾部换行不收进 output', () => {
    expect(parseSerenityBashSections('hello\n', ['echo hello'])).toEqual([
      { command: 'echo hello', output: 'hello', exitCode: 0 },
    ])
  })

  it('非零退出码标记被剥出来（[stderr] 段留在 output 里）', () => {
    const text = '[stderr]\nserenity_bash: UNSUPPORTED_COMMAND: nope\n[exit code: 127]'
    expect(parseSerenityBashSections(text, ['nope'])).toEqual([
      { command: 'nope', output: '[stderr]\nserenity_bash: UNSUPPORTED_COMMAND: nope', exitCode: 127 },
    ])
  })

  it('(no output) 归一为空串', () => {
    expect(parseSerenityBashSections('(no output)', ['ls'])).toEqual([
      { command: 'ls', output: '', exitCode: 0 },
    ])
  })

  it('多行输出保留内部换行', () => {
    expect(parseSerenityBashSections('a\nb\nc\n', ['x'])?.[0]?.output).toBe('a\nb\nc')
  })

  it('退出码标记必须独占行尾（正文里出现 `[exit code: 3]` 不当标记）', () => {
    const text = 'value is [exit code: 3] here\n'
    expect(parseSerenityBashSections(text, ['x'])?.[0]).toEqual({
      command: 'x', output: 'value is [exit code: 3] here', exitCode: 0,
    })
  })
})

describe('serenity-bash-result: parseSerenityBashSections 多命令', () => {
  it('按 `$ <命令>` 段头拆回逐条段', () => {
    const text = '$ ls\nREADME.md\n$ pwd\n/root\n'
    expect(parseSerenityBashSections(text, ['ls', 'pwd'])).toEqual([
      { command: 'ls', output: 'README.md', exitCode: 0 },
      { command: 'pwd', output: '/root', exitCode: 0 },
    ])
  })

  it('中间那条失败（退出码 + stderr）', () => {
    const text = '$ ls\nREADME.md\n$ cat nope\n[stderr]\nserenity_bash: COMMAND_FAILED\n[exit code: 1]\n$ pwd\n/root\n'
    expect(parseSerenityBashSections(text, ['ls', 'cat nope', 'pwd'])).toEqual([
      { command: 'ls', output: 'README.md', exitCode: 0 },
      { command: 'cat nope', output: '[stderr]\nserenity_bash: COMMAND_FAILED', exitCode: 1 },
      { command: 'pwd', output: '/root', exitCode: 0 },
    ])
  })

  it('空输出命令 (no output) 段', () => {
    const text = '$ touch x\n(no output)\n$ pwd\n/root\n'
    expect(parseSerenityBashSections(text, ['touch x', 'pwd'])?.[0]).toEqual({
      command: 'touch x', output: '', exitCode: 0,
    })
  })

  it('文本对不上（段头缺失 / 开头不匹配）⇒ null（调用方回退原始文本）', () => {
    expect(parseSerenityBashSections('$ ls\nREADME.md\n', ['ls', 'pwd'])).toBeNull()
    expect(parseSerenityBashSections('odd text\n$ ls\nx\n', ['ls', 'pwd'])).toBeNull()
  })

  it('没有命令行 ⇒ null（无法拆）', () => {
    expect(parseSerenityBashSections('any', [])).toBeNull()
  })

  it('输出里含 `$ <命令>` 但不在行首 ⇒ 不当段头', () => {
    const text = '$ ls\nfoo $ pwd\nbar\n$ pwd\n/root\n'
    expect(parseSerenityBashSections(text, ['ls', 'pwd'])).toEqual([
      { command: 'ls', output: 'foo $ pwd\nbar', exitCode: 0 },
      { command: 'pwd', output: '/root', exitCode: 0 },
    ])
  })

  it('重名命令按顺序配对', () => {
    const text = '$ pwd\n/a\n$ pwd\n/b\n'
    expect(parseSerenityBashSections(text, ['pwd', 'pwd'])).toEqual([
      { command: 'pwd', output: '/a', exitCode: 0 },
      { command: 'pwd', output: '/b', exitCode: 0 },
    ])
  })
})

describe('serenity-bash-result: serenityBashResultModel', () => {
  it('文字块 + 图块：文字按 \\n 相连，图片经 renderableImage 校验后保留', () => {
    const ref = attachment()
    const model = serenityBashResultModel(settled(
      [{ type: 'text', text: '$ ls\nREADME.md\n' }, { type: 'image', attachment: ref }],
      'ls',
    ))
    expect(model.commands).toEqual(['ls'])
    expect(model.text).toBe('$ ls\nREADME.md\n')
    expect(model.images.length).toBe(1)
    expect(model.images[0]).toBe(ref)
    expect(model.isError).toBe(false)
  })

  it('非法图块丢弃、文字照给', () => {
    const model = serenityBashResultModel(settled(
      [{ type: 'text', text: 'ok' }, { type: 'image', attachment: { attachmentId: '' } }],
      'x',
    ))
    expect(model.images).toEqual([])
    expect(model.text).toBe('ok')
  })

  it('失败且无文字块 ⇒ errorLine = name: code 兜底', () => {
    const model = serenityBashResultModel(settled([], 'x', { isError: true, error: { name: 'ToolArgsError', code: 'INVALID_ARGS' } }))
    expect(model.isError).toBe(true)
    expect(model.errorLine).toBe('ToolArgsError: INVALID_ARGS')
  })

  it('有文字块时 errorLine 不覆盖文字', () => {
    const model = serenityBashResultModel(settled([{ type: 'text', text: 'boom' }], 'x', { isError: true, error: { name: 'E', code: 'C' } }))
    expect(model.errorLine).toBeNull()
    expect(model.text).toBe('boom')
  })

  it('args 缺失（窗口外结果）⇒ sections null，commands 空', () => {
    const model = serenityBashResultModel(settled([{ type: 'text', text: 'raw output' }]))
    expect(model.commands).toEqual([])
    expect(model.sections).toBeNull()
    expect(model.text).toBe('raw output')
  })
})

describe('serenity-bash-result: firstFailureExit', () => {
  it('返回首个非零退出码；全 0 / null ⇒ null', () => {
    expect(firstFailureExit([{ command: 'a', output: '', exitCode: 0 }, { command: 'b', output: '', exitCode: 2 }])).toBe(2)
    expect(firstFailureExit([{ command: 'a', output: '', exitCode: 0 }])).toBeNull()
    expect(firstFailureExit(null)).toBeNull()
  })

  it('grep 无命中 / test 为假不算失败（不被当首个失败退出码）', () => {
    expect(firstFailureExit([
      { command: 'grep -rn -F x src', output: '(no matches)', exitCode: 1 },
      { command: 'test -e nope', output: '', exitCode: 1 },
    ])).toBeNull()
    expect(firstFailureExit([
      { command: 'grep -rn -F x src', output: '(no matches)', exitCode: 1 },
      { command: 'grep -rn x src', output: '[stderr]\nserenity_bash: COMMAND_FAILED: grep: path not found: src', exitCode: 1 },
    ])).toBe(1)
  })
})

describe('serenity-bash-result: sectionFailed', () => {
  it('grep 无命中（(no matches) / 空输出 / 带 skipped 提示）退出 1 不算失败', () => {
    expect(sectionFailed({ command: 'grep -rn -F x src', output: '(no matches)', exitCode: 1 })).toBe(false)
    expect(sectionFailed({ command: 'grep -q x src', output: '', exitCode: 1 })).toBe(false)
    expect(sectionFailed({ command: 'grep -rn -F x src', output: '(no matches)\n(grep: skipped 2 unreadable paths)', exitCode: 1 })).toBe(false)
    expect(sectionFailed({ command: '  grep -rn -F x src', output: '(no matches)', exitCode: 1 })).toBe(false)
  })

  it('test 为假（空输出）退出 1 不算失败', () => {
    expect(sectionFailed({ command: 'test -e nope', output: '', exitCode: 1 })).toBe(false)
  })

  it('带 [stderr] 的 1 仍是失败（grep 路径不存在 / test 失败）', () => {
    expect(sectionFailed({ command: 'grep x src', output: '[stderr]\nserenity_bash: COMMAND_FAILED: grep: path not found: src', exitCode: 1 })).toBe(true)
    expect(sectionFailed({ command: 'test -e ./nope', output: '[stderr]\nserenity_bash: COMMAND_FAILED: boom', exitCode: 1 })).toBe(true)
  })

  it('非判定命令的退出 1 仍是失败；grep / test 的非 1 退出码（范围闸 2、超时 124）仍是失败', () => {
    expect(sectionFailed({ command: 'container_git commit -m x', output: '[FAILED] 未提交', exitCode: 1 })).toBe(true)
    expect(sectionFailed({ command: 'grep x AGENT_SESSIONS', output: 'grep: SCOPE_LIMIT: NOT searched …', exitCode: 2 })).toBe(true)
    expect(sectionFailed({ command: 'grep x src', output: 'TIMEOUT: grep exceeded 60s', exitCode: 124 })).toBe(true)
    expect(sectionFailed({ command: 'grep x src', output: 'src/a.ts:1: x', exitCode: 0 })).toBe(false)
  })
})

describe('serenity-bash-result: collapsedSummaryLines', () => {
  it('多命令逐行列全，单命令原样，无命令退回 fallback', () => {
    expect(collapsedSummaryLines(['ls', 'pwd'], 'fallback')).toEqual(['ls', 'pwd'])
    expect(collapsedSummaryLines(['ls'], 'fallback')).toEqual(['ls'])
    expect(collapsedSummaryLines([], 'fallback')).toEqual(['fallback'])
    expect(collapsedSummaryLines([], '')).toEqual([])
  })
})

describe('serenity-bash-result: splitCommandLine', () => {
  it('首个空白前是命令名、其余是参数；无参数时 rest 为空', () => {
    expect(splitCommandLine('read "a b.md" --limit 20')).toEqual({ name: 'read', rest: '"a b.md" --limit 20' })
    expect(splitCommandLine('  pwd  ')).toEqual({ name: 'pwd', rest: '' })
    expect(splitCommandLine('mcp__srv__tool  x')).toEqual({ name: 'mcp__srv__tool', rest: 'x' })
  })
})

describe('serenity_bash 工具视图：注册形态守卫', () => {
  it('注册进 keyed 槽 tool.call.toolview，key = SERENITY_BASH_TOOL_NAME（单一常量）', () => {
    expect(entrySource).toMatch(/slots\.inject\(\s*'tool\.call\.toolview'/)
    expect(entrySource).toMatch(/key:\s*SERENITY_BASH_TOOL_NAME/)
    expect(entrySource).toMatch(/import \{ SerenityBashToolView \}/)
    expect(entrySource).toMatch(/import \{ SERENITY_BASH_TOOL_NAME \}/)
    expect(SERENITY_BASH_TOOL_NAME).toBe('serenity_bash')
    expect(toolSource).toContain("name: 'serenity_bash'")
  })

  it('不声明子槽（tool.call.images 只能有一个声明者）：源码里不出现被禁槽名、没有 children', () => {
    for (const [name, source] of [['SerenityBashToolView.tsx', viewSource], ['index.ts', entrySource], ['serenity-bash-result.ts', modelSource]] as const) {
      const body = code(source)
      expect(body, `${name} 不应引用被 read_image 独占的子槽`).not.toContain('tool.call.images')
      expect(body, `${name} 的注册不应带 children 子槽声明`).not.toMatch(/children\s*:/)
    }
    expect(code(viewSource)).toContain("PropsRuntime<'tool.call.toolview'>")
  })

  it('三阶段分流；start 阶段用 TerminalBlock 展示待执行命令，result 阶段逐命令段 + 图片', () => {
    expect(viewSource).toContain("props.phase === 'start'")
    expect(viewSource).toContain('<TerminalBlock')
    expect(viewSource).toContain('maxLines={Infinity}')
    expect(viewSource).toContain('loadImage')
  })

  it('外层标题行：图标常显 ＋ 亮色标题（owner：图标或亮色）', () => {
    expect(viewSource).toContain('sp-sbHeadIcon')
    expect(viewSource).toContain('sp-sbHeadChevron')
    expect(viewSource).toContain('<IconTerminalOutlineRegular')
    expect(cssSource).toContain('.sp-sbHeadIcon')
    expect(cssSource).toMatch(/\.sp-sbHeadIcon\s*\{[^}]*--dsw-alias-state-business-primary/)
    expect(cssSource).toMatch(/\.sp-sbTitle\s*\{[^}]*font-weight:\s*600/)
  })

  it('逐条命令各自可折叠（owner：分别各自折叠）', () => {
    expect(viewSource).toContain('function CommandSection')
    expect(viewSource).toContain('useState(true)')
    expect(viewSource).toContain('aria-expanded={open}')
    expect(viewSource).toContain('const failed = sectionFailed(section)')
    expect(viewSource).toMatch(/result\.sections\.map\(.*CommandSection/)
    expect(cssSource).toContain('.sp-sbSection')
  })

  it('折叠态外层 summary 列出全部命令（owner：外面是个 summary，不只首条）', () => {
    expect(viewSource).toContain('collapsedSummaryLines')
  })

  it('折叠 summary 样式：所有行 $ 提示符统一蓝色，命令行单行省略不换行', () => {
    expect(viewSource).toContain('sp-sbCmdPrompt')
    expect(viewSource).toContain('sp-sbCmdLineText')
    expect(viewSource).toContain('sp-sbCmdPill')
    expect(viewSource).toContain('sp-sbCount')
    expect(cssSource).toMatch(/\.sp-sbCmdPrompt\s*\{[^}]*--dsw-alias-state-business-primary/)
    expect(cssSource).toMatch(/\.sp-sbCmdLineText\s*\{[^}]*text-overflow:\s*ellipsis/)
    expect(cssSource).toMatch(/\.sp-sbCmdLineText\s*\{[^}]*white-space:\s*nowrap/)
    expect(cssSource).toMatch(/\.sp-sbCmdPill\s*\{[^}]*background:\s*var\(--dsw-alias-bg-layer-2\)/)
  })

  it('折叠 summary 是一个代码块（border/底色）；整块可点展开，展开后不重复显示 summary', () => {
    expect(cssSource).toMatch(/\.sp-sbSummary\s*\{[^}]*background:\s*var\(--dsw-alias-markdown-code-block\)/)
    expect(cssSource).toMatch(/\.sp-sbSummary\s*\{[^}]*border:\s*0\.5px solid var\(--dsw-alias-border-l1\)/)
    expect(viewSource).toContain('summary={open ? null : collapsedContent}')
    expect(viewSource).toMatch(/className="sp-sbHead"[\s\S]*onClick=\{expandable \? toggle : undefined\}/)
    expect(cssSource).toMatch(/\.sp-sbHead\[data-expandable\]\s*\{[^}]*cursor:\s*pointer/)
  })

  it('命令行拆分复用 commands-input（单真相源，不在 client 再写一份）', () => {
    expect(modelSource).toMatch(/import \{ splitCommandLines \} from '\.\.\/tools\/serenity-bash\/commands-input\.js'/)
  })
})
