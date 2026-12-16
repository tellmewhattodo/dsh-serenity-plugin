/**
 * serenity-bash 解析层：bash 源 → 唯一一条简单命令（命令名 + 字面量参数）。
 * 词法/语法交给 unbash（0 依赖、同步、带位置 AST）；这里只做**形状白名单**与**字面量判定**，
 * 任何展开/替换/管道/重定向/控制流节点一律整条拒绝 —— 不执行半条。
 */

import { parse, type Word, type Command, type PipelineNode, type AndOr } from 'unbash'

export interface SerenityBashCall {
  name: string
  args: string[]
}

export interface SerenityBashFailure {
  code: 'PARSE_ERROR' | 'UNSUPPORTED_SYNTAX' | 'UNSUPPORTED_COMMAND' | 'INVALID_ARGS' | 'PATH_DENIED' | 'COMMAND_FAILED' | 'LIMIT_EXCEEDED'
  message: string
}

export type ParseOutcome =
  | { ok: true; call: SerenityBashCall }
  | { ok: false; failure: SerenityBashFailure }

function describeUnsupported(node: PipelineNode | AndOr): string {
  switch (node.type) {
    case 'Pipeline': return 'pipelines (|)'
    case 'AndOr': return 'command lists (&& / || / ;)'
    case 'Subshell': return 'subshells'
    case 'BraceGroup': return 'brace groups'
    case 'Redirected': return 'redirections'
    case 'Function': return 'functions'
    case 'Coproc': return 'coprocesses'
    case 'If':
    case 'For':
    case 'ArithmeticFor':
    case 'While':
    case 'Select':
    case 'Case':
    case 'TestCommand':
    case 'ArithmeticCommand':
      return `compound commands (${node.type})`
    default:
      return (node as { type: string }).type
  }
}

/** 字面量词 → 字符串；含任何展开/通配/替换（非字面量 part）→ null（拒绝） */
export function literalWordValue(word: Word): string | null {
  const parts = word.parts
  // 无 parts = 无引号/无展开/无通配的普通词（unbash 只在有特殊结构时才产出 parts）；
  // value = 去掉反斜杠转义后的字面量（word.js 的 unescapeBareValue）。
  if (parts === undefined) return word.value
  let out = ''
  for (const part of parts) {
    switch (part.type) {
      case 'Literal':
      case 'SingleQuoted':
      case 'AnsiCQuoted':
        out += part.value
        break
      case 'DoubleQuoted': {
        for (const child of part.parts) {
          if (child.type !== 'Literal') return null
          out += child.value
        }
        break
      }
      default:
        // Glob / SimpleExpansion / ParameterExpansion / CommandExpansion / ArithmeticExpansion /
        // ProcessSubstitution / ExtendedGlob / BraceExpansion / LocaleString ⇒ 不支持
        return null
    }
  }
  return out
}

export function parseSerenityBash(script: string): ParseOutcome {
  const parsed = parse(script)
  const errors = parsed.errors ?? []
  if (errors.length > 0) {
    const first = errors[0]!
    return { ok: false, failure: { code: 'PARSE_ERROR', message: `syntax error at position ${first.pos}: ${first.message}` } }
  }
  if (parsed.commands.length === 0) {
    return { ok: false, failure: { code: 'UNSUPPORTED_SYNTAX', message: 'empty command' } }
  }
  if (parsed.commands.length > 1) {
    return { ok: false, failure: { code: 'UNSUPPORTED_SYNTAX', message: 'multiple commands are not supported (one simple command per call)' } }
  }
  const statement = parsed.commands[0]!
  if (statement.background) {
    return { ok: false, failure: { code: 'UNSUPPORTED_SYNTAX', message: 'background commands (&) are not supported' } }
  }
  const node = statement.command
  if (node.type !== 'Command') {
    return { ok: false, failure: { code: 'UNSUPPORTED_SYNTAX', message: `${describeUnsupported(node)} are not supported` } }
  }
  const command: Command = node
  if (command.redirects.length > 0) {
    return { ok: false, failure: { code: 'UNSUPPORTED_SYNTAX', message: 'redirections are not supported' } }
  }
  if (command.prefix.length > 0) {
    return { ok: false, failure: { code: 'UNSUPPORTED_SYNTAX', message: 'assignments and prefix redirections are not supported' } }
  }
  if (command.name === undefined) {
    return { ok: false, failure: { code: 'UNSUPPORTED_SYNTAX', message: 'missing command name' } }
  }
  const name = literalWordValue(command.name)
  if (name === null || name === '') {
    return { ok: false, failure: { code: 'UNSUPPORTED_SYNTAX', message: `unsupported command name: ${command.name.text}` } }
  }
  const args: string[] = []
  for (const item of command.suffix) {
    if (item.type === 'Word') {
      const value = literalWordValue(item)
      if (value === null) {
        return { ok: false, failure: { code: 'UNSUPPORTED_SYNTAX', message: `expansions / globbing are not supported in argument: ${item.text}` } }
      }
      args.push(value)
      continue
    }
    if (item.type === 'Assignment') {
      return { ok: false, failure: { code: 'UNSUPPORTED_SYNTAX', message: 'variable assignments are not supported' } }
    }
    return { ok: false, failure: { code: 'UNSUPPORTED_SYNTAX', message: 'redirections are not supported' } }
  }
  return { ok: true, call: { name, args } }
}
