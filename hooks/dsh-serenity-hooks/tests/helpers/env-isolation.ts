/**
 * tests/helpers/env-isolation.ts — 环境变量隔离：**保存 / 设置 / 还原**的唯一入口
 *
 * ## 为什么存在（实测底数，2026-12-11）
 *
 * `SERENITY_HOOKS_CONFIG` / `DSH_HOME` 这一对，在 tests/ 下被**各文件手写保存与还原**
 * （grep 实测 132 处命中，约 25 个文件），而每处都要处理同一个坑：
 *
 * ```ts
 * const prev = process.env.X
 * process.env.X = tmp
 * // …用完…
 * if (prev === undefined) delete process.env.X   // ← 这一行容易漏
 * else process.env.X = prev
 * ```
 *
 * **漏掉 `delete` 分支是一个真实会坏的形态**：`process.env.X = undefined` 在 Node 里
 * 并不会删掉键，而是把它写成**字符串 `"undefined"`** ⇒ 后续用例读到
 * `SERENITY_HOOKS_CONFIG="undefined"` 这种路径，症状离真因极远（"配置读不到"／"文件不存在"）。
 *
 * ## 两条纪律
 *
 * ① **还原必须能还原"本来就没有"这一态** —— 本模块用「记下键是否存在」而非「记下值」。
 * ② **还原必须幂等** —— `restore()` 调两次不抛。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

/** 一个被隔离过的环境变量组 */
export interface EnvSandbox {
  /** 记录过的键 */
  readonly keys: readonly string[]
  /** 还原全部记录过的键（幂等） */
  restore: () => void
}

/**
 * 记下这些键的**当前状态**（存在与否 + 值），返回还原器。
 *
 * ⚠️ 只记录、**不改动**。要改请用 `useTempHooksConfig()` / `useTempDshHome()`。
 *
 * @example
 * let sandbox: EnvSandbox
 * beforeEach(() => { sandbox = captureEnv(['SERENITY_HOOKS_CONFIG']) })
 * afterEach(() => { sandbox.restore() })
 */
export function captureEnv(keys: readonly string[]): EnvSandbox {
  // 🔴 存的是 `{present, value}` 而不是裸字符串：`undefined` 与"不存在"在
  //    `process.env` 上是两种状态，只有 `present` 能区分它们。
  const saved = new Map<string, { present: boolean; value: string | undefined }>()
  for (const k of keys) {
    saved.set(k, { present: Object.prototype.hasOwnProperty.call(process.env, k), value: process.env[k] })
  }
  let restored = false
  return {
    keys,
    restore() {
      if (restored) return
      restored = true
      for (const [k, s] of saved) {
        if (s.present) process.env[k] = s.value as string
        else delete process.env[k] // ⛔ 不能写 process.env[k] = undefined（会变成字符串 "undefined"）
      }
    },
  }
}

/** `useTempHooksConfig` 的返回值 */
export interface TempHooksConfig {
  /** 配置文件绝对路径（指向临时目录内） */
  readonly path: string
  /** 该临时目录的绝对路径 */
  readonly dir: string
  /** 还原环境变量 + 删临时目录（幂等；两者是一件事，不分开做） */
  restore: () => void
}

/**
 * **临时 `SERENITY_HOOKS_CONFIG`**：造一个临时配置文件路径并指过去。
 *
 * @param opts.sandbox 已有沙箱（缺省 = 内部自建只含该键的）
 * @param opts.content 初始配置内容；**缺省不写文件** —— 多数用例要的就是"无配置"这一态
 */
export function useTempHooksConfig(opts: { sandbox?: EnvSandbox; content?: unknown } = {}): TempHooksConfig {
  const sandbox = opts.sandbox ?? captureEnv(['SERENITY_HOOKS_CONFIG'])
  const dir = mkdtempSync(join(tmpdir(), 'hooks-cfg-'))
  const path = join(dir, 'serenity-hooks.json')
  if (opts.content !== undefined) writeFileSync(path, JSON.stringify(opts.content), 'utf-8')
  process.env.SERENITY_HOOKS_CONFIG = path
  let done = false
  return {
    path,
    dir,
    restore() {
      if (done) return
      done = true
      sandbox.restore()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}

/** `useTempDshHome` 的返回值 */
export interface TempDshHome {
  /** DSH_HOME 绝对路径 */
  readonly path: string
  /** 造一个会话目录 `<DSH_HOME>/sessions/<project>/<id>` 并返回它 */
  sessions: (project: string, id: string) => string
  /** 还原环境变量 + 删临时目录（幂等） */
  restore: () => void
}

/**
 * **临时 `DSH_HOME`**：把"会话日志在磁盘上"这一维关进沙箱，绝不读本机真实会话。
 *
 * ⚠️ 别把 `DSH_HOME` 指向 `$HOME`：那会让判据读到本机真实会话，用例互相串。
 */
export function useTempDshHome(opts: { sandbox?: EnvSandbox } = {}): TempDshHome {
  const sandbox = opts.sandbox ?? captureEnv(['DSH_HOME'])
  const dir = mkdtempSync(join(tmpdir(), 'hooks-dshhome-'))
  process.env.DSH_HOME = dir
  let done = false
  return {
    path: dir,
    sessions(project, id) {
      const p = join(dir, 'sessions', project, id)
      mkdirSync(p, { recursive: true })
      return p
    },
    restore() {
      if (done) return
      done = true
      sandbox.restore()
      rmSync(dir, { recursive: true, force: true })
    },
  }
}
