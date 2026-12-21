/**
 * serenity_bash — 宁静号自身最重要的工具：限定的 bash 语法入口（借用语法，不是真正的 bash）。
 * 输出按 stdout／[stderr]／[exit code: N] 渲染（对齐宿主 bash tool 的渲染）。
 * v1.152.0（owner 2026-12-16 令）：cwd 固定为 CCC 根（不暴露 `workdir` 参数，相对路径一律相对根）。
 * v1.153.0（owner 2026-12-16 令）：由 safe_bash 更名 serenity_bash（硬切，无别名）。
 * v1.155.0-dev（owner 2026-12-16 令）：删掉 `description` 参数（省注意力；只留 `command` 一个必填参数）。
 * v1.158.0（owner 2026-12-16 19:28 令，**当前模型**）：ACC 的能力是它的**原生命令**，不是被隐藏的别的工具 ——
 *   执行走 `runSerenityBashAsync` ＋ `native.ts`（直接调各能力的 `run`，不经工具对象）；
 *   2026-12-21 起插件只注册 1 个工具（serenity_bash）；diagram／browser／im-bridge 与被收编的
 *   read/grep/read_image/web_fetch 都是它的原生命令。
 * 注册在 src/index.ts 的 config.tools 块；工具名同时登记在 kernel/invariant.ts 与 dsh.plugin.json。
 */

import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { Context } from 'cordis'
import type { JsonValue } from '../../kernel/json.js'
import { cccRootForExec, NO_CCC_FROM_AGENT_CWD } from '../../kernel/ccc-roots.js'
import {
  runSerenityBashAsync,
  renderSerenityBashOutcome,
  type SerenityBashOutcome,
} from './service.js'
import { serenityBashToolDescription } from './registry.js'
import { runCapability, renderCapabilityValue } from './native.js'
import { capabilityMediaImageOf } from './capability.js'
import { renderImageBlocks } from '../attachment-image.js'
import { isSubagentSession } from '../../trajectory/user-quotes.js'
import { splitCommandLines } from './commands-input.js'

function renderText(value: unknown): ContentBlock[] {
  const outcome = value as SerenityBashOutcome
  const images = outcome.images ?? (outcome.image === undefined || outcome.image === null ? [] : [outcome.image])
  return renderImageBlocks(renderSerenityBashOutcome(outcome), images)
}

/** 创建 serenity_bash 工具（原生命令需要 ctx：部分能力要取宿主服务） */
export function createSerenityBashTool(ctx: Context) {
  return defineTool({
    name: 'serenity_bash',
    description: serenityBashToolDescription(),
    parameters: {
      commands: {
        type: 'string',
        required: true,
        description: 'The command lines to execute — one simple command per line (separate multiple commands with newlines), run serially in order and every output is kept; a failing command does not stop the rest; write each command itself without prefixing the tool name `serenity_bash` (run `help` to list the supported commands).',
      },
    },
    output: {
      schema: { type: 'json' },
      render: (_args, value) => renderText(value),
    },
    async execute(args, exec) {
      const raw = args.commands
      if (typeof raw !== 'string') {
        throw new ToolArgsError(['invalid commands: expected a string of command lines (one simple command per line)'])
      }
      const commands = splitCommandLines(raw)
      if (commands.length === 0) {
        throw new ToolArgsError(['invalid commands: expected a non-empty string of command lines (one simple command per line)'])
      }
      const root = cccRootForExec(exec)
      if (!root) throw new Error(NO_CCC_FROM_AGENT_CWD)
      const sessionId = (exec as { agent?: { session?: { id?: string } } }).agent?.session?.id
      // 2026-12-16：subagent 子会话不得用 trajectory 命令（见 service.ts preflight）
      const subagent = isSubagentSession((exec as { agent?: { session?: unknown } }).agent?.session)
      const outcome = await runSerenityBashAsync(
        commands,
        { root, ...(sessionId === undefined ? {} : { sessionId }), subagent },
        async (plan) => {
          const value = await runCapability(plan.command, plan.args, { root, exec, ctx })
          return { text: renderCapabilityValue(value), image: capabilityMediaImageOf(value) }
        },
      )
      return outcome as unknown as JsonValue
    },
  })
}
