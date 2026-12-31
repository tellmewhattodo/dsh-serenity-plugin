import { describe, it, expect } from 'vitest'
import { GREP_SLOT_CONCURRENCY, withGrepSlot } from '../../../src/tools/serenity-bash/grep-slot.js'

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('grep 入口 FIFO 槽（CPU 并发预算 4 = 1 槽 × 4 线程）', () => {
  it('并发上限为 1，按提交顺序 FIFO 启动', async () => {
    expect(GREP_SLOT_CONCURRENCY).toBe(1)
    const order: string[] = []
    let activeNow = 0
    let maxActive = 0
    const gates = [deferred(), deferred(), deferred()]
    const tasks = gates.map((gate, i) =>
      withGrepSlot(async () => {
        order.push(`start-${i}`)
        activeNow += 1
        maxActive = Math.max(maxActive, activeNow)
        await gate.promise
        activeNow -= 1
        order.push(`end-${i}`)
      }),
    )
    await tick()
    expect(order).toEqual(['start-0'])
    gates[0]!.resolve()
    await tasks[0]
    await tick()
    expect(order).toEqual(['start-0', 'end-0', 'start-1'])
    gates[1]!.resolve()
    await tasks[1]
    await tick()
    expect(order).toEqual(['start-0', 'end-0', 'start-1', 'end-1', 'start-2'])
    gates[2]!.resolve()
    await tasks[2]
    expect(order).toEqual(['start-0', 'end-0', 'start-1', 'end-1', 'start-2', 'end-2'])
    expect(maxActive).toBe(1)
  })

  it('任务抛错也释放槽', async () => {
    await expect(withGrepSlot(async () => {
      throw new Error('boom')
    })).rejects.toThrow('boom')
    await expect(withGrepSlot(async () => 'ok')).resolves.toBe('ok')
  })

  it('排队中被取消：退出队列并抛 grep: aborted，不占槽', async () => {
    const gate = deferred()
    const first = withGrepSlot(async () => {
      await gate.promise
    })
    await tick()
    const ac = new AbortController()
    let ran = false
    const aborted = withGrepSlot(async () => {
      ran = true
      return 'should-not-run'
    }, ac.signal)
    ac.abort()
    await expect(aborted).rejects.toThrow('grep: aborted')
    expect(ran).toBe(false)
    const third = withGrepSlot(async () => 'third')
    gate.resolve()
    await first
    await expect(third).resolves.toBe('third')
  })

  it('已取消的信号立即拒绝且不执行', async () => {
    const ac = new AbortController()
    ac.abort()
    let ran = false
    await expect(withGrepSlot(async () => {
      ran = true
      return 'x'
    }, ac.signal)).rejects.toThrow('grep: aborted')
    expect(ran).toBe(false)
  })
})
