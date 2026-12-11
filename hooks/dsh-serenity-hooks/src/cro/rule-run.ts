/**
 * cro/rule-run.ts — CRO 判据入口的**可注入执行体**（进程无关）
 *
 * ## 为什么还要再抽一层（这是被自己的读数逼出来的）
 *
 * 2026-12-11 我先把纯校验抽到 `rule-contract.ts`，然后**去读覆盖率证伪自己**：
 *   · `rule-contract.ts` ⇒ **100%**
 *   · `rule-entry.ts`    ⇒ 仍 **0%**（103 条语句一条没覆盖）
 * 我的推断「入口只剩接线、分支趋近于零」**被数据否掉了一半**：接线本身也有 100 多行，
 * 而且它同样是**判据**（参数校验、加载失败、判据抛错、序列化失败 —— 每一条都有用户可见后果）。
 *
 * ## 解法：把「读 stdin / exit / 动态 import」变成**注入的四件**
 *
 * `runRule(deps)` 不碰任何全局：它拿 `argv` / `readStdin` / `loadModule` / `report` 四个依赖。
 *   · 生产路径由 `rule-entry.ts` 传入真实现（行为逐字不变）；
 *   · 测试路径传替身 ⇒ **入口的每一条错误分支都能在进程内断言**。
 *
 * ⚠️ 这不是"为了覆盖率而重构"：`die()` 分支原本**没有任何判据**，
 *    而这四条正是"判据文件写错时轨迹会看到什么"的全部内容。
 */
import type * as lib from './lib.js'
import { parseSnapshot, checkRuleExport, normalizeDecision, serializeDecision, type Rule } from './rule-contract.js'

/** `runRule` 需要的全部外部能力（⛔ 刻意不含任何默认值 —— 缺一个就编译不过） */
export interface RuleRunDeps {
  /** 进程参数（`[argv0, entry, <rulePath>]`） */
  argv: readonly string[]
  /** 一次读完 stdin */
  readStdin: () => Promise<string>
  /** 动态加载判据模块 */
  loadModule: (absPath: string) => Promise<{ default?: unknown }>
  /** 判据文件是否存在 */
  exists: (absPath: string) => boolean
  /** CRO 库（由入口 import 好再传进来，⛔ 不在这里 import 真 lib —— 那会绑定单例） */
  lib: typeof lib
  /** 成功：写 stdout */
  write: (text: string) => void
  /** 失败：stderr 一行 + 非零退出（由调用方决定怎么实现） */
  fail: (message: string) => void
}

/**
 * 执行一次判据调用。
 *
 * 返回 `true` = 正常完成（已 `write`）；`false` = 已走 `fail`。
 * ⚠️ 入口拿 `false` 之后**只负责退出**，不再判断原因 —— 原因已由 `fail` 描述。
 */
export async function runRule(deps: RuleRunDeps): Promise<boolean> {
  const rulePath = deps.argv[2]
  if (!rulePath) {
    deps.fail('缺少判据文件路径参数')
    return false
  }
  if (!deps.exists(rulePath)) {
    deps.fail(`判据文件不存在：${rulePath}`)
    return false
  }

  const parsed = parseSnapshot(await deps.readStdin())
  if (!parsed.ok) {
    deps.fail(parsed.error)
    return false
  }
  const snap = parsed.value

  let mod: { default?: unknown }
  try {
    mod = await deps.loadModule(rulePath)
  } catch (err) {
    deps.fail(`判据模块加载失败：${String((err as Error)?.message ?? err)}`)
    return false
  }

  const checked = checkRuleExport(mod)
  if (!checked.ok) {
    deps.fail(checked.error)
    return false
  }
  const rule: Rule = checked.value

  const state = deps.lib.readState(snap as never)

  let raw: unknown
  try {
    raw = await rule({ snap, state, lib: deps.lib })
  } catch (err) {
    deps.fail(`判据函数抛错：${String((err as Error)?.message ?? err)}`)
    return false
  }

  const out = serializeDecision(normalizeDecision(raw), deps.lib.formatDecision)
  if (!out.ok) {
    deps.fail(out.error)
    return false
  }

  deps.write(out.value)
  return true
}
