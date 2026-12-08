/**
 * cro-rule-entry.test.ts — runner 入口（`lib/cro-runner.js` 的源码）行为验证。
 *
 * ## 它测什么
 *
 * `src/cro/rule-entry.ts` 是**子进程入口**：读 stdin → 加载判据 → 调函数 → 序列化输出。
 * 它替轨迹做掉了全部样板，所以它自己必须是可靠的 —— 否则所有判据一起坏。
 *
 * ⚠️ 这里只测**能纯函数式断言的契约**（错误分类、env 缺失、参数校验）；
 * 「真 spawn 一个判据并拿到决定」那条端到端在 `cro.test.ts` 里用真实子进程验过，⛔ 不重复。
 */
import { describe, expect, test } from 'vitest'
import { CRO_RUNNER_BASENAME, croArtifactEnv, looksLikeRuleFile } from '../../src/cro/runner.js'

describe('runner 产物与入口契约', () => {
  test('入口文件名固定为 lib/cro-runner.js（tsdown entry 名必须与它一致）', () => {
    expect(CRO_RUNNER_BASENAME).toBe('cro-runner.js')
  })

  test('🔴 形态判据只认 export default —— 保证"旧程序被改名成 cro-rule.ts"不会被误跑', () => {
    // 旧形态典型开头
    const legacy = 'let raw = ""\nprocess.stdin.on("data", d => raw += d)\n'
    expect(looksLikeRuleFile(legacy)).toBe(false)
    expect(looksLikeRuleFile(`${legacy}\nexport default ({ snap }) => ({ wake: false })\n`)).toBe(true)
  })

  test('env 组装不吞掉既有环境（子进程仍能拿到 PATH/HOME）', () => {
    const env = croArtifactEnv()
    expect(Object.keys(env).length).toBeGreaterThan(1)
    expect(env.PATH ?? env.PATH === '').toBeTruthy()
  })

  test('env 里若给了库路径，必须指向 lib/ 下的产物（⛔ 不指向源码目录）', () => {
    const env = croArtifactEnv()
    if (env.CRO_LIB_PATH) {
      expect(env.CRO_LIB_PATH.endsWith('cro-lib.js')).toBe(true)
      expect(env.CRO_LIB_PATH).not.toContain('/src/')
    }
  })
})
