/**
 * cro/rule-contract.test.ts — CRO 判据入口的**纯契约层**（2026-12-11 抽取后可测）
 *
 * ## 为什么这些判据以前不存在
 *
 * 它们本来是 `rule-entry.ts` 里的 6 个 `die()` 分支。那个文件是子进程入口，
 * 单测 import 就执行 `main()` ⇒ 这 6 条**从来没被逐条钉过**（覆盖率实测 0%）。
 * 抽到 `rule-contract.ts` 之后，每条错误路径都能在进程内断言。
 *
 * ## 钉的是哪几件
 *
 * ① `parseSnapshot` 三层各自独立（空 / 非法 JSON / 非对象 / 缺 identity）——
 *    ⛔ 合成一句"快照不合法"会让排查不知道看哪层；
 * ② `checkRuleExport` 的**旧形态**提示必须还在（那是最可能发生的形态）；
 * ③ `normalizeDecision` **宽容但不猜测**：`wake` 只认 `=== true`，
 *    `prompt`/`reason` 只认字符串，⛔ 不做 `String()` 强转；
 * ④ `serializeDecision` 把 lib 的抛错**转成结果**而不是逃逸。
 */
import { describe, expect, it } from 'vitest'
import {
  parseSnapshot,
  checkRuleExport,
  normalizeDecision,
  serializeDecision,
} from '../../src/cro/rule-contract.js'
import { formatDecision } from '../../src/cro/lib.js'

const GOOD = JSON.stringify({ identity: { cccRoot: '/ccc', dirName: '2026-01-01--S1--x' } })

describe('parseSnapshot：四层各自一条判据', () => {
  it('合法快照 ⇒ ok 且带出 identity 两字段', () => {
    const r = parseSnapshot(GOOD)
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.value.identity?.cccRoot).toBe('/ccc')
      expect(r.value.identity?.dirName).toBe('2026-01-01--S1--x')
    }
  })

  it('空串 / 纯空白 ⇒ 报"快照为空"（不是 JSON 错）', () => {
    for (const raw of ['', '   ', '\n\t ']) {
      const r = parseSnapshot(raw)
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.error).toContain('快照为空')
    }
  })

  it('非法 JSON ⇒ 报 JSON 错，且带上原始原因', () => {
    const r = parseSnapshot('{not json')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('不是合法 JSON')
  })

  it('🔴 合法 JSON 但不是对象（数组 / null / 数字 / 字符串）⇒ 报"必须是 JSON 对象"', () => {
    // 这四种都能 JSON.parse 成功 —— 若不单独判，会一路走到 identity 读空而报错得莫名其妙
    for (const raw of ['[]', 'null', '42', '"hello"']) {
      const r = parseSnapshot(raw)
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.error).toContain('必须是 JSON 对象')
    }
  })

  it('有对象但缺 identity 字段 ⇒ 点名缺哪两个', () => {
    for (const raw of ['{}', '{"identity":{}}', '{"identity":{"cccRoot":"/x"}}', '{"identity":{"dirName":"d"}}']) {
      const r = parseSnapshot(raw)
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.error).toContain('identity.cccRoot')
    }
  })
})

describe('checkRuleExport：旧形态提示不能丢', () => {
  it('default 是函数 ⇒ ok', () => {
    const r = checkRuleExport({ default: () => ({ wake: false }) })
    expect(r.ok).toBe(true)
  })

  it('🔴 default 缺失 ⇒ 红，且提示里必须点名旧形态 continuous-re-occurrence.ts 已不执行', () => {
    for (const mod of [{}, { default: undefined }, { default: 42 }, { default: 'fn' }]) {
      const r = checkRuleExport(mod as { default?: unknown })
      expect(r.ok).toBe(false)
      if (!r.ok) {
        expect(r.error).toContain('export default')
        expect(r.error).toContain('continuous-re-occurrence.ts')
        expect(r.error).toContain('已不再执行')
      }
    }
  })
})

describe('normalizeDecision：宽容但不猜测', () => {
  it('wake 只认 === true（"true" / 1 / truthy 对象都不算）', () => {
    expect(normalizeDecision({ wake: true }).wake).toBe(true)
    for (const bad of ['true', 1, {}, [], 'yes', null, undefined]) {
      expect(normalizeDecision({ wake: bad }).wake).toBe(false)
    }
  })

  it('🔴 prompt/reason 只认字符串，⛔ 不做 String() 强转（否则 [object Object] 会变成人读文案）', () => {
    const d = normalizeDecision({ wake: true, prompt: { a: 1 }, reason: 42 })
    expect(d.prompt).toBeUndefined()
    expect(d.reason).toBeUndefined()
    // 对照：真字符串照常带出
    expect(normalizeDecision({ prompt: 'p', reason: 'r' }).prompt).toBe('p')
  })

  it('null / undefined 返回值 ⇒ 全部取缺省（不抛）', () => {
    for (const raw of [null, undefined]) {
      expect(normalizeDecision(raw)).toEqual({ wake: false, prompt: undefined, reason: undefined })
    }
  })
})

describe('serializeDecision：lib 抛错必须转成结果', () => {
  it('唤起 / 不唤起两种形态都按 lib.formatDecision 的契约输出', () => {
    const wake = serializeDecision({ wake: true, prompt: 'p', reason: 'r' }, formatDecision)
    expect(wake.ok).toBe(true)
    if (wake.ok) expect(JSON.parse(wake.value).wake).toBe(true)

    const no = serializeDecision({ wake: false, reason: 'r' }, formatDecision)
    expect(no.ok).toBe(true)
    if (no.ok) expect(JSON.parse(no.value).wake).toBe(false)
  })

  it('🔴 格式化函数抛错 ⇒ 返回 {ok:false,error} 而**不是**让异常逃逸', () => {
    const boom = (): string => {
      throw new Error('格式坏了')
    }
    const r = serializeDecision({ wake: false }, boom)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.error).toContain('格式坏了')
  })
})
