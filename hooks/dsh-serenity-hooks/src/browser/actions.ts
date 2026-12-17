/**
 * browser/actions.ts — 浏览器能力的动作清单（单一真相源）
 *
 * 🔴 单独成文件而不是留在 `service.ts`：`serenity-bash/plan.ts` 要校验
 *    `browser <action>` 的 action 是否合法，而 `service.ts` 拖着一整串 CDP／进程依赖 ——
 *    规划器只需要这张字符串清单。
 *
 * 分组不是装饰：它们失效的面完全不同（槽位层看进程/端口，页面层看 CDP，
 * 扩展层看子进程）。一个读数在哪个组里，决定了它坏了该往哪儿查。
 */

export const SLOT_ACTIONS = [
  // ① 槽位层
  'acquire',
  'release',
  'list',
  'status',
  'reap',
  'hold',
  'doctor',
  // ② 页面层（CDP）—— 全部要求 --slot
  'targets',
  'open',
  'goto',
  'eval',
  'text',
  'html',
  'shot',
  'reload',
  'close',
  'click',
  // ②b 高阶页面动作
  'ax',
  'press',
  'type',
  'fill',
  'scroll',
  'wait',
  'drag',
  'upload',
  'downloads',
  'dialog',
  // ②c 元素级放大取证
  'zoom',
  // ③ 扩展层
  'ext-list',
  'ext',
] as const

export type SlotAction = (typeof SLOT_ACTIONS)[number]

/** 哪些动作需要 `--slot`（页面层 + ext 需要，槽位层不需要） */
export const ACTIONS_NEED_SLOT: ReadonlySet<SlotAction> = new Set<SlotAction>([
  'targets',
  'open',
  'goto',
  'eval',
  'text',
  'html',
  'shot',
  'reload',
  'close',
  'click',
  'ax',
  'press',
  'type',
  'fill',
  'scroll',
  'wait',
  'drag',
  'upload',
  'downloads',
  'dialog',
  'zoom',
  'ext',
])
