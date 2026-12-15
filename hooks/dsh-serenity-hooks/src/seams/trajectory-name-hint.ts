/**
 * seams/trajectory-name-hint.ts — 轨迹命名提示（动态提示词单独立线）
 *
 * owner 2026-12-15：轨迹的显示名来自 `<轨迹目录>/name.md`。没有 name.md 的轨迹，
 * 本 section 在系统提示词每次装配时注入一句提示，让会话给它的轨迹起名并创建 name.md。
 * name.md 一旦存在，下一次装配返回空串（宿主丢弃空 section）——提示自动消失，无需状态。
 */

import type { Context } from 'cordis'
import type { AssembleContext } from '@deepseek-ai/dsh-system-prompt'
import { agentCwdFor, cccRootForCwd } from '../kernel/ccc-roots.js'
import { readLastBound } from '../trajectory/bound.js'
import { readTrajectoryName } from '../trajectory/core.js'
import { eventToken } from '../trajectory/assistant.js'

/** 轨迹命名提示正文（纯函数，导出供单测）。 */
export function trajectoryNameHintText(dirName: string): string {
  return `${eventToken('name')} This cognitive trajectory has no name yet. `
    + `Write a short, human-readable name (a few words) as the first line of AGENT_SESSIONS/${dirName}/name.md — `
    + 'plain text or a Markdown heading both work (e.g. "# Research notes"). '
    + 'It shows in the sidebar right away and this notice disappears once the file exists.'
}

/** 该会话绑定的轨迹目录名；无绑定或读不到 ⇒ null（不注入）。 */
function boundDirNameOf(session: unknown): string | null {
  try {
    const rec = readLastBound(session)
    return rec !== null && typeof rec.dirName === 'string' && rec.dirName !== '' ? rec.dirName : null
  } catch {
    return null
  }
}

/**
 * 全局注册轨迹命名提示 section（order -44，排在入口身份 -50 与 skill -45 之后）。
 *
 * text 每次装配重新求值：绑定变化 / name.md 建好或删掉都即时生效，不缓存。
 */
export function registerTrajectoryNameHintSection(ctx: Context): void {
  try {
    ctx.systemPrompt.section({
      name: 'serenity-trajectory-name',
      order: -44,
      text: (context: AssembleContext) => {
        const agent = context.agent
        if (!agent) return ''
        const root = cccRootForCwd(agentCwdFor(agent as { session?: { header?: { cwd?: string } } }))
        if (!root) return ''
        const dirName = boundDirNameOf((agent as { session?: unknown }).session)
        if (dirName === null) return ''
        return readTrajectoryName(root, dirName) === null ? trajectoryNameHintText(dirName) : ''
      },
    })
    console.log('[serenity-hooks] ✓ 轨迹命名提示 section 已注册（无 name.md 时注入）')
  } catch (err) {
    console.error(`[serenity-hooks] ✗ 轨迹命名提示 section 注册失败: ${(err as Error).message}`)
  }
}
