/**
 * 探针（临时）：验证 typert remote stream 可行为：「服务端 @Remote stream →
 * 客户端手写 contribution $mount 收帧」。结论落进设计稿后整文件删除。
 */

import type { Context } from 'cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

export interface SerenityTrajectoryProbeFrame {
  readonly kind: 'baseline' | 'delta'
  readonly seq: number
  readonly workspace: string
  readonly at: number
}

const FRAME_DELAY_MS = 250
const DELTA_COUNT = 3

export class SerenityTrajectoryProbe extends TypertRemoteService {
  constructor(ctx: Context) {
    super(ctx, 'serenityTrajectory', { namespace: 'serenityTrajectory' })
  }

  async *catalog(
    request: Record<string, unknown>,
    signal: AbortSignal,
  ): AsyncGenerator<SerenityTrajectoryProbeFrame> {
    const workspace = typeof request['workspace'] === 'string' ? request['workspace'] : ''
    yield { kind: 'baseline', seq: 0, workspace, at: Date.now() }
    for (let seq = 1; seq <= DELTA_COUNT; seq += 1) {
      await delay(FRAME_DELAY_MS, signal)
      if (signal.aborted) return
      yield { kind: 'delta', seq, workspace, at: Date.now() }
    }
  }
}

/**
 * tsdown（oxc）不降级 TS5 标准装饰器：`@Remote(...)` 会原样留在产物里成 JS 语法错误
 * （实测 lib/index.js）。改为手工调用协议自己的 `Remote` 装饰器，并立刻在类原型上执行
 * 它排的 initializer —— 与语法版写入的是同一个原型标记。
 */
function markRemoteStream(target: { prototype: object }, method: string): void {
  const prototype = target.prototype
  const decorate = (Remote as unknown as (
    options: { mode: 'stream' },
  ) => (value: unknown, context: unknown) => void)({ mode: 'stream' })
  decorate((prototype as Record<string, unknown>)[method], {
    private: false,
    static: false,
    name: method,
    addInitializer(initializer: (this: object) => void) {
      initializer.call(Object.create(prototype) as object)
    },
  })
}

markRemoteStream(SerenityTrajectoryProbe, 'catalog')

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
  })
}
