/**
 * browser/exec-async.ts — `execFile` 的 Promise 包装（browser 模块子进程的唯一异步出口）
 *
 * 🔴 为什么要有它（2026-12-21）：browser 模块与宿主 dsh HTTP 服务**共用同一条事件循环**，
 *    而原实现用 `execFileSync`/`spawnSync` 等外部命令（`ps`/`lsof`/`netstat`/`taskkill`/`loginctl`，
 *    timeout 2~8s）⇒ 等的那几秒**整个宿主**（HTTP、所有轨迹）一起冻住。
 *    ⇒ 判据：**凡是会等外部进程的地方，一律不能同步等**。
 *
 * ⚠️ 为什么不直接用 `promisify(execFile)`：调用点依赖的**不是 throw**，而是
 *    `spawnSync` 形状的 `{ code, stdout }`（超时／起不来 ⇒ code=null）。
 *    ⇒ 这里把 `execFile` 的 callback 形状归一到那个读数上，调用点的失败兜底**逐字不变**：
 *      `error === null` 等价于原 `execFileSync` 没抛；`code` 等价于原 `spawnSync().status`。
 *
 * ⚠️ 失败**不 reject**：所有调用点原本都是 try/catch 兜成"空集合 / false / null"，
 *    这里把同一个读数交回去，调用方只需判 `error === null`。
 */
import { execFile } from 'node:child_process'

/** 一次子进程执行的结果（`code` 与 `spawnSync().status` 同义） */
export interface ExecTextOutcome {
  /** 退出码（0 = 成功）；起不来／超时／被信号结束 ⇒ `null` */
  code: number | null
  stdout: string
  stderr: string
  /** 失败时的原始错误（成功 ⇒ `null`）；需要判 killed / signal / 错误码时用它 */
  error: NodeJS.ErrnoException | null
}

export interface ExecTextOptions {
  /** 硬超时（ms）——数值与原 `execFileSync`/`spawnSync` 调用点逐一相同 */
  timeout?: number
  /** stdout 上限（字节）——与原调用点相同（`ps -Ao` 这类大输出靠它不被截断） */
  maxBuffer?: number
  /** Windows：不弹控制台窗口（原调用点带就必须继续带） */
  windowsHide?: boolean
}

/** 异步跑一条外部命令；**永不 reject**（失败落在 `error`/`code` 上，由调用方兜） */
export function execFileAsync(
  file: string,
  args: string[],
  opts: ExecTextOptions = {},
): Promise<ExecTextOutcome> {
  return new Promise((resolve) => {
    execFile(
      file,
      args,
      {
        encoding: 'utf8',
        ...(opts.timeout !== undefined ? { timeout: opts.timeout } : {}),
        ...(opts.maxBuffer !== undefined ? { maxBuffer: opts.maxBuffer } : {}),
        ...(opts.windowsHide !== undefined ? { windowsHide: opts.windowsHide } : {}),
      },
      (err, stdout, stderr) => {
        const out = String(stdout ?? '')
        const errOut = String(stderr ?? '')
        if (err === null) {
          resolve({ code: 0, stdout: out, stderr: errOut, error: null })
          return
        }
        const code = (err as NodeJS.ErrnoException).code
        resolve({
          code: typeof code === 'number' ? code : null,
          stdout: out,
          stderr: errOut,
          error: err as NodeJS.ErrnoException,
        })
      },
    )
  })
}
