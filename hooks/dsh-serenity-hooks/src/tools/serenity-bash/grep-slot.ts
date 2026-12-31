/**
 * grep 入口的跨调用 FIFO 信号量（CPU 并发预算 4，owner 2026-12-31 令）：
 * 同一时刻只允许一个 grep 占用 CPU（其 rg 固定 `--threads 4`），其余按提交顺序排队。
 * 排队中被调用方取消（AbortSignal）就退出队列并抛 `grep: aborted`，不占槽。
 */

export const GREP_SLOT_CONCURRENCY = 1

interface Waiter {
  readonly resolve: () => void
  readonly reject: (error: Error) => void
  readonly cleanup: () => void
}

let active = 0
const waiters: Waiter[] = []

function grantNext(): void {
  while (active < GREP_SLOT_CONCURRENCY && waiters.length > 0) {
    const next = waiters.shift()!
    next.cleanup()
    active += 1
    next.resolve()
  }
}

function release(): void {
  active -= 1
  grantNext()
}

function acquire(signal: AbortSignal | undefined): Promise<void> {
  if (signal?.aborted === true) return Promise.reject(new Error('grep: aborted'))
  if (active < GREP_SLOT_CONCURRENCY && waiters.length === 0) {
    active += 1
    return Promise.resolve()
  }
  return new Promise<void>((resolve, reject) => {
    let onAbort: (() => void) | undefined
    const waiter: Waiter = {
      resolve,
      reject,
      cleanup: () => {
        if (signal !== undefined && onAbort !== undefined) signal.removeEventListener('abort', onAbort)
      },
    }
    onAbort = () => {
      const index = waiters.indexOf(waiter)
      if (index >= 0) waiters.splice(index, 1)
      waiter.cleanup()
      reject(new Error('grep: aborted'))
    }
    if (signal !== undefined) signal.addEventListener('abort', onAbort, { once: true })
    waiters.push(waiter)
  })
}

/** FIFO 拿槽后执行 run；无论成败都释放槽。超时预算在拿槽之后开始计（排队不算超时）。 */
export async function withGrepSlot<T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  await acquire(signal)
  try {
    return await run()
  } finally {
    release()
  }
}
