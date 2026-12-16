/**
 * cro/rule-contract.ts — CRO 判据入口的**纯契约层**
 *
 * ## 为什么把这几段从 `rule-entry.ts` 抽出来（2026-12-11）
 *
 * `rule-entry.ts` 是**子进程入口**：它读 stdin、`process.exit()`、写 stdout。
 * 只要单测 import 它，`main()` 立刻执行 ⇒ **覆盖率永远看不见它**（实测 0%，
 * 而它并不是没测：子进程端到端在 `tests/cro.test.ts` 里真 spawn 过）。
 *
 * 「测不到」和「没测」是两件事，但**在覆盖率读数上分不开** —— 这就是本文件存在的理由：
 * 把入口里**不需要进程的**那几段（校验、分类、序列化）搬到一个可 import 的纯模块，
 * 入口只剩「接线」。⇒ 判据从此可以在进程内逐条钉，而入口本身退化到几乎没有分支。
 *
 * ## 🔴 抽取的边界（⛔ 别把 IO 也搬进来）
 *
 * 只搬**纯函数**。`readStdin` / `process.exit` / 动态 `import()` 留在入口 ——
 * 搬进来就会让本模块也变成"import 即产生副作用"，等于把问题搬家而不是解决。
 */

import type * as lib from './lib.js'

/** 判据文件导出的那个函数（宽松类型：⛔ 不信任用户代码） */
export type Rule = (ctx: { snap: unknown; state: Record<string, unknown>; lib: typeof lib }) => unknown

/** 判据返回值的宽松形状 */
export interface RuleDecisionLike {
  wake?: unknown
  prompt?: unknown
  reason?: unknown
}

/** 快照里入口**必须**看到的字段 */
export interface EntrySnapshot {
  identity?: { cccRoot?: string; dirName?: string }
}

/** 一次校验的结果：要么通过（带规范化值），要么带一条人读原因 */
export type Checked<T> = { ok: true; value: T } | { ok: false; error: string }

/**
 * 校验 stdin 原文是**合法快照**。
 *
 * 三层各有一条独立判据（JSON 合法 / 是对象 / 有 identity 两字段）——
 * 合成一句"快照不合法"会让排查时不知道该看哪一层。
 */
export function parseSnapshot(raw: string): Checked<Required<EntrySnapshot>['identity'] & EntrySnapshot> {
  if (raw.trim() === '') return { ok: false, error: '快照为空（stdin 没送到任何内容）' }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (err) {
    return { ok: false, error: `快照不是合法 JSON：${String((err as Error)?.message ?? err)}` }
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: '快照必须是 JSON 对象' }
  }
  const snap = parsed as EntrySnapshot
  if (!snap.identity?.cccRoot || !snap.identity?.dirName) {
    return { ok: false, error: '快照缺少 identity.cccRoot / identity.dirName' }
  }
  return { ok: true, value: snap as Required<EntrySnapshot>['identity'] & EntrySnapshot }
}

/**
 * 校验判据模块的 **default 导出是函数**。
 *
 * 这条错误信息里刻意带上"旧形态已不再执行"——因为它正是最可能发生的形态
 * （把 `continuous-re-occurrence.ts` 改名成 `cro-rule.ts`，内容没改成 `export default`）。
 */
export function checkRuleExport(mod: { default?: unknown }): Checked<Rule> {
  const rule = mod?.default
  if (typeof rule !== 'function') {
    return {
      ok: false,
      error:
        '判据文件必须 `export default` 一个函数 —— 详见 `serenity_bash trajectory cro-guide`' +
        '（⚠️ 旧形态 continuous-re-occurrence.ts 已不再执行，⛔ 别改回那个名字：改了也不会生效）',
    }
  }
  return { ok: true, value: rule as Rule }
}

/** 规范化后的决策（**契约只在这里验一次**，⛔ 不交给每个判据自己记） */
export interface NormalizedDecision {
  wake: boolean
  prompt?: string
  reason?: string
}

/**
 * 把判据的原始返回值规范化。
 *
 * 🔴 **宽容但不猜测**：`wake` 认 `=== true`（`'true'`／`1` 都不算唤起）；
 * `prompt`/`reason` 只接受字符串，其余一律 `undefined`（⛔ 不 `String()` 转换 ——
 * 那会把 `[object Object]` 变成一句人读文案，比丢掉更坏）。
 */
export function normalizeDecision(raw: unknown): NormalizedDecision {
  const d = (raw ?? {}) as RuleDecisionLike
  return {
    wake: d.wake === true,
    prompt: typeof d.prompt === 'string' ? d.prompt : undefined,
    reason: typeof d.reason === 'string' ? d.reason : undefined,
  }
}

/** 把决策序列化成入口要写的那一行（委派给 lib，保持单一实现） */
export function serializeDecision(
  d: NormalizedDecision,
  format: (x: { wake: boolean; prompt?: string; reason?: string }) => string,
): Checked<string> {
  try {
    const out = d.wake
      ? format({ wake: true, prompt: d.prompt, reason: d.reason })
      : format({ wake: false, reason: d.reason })
    return { ok: true, value: out }
  } catch (err) {
    return { ok: false, error: String((err as Error)?.message ?? err) }
  }
}
