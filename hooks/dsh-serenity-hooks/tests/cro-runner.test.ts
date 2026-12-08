/**
 * cro-runner.test.ts — CRO 形态判定 ＋ 两条注入文本（门反馈 / 失败说明）。
 *
 * ## 三条被验证的契约（owner 2026-12-09）
 *
 * ① **只保留 runner 一种形态**：`cro-rule.ts` 交纯函数；
 * ② **旧脚本不再兼容** —— 它成了「由文件触发的门反馈」：不执行，只注入"该改门了"；
 * ③ **运行报错直接注入轨迹**，让它自己改好。
 *
 * 判据落点是**导出形态**（有没有 `export default`），⛔ 不是文件名。
 */
import { describe, expect, test } from 'vitest'
import {
  CRO_LEGACY_FILENAME,
  CRO_RULE_FILENAME,
  croArtifactEnv,
  croFailureNotice,
  legacyGateNotice,
  looksLikeRuleFile,
  readRuleSource,
} from '../src/cro/runner.js'

describe('形态判定（判据 = 导出形态，⛔ 不是文件名）', () => {
  test('有 export default ⇒ 判据形态', () => {
    expect(looksLikeRuleFile('export default ({ snap }) => ({ wake: false })')).toBe(true)
    expect(looksLikeRuleFile('// 注释\nexport default function rule() { return { wake: false } }')).toBe(true)
  })

  test('旧形态（自己读 stdin / 自己写 stdout）⇒ 不是判据形态', () => {
    const legacy = [
      "let raw = ''",
      "process.stdin.on('data', (d) => { raw += d })",
      "process.stdin.on('end', () => { process.stdout.write('{\"wake\":false}') })",
    ].join('\n')
    expect(looksLikeRuleFile(legacy)).toBe(false)
  })

  test('正控：两种源码必须给出不同答案（⛔ 不是恒 true/false）', () => {
    expect(looksLikeRuleFile('export default fn')).toBe(true)
    expect(looksLikeRuleFile('const x = 1')).toBe(false)
  })

  test('两个文件名各自固定（旧名只作门信号）', () => {
    expect(CRO_RULE_FILENAME).toBe('cro-rule.ts')
    expect(CRO_LEGACY_FILENAME).toBe('continuous-re-occurrence.ts')
  })

  test('readRuleSource 读不到 ⇒ 空串，不抛', () => {
    expect(readRuleSource('/definitely/not/here/cro-rule.ts')).toBe('')
  })
})

describe('legacyGateNotice —— 由文件触发的门反馈', () => {
  const dirName = '2026-01-01--S999--example'
  const notice = legacyGateNotice(dirName)

  test('点名是哪条轨迹 ＋ 哪个文件在挡路', () => {
    expect(notice).toContain(dirName)
    expect(notice).toContain(CRO_LEGACY_FILENAME)
  })

  test('说清"不再执行"（⛔ 不是"降级"或"警告"）', () => {
    expect(notice).toContain('不再执行')
  })

  test('给出可抄的新写法（文件名 ＋ export default ＋ 三个入参 ＋ 返回值形状）', () => {
    expect(notice).toContain(CRO_RULE_FILENAME)
    expect(notice).toContain('export default')
    expect(notice).toContain('{ snap, state, lib }')
    expect(notice).toContain('wake: true')
  })

  test('点名最容易忘的一条：间隔规则要记账（否则重复叫）', () => {
    expect(notice).toContain('markIntervalFired')
  })

  test('说明"改完自动生效"，并交代节流（每 6 小时最多一次，不刷屏）', () => {
    expect(notice).toContain('自动生效')
    expect(notice).toContain('6 小时')
  })
})

describe('croFailureNotice —— 运行报错注入', () => {
  test('🔴 必须带原始错误文本（剪掉就等于让它再猜一次）', () => {
    const n = croFailureNotice('dir', 'cro-exit', 'TypeError: boomerang is not a function')
    expect(n).toContain('TypeError: boomerang is not a function')
  })

  test('按 code 分类说清是哪一类问题', () => {
    expect(croFailureNotice('d', 'cro-timeout', 'x')).toContain('超时')
    expect(croFailureNotice('d', 'cro-bad-json', 'x')).toContain('非法 JSON')
    expect(croFailureNotice('d', 'cro-missing-prompt', 'x')).toContain('prompt')
    expect(croFailureNotice('d', 'cro-rule-no-default', 'x')).toContain('export default')
    expect(croFailureNotice('d', 'cro-no-runner', 'x')).toContain('runner')
  })

  test('未知 code ⇒ 仍给出可读的兜底类别（⛔ 不印 undefined）', () => {
    const n = croFailureNotice('d', undefined, 'x')
    expect(n).toContain('执行失败')
    expect(n).not.toContain('undefined')
  })

  test('给出改法骨架与"改完自动生效"', () => {
    const n = croFailureNotice('dir', 'cro-exit', 'x')
    expect(n).toContain(CRO_RULE_FILENAME)
    expect(n).toContain('export default')
    expect(n).toContain('自动用新代码')
  })

  test('原文过长时截断（⛔ 不把几 MB 的栈塞进上下文）', () => {
    const n = croFailureNotice('d', 'cro-exit', 'x'.repeat(5000))
    expect(n.length).toBeLessThan(3000)
  })
})

describe('croArtifactEnv —— 库与 runner 的路径经 env 交给子进程', () => {
  test('返回继承的 process.env（⛔ 不把环境清空）', () => {
    const env = croArtifactEnv()
    expect(env.PATH ?? env.PATH === '').toBeTruthy()
  })

  test('若给了库路径，必须指向 lib/ 下的产物（⛔ 不指向源码目录）', () => {
    const env = croArtifactEnv()
    if (env.CRO_LIB_PATH) {
      expect(env.CRO_LIB_PATH.endsWith('cro-lib.js')).toBe(true)
      expect(env.CRO_LIB_PATH).not.toContain('/src/')
    }
  })
})
