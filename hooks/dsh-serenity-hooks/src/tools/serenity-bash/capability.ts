/**
 * serenity_bash 的「原生命令」契约（v1.158.0，owner 2026-12-16 19:28 令）。
 *
 * 新模型：ACC 的每项能力（dashboard ／ praxis ／ ontology ／ git ／ msm ／ localstore ／
 * skill ／ trajectory ／ admin）都是 **serenity_bash 自己的命令** ——
 * 不是「另外注册一个工具、从模型面藏起来、再由 serenity_bash 代理调用」。
 * ⇒ 各能力模块不再导出 `defineTool` 工具壳，只导出这里的两样东西：
 *   · `doc` — 给模型看的说明（`serenity_bash help <command>` 的正文与参数表）
 *   · `run` — 直接调用的实现（接收已规划好的参数对象与执行环境）
 *
 * 判据（为什么参数表还留在 `doc` 里）：模型没有工具 schema 可读了 ——
 * 旧工具的参数说明（`at` / `id` / `action`…）是它学会正确用法的唯一来源，所以随能力走，
 * 由 `help <command>` 打出来；它**不是**校验器（校验在 `plan.ts` 的规划器与各能力内部）。
 */

import type { Context } from 'cordis'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'

/** 规划器（`plan.ts`）产出的参数对象（键与旧工具参数同名，值已按命令行语法归一） */
export type SerenityCapabilityArgs = Record<string, unknown>

/** 执行环境 —— `root` 由 serenity_bash 解析一次；`exec`/`ctx` 透传给需要会话或宿主服务的命令 */
export interface SerenityCapabilityEnv {
  readonly root: string
  readonly exec: ToolRunContext
  readonly ctx: Context
}

/** 参数文档（只作文档：`help <command>` 逐条打印） */
export interface SerenityCapabilityParamDoc {
  readonly type?: string
  readonly items?: { readonly type?: string }
  readonly enum?: readonly string[]
  readonly required?: boolean
  readonly description?: string
}

export interface SerenityCapabilityDoc {
  /** `help <command>` 的正文：能力做什么、边界在哪、哪些规矩不能破 */
  readonly details: string
  /** 参数表（名字 → 说明） */
  readonly parameters?: Readonly<Record<string, SerenityCapabilityParamDoc>>
}

export interface SerenityCapability {
  readonly doc: SerenityCapabilityDoc
  readonly run: (args: SerenityCapabilityArgs, env: SerenityCapabilityEnv) => Promise<unknown> | unknown
}
