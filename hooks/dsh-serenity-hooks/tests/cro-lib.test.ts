/**
 * cro-lib.test.ts — CRO 函数库（ACC 层）的正确性验证。
 *
 * ## 为什么这份测试是主体，不是附属
 *
 * owner 2026-12-08：「要求函数库 且能够进行正确性验证」。
 * 库的全部价值 =「验一次，所有轨迹的 CRO 程序都受益」。
 * ⇒ 它自己必须能被**证伪**：见 `cro-lib-mutation.test.ts`（改坏实现必须变红）。
 *
 * ## 测的是发布物本身
 *
 * 直接 import `src/cro/lib.ts` —— 它与 `lib/cro-lib.js`（经 tsdown）是同一份源码，
 * ⛔ 不是"另写一份等价实现来测"（那样两份会漂，正是本库要消灭的形态）。
 */
import { describe, expect, test } from 'vitest'
import * as lib from '../src/cro/lib.js'

/** 内存 IO —— 每条判定都能在无文件系统、无挂钟的条件下复现 */
function memIo(seed: Record<string, string> = {}) {
  const files: Record<string, string> = { ...seed }
  return {
    files,
    readText: (p: string) => (p in files ? files[p] : null),
    writeText: (p: string, c: string) => {
      files[p] = c
    },
  }
}

const SNAP = {
  identity: { cccRoot: '/ccc', dirName: '2026-01-01--S001--example' },
  time: { now: '2026-09-19T09:00:00.000+08:00' },
  body: { sessionMdBytes: 1000 },
  binding: { runningSessionIds: [] as string[] },
}

const at = (iso: string) => ({ identity: { cccRoot: '/ccc', dirName: 'd' }, time: { now: iso } })

describe('statePath / readState / writeState', () => {
  test('state 落在轨迹目录，文件名与既有 12 份一致', () => {
    expect(lib.statePath(SNAP)).toBe('/ccc/AGENT_SESSIONS/2026-01-01--S001--example/cro-state.json')
    expect(lib.CRO_STATE_FILENAME).toBe('cro-state.json')
  })

  test('往返：写进去能原样读回来', () => {
    const io = memIo()
    expect(lib.writeState(SNAP, { a: 1, b: 'x' }, io)).toBe(true)
    expect(lib.readState(SNAP, io)).toEqual({ a: 1, b: 'x' })
  })

  test('文件不存在 ⇒ fallback，不抛', () => {
    expect(lib.readState(SNAP, memIo(), { d: 7 })).toEqual({ d: 7 })
  })

  test('🔴 坏 JSON / 数组 / null / 标量 ⇒ fallback，不抛（状态坏不该让轨迹失能）', () => {
    for (const bad of ['{ not json', '[]', 'null', '"s"', '42']) {
      const io = memIo({ [lib.statePath(SNAP)]: bad })
      expect(lib.readState(SNAP, io, { ok: 1 })).toEqual({ ok: 1 })
    }
  })

  test('写失败 ⇒ false，不抛', () => {
    const io = { readText: () => null, writeText: () => { throw new Error('EROFS') } }
    expect(lib.writeState(SNAP, { a: 1 }, io)).toBe(false)
  })
})

describe('isBusy', () => {
  test('有载体在跑 ⇒ true', () => {
    expect(lib.isBusy({ ...SNAP, binding: { runningSessionIds: ['s'] } })).toBe(true)
  })
  test('空 / 缺字段 ⇒ false（会话活着 ≠ 在干活）', () => {
    expect(lib.isBusy(SNAP)).toBe(false)
    expect(lib.isBusy({ identity: { cccRoot: '/c', dirName: 'd' } })).toBe(false)
  })
})

describe('localClock', () => {
  test('正常取到日期/时分/epoch', () => {
    expect(lib.localClock(SNAP)).toEqual({
      date: '2026-09-19', hour: 9, minute: 0, minuteOfDay: 540,
      epochMs: Date.parse('2026-09-19T09:00:00.000+08:00'),
    })
  })

  test('🔴 缺时刻 / 非法 ⇒ null（fail-closed，⛔ 不回落本机时钟）', () => {
    expect(lib.localClock({ identity: { cccRoot: '/c', dirName: 'd' } })).toBeNull()
    expect(lib.localClock(at('not-a-date'))).toBeNull()
  })

  test('午夜归一：00:05 不该被算成 24:05', () => {
    const c = lib.localClock(at('2026-09-19T00:05:00.000+08:00'))
    expect(c?.hour).toBe(0)
    expect(c?.minuteOfDay).toBe(5)
  })

  test('nowMs 回落路径同样可用', () => {
    const c = lib.localClock({ identity: { cccRoot: '/c', dirName: 'd' }, time: { nowMs: Date.parse('2026-09-19T14:37:00.000+08:00') } })
    expect(c?.hour).toBe(14)
  })
})

describe('hourInWindow', () => {
  test('普通窗口 [8,22) 含开区间', () => {
    expect(lib.hourInWindow(8, 8, 22)).toBe(true)
    expect(lib.hourInWindow(21, 8, 22)).toBe(true)
    expect(lib.hourInWindow(22, 8, 22)).toBe(false)
    expect(lib.hourInWindow(7, 8, 22)).toBe(false)
  })

  test('🔴 跨午夜 [22,6)', () => {
    for (const h of [22, 23, 0, 5]) expect(lib.hourInWindow(h, 22, 6)).toBe(true)
    for (const h of [6, 12]) expect(lib.hourInWindow(h, 22, 6)).toBe(false)
  })

  test('start === end ⇒ 恒 false；非法 hour ⇒ false', () => {
    expect(lib.hourInWindow(12, 9, 9)).toBe(false)
    expect(lib.hourInWindow(Number.NaN, 8, 22)).toBe(false)
  })
})

describe('intervalDue —— 最常被手写错的一条', () => {
  const KEY = 'k'
  const lastAt = (iso: string) => ({ __intervals: { [KEY]: { lastEpochMs: Date.parse(iso) } } })

  test('首次 ⇒ 到期', () => {
    const r = lib.intervalDue(SNAP, {}, { key: KEY, everyMinutes: 60 })
    expect(r.due).toBe(true)
    expect(r.elapsedMin).toBeNull()
  })

  test('未满 ⇒ 不到期，并报已过分钟数', () => {
    const r = lib.intervalDue(at('2026-09-19T09:30:00.000+08:00'), lastAt('2026-09-19T09:00:00.000+08:00'), { key: KEY, everyMinutes: 60 })
    expect(r.due).toBe(false)
    expect(r.elapsedMin).toBe(30)
  })

  test('恰好满 ⇒ 到期（边界 ≥，不是 >）', () => {
    const r = lib.intervalDue(at('2026-09-19T10:00:00.000+08:00'), lastAt('2026-09-19T09:00:00.000+08:00'), { key: KEY, everyMinutes: 60 })
    expect(r.due).toBe(true)
    expect(r.elapsedMin).toBe(60)
  })

  test('🔴 跨午夜：23:50 记过、次日 00:30 检查 ⇒ 已过 40 分钟', () => {
    const r = lib.intervalDue(at('2026-09-20T00:30:00.000+08:00'), lastAt('2026-09-19T23:50:00.000+08:00'), { key: KEY, everyMinutes: 30 })
    expect(r.due).toBe(true)
    expect(r.elapsedMin).toBe(40)
  })

  test('🔴 多 key 共用 state ⇒ 互不覆盖', () => {
    const st = { __intervals: { a: { lastEpochMs: Date.parse('2026-09-19T09:00:00.000+08:00') }, b: { lastEpochMs: Date.parse('2026-09-19T11:00:00.000+08:00') } } }
    const s = at('2026-09-19T10:00:00.000+08:00')
    expect(lib.intervalDue(s, st, { key: 'a', everyMinutes: 60 }).due).toBe(true)
    expect(lib.intervalDue(s, st, { key: 'b', everyMinutes: 60 }).due).toBe(false)
  })

  test('🔴 缺时刻 ⇒ 不到期（fail-closed）', () => {
    const r = lib.intervalDue({ identity: { cccRoot: '/c', dirName: 'd' } }, lastAt('2026-09-19T00:00:00.000+08:00'), { key: KEY, everyMinutes: 60 })
    expect(r.due).toBe(false)
    expect(r.reason).toContain('读不出时刻')
  })

  test('everyMinutes 非法 ⇒ 不到期，不抛', () => {
    for (const bad of [0, -5, Number.NaN]) {
      const r = lib.intervalDue(SNAP, {}, { key: KEY, everyMinutes: bad })
      expect(r.due).toBe(false)
      expect(r.reason).toContain('非法')
    }
  })

  test('记账后不该再到期（防无限重复叫）', () => {
    const io = memIo()
    const st = lib.readState(SNAP, io)
    expect(lib.intervalDue(SNAP, st, { key: KEY, everyMinutes: 60, io }).due).toBe(true)
    const next = lib.markIntervalFired(SNAP, st, { key: KEY, io })
    expect(lib.intervalDue(SNAP, next, { key: KEY, everyMinutes: 60, io }).due).toBe(false)
    expect(lib.intervalDue(at('2026-09-19T10:00:00.000+08:00'), next, { key: KEY, everyMinutes: 60, io }).due).toBe(true)
  })

  test('markIntervalFired 把记录落进 state', () => {
    const io = memIo()
    lib.markIntervalFired(SNAP, {}, { key: KEY, io })
    const reread = lib.readState<Record<string, unknown>>(SNAP, io)
    const book = reread.__intervals as Record<string, { lastEpochMs: number }>
    expect(book[KEY].lastEpochMs).toBe(Date.parse('2026-09-19T09:00:00.000+08:00'))
  })

  test('🔴 读不出时刻时不写 0（0 会被当"很久以前"⇒ 误叫）', () => {
    const io = memIo()
    const s = { identity: { cccRoot: '/ccc', dirName: '2026-01-01--S001--example' } }
    const next = lib.markIntervalFired(s, {}, { key: KEY, io })
    expect((next.__intervals as Record<string, unknown>)[KEY]).toBeUndefined()
    expect(Object.keys(io.files).length).toBe(0)
  })
})

describe('formatDecision —— 输出契约验一次，所有人守住', () => {
  test('wake:false / wake:true 正常序列化', () => {
    expect(JSON.parse(lib.formatDecision({ wake: false }))).toEqual({ wake: false })
    expect(JSON.parse(lib.formatDecision({ wake: true, prompt: 'hi', reason: 'r' }))).toEqual({ wake: true, prompt: 'hi', reason: 'r' })
  })

  test('🔴 wake:true 但 prompt 空/缺/全空白 ⇒ 抛错（否则 ACC 整轮跳过、消息静默丢失）', () => {
    expect(() => lib.formatDecision({ wake: true })).toThrow(/prompt/)
    expect(() => lib.formatDecision({ wake: true, prompt: '' })).toThrow(/prompt/)
    expect(() => lib.formatDecision({ wake: true, prompt: '  ' })).toThrow(/prompt/)
  })

  test('输出必须单行（ACC 按一行 JSON 解析）', () => {
    expect(lib.formatDecision({ wake: true, prompt: 'a\nb' }).includes('\n')).toBe(false)
  })
})

describe('loadCroLib —— 程序侧取库', () => {
  test('🔴 没有 CRO_LIB_PATH ⇒ 抛明话（⛔ 不静默降级成"永远不叫"）', async () => {
    const saved = process.env.CRO_LIB_PATH
    delete process.env.CRO_LIB_PATH
    try {
      await expect(lib.loadCroLib()).rejects.toThrow(/CRO_LIB_PATH/)
    } finally {
      if (saved !== undefined) process.env.CRO_LIB_PATH = saved
    }
  })
})
