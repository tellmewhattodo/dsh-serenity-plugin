/**
 * 探针（临时）：客户端手写 TypertRemoteContribution 挂 `serenityTrajectory/catalog` 流，
 * 把收到的帧写到 `document.documentElement.dataset.serenityProbe`。结论落进设计稿后整文件删除。
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'

const STRICT_ANY = {
  mode: 'strict' as const,
  typeSymbol: 'x',
  create: () => ({ parse: (value: unknown) => value }),
}

const CONTRIBUTION = {
  package: '@shgroup/dsh-serenity-hooks',
  descriptors: [
    {
      id: '@shgroup/dsh-serenity-hooks#serenityTrajectory/catalog',
      service: 'serenityTrajectory',
      namespace: 'serenityTrajectory',
      method: 'catalog',
      mode: 'stream' as const,
      invocation: { kind: 'direct' as const },
      parameters: [{ name: 'request', wire: 'request', source: 'json' as const, codec: STRICT_ANY }],
      cancellation: { parameter: 'signal' as const },
      result: STRICT_ANY,
    },
  ],
}

interface ProbeNamespace {
  catalog(request: Record<string, unknown>): AsyncIterable<unknown>
}

interface ProbeRemote {
  $mount(contribution: unknown): Promise<() => Promise<void>>
  serenityTrajectory?: ProbeNamespace
}

const PROBE_DATASET_KEY = 'serenityProbe'

function report(payload: unknown): void {
  try {
    document.documentElement.dataset[PROBE_DATASET_KEY] = JSON.stringify(payload)
  } catch {
    // 观测面自己失败不该把探针结论改写成别的东西
  }
  console.log('[serenity-typert-probe]', payload)
}

export function startTypertStreamProbe(ctx: ClientContext): void {
  const remote = ctx.remote as unknown as ProbeRemote
  const rawCtx = ctx as unknown as { get?: (name: string) => unknown }
  void (async () => {
    try {
      await remote.$mount(CONTRIBUTION)
      // `remote.serenityTrajectory` 属性访问要求本 fiber 声明注入 `remote.serenityTrajectory`；
      // 挂载是运行时动作 ⇒ 探针用不查注入的 `ctx.get` 直接取命名空间服务。
      const namespace = rawCtx.get?.('remote.serenityTrajectory') as ProbeNamespace | undefined
      if (namespace === undefined || typeof namespace.catalog !== 'function') {
        throw new Error('remote.serenityTrajectory 未挂载')
      }
      const started = Date.now()
      const frames: unknown[] = []
      for await (const item of namespace.catalog({ workspace: 'probe' })) {
        // 到达时刻单独记：证明帧是逐条到的，不是收流结束后一次性倒出来的
        frames.push({ item, receivedAt: Date.now() })
        report({ status: 'streaming', frames, elapsed: Date.now() - started })
      }
      report({ status: 'complete', frames, elapsed: Date.now() - started })
    } catch (error) {
      report({ status: 'failed', error: error instanceof Error ? error.message : String(error) })
    }
  })()
}
