/**
 * cro-lib-mutation.test.ts — **变异检验**：改坏实现，测试必须变红。
 *
 * ## 为什么"28 条全绿"不算正确性验证
 *
 * 本轨迹既有判据 ⑮：绿有两种 —— **验过了** 与 **根本没读到东西**。
 * 一个断言改坏了实现还照样绿，它就不是判据，是装饰。
 *
 * ⇒ 这里逐条**注入真故障形态**（每一种都在 12 份手写程序里能找到同款），
 * 要求 `cro-lib.test.ts` 必须红。正控同时在场：未注入的副本必须绿。
 *
 * 🔴 变异作用和**真实发生过**的错，不是编的：
 * · M2 = 本库首版真犯过（用当日分钟数 ⇒ 跨午夜为负 ⇒ 夜里静默停摆）
 * · M6 = family-cfo 真埋过（读不出时刻就回落本机时钟 ⇒ 定时炸弹）
 * · M3 = 12 份里最常见的形态（记账键名与读取键名不一致 ⇒ 无限重复叫）
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { spawnSync } from 'node:child_process'

/** 从测试文件自身位置推出包根（⛔ 不写死绝对路径 —— privacy-scan 会打红） */
const PKG = join(dirname(fileURLToPath(import.meta.url)), '..')
const LIB = join(PKG, 'src/cro/lib.ts')
const TEST = join(PKG, 'tests/cro-lib.test.ts')
const VITEST = join(PKG, 'node_modules/.bin/vitest')

interface Mutation {
  id: string
  /** 它防的是什么真实错法 */
  why: string
  find: string
  replace: string
}

const MUTATIONS: Mutation[] = [
  {
    id: 'M1 间隔边界用 > 而不是 ≥',
    why: '`elapsed < every` 写成 `elapsed <= every` ⇒ 恰好满一小时时永远不叫（最常被抱怨的"到点不响"）。',
    find: 'if (elapsedMin < opt.everyMinutes) {',
    replace: 'if (elapsedMin <= opt.everyMinutes) {',
  },
  {
    id: 'M2 跨午夜用当日分钟数（本库首版真实犯过）',
    why: 'minuteOfDay 午夜归零 ⇒ 23:50 记录、00:30 比较得负数 ⇒ 间隔规则整夜静默停摆，无任何报错。',
    find: 'const elapsedMin = Math.floor((clock.epochMs - last) / 60_000)',
    replace: 'const elapsedMin = Math.floor((clock.minuteOfDay * 60_000 - last) / 60_000)',
  },
  {
    id: 'M3 记账字段名写错（lastEpochMs → lastMs）',
    why: '写进去的键与读的键不一致 ⇒ 每次都当"首次"⇒ 无限重复叫。12 份手写程序里最常见。',
    find: 'book[opt.key] = { lastEpochMs: clock.epochMs }',
    replace: 'book[opt.key] = { lastMs: clock.epochMs }',
  },
  {
    id: 'M4 小时窗口边界改成闭区间',
    why: '`hour < end` 写成 `hour <= end` ⇒ 22 点这个本该静默的点会叫，正是"夜里被吵醒"的成因。',
    find: 'return start < end ? hour >= start && hour < end : hour >= start || hour < end',
    replace: 'return start < end ? hour >= start && hour <= end : hour >= start || hour <= end',
  },
  {
    id: 'M5 跨午夜分支写反',
    why: '`start > end` 是跨午夜窗口；写反 ⇒ 静默时段完全失效。',
    find: 'return start < end ? hour >= start && hour < end : hour >= start || hour < end',
    replace: 'return start < end ? hour >= start || hour < end : hour >= start && hour < end',
  },
  {
    id: 'M6 缺时刻时回落本机时钟（family-cfo 埋过的定时炸弹）',
    why: '取不到时刻就 new Date() ⇒ 测试空快照时读到"此刻"，判定只在特定时段引爆，其余时段全绿。',
    find: 'if (!d || Number.isNaN(d.getTime())) return null',
    replace: 'const dd = (!d || Number.isNaN(d.getTime())) ? new Date() : d',
  },
  {
    id: 'M7 坏 state 时抛错而不是回落',
    why: '状态文件损坏就让整条轨迹失能 —— 比"多叫一次"严重得多。',
    find: '  } catch {\n    return fallback\n  }',
    replace: '  } catch (e) {\n    throw e\n  }',
  },
  {
    id: 'M8 formatDecision 不校验空 prompt',
    why: 'ACC 契约要求 wake:true 时 prompt 非空，否则整轮跳过 ⇒ 消息静默丢失。不校验等于把契约交给每个程序自己记。',
    find: "if (d.wake && (!d.prompt || d.prompt.trim() === '')) {",
    replace: 'if (false) {',
  },
  {
    id: 'M9 isBusy 恒 false',
    why: '漏判"已在干活" ⇒ CRO 会在轨迹正忙时插话，打断正在进行的工作。',
    find: 'return (s.binding?.runningSessionIds ?? []).length > 0',
    replace: 'return false',
  },
  {
    id: 'M10 loadCroLib 静默降级（缺 env 也不报）',
    why: '拿不到库就悄悄跑 ⇒ 程序退化成"永远不叫"，比直接报错难查得多。',
    find: "if (!p) throw new Error('CRO_LIB_PATH 未设置（应由 ACC 的 spawn 注入）')",
    replace: 'if (!p) return module.exports as never',
  },
]

/** 在临时目录里跑一份被改坏的库 + 原测试，返回结果 */
function runMutated(mutate: 'none' | Mutation): { ok: boolean; failed: number; raw: string } {
  const dir = mkdtempSync(join(tmpdir(), 'crolib-mut-'))
  try {
    const src = readFileSync(LIB, 'utf-8')
    let body = src
    if (mutate !== 'none') {
      if (!src.includes(mutate.find)) {
        return { ok: false, failed: -1, raw: `ANCHOR_MISSING: ${mutate.find.slice(0, 50)}` }
      }
      body = src.replace(mutate.find, mutate.replace)
    }
    // 结构：<dir>/src/cro/lib.ts + <dir>/tests/cro-lib.test.ts（保持相对 import 不变）
    const { mkdirSync } = require('node:fs') as typeof import('node:fs')
    mkdirSync(join(dir, 'src/cro'), { recursive: true })
    mkdirSync(join(dir, 'tests'), { recursive: true })
    writeFileSync(join(dir, 'src/cro/lib.ts'), body, 'utf-8')
    // 测试里的 `../src/cro/lib.js` 在 TS 解析下指向 lib.ts ⇒ 原样拷
    writeFileSync(join(dir, 'tests/cro-lib.test.ts'), readFileSync(TEST, 'utf-8'), 'utf-8')
    const r = spawnSync(VITEST, ['run', '--root', dir, 'tests/cro-lib.test.ts'], {
      cwd: dir, encoding: 'utf-8', timeout: 180_000,
    })
    const out = `${r.stdout ?? ''}${r.stderr ?? ''}`
    const m = out.match(/Tests\s+(\d+) failed/)
    return { ok: r.status === 0, failed: m ? Number(m[1]) : 0, raw: out }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('CRO 函数库变异检验（每个变异都必须被抓到）', () => {
  test('正控：未注入变异的副本必须绿（否则"红"可能来自环境而非变异）', () => {
    const r = runMutated('none')
    expect(r.raw).not.toContain('ANCHOR_MISSING')
    expect(r.ok, `正控失败：未变异副本也红\n${r.raw.slice(-1500)}`).toBe(true)
  })

  for (const m of MUTATIONS) {
    test(`${m.id} —— ${m.why}`, () => {
      const r = runMutated(m)
      expect(r.raw).not.toContain('ANCHOR_MISSING')
      expect(r.ok, `变异未被抓到（仍绿）⇒ 对应判据是装饰\n${r.raw.slice(-1500)}`).toBe(false)
      expect(r.failed).toBeGreaterThan(0)
    })
  }
})
