/**
 * seams/trajectory-name-hint.ts — 轨迹命名提示（additionalContexts 通道的单独立线）
 *
 * owner 2026-12-15：轨迹的显示名来自 `<轨迹目录>/name.md`。没有 name.md 的轨迹，
 * 每次工具执行后（tools/post-execute）把一句命名提示挂进 additionalContexts，
 * 随下一步的上下文交给模型（与 lifecycle / msm-skill-notice 同通道；⛔ 不进系统提示词 section，
 * ⛔ 不走 systemPrompt.context 的快照去重）。name.md 一旦存在，下一次工具执行即不再附加
 * ——提示自动消失，无需状态。
 */

import type { Context } from 'cordis'
import type { PostToolDecision } from '@deepseek-ai/dsh-tools'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { cccRootForExec } from '../kernel/ccc-roots.js'
import { readLastBound } from '../trajectory/bound.js'
import { readTrajectoryName } from '../trajectory/core.js'
import { eventToken } from '../trajectory/assistant.js'
import { makeInjection, toMessage } from '../kernel/injection.js'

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
 * 在 `tools/post-execute` 上注册轨迹命名提示（additionalContexts，不唤醒）。
 *
 * 每条工具结果返回后重读绑定与 name.md：绑定缺失 / 非 CCC / 无 agent / 已有 name.md ⇒ 原样放行。
 * ⚠️ 语义是"工具执行后的一次提醒"；一次轮次内若调了多次工具且仍未命名，会重复附加
 * ——与本仓 lifecycle 提醒同形：**持续到 name.md 出现为止**。
 */
export function registerTrajectoryNameHint(ctx: Context): void {
  try {
    ctx.on('tools/post-execute', async (exec, _result, next): Promise<PostToolDecision> => {
      const downstream = await next()
      try {
        const session = (exec as { agent?: { session?: unknown } }).agent?.session
        if (!session) return downstream
        const root = cccRootForExec(exec as never)
        if (!root) return downstream
        const dirName = boundDirNameOf(session)
        if (dirName === null) return downstream
        if (readTrajectoryName(root, dirName) !== null) return downstream
        const text = trajectoryNameHintText(dirName)
        const msg = toMessage(makeInjection({
          origin: 'acc',
          form: 'notice',
          summary: '轨迹命名提示',
          text,
          blocks: [text],
          delivery: 'this-step',
        }))
        const ds = (downstream ?? {}) as { additionalContexts?: unknown[] }
        const existing = Array.isArray(ds.additionalContexts) ? ds.additionalContexts as UserMessage[] : []
        return { ...ds, additionalContexts: [...existing, msg] } as PostToolDecision
      } catch {
        return downstream
      }
    })
    console.log('[serenity-hooks] ✓ 轨迹命名提示已注册（无 name.md 时随工具结果注入 additionalContexts）')
  } catch (err) {
    console.error(`[serenity-hooks] ✗ 轨迹命名提示注册失败: ${(err as Error).message}`)
  }
}
