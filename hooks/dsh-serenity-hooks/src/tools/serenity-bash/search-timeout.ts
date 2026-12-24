/**
 * serenity_bash 文件系统查找命令（grep / glob / find / tree）的单命令硬超时（60 秒，owner 2026-12-24 令）。
 * 一个家：常数、受约束命令名单、预算与到点检查、错误类型都在这里；各命令只负责在下层循环里问 `aborted`。
 * 为何分两条路：异步路径用 AbortSignal（在 await 之间也能到点）；同步路径占住事件循环，定时器不会触发 ⇒ 只能按墙钟判。
 */

export const SEARCH_TIMEOUT_MS = 60_000

/** 超时退出码（与 GNU timeout 同号 124） */
export const SEARCH_TIMEOUT_EXIT_CODE = 124

/** 受 60 秒超时约束的命令 */
export const SEARCH_COMMAND_NAMES: readonly string[] = ['grep', 'glob', 'find', 'tree']

export function isSearchCommand(name: string): boolean {
  return SEARCH_COMMAND_NAMES.includes(name)
}

export function searchTimeoutText(command: string, timeoutMs: number = SEARCH_TIMEOUT_MS): string {
  return `TIMEOUT: ${command} exceeded ${Math.round(timeoutMs / 1000)}s and was stopped (narrow the pattern or path)`
}

/** 给 `help <command>` 的一行说明（从同一份名单与常数生成，不另写第二份） */
export function searchTimeoutNote(): string {
  return `Search commands (${SEARCH_COMMAND_NAMES.join(' / ')}) stop after ${Math.round(SEARCH_TIMEOUT_MS / 1000)}s with TIMEOUT and exit code ${SEARCH_TIMEOUT_EXIT_CODE}.`
}

/** 到点：service 层据此给 exit 124 ＋ TIMEOUT 文案（不返回残缺结果） */
export class SearchTimeoutError extends Error {
  readonly command: string
  readonly timeoutMs: number
  constructor(command: string, timeoutMs: number = SEARCH_TIMEOUT_MS) {
    super(searchTimeoutText(command, timeoutMs))
    this.name = 'SearchTimeoutError'
    this.command = command
    this.timeoutMs = timeoutMs
  }
}

/** 下层循环看到 aborted 就抛它；由 withSearchBudget / withSearchDeadline 换成超时或外部取消 */
export class SearchAbortedError extends Error {
  constructor(command: string) {
    super(`${command}: aborted`)
    this.name = 'SearchAbortedError'
  }
}

/** 下层只要这一个字段：AbortSignal 与墙钟 deadline 都满足它 */
export interface StopCheck {
  readonly aborted: boolean
}

export interface SearchBudgetOptions {
  /** 调用方（宿主 exec.signal）取消信号；它中止不是超时 */
  caller?: AbortSignal
  /** 毫秒覆盖；0 = 立即到点（测试用） */
  timeoutMs?: number
}

export interface SearchBudget {
  readonly command: string
  readonly timeoutMs: number
  /** 传给下层的中止信号：caller 取消或本命令到点都会 abort */
  readonly signal: AbortSignal
  /** 到点是本命令的超时（不是 caller 取消） */
  expired(): boolean
  dispose(): void
}

export function startSearchBudget(command: string, options: SearchBudgetOptions = {}): SearchBudget {
  const timeoutMs = options.timeoutMs ?? SEARCH_TIMEOUT_MS
  const controller = new AbortController()
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const expire = (): void => {
    timedOut = true
    controller.abort()
  }
  if (timeoutMs <= 0) expire()
  else {
    timer = setTimeout(expire, timeoutMs)
    timer.unref?.()
  }
  const caller = options.caller
  const onCallerAbort = (): void => {
    controller.abort()
  }
  if (caller !== undefined) {
    if (caller.aborted) controller.abort()
    else caller.addEventListener('abort', onCallerAbort, { once: true })
  }
  return {
    command,
    timeoutMs,
    signal: controller.signal,
    expired: () => timedOut,
    dispose() {
      if (timer !== undefined) clearTimeout(timer)
      caller?.removeEventListener('abort', onCallerAbort)
    },
  }
}

/** 同步路径的到点判据（按墙钟；构造后 timeoutMs 毫秒到点） */
export function createDeadline(timeoutMs: number = SEARCH_TIMEOUT_MS): StopCheck {
  const at = Date.now() + timeoutMs
  return {
    get aborted() {
      return Date.now() > at
    },
  }
}

export function assertNotAborted(command: string, stop: StopCheck | undefined): void {
  if (stop?.aborted === true) throw new SearchAbortedError(command)
}

/** 异步查找的预算壳：到点 ⇒ SearchTimeoutError；外部取消 ⇒ `<cmd>: aborted` */
export async function withSearchBudget<T>(
  command: string,
  options: SearchBudgetOptions,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const budget = startSearchBudget(command, options)
  try {
    return await run(budget.signal)
  } catch (error) {
    if (budget.expired()) throw new SearchTimeoutError(command, budget.timeoutMs)
    if (error instanceof SearchAbortedError) throw new Error(`${command}: aborted`)
    throw error
  } finally {
    budget.dispose()
  }
}

/** 同步查找的预算壳（run 内以 assertNotAborted 查 stop） */
export function withSearchDeadline<T>(
  command: string,
  timeoutMs: number | undefined,
  run: (stop: StopCheck) => T,
): T {
  const ms = timeoutMs ?? SEARCH_TIMEOUT_MS
  const deadline = createDeadline(ms)
  try {
    return run(deadline)
  } catch (error) {
    if (error instanceof SearchAbortedError) throw new SearchTimeoutError(command, ms)
    throw error
  }
}
