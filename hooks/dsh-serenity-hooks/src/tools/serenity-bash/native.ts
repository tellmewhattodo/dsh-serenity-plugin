/**
 * serenity_bash 的原生命令分发器（v1.158.0）。
 *
 * 新模型（owner 2026-12-16 19:28 令）：ACC 的每项能力都是 **serenity_bash 自己的命令** ——
 * 不是「另外注册一个工具、从模型面藏起来、由这里代理调用」。所以这里直接调各能力模块导出的 `run`，
 * 不经任何工具对象（v1.155.0 的旧实现走 `tool.execute` + `tool.output.render`，那是被否掉的形态）。
 *
 * 三条职责，只有这三条：
 *   ① 命令名 → 能力（{@link SERENITY_CAPABILITIES}）
 *   ② `help <command>` 的正文（能力文档 ＋ 参数表；模型再没有工具 schema 可读了）
 *   ③ 能力返回值 → 给模型看的文本（宿主的 `output.render` 交回给本插件的唯一一处）
 */

import { isCapabilityExit, isCapabilityMedia, type SerenityCapability, type SerenityCapabilityEnv } from './capability.js'
import { DIAGRAM_CAPABILITY } from '../diagram.js'
import { ADMIN_CAPABILITY } from '../container-admin.js'
import { TRAJECTORY_CAPABILITY } from '../cognitive-trajectory.js'
import { DASHBOARD_CAPABILITY } from '../kit/index.js'
import { GIT_CAPABILITY } from '../git/index.js'
import { LOCALSTORE_CAPABILITY } from '../localstore/index.js'
import { MSM_CAPABILITY } from '../msm/index.js'
import { ONTOLOGY_CAPABILITY } from '../ontology-eng.js'
import { PRAXIS_CAPABILITY } from '../praxis.js'
import { SKILL_CAPABILITY } from '../skill-creator.js'
import { BROWSER_CAPABILITY } from '../browser-slot/index.js'
import { IM_BRIDGE_CAPABILITY } from '../im-bridge.js'
import { EMAIL_BRIDGE_CAPABILITY } from '../email-bridge.js'
import { SIDECAR_CAPABILITY } from '../sidecar.js'
import { RELAY_CAPABILITY } from '../relay.js'
import { SLEEP_CAPABILITY } from '../sleep.js'
import {
  GLOB_CAPABILITY,
  GREP_CAPABILITY,
  READ_CAPABILITY,
  READ_IMAGE_CAPABILITY,
  WEB_FETCH_CAPABILITY,
  WEB_SEARCH_CAPABILITY,
} from './host-commands.js'

/** 命令名 → 能力（命令名与 `registry.ts` 的元数据表同名；规划器只产出这里的键） */
export const SERENITY_CAPABILITIES: Readonly<Record<string, SerenityCapability>> = {
  dashboard: DASHBOARD_CAPABILITY,
  praxis: PRAXIS_CAPABILITY,
  ontology: ONTOLOGY_CAPABILITY,
  container_git: GIT_CAPABILITY,
  msm: MSM_CAPABILITY,
  localstore: LOCALSTORE_CAPABILITY,
  skill: SKILL_CAPABILITY,
  trajectory: TRAJECTORY_CAPABILITY,
  admin: ADMIN_CAPABILITY,
  diagram: DIAGRAM_CAPABILITY,
  browser: BROWSER_CAPABILITY,
  read: READ_CAPABILITY,
  grep: GREP_CAPABILITY,
  read_image: READ_IMAGE_CAPABILITY,
  web_fetch: WEB_FETCH_CAPABILITY,
  glob: GLOB_CAPABILITY,
  web_search: WEB_SEARCH_CAPABILITY,
  'im-bridge': IM_BRIDGE_CAPABILITY,
  'email-bridge': EMAIL_BRIDGE_CAPABILITY,
  sidecar: SIDECAR_CAPABILITY,
  relay: RELAY_CAPABILITY,
  sleep: SLEEP_CAPABILITY,
}

/** 能力返回值 → 文本：字符串原样，其余 JSON.stringify（与旧各工具 `output.render` 同一形态） */
export function renderCapabilityValue(value: unknown): string {
  if (isCapabilityMedia(value)) return value.text
  if (isCapabilityExit(value)) return value.text
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2)
}

/** `help <command>` 的能力正文：说明 ＋ 参数表（无此能力 ⇒ null） */
export function capabilityHelpText(command: string): string | null {
  const cap = SERENITY_CAPABILITIES[command]
  if (cap === undefined) return null
  const parts: string[] = [cap.doc.details]
  const params = Object.entries(cap.doc.parameters ?? {})
  if (params.length > 0) {
    const lines = params.map(([name, p]) => {
      const head = `  ${name}${p.required === true ? ' (required)' : ''}${p.type === undefined ? '' : `: ${p.type}`}${p.enum === undefined ? '' : ` — one of ${p.enum.join(' / ')}`}`
      return p.description === undefined ? head : `${head}\n      ${p.description}`
    })
    parts.push(`Parameters:\n${lines.join('\n')}`)
  }
  return parts.join('\n\n')
}

/** 执行一条原生命令（参数已由 `plan.ts` 规划）；未知命令 ⇒ 抛错（规划器与本表不同步 = 缺陷，须响亮） */
export async function runCapability(
  command: string,
  args: Record<string, unknown>,
  env: SerenityCapabilityEnv,
): Promise<unknown> {
  const cap = SERENITY_CAPABILITIES[command]
  if (cap === undefined) throw new Error(`no native serenity_bash capability named "${command}"`)
  return await cap.run(args, env)
}
