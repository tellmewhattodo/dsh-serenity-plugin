/**
 * cro/lib.ts — CRO 公共算子库（**ACC 层，随包发布**）。
 *
 * ## 形态（owner 2026-12-08 定："CRO 程序是 ACC 调用的，直接闭包丢进去不就行了"）
 *
 * 库是**本包的一个模块**，打包产出 `lib/cro-lib.js`。
 * ACC spawn CRO 程序时把这个文件的**绝对路径经 env 传下去**（`CRO_LIB_PATH`），
 * 程序据此 `await import(process.env.CRO_LIB_PATH)` 即可。
 *
 * ⇒ **不往 CCC 落任何文件**。我此前的"展开到 CCC"是错的：
 *   它凭空造出 N 份副本（N = 轨迹数），而那些副本会各自漂移
 *   —— 正是本轨迹 #119「判据可以共享，代码不要复制」要消灭的形态。
 *   而且 ACC 本来就控制 spawn，传一个路径就够，不需要落盘这套机制。
 *
 * ## 为什么经 env 而不是让程序写 `import '@shgroup/...'`
 *
 * CRO 程序是独立进程，**没有 npm 解析面**（装机路径随 npm / profile / 平台而变）。
 * 写死包名会在换机那天静默断掉；经 env 传递则永远指向 ACC 自己那份，
 * 升级一起升、回滚一起回滚。
 *
 * ## 可验证性（owner 要求）
 *
 * 纯函数、IO 与时钟全注入 ⇒ 单测无需真文件、无需等 tick。
 * 见 `tests/cro-lib.test.ts`（功能）＋ `tests/cro-lib-mutation.test.ts`（改坏必须变红）。
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** 状态文件名（与既有 12 份程序同名，迁移时不必改盘上的文件名） */
export const CRO_STATE_FILENAME = 'cro-state.json'

/** 注入面：文件从这里来，⛔ 不直接调 node:fs（否则单测只能靠真环境） */
export interface CroIo {
  readText: (absPath: string) => string | null
  writeText: (absPath: string, content: string) => void
}

export const realIo: CroIo = {
  readText: (p) => {
    try {
      return existsSync(p) ? readFileSync(p, 'utf-8') : null
    } catch {
      return null
    }
  },
  writeText: (p, c) => {
    writeFileSync(p, c, 'utf-8')
  },
}

/** 快照里本库用到的字段（结构子集，⛔ 不复制 ACC 完整类型 —— 那会成第二真相源） */
export interface CroSnapshotLike {
  identity: { cccRoot: string; dirName: string; code?: string }
  time?: { now?: string; nowMs?: number }
  body?: { sessionMdBytes?: number | null }
  binding?: { runningSessionIds?: string[] }
}

export interface Decision {
  wake: boolean
  prompt?: string
  reason?: string
}

// ── 状态读写 ────────────────────────────────────────────────

/** 该轨迹自己的状态文件绝对路径（与程序同目录） */
export function statePath(s: CroSnapshotLike): string {
  return join(s.identity.cccRoot, 'AGENT_SESSIONS', s.identity.dirName, CRO_STATE_FILENAME)
}

/**
 * 读状态。**坏文件不抛**：状态坏了不该让整条轨迹失能 ⇒ 返回 fallback。
 * ⚠️ 但"坏了"与"空着"在 caller 看来一样 —— 若某判据依赖"读过才知道"，须自己留痕。
 */
export function readState<T extends Record<string, unknown>>(
  s: CroSnapshotLike,
  io: CroIo = realIo,
  fallback: T = {} as T,
): T {
  const raw = io.readText(statePath(s))
  if (raw === null || raw.trim() === '') return fallback
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback
    return { ...fallback, ...(parsed as T) }
  } catch {
    return fallback
  }
}

/**
 * 写状态。**写不了不抛**（返回 false）：写失败最多导致多叫一次，比"因此不叫"安全。
 */
export function writeState<T extends Record<string, unknown>>(
  s: CroSnapshotLike,
  value: T,
  io: CroIo = realIo,
): boolean {
  try {
    io.writeText(statePath(s), JSON.stringify(value, null, 2))
    return true
  } catch {
    return false
  }
}

// ── 判定算子 ────────────────────────────────────────────────

/** 有载体正在跑轮次 ⇒ 不该自我打断。注意：会话活着 ≠ 在干活（后者看 liveSessionIds） */
export function isBusy(s: CroSnapshotLike): boolean {
  return (s.binding?.runningSessionIds ?? []).length > 0
}

/**
 * 从快照取当地时刻。**fail-closed**：取不到就返回 null，⛔ 不回落 `new Date()`。
 *
 * 为什么这条不能省：回落会把"不知道现在几点"读成"问的是此刻"，
 * 于是判定只在特定时段引爆，其余时段全绿 —— 那种缺陷没有任何信号
 * （family-cfo 真实埋过，靠一次 10:32 的门禁才炸出来）。
 *
 * 🔴 `epochMs` 是间隔判定**唯一可用**的时刻单位：`minuteOfDay` 在午夜归零，
 * 跨午夜相减得负数 ⇒ 间隔规则会在夜里静默停摆。
 */
export function localClock(s: CroSnapshotLike): {
  date: string
  hour: number
  minute: number
  minuteOfDay: number
  epochMs: number
} | null {
  const iso = s.time?.now
  const ms = s.time?.nowMs
  const d = iso ? new Date(iso) : typeof ms === 'number' ? new Date(ms) : null
  if (!d || Number.isNaN(d.getTime())) return null
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(d)
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
  // `hour12:false` 在部分实现里把午夜给成 "24" ⇒ 归一成 0
  const hour = Number(get('hour') === '24' ? '0' : get('hour'))
  const minute = Number(get('minute'))
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    hour,
    minute,
    minuteOfDay: hour * 60 + minute,
    epochMs: d.getTime(),
  }
}

/**
 * 小时窗口判定，**end 为开区间**（`[start, end)`）。
 * 支持跨午夜：`hourInWindow(23, 22, 6) === true`。
 */
export function hourInWindow(hour: number, start: number, end: number): boolean {
  if (!Number.isFinite(hour)) return false
  if (start === end) return false
  return start < end ? hour >= start && hour < end : hour >= start || hour < end
}

/**
 * 间隔触发：距上次醒来满 `everyMinutes` 才算到期。**这是最常被手写错的一条**。
 *
 * 四件事必须一起做对，漏任何一件都是静默失效：
 * ① 读上次时刻 ② 与本轮时刻比对 ③ 判断是否跨过间隔 ④ 到期时把本次时刻写回
 * （漏 ④ ⇒ 每次都到点，无限重复叫；漏 ③ ⇒ 永不叫；比对用挂钟 ⇒ 单测不可复现）
 *
 * 🔴 一律用 epoch 毫秒，⛔ 不用"当日分钟数"：后者午夜归零，跨午夜相减为负
 * ⇒ 间隔规则夜里静默停摆（本库首版犯过，已有用例与变异钉住）。
 *
 * `key` 是命名空间：多个间隔规则共用一个 state 文件，互不覆盖。
 */
export function intervalDue(
  s: CroSnapshotLike,
  st: Record<string, unknown>,
  opt: { key: string; everyMinutes: number; io?: CroIo },
): { due: boolean; elapsedMin: number | null; reason: string } {
  const clock = localClock(s)
  if (!clock) return { due: false, elapsedMin: null, reason: '快照读不出时刻 ⇒ 不叫（fail-closed）' }
  if (!Number.isFinite(opt.everyMinutes) || opt.everyMinutes <= 0) {
    return { due: false, elapsedMin: null, reason: `everyMinutes 非法（${String(opt.everyMinutes)}）⇒ 不叫` }
  }
  const book = (st.__intervals ?? {}) as Record<string, { lastEpochMs?: number }>
  const last = book[opt.key]?.lastEpochMs
  if (typeof last !== 'number' || !Number.isFinite(last)) {
    return { due: true, elapsedMin: null, reason: `首次（无 ${opt.key} 记录）⇒ 到期` }
  }
  const elapsedMin = Math.floor((clock.epochMs - last) / 60_000)
  if (elapsedMin < opt.everyMinutes) {
    return { due: false, elapsedMin, reason: `未满 ${opt.everyMinutes} 分钟（已过 ${elapsedMin}）` }
  }
  return { due: true, elapsedMin, reason: `已过 ${elapsedMin} 分钟 ≥ ${opt.everyMinutes} ⇒ 到期` }
}

/** 间隔触发到期后**必须**调用它把本次时刻记账，否则下轮立刻重复触发 */
export function markIntervalFired(
  s: CroSnapshotLike,
  st: Record<string, unknown>,
  opt: { key: string; io?: CroIo },
): Record<string, unknown> {
  const clock = localClock(s)
  const book = { ...((st.__intervals ?? {}) as Record<string, unknown>) }
  // 读不出时刻时不写 0（0 会被下轮当成"很久以前"，反而制造一次误叫）
  if (clock) book[opt.key] = { lastEpochMs: clock.epochMs }
  const next = { ...st, __intervals: book }
  if (clock) writeState(s, next, opt.io ?? realIo)
  return next
}

// ── 输出契约 ────────────────────────────────────────────────

/**
 * 把决策序列化成 ACC 要求的一行 JSON，并**当场拒绝非法输出**。
 *
 * ACC 契约：`wake:true` 时 `prompt` 必须非空，否则整轮跳过、不投递空消息。
 * 这条契约在库外是"每个程序自己记得"，在库里是"验一次、所有人都守住"。
 */
export function formatDecision(d: Decision): string {
  if (d.wake && (!d.prompt || d.prompt.trim() === '')) {
    throw new Error('非法 CRO 输出：wake:true 时 prompt 必须非空（ACC 会整轮跳过）')
  }
  const o: Decision = d.wake
    ? { wake: true, prompt: d.prompt, ...(d.reason ? { reason: d.reason } : {}) }
    : { wake: false, ...(d.reason ? { reason: d.reason } : {}) }
  return JSON.stringify(o)
}

// ── 程序侧加载入口 ──────────────────────────────────────────

/**
 * 程序里这样拿库：
 *
 * ```ts
 * const lib = await loadCroLib()
 * const st = lib.readState(s)
 * ```
 *
 * ⚠️ **拿不到就抛**（不是静默降级）：程序若在无库状态下跑，
 * 会退化成"每次都判不叫"——那种静默失效比直接报错难查得多。
 */
export async function loadCroLib(): Promise<typeof import('./lib.js')> {
  const p = process.env.CRO_LIB_PATH
  if (!p) throw new Error('CRO_LIB_PATH 未设置（应由 ACC 的 spawn 注入）')
  return (await import(/* @vite-ignore */ p)) as typeof import('./lib.js')
}
