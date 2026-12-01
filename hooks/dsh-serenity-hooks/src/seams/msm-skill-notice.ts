/**
 * seams/msm-skill-notice.ts — **面 C**：加载 skill 后列出它持有的 MSM（2026-12-01）
 *
 * ## owner 要的是什么
 *
 * 六轮原话里的两条（逐字见 `proposals/2026-12-01T0005-a3f1-msm-skill-binding-design.md` §0）：
 * > 「加载 skill 自动列出 msm **不用去重**，因为 skill 加载频率远低于 msm 执行频率」
 *
 * 拆成三条可判定的约束：
 * | # | 约束 | 落地 |
 * |---|---|---|
 * | 1 | **只在 `skill` 工具成功执行后**追加 | `tools/post-execute` ＋ `exec.name === 'skill'` ＋ `result.isError !== true` |
 * | 2 | **不去重**（C5） | ⛔ 不读上下文、⛔ 不查 Map/Set；每次加载都追加 |
 * | 3 | **独立消息**（走 `additionalContexts`） | 文案必须**自己站得住**，⛔ 不能写"如上所示" |
 *
 * ## 🔴 为什么"不去重"是对的（这条会被后人当成缺陷来"修"）
 *
 * `msm` 执行频率远高于 `skill` 加载频率：一次会话里可能调 20 次 MSM，但同一个 skill
 * 通常只加载一两次。⇒ 对**低频**事件做去重，收益近零，而代价是**第二次加载时拿不到清单**
 * —— 而"重新加载 skill"往往正是**上下文已经变了、我需要重新看一眼**的时刻。
 * ⇒ 判据：**去重只对高频且重复无信息的事件有意义**；低频事件去重会把"我要再看一眼"变成沉默。
 *
 * ## 🔴 失效方向（INV-3 的对偶）
 *
 * 本缝**永不抛**：它挂在每轮返回路径上，抛一次等于用一次提示打断会话。
 * 任一步取不到（注册表读不到 / skill 名取不到 / 改名非法）⇒ **原样放行** `downstream`。
 * ⚠️ 这里的失效方向与面 B 相反：面 B 偏向"多提醒"，面 C 因为**不去重**，
 * 若在异常时仍硬凑文本，会每轮都追加一条**内容不完整**的清单 ⇒ 反而**必须**偏向"不追加"。
 */
import { loadMsmEntries } from '../tools/msm/service.js'
import { skillMsmNotice } from '../trajectory/msm-skill.js'
import { cccRootForExec } from '../kernel/ccc-roots.js'
import { makeInjection, toMessage } from '../kernel/injection.js'

/** `skill` 工具的参数名（与 `surface/usage.ts` 的 `SKILL_NAME_KEYS` 同源；⛔ 不另行发明） */
const SKILL_NAME_KEYS = ['name', 'skill', 'skillName'] as const

/** 从工具参数里取 skill 名（取不到 ⇒ `''`） */
function skillNameFromArgs(args: unknown): string {
  if (args === null || typeof args !== 'object') return ''
  const rec = args as Record<string, unknown>
  for (const k of SKILL_NAME_KEYS) {
    const v = rec[k]
    if (typeof v === 'string' && v.trim() !== '') return v.trim()
  }
  return ''
}

export interface SkillMsmNoticeDeps {
  /** 可注入：读注册表（测试用；默认走生产 `loadMsmEntries`） */
  loadEntries?: (root: string) => { name: string; skill?: string | null; description?: string | null }[]
  /** 可注入：解析 CCC 根（测试用） */
  resolveRoot?: (exec: unknown) => string | null
}

/**
 * 注册面 C 的缝。
 *
 * 🔴 **接法**（与 `session-md-full-read.ts` 同一形状，本仓既有先例）：
 *    `tools/post-execute` 里先 `await next()` 拿到下游决策，再在**它的**结果上加 `additionalContexts`。
 *    ⛔ 不覆盖 `content`（那是面 B 与 full-read 的地盘，各改各的字段，互不踩）。
 */
export function registerSkillMsmNotice(ctx: unknown, deps: SkillMsmNoticeDeps = {}): void {
  const on = (ctx as {
    on?: (name: string, fn: (...a: never[]) => unknown) => void
  }).on
  if (typeof on !== 'function') return

  const loadEntries = deps.loadEntries ?? ((root: string) => loadMsmEntries(root))
  const resolveRoot = deps.resolveRoot
    ?? ((exec: unknown) => {
      try {
        return cccRootForExec(exec as never)
      } catch {
        return null
      }
    })

  on.call(ctx, 'tools/post-execute', async (
    exec: { name?: string; arguments?: unknown; agent?: unknown },
    result: { isError?: boolean },
    next: () => Promise<unknown>,
  ): Promise<unknown> => {
    const downstream = await next()
    try {
      // ① 只认 `skill` 工具
      if (exec?.name !== 'skill') return downstream
      // ② 失败结果放行（skill 没加载成功 ⇒ 没有清单可列）
      if (result?.isError === true) return downstream

      const skill = skillNameFromArgs(exec.arguments)
      if (skill === '') return downstream

      const root = resolveRoot(exec)
      if (root === null || root === '') return downstream

      const entries = loadEntries(root)
      // ⚠️ 注册表空 ⇒ 生产上不可能（本 CCC 有 90 条），但取数域死掉时会是空集 ⇒ 放行
      if (entries.length === 0) return downstream

      const notice = skillMsmNotice(entries as never, skill)
      // 该 skill 没有 MSM ⇒ 不追加（⛔ 不印一个空的"持有 MSM"标题）
      if (notice === '') return downstream

      // ③ 追加到 `additionalContexts`（**独立消息**），⛔ 不碰 content
      //
      // 🔴🔴 **必须是结构化消息，⛔ 不能塞裸字符串**（2026-12-01 真机致命缺陷的修法）：
      //    第一版我塞的是 string → **另一个 CCC 加载 skill 后整个轮次停住**（owner 截图）。
      //    宿主的 `additionalContexts` 按**消息对象**解析，裸串进去会让那一步读取失败。
      //    ⇒ 照本仓既有唯一正确样板（`cognitive-trajectory-lifecycle.ts` 的 keeper 提醒）：
      //       `toMessage(makeInjection({...}))` —— ⛔ 不自己发明形状。
      const msg = toMessage(
        makeInjection({
          origin: 'acc',
          form: 'notice',
          summary: `skill ${skill} 的 MSM 清单`,
          text: notice,
          blocks: [notice],
          delivery: 'this-step',
        }),
      )
      const ds = (downstream ?? {}) as { additionalContexts?: unknown[] }
      const existing = Array.isArray(ds.additionalContexts) ? ds.additionalContexts : []
      return { ...ds, additionalContexts: [...existing, msg] }
    } catch {
      /* 绝不抛：本钩子挂在每轮返回路径上 */
      return downstream
    }
  })
}
