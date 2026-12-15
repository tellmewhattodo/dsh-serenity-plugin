/**
 * safe_bash — 安全模式下的有限 bash 替身（v1 覆盖 container_fs 的 14 个动作）。
 * 与宿主 bash tool 的出入对齐：`description` / `command` / `workdir` 参数，结果按 stdout／[stderr]／[exit code: N] 渲染。
 * 尚未注册进插件工具面（v1.151.1 验证后再接线）—— 注册面在注册表与 invariant 里另行登记。
 */

import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { JsonValue } from '../../kernel/json.js'
import { cccRootForExec, NO_CCC_FROM_AGENT_CWD } from '../../kernel/ccc-roots.js'
import { runSafeBash, renderSafeBashOutcome, type SafeBashOutcome } from './service.js'
import { safeBashToolDescription } from './registry.js'

function renderText(value: unknown): ContentBlock[] {
  return [{ type: 'text', text: renderSafeBashOutcome(value as SafeBashOutcome) }]
}

export const safeBashTool = defineTool({
  name: 'safe_bash',
  description: safeBashToolDescription(),
  parameters: {
    description: {
      type: 'string',
      required: true,
      description: 'Clear, concise description of what this command does in active voice, '
        + '5-10 words (shown in the UI). Examples: "ls" → "List files in current directory"; '
        + '"touch a.txt" → "Create an empty file".',
    },
    command: {
      type: 'string',
      required: true,
      description: 'The safe_bash command to execute (one simple command; run `help` to list the supported commands).',
    },
    workdir: {
      type: 'string',
      description: 'Working directory for this command. Defaults to the CCC root; a relative path resolves against it and must stay inside the root.',
    },
  },
  output: {
    schema: { type: 'json' },
    render: (_args, value) => renderText(value),
  },
  async execute(args, exec) {
    if (args.command.trim().length === 0) {
      throw new ToolArgsError(['invalid command: expected a non-empty string'])
    }
    if (args.description.trim().length === 0) {
      throw new ToolArgsError(['invalid description: expected a non-empty string'])
    }
    const root = cccRootForExec(exec)
    if (!root) throw new Error(NO_CCC_FROM_AGENT_CWD)
    const sessionId = (exec as { agent?: { session?: { id?: string } } }).agent?.session?.id
    const outcome = runSafeBash(args.command, {
      root,
      ...(args.workdir === undefined ? {} : { workdir: args.workdir }),
      ...(sessionId === undefined ? {} : { sessionId }),
    })
    return outcome as unknown as JsonValue
  },
})
