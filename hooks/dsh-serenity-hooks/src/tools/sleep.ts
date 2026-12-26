/**
 * tools/sleep.ts — `serenity_bash sleep` 原生命令能力壳。
 *
 * 给轨迹一个明确的等待手段（owner 2026-12-27 令：上限 600s），替代用轮询命令凑等待的怪写法。
 * 计时靠 setTimeout（不占事件循环）；调用方取消（exec.signal）立刻退出，不把被打断的轮拖满。
 */

import type { SerenityCapability } from './serenity-bash/capability.js'

/** 上限（秒）：超过直接拒绝（INVALID_ARGS exit 2），不静默截断 */
export const MAX_SLEEP_SECONDS = 600

/**
 * 非负十进制字面量 → 秒数；非法（空、负号、指数、非数字、超过上限）⇒ null。
 * 只收 `0` / `5` / `0.25` / `.5` 这类写法；`1e2` / `-1` / `Infinity` 一律拒。
 */
export function parseSleepSeconds(raw: string): number | null {
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(raw)) return null
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0 || n > MAX_SLEEP_SECONDS) return null
  return n
}

/** 等到 ms 毫秒；signal 中止时立刻拒绝（`sleep: aborted`） */
export function waitMs(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve()
  if (signal?.aborted === true) return Promise.reject(new Error('sleep: aborted'))
  return new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const onAbort = (): void => {
      if (timer !== undefined) clearTimeout(timer)
      reject(new Error('sleep: aborted'))
    }
    timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export const SLEEP_CAPABILITY: SerenityCapability = {
  doc: {
    details:
      'Wait for the given number of seconds without blocking the event loop — use this instead of ad-hoc polling tricks. '
      + `Range 0..${MAX_SLEEP_SECONDS} seconds, integers or decimals; negative, non-numeric, or over ${MAX_SLEEP_SECONDS} `
      + 'is rejected with INVALID_ARGS (exit code 2). `sleep 0` returns at once. '
      + 'When the turn is cancelled (exec.signal abort) the wait ends immediately with `sleep: aborted`. '
      + 'On success prints `slept <seconds>s`.',
    parameters: {
      seconds: {
        type: 'string',
        required: true,
        description: `Seconds to wait (0..${MAX_SLEEP_SECONDS}; decimals allowed).`,
      },
    },
  },
  async run(args, env) {
    const raw = args.seconds
    const seconds = typeof raw === 'number'
      ? raw
      : typeof raw === 'string' ? parseSleepSeconds(raw) : null
    if (seconds === null || !Number.isFinite(seconds) || seconds < 0 || seconds > MAX_SLEEP_SECONDS) {
      throw new Error(`SLEEP_INVALID_ARGS: seconds must be between 0 and ${MAX_SLEEP_SECONDS} (got: ${String(raw)})`)
    }
    await waitMs(Math.round(seconds * 1000), env.exec?.signal)
    return `slept ${seconds}s`
  },
}
