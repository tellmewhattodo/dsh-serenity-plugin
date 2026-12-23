/**
 * sidecar/runner-entry.test.ts — Sidecar 子进程入口的产物/契约钉。
 *
 * `src/sidecar/runner-entry.ts` 是进程入口（读 stdin、调 process.exit），测试里不能直接 import
 * （与 cro 的 rule-entry 同款：逻辑已抽到 runner-core.ts，在 sidecar-runner.test.ts 里测）。
 * 这里只钉能纯函数式断言的契约：runner 产物名与 tsdown entry 一致、源码存在。
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import { SIDECAR_RUNNER_BASENAME } from '../../src/sidecar/manager.js'
import { SIDECAR_VERSION } from '../../src/sidecar/protocol.js'

const HOOKS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

describe('Sidecar runner 入口契约', () => {
  test('runner 产物名固定为 sidecar-runner.js，且是 tsdown 的独立入口', () => {
    expect(SIDECAR_RUNNER_BASENAME).toBe('sidecar-runner.js')
    const src = readFileSync(join(HOOKS_DIR, 'tsdown.config.ts'), 'utf-8')
    expect(src).toContain("'sidecar-runner': 'src/sidecar/runner-entry.ts'")
  })

  test('入口源码存在且通过 runner-core 接线', () => {
    const p = join(HOOKS_DIR, 'src/sidecar/runner-entry.ts')
    expect(existsSync(p)).toBe(true)
    const src = readFileSync(p, 'utf-8')
    expect(src).toContain('runSidecarProgram')
    expect(src).toContain('createSidecarChannel')
  })

  test('协议版本为 1', () => {
    expect(SIDECAR_VERSION).toBe(1)
  })
})
