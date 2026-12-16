/**
 * serenity_bash — 限定的 bash 语法入口（借用语法，不是真正的 bash；v1 覆盖 container_fs 的 14 个动作）。
 * 输出按 stdout／[stderr]／[exit code: N] 渲染（对齐宿主 bash tool 的渲染）。
 * v1.152.0（owner 2026-12-16 令）：cwd 固定为 CCC 根（不暴露 `workdir` 参数，相对路径一律相对根）。
 * v1.153.0（owner 2026-12-16 令）：由 safe_bash 更名 serenity_bash（硬切，无别名）。
 * v1.155.0-dev（owner 2026-12-16 令）：删掉 `description` 参数（省注意力；只留 `command` 一个必填参数）。
 * 注册在 src/index.ts 的 config.tools 块；工具名同时登记在 kernel/invariant.ts 与 dsh.plugin.json。
 */

import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { JsonValue } from '../../kernel/json.js'
import { cccRootForExec, NO_CCC_FROM_AGENT_CWD } from '../../kernel/ccc-roots.js'
import { runSerenityBash, renderSerenityBashOutcome, type SerenityBashOutcome } from './service.js'
import { serenityBashToolDescription } from './registry.js'

function renderText(value: unknown): ContentBlock[] {
  return [{ type: 'text', text: renderSerenityBashOutcome(value as SerenityBashOutcome) }]
}

export const serenityBashTool = defineTool({
  name: 'serenity_bash',
  description: serenityBashToolDescription(),
  parameters: {
    command: {
      type: 'string',
      required: true,
      description: 'The serenity_bash command to execute (one simple command; run `help` to list the supported commands).',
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
    const root = cccRootForExec(exec)
    if (!root) throw new Error(NO_CCC_FROM_AGENT_CWD)
    const sessionId = (exec as { agent?: { session?: { id?: string } } }).agent?.session?.id
    const outcome = runSerenityBash(args.command, {
      root,
      ...(sessionId === undefined ? {} : { sessionId }),
    })
    return outcome as unknown as JsonValue
  },
})
