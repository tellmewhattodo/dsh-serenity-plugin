/**
 * serenity_bash — 限定的 bash 语法入口（借用语法，不是真正的 bash；v1 覆盖 container_fs 的 14 个动作）。
 * 输出按 stdout／[stderr]／[exit code: N] 渲染（对齐宿主 bash tool 的渲染）。
 * v1.152.0（owner 2026-12-16 令）：cwd 固定为 CCC 根（不暴露 `workdir` 参数，相对路径一律相对根）。
 * v1.153.0（owner 2026-12-16 令）：由 safe_bash 更名 serenity_bash（硬切，无别名）。
 * v1.155.0-dev（owner 2026-12-16 令）：删掉 `description` 参数（省注意力；只留 `command` 一个必填参数）。
 * v1.155.0（P1 吸收）：8 个 ACC 工具变成 shell 命令（dashboard/praxis/ontology/git/msm/localstore/skill/trajectory）——
 *   执行走 `runSerenityBashWithDelegates`，被委派的工具在本进程内直接调用（不经注册表/可见性）。
 * 注册在 src/index.ts 的 config.tools 块；工具名同时登记在 kernel/invariant.ts 与 dsh.plugin.json。
 */

import { defineTool, ToolArgsError, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { Context } from 'cordis'
import type { JsonValue } from '../../kernel/json.js'
import { cccRootForExec, NO_CCC_FROM_AGENT_CWD } from '../../kernel/ccc-roots.js'
import {
  runSerenityBashWithDelegates,
  renderSerenityBashOutcome,
  type SerenityBashOutcome,
} from './service.js'
import { serenityBashToolDescription } from './registry.js'
import type { DelegatePlan } from './delegate.js'
import { createKitTool } from '../kit/index.js'
import { praxisTool } from '../praxis.js'
import { createOntologyTool } from '../ontology-eng.js'
import { gitTool } from '../git/index.js'
import { msmTool } from '../msm/index.js'
import { localstoreTool } from '../localstore/index.js'
import { createSkillCreatorTool } from '../skill-creator.js'
import { createCognitiveTrajectoryTool } from '../cognitive-trajectory.js'
import { createContainerAdminTool } from '../container-admin.js'

function renderText(value: unknown): ContentBlock[] {
  return [{ type: 'text', text: renderSerenityBashOutcome(value as SerenityBashOutcome) }]
}

/** 被委派的工具：只消费 `name` / `execute` / `output.render`（全部来自 `defineTool` 的返回形状） */
interface DelegateTool {
  name: string
  execute: (args: unknown, exec: ToolRunContext) => Promise<unknown>
  output: { render: (args: unknown, value: JsonValue) => ContentBlock[] }
}

/** 委派表：serenity_bash 命令 → 真实 ACC 工具（`planDelegate` 给的工具名查这张表） */
function createDelegateTools(ctx: Context): ReadonlyMap<string, DelegateTool> {
  const tools: readonly DelegateTool[] = [
    createKitTool(ctx) as unknown as DelegateTool,
    praxisTool as unknown as DelegateTool,
    createOntologyTool() as unknown as DelegateTool,
    gitTool as unknown as DelegateTool,
    msmTool as unknown as DelegateTool,
    localstoreTool as unknown as DelegateTool,
    createSkillCreatorTool() as unknown as DelegateTool,
    createCognitiveTrajectoryTool(ctx) as unknown as DelegateTool,
    createContainerAdminTool(ctx) as unknown as DelegateTool,
  ]
  return new Map(tools.map((t) => [t.name, t]))
}

/** 工具渲染 → 文本：委派结果按目标工具自己的 `output.render` 投影，只取文本块 */
function renderDelegateValue(tool: DelegateTool, args: Record<string, unknown>, value: unknown): string {
  const blocks = tool.output.render(args, value as JsonValue)
  return blocks
    .map((b) => (b.type === 'text' ? b.text : ''))
    .filter((s) => s.length > 0)
    .join('\n')
}

/**
 * 创建 serenity_bash 工具（v1.155.0 起为工厂：delegate 命令需要 ctx 才能构造被委派的工具实例）。
 */
export function createSerenityBashTool(ctx: Context) {
  const delegateTools = createDelegateTools(ctx)
  return defineTool({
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
      const runDelegate = async (plan: DelegatePlan): Promise<string> => {
        const tool = delegateTools.get(plan.tool)
        if (tool === undefined) throw new Error(`no delegated tool named "${plan.tool}"`)
        const value = await tool.execute(plan.args, exec)
        return renderDelegateValue(tool, plan.args, value)
      }
      const outcome = await runSerenityBashWithDelegates(
        args.command,
        { root, ...(sessionId === undefined ? {} : { sessionId }) },
        runDelegate,
      )
      return outcome as unknown as JsonValue
    },
  })
}
