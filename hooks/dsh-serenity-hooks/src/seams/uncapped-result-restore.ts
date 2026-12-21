/**
 * seams/uncapped-result-restore.ts — `serenity_bash` 的 uncapped 命令（praxis）拿全文
 *
 * ## 为什么需要（owner 2026-12-16 22:5x 令）
 *
 * 宿主 `@deepseek-ai/dsh-spill-policy`（dsh-base 默认 `maxInlineTokens: 12500`）按 token 预算
 * 折叠超限的工具结果（留头尾 ＋ spill 文件通知）。`praxis eap` 返 72 KB ⇒ 被折叠，模型读不到全文。
 * owner 令：「加大限制量到不超 或者专门给 praxis 豁免」⇒ 取后者：只豁免 `serenity_bash` 的
 * uncapped 命令（元数据 `uncapped` = 单一真相源），其余工具仍走宿主 12500 预算（不放大全局上限）。
 *
 * ## 为什么必须挂 prepend（本模块唯一脆点，登记在此）
 *
 * `tools/post-execute` 是 waterfall：最外层先跑，`next()` 才进内层。spill-policy 用 `prepend` 注册，
 * 而本插件在 dsh-base 之后加载 ⇒ 同为 prepend 时后注册者更靠外 ⇒ 本钩子包住 spill-policy：
 * 先 `next()` 拿它折叠后的决策，再把执行产出 `result.content` 原样放回。
 * ⚠️ 若宿主改了注册顺序（本钩子不再是最外层）⇒ 失效后退化回「被折叠」的现状，不会损坏内容。
 * 真机判据 = `praxis eap` 结果不含 `Full formatted result stored at`。
 *
 * ## 边界
 * · 只认 `serenity_bash` ＋ `isUncappedCommand`；只改 `content`，⛔ 不动 `value`（同 full-read 的边界）
 * · 永不抛：挂在每轮返回路径上 ⇒ 任何异常原样放行
 */

import { isUncappedCommand } from '../tools/serenity-bash/registry.js'
import { commandLinesOfInput } from '../tools/serenity-bash/commands-input.js'

/** 一条命令文本的首 token（命令名）；非字符串/空 ⇒ '' */
export function commandNameOf(value: unknown): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (trimmed.length === 0) return ''
  return trimmed.split(/\s+/)[0] ?? ''
}

/** `commands` 数组里是否有 uncapped 命令（多命令里 praxis 不在第一条也要豁免）；旧字符串形态容错 */
export function uncappedCommandIn(value: unknown): boolean {
  return commandLinesOfInput(value).some((entry) => isUncappedCommand(commandNameOf(entry)))
}

function sameContent(a: unknown, b: unknown): boolean {
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

export function registerUncappedResultRestore(ctx: unknown): void {
  const on = ctx === null || ctx === undefined
    ? undefined
    : (ctx as {
      on?: (name: string, fn: (...a: never[]) => unknown, opts?: { prepend?: boolean }) => void
    }).on
  if (typeof on !== 'function') return

  on.call(ctx, 'tools/post-execute', async (
    exec: { name?: string; arguments?: { commands?: unknown } },
    result: { isError?: boolean; content?: unknown },
    next: () => Promise<unknown>,
  ): Promise<unknown> => {
    const downstream = await next()
    try {
      if (exec?.name !== 'serenity_bash') return downstream
      if (!uncappedCommandIn(exec.arguments?.commands)) return downstream
      const ds = downstream as { kind?: string; content?: unknown } | null
      if (ds?.kind !== 'accept') return downstream
      if (Object.hasOwn(ds, 'value')) return downstream
      const original = result?.content
      if (!Array.isArray(original) || original.length === 0) return downstream
      // 下游没动过 content ⇒ 没被折叠，原样放行
      if (ds.content === undefined || sameContent(ds.content, original)) return downstream
      return { ...ds, content: original }
    } catch {
      return downstream
    }
  }, { prepend: true })
}
