import { describe, expect, it } from 'vitest'
import { planSerenityCommand } from '../src/tools/serenity-bash/plan.js'
import { MAX_SLEEP_SECONDS, SLEEP_CAPABILITY, parseSleepSeconds } from '../src/tools/sleep.js'
import type { SerenityCapabilityEnv } from '../src/tools/serenity-bash/capability.js'

function envWith(signal?: AbortSignal): SerenityCapabilityEnv {
  return {
    root: '/nonexistent-sleep-root',
    exec: (signal === undefined ? {} : { signal }) as never,
    ctx: {} as never,
  }
}

describe('sleep 命令规划', () => {
  it('合法秒数（整数 / 小数 / 边界 600）规划成功', () => {
    expect(planSerenityCommand('sleep', ['5'])).toEqual({
      ok: true,
      plan: { command: 'sleep', args: { seconds: 5 }, guardPaths: [], subcommand: 'sleep' },
    })
    const decimal = planSerenityCommand('sleep', ['0.25'])
    expect(decimal.ok && decimal.plan.args).toEqual({ seconds: 0.25 })
    const zero = planSerenityCommand('sleep', ['0'])
    expect(zero.ok && zero.plan.args).toEqual({ seconds: 0 })
    const max = planSerenityCommand('sleep', [String(MAX_SLEEP_SECONDS)])
    expect(max.ok && max.plan.args).toEqual({ seconds: 600 })
  })

  it('缺参 / 多参 / 非法数字 / 超上限 / 未声明选项 全部拒绝', () => {
    const missing = planSerenityCommand('sleep', [])
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.message).toContain('usage: sleep <seconds>')

    expect(planSerenityCommand('sleep', ['1', '2']).ok).toBe(false)
    expect(planSerenityCommand('sleep', ['abc']).ok).toBe(false)
    expect(planSerenityCommand('sleep', ['601']).ok).toBe(false)
    expect(planSerenityCommand('sleep', ['600.01']).ok).toBe(false)
    expect(planSerenityCommand('sleep', ['-1']).ok).toBe(false)
    expect(planSerenityCommand('sleep', ['5', '--x']).ok).toBe(false)
    expect(planSerenityCommand('sleep', ['1e2']).ok).toBe(false)
  })
})

describe('parseSleepSeconds', () => {
  it('只收非负十进制且不超过上限', () => {
    expect(parseSleepSeconds('0')).toBe(0)
    expect(parseSleepSeconds('.5')).toBe(0.5)
    expect(parseSleepSeconds('600')).toBe(600)
    for (const bad of ['', ' ', '-1', '+5', '1e2', 'Infinity', 'NaN', 'abc', '601', '600.01', ' 5']) {
      expect(parseSleepSeconds(bad), bad).toBeNull()
    }
  })
})

describe('sleep 能力执行', () => {
  it('真实等待接近请求秒数并打印 slept <n>s', async () => {
    const started = Date.now()
    const out = await SLEEP_CAPABILITY.run({ seconds: 0.1 }, envWith())
    const elapsed = Date.now() - started
    expect(out).toBe('slept 0.1s')
    expect(elapsed).toBeGreaterThanOrEqual(80)
    expect(elapsed).toBeLessThan(2000)
  })

  it('sleep 0 立即成功', async () => {
    const started = Date.now()
    const out = await SLEEP_CAPABILITY.run({ seconds: 0 }, envWith())
    expect(out).toBe('slept 0s')
    expect(Date.now() - started).toBeLessThan(500)
  })

  it('exec.signal 中止时立刻结束（不拖满整段等待）', async () => {
    const controller = new AbortController()
    const started = Date.now()
    const pending = SLEEP_CAPABILITY.run({ seconds: 30 }, envWith(controller.signal))
    setTimeout(() => controller.abort(), 20)
    await expect(pending).rejects.toThrow('sleep: aborted')
    expect(Date.now() - started).toBeLessThan(2000)
  })

  it('已中止的 signal 立刻拒绝', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(SLEEP_CAPABILITY.run({ seconds: 30 }, envWith(controller.signal))).rejects.toThrow('sleep: aborted')
  })

  it('直接调用能力时非法参数仍被拒（SLEEP_INVALID_ARGS）', async () => {
    await expect(SLEEP_CAPABILITY.run({ seconds: 601 }, envWith())).rejects.toThrow('SLEEP_INVALID_ARGS')
    await expect(SLEEP_CAPABILITY.run({ seconds: -1 }, envWith())).rejects.toThrow('SLEEP_INVALID_ARGS')
    await expect(SLEEP_CAPABILITY.run({ seconds: 'abc' }, envWith())).rejects.toThrow('SLEEP_INVALID_ARGS')
    await expect(SLEEP_CAPABILITY.run({}, envWith())).rejects.toThrow('SLEEP_INVALID_ARGS')
  })
})
