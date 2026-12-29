/**
 * client/serenity-bash-result.ts — serenity_bash 工具卡的纯派生模型
 *
 * 读 props 里已有的三样东西：args.commands（数组，旧记录是换行分隔字符串）、结果的 text 块、
 * 结果的 image 块。不触 DOM，可在 node 测试。
 */
import type { ToolArgs } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { ToolResultNode } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { splitCommandLines } from '../tools/serenity-bash/commands-input.js'
import { renderableImage } from './diagram-result.js'
import type { DiagramImageRef } from './diagram-result.js'

/** 本视图认领的 wire Tool 名（= 注册键）。唯一定义在 `diagram-result.ts`（那边不引本文件，避免环） */
export { SERENITY_BASH_TOOL_NAME } from './diagram-result.js'

/** 一条命令的展示段：调用的命令行 ＋ 它的返回。 */
export interface SerenityBashSection {
  readonly command: string
  /** 该条命令的输出（已剥掉尾部 `[exit code: N]`；`(no output)` 归一为空串）。 */
  readonly output: string
  /** 退出码；0 = 渲染器以省略标记表示成功。 */
  readonly exitCode: number
}

/** 一份已结算结果的展示材料。 */
export interface SerenityBashResultModel {
  readonly commands: readonly string[]
  /** 逐命令段；null = 文本与命令对不上（窗口截断等）⇒ 调用方显示原始输出。 */
  readonly sections: readonly SerenityBashSection[] | null
  readonly text: string
  readonly images: readonly DiagramImageRef[]
  readonly isError: boolean
  /** 失败且无文字块时的兜底行（`name: code`）。 */
  readonly errorLine: string | null
}

/** 读调用参数里的命令行：当前形态是数组；旧记录是换行分隔字符串。 */
export function commandLinesOfArgs(args: ToolArgs): string[] {
  const value = args.value('commands')
  if (Array.isArray(value)) {
    return value
      .filter((line): line is string => typeof line === 'string')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
  }
  const text = args.text('commands')
  return text === undefined ? [] : splitCommandLines(text)
}

const EXIT_MARKER = /(?:^|\n)\[exit code: (-?\d+)\]$/

function sectionOf(command: string, raw: string): SerenityBashSection {
  let body = raw
  if (body.endsWith('\n')) body = body.slice(0, -1)
  const marker = EXIT_MARKER.exec(body)
  let exitCode = 0
  if (marker !== null) {
    exitCode = Number(marker[1])
    body = body.slice(0, marker.index)
  }
  return { command, output: body === '(no output)' ? '' : body, exitCode }
}

function headerIndex(text: string, header: string, from: number): number {
  let at = text.indexOf(header, from)
  while (at !== -1) {
    if (at === 0 || text[at - 1] === '\n') return at
    at = text.indexOf(header, at + 1)
  }
  return -1
}

/**
 * 把 `renderSerenityBashOutcome` 渲染出的文本拆回逐命令段。
 * 多命令每段以 `$ <命令>` 行开头（单命令没有段头）；对不上返回 null，由调用方回退原始文本。
 */
export function parseSerenityBashSections(text: string, commands: readonly string[]): SerenityBashSection[] | null {
  if (commands.length === 0) return null
  if (commands.length === 1) return [sectionOf(commands[0]!, text)]
  const firstHeader = `$ ${commands[0]!}\n`
  if (!text.startsWith(firstHeader)) return null
  const sections: SerenityBashSection[] = []
  let bodyStart = firstHeader.length
  for (let i = 1; i < commands.length; i += 1) {
    const header = `$ ${commands[i]!}\n`
    const at = headerIndex(text, header, bodyStart)
    if (at === -1) return null
    sections.push(sectionOf(commands[i - 1]!, text.slice(bodyStart, at)))
    bodyStart = at + header.length
  }
  sections.push(sectionOf(commands[commands.length - 1]!, text.slice(bodyStart)))
  return sections
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null
}

function errorLineOf(block: ToolResultNode): string | null {
  const error = recordOf(block.error)
  if (error === null) return null
  const name = typeof error.name === 'string' ? error.name : ''
  const code = typeof error.code === 'string' ? error.code : ''
  return name !== '' && code !== '' ? `${name}: ${code}` : null
}

/** 读结果里的文字块、图片块与错误兜底，并把文字拆回逐命令段。 */
export function serenityBashResultModel(block: ToolResultNode): SerenityBashResultModel {
  const raw: unknown = block.content
  const content = Array.isArray(raw) ? (raw as readonly ToolResultNode['content'][number][]) : []
  const texts: string[] = []
  const images: DiagramImageRef[] = []
  for (const entry of content) {
    if (recordOf(entry) === null) continue
    if (entry.type === 'text') {
      texts.push(entry.text)
      continue
    }
    if (entry.type === 'image') {
      const ref = renderableImage(entry.attachment)
      if (ref !== null) images.push(ref)
    }
  }
  const text = texts.join('\n')
  const commands = commandLinesOfArgs(block.args)
  const errorLine = text === '' && block.isError === true ? errorLineOf(block) : null
  return {
    commands,
    sections: parseSerenityBashSections(text, commands),
    text,
    images,
    isError: block.isError === true,
    errorLine,
  }
}

const PREDICATE_COMMANDS = new Set(['grep', 'test'])

/**
 * 非零退出码是否算失败。grep 无命中、test 为假按约定退出 1——命令做完了，答案是否；
 * 带 [stderr] 的 1 才是真失败（COMMAND_FAILED 同样退出 1）。
 */
export function sectionFailed(section: SerenityBashSection): boolean {
  if (section.exitCode === 0) return false
  if (section.exitCode === 1 && PREDICATE_COMMANDS.has(splitCommandLine(section.command).name)) {
    return section.output.startsWith('[stderr]')
  }
  return true
}

/** 首个真正失败的退出码（header 的失败徽标用）；没有则 null。 */
export function firstFailureExit(sections: readonly SerenityBashSection[] | null): number | null {
  if (sections === null) return null
  for (const section of sections) {
    if (sectionFailed(section)) return section.exitCode
  }
  return null
}

/** 单行摘要：取首个换行之前的部分。 */
export function firstLine(text: string): string {
  const index = text.indexOf('\n')
  return index === -1 ? text : text.slice(0, index)
}

/** 折叠态外层 summary 的逐行文本：这一条调用里的全部命令；没有命令时退回 fallback。 */
export function collapsedSummaryLines(commands: readonly string[], fallback: string): string[] {
  if (commands.length > 0) return [...commands]
  return fallback === '' ? [] : [fallback]
}

/** 把一条命令行拆成「命令名 + 其余参数」（首个空白之前 / 之后）——摘要里的命令名要做小标签。 */
export function splitCommandLine(line: string): { name: string; rest: string } {
  const trimmed = line.trim()
  const space = trimmed.search(/\s/)
  if (space === -1) return { name: trimmed, rest: '' }
  return { name: trimmed.slice(0, space), rest: trimmed.slice(space + 1).trim() }
}
