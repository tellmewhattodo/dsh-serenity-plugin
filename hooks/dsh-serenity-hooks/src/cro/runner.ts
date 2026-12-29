/**
 * cro/runner.ts — CRO 的执行形态与"由文件触发的门反馈"（owner 2026-12-09）。
 *
 * ## 唯一形态
 *
 * 轨迹只交一个纯函数：
 *
 * ```ts
 * // AGENT_SESSIONS/<轨迹>/cro-rule.ts
 * export default ({ snap, state, lib }) => {
 *   const r = lib.intervalDue(snap, state, { key: 'hourly', everyMinutes: 60 })
 *   return r.due
 *     ? { wake: true, prompt: '要说的那句话', reason: r.reason }
 *     : { wake: false, reason: r.reason }
 * }
 * ```
 *
 * 读 stdin／解析快照／读 state／校验输出／写 stdout 全由 ACC 的 runner（`cro/rule-entry.ts`）代劳。
 * 进程隔离不变：判据在子进程里跑，抛错只炸自己。
 *
 * ## 🔴 旧形态不再兼容 —— 它是一个**门**
 *
 * owner 原话：「旧脚本也没必要兼容了。可以报错直接触发轨迹去改哦 这样更合理。
 *            相当于一种门反馈了 一个由文件触发的门反馈」。
 *
 * 于是 `continuous-re-occurrence.ts` 的存在本身成了判据：
 * **它挡住的不是系统，是它自己** —— ACC 不跑它，而是把"你该改门了"注入给轨迹。
 * 这比静默兼容好，因为静默兼容会让 828 行那套样板**永久没人动**。
 *
 * ## 为什么库与 runner 经 env 传递
 *
 * CRO 判据是独立进程，**没有 npm 解析面**（装机路径随 npm/profile/平台而变）。
 * 写死包名会在换机那天静默断掉；经 env 传**本 ACC 自己那一份**的绝对路径，
 * 升级一起升、回滚一起回滚，CCC 里不落任何副本。
 */

import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { CroRunResult } from './core.js'
import { CRO_RULE_FILENAME } from '../trajectory/policy/files.js'

export { CRO_RULE_FILENAME } from '../trajectory/policy/files.js'

/** 旧形态文件名 —— 它现在只是"该改门"的信号，⛔ 不再被执行 */
export const CRO_LEGACY_FILENAME = 'continuous-re-occurrence.ts'

/** runner 与库在本包内的产物名（与 tsdown entry 名一致） */
export const CRO_RUNNER_BASENAME = 'cro-runner.js'
export const CRO_LIB_BASENAME = 'cro-lib.js'

/**
 * 判据文件是否为新形态：**看源码有没有 `export default`**。
 *
 * ⚠️ 不按文件名判：有人会把旧程序原样拷成 `cro-rule.ts`，
 * 那种文件交给 runner 必然失败（没有默认导出）⇒ 判据落在导出形态上更准。
 */
export function looksLikeRuleFile(source: string): boolean {
  return /export\s+default\b/.test(source)
}

/** 定位本包产物目录：编译后在 lib/ 下；源码态（vitest）回落包根 lib/ */
function artifactDir(): string {
  try {
    const here = dirname(fileURLToPath(import.meta.url))
    if (existsSync(join(here, CRO_RUNNER_BASENAME)) || existsSync(join(here, CRO_LIB_BASENAME))) return here
    const built = join(here, '..', '..', 'lib')
    if (existsSync(join(built, CRO_RUNNER_BASENAME))) return built
    return here
  } catch {
    return ''
  }
}

/** 库与 runner 的绝对路径，经 env 交给子进程 */
export function croArtifactEnv(): Record<string, string> {
  const env = { ...process.env } as Record<string, string>
  const dir = artifactDir()
  if (!dir) return env
  const lib = join(dir, CRO_LIB_BASENAME)
  const runner = join(dir, CRO_RUNNER_BASENAME)
  if (existsSync(lib)) env.CRO_LIB_PATH = lib
  if (existsSync(runner)) env.CRO_RUNNER_PATH = runner
  return env
}

/** 读判据文件源码（形态判断用）。读不到 ⇒ 空串，⛔ 不抛 */
export function readRuleSource(absPath: string): string {
  try {
    return existsSync(absPath) ? readFileSync(absPath, 'utf-8') : ''
  } catch {
    return ''
  }
}

/**
 * **旧形态门反馈** —— owner 2026-12-09 的「由文件触发的门」。
 *
 * 旧程序**不跑**；这条文本由 ACC 注入给轨迹本身，它会自己去改。
 * 措辞三条纪律：说清哪个文件在挡路／给可抄的新写法／说明改完自动生效。
 */
export function legacyGateNotice(dirName: string): string {
  return [
    `🔴 CRO 已升级：你的判据是旧形态，**不再执行**。${dirName}`,
    '',
    '挡住的是这个文件（它现在只是"该改"的信号，不再是程序）：',
    `  AGENT_SESSIONS/${dirName}/${CRO_LEGACY_FILENAME}`,
    '',
    '旧形态 = 自己读 stdin、自己拼 JSON、自己写 stdout，样板每份各写一遍。',
    '新形态只交一个纯函数，其余由 ACC 的 runner 代劳：',
    '',
    `  // AGENT_SESSIONS/${dirName}/${CRO_RULE_FILENAME}`,
    '  export default ({ snap, state, lib }) => {',
    "    if (lib.isBusy(snap)) return { wake: false, reason: '已在干活' }",
    "    const r = lib.intervalDue(snap, state, { key: 'hourly', everyMinutes: 60 })",
    '    return r.due',
    "      ? { wake: true, prompt: '要说的那句话', reason: r.reason }",
    '      : { wake: false, reason: r.reason }',
    '  }',
    '',
    '要点：',
    '· 函数收到 `{ snap, state, lib }`；返回 `{ wake, prompt?, reason? }`',
    '· `lib` 提供 readState/writeState/isBusy/localClock/hourInWindow/intervalDue/markIntervalFired/formatDecision',
    '· 间隔类规则记得 `lib.markIntervalFired(snap, state, { key })`，否则会重复叫',
    '· `wake:true` 必须带非空 prompt，否则整轮被丢弃',
    '· 先把旧文件里**真判断那几行**抄进新函数，最后才删旧文件',
    '',
    '改完自动生效，下一轮 tick 就用新代码，不必通知任何人。',
    '（改完之前，这条提示每 6 小时最多出现一次，不会刷屏。）',
  ].join('\n')
}

/**
 * **执行失败**的注入文本 —— owner 2026-12-09：
 * 「cro运行报错则直接注入告知轨迹报错了 轨迹就会自己改好了」。
 *
 * 为什么必须注入而不是只记流水：轨迹是唯一能修它的人，而流水在它目录里，
 * 没人会在下一轮去读 ⇒ 一条写坏的判据会静默沉默几个月。
 */
export function croFailureNotice(dirName: string, code: string | undefined, detail: string): string {
  const kind =
    code === 'cro-timeout' ? '执行超时（60s 被 kill）'
      : code === 'cro-no-runner' ? '找不到可用的运行时 / runner'
        : code === 'cro-rule-no-default' ? `${CRO_RULE_FILENAME} 没有 \`export default\``
          : code === 'cro-bad-json' ? '输出了非法 JSON'
            : code === 'cro-missing-prompt' ? 'wake:true 却没给 prompt'
              : code === 'cro-exit' ? '程序非零退出 / 抛错'
                : code === 'SPAWN_ERR' ? '进程起不来'
                  : '执行失败'
  return [
    `🔴 你的 CRO 判据运行失败了（${kind}）：${dirName}`,
    '',
    '原始错误：',
    '```',
    detail.slice(0, 1200),
    '```',
    '',
    '这一轮不叫你是其次 —— 关键是**它不会再自己好起来**：',
    '失败只记流水、不进对话 ⇒ 你可能几个月都不知道它坏了。这条消息就是来补这一格。',
    '',
    '改法（唯一形态 = `cro-rule.ts`，只交纯函数，⛔ 别自己碰 stdin/stdout）：',
    '',
    `  // AGENT_SESSIONS/${dirName}/${CRO_RULE_FILENAME}`,
    '  export default ({ snap, state, lib }) => {',
    "    if (lib.isBusy(snap)) return { wake: false, reason: '已在干活' }",
    "    const r = lib.intervalDue(snap, state, { key: 'hourly', everyMinutes: 60 })",
    '    return r.due',
    "      ? { wake: true, prompt: '要说的那句话', reason: r.reason }",
    '      : { wake: false, reason: r.reason }',
    '  }',
    '',
    '要点：',
    '· `lib` 提供 readState/writeState/isBusy/localClock/hourInWindow/intervalDue/markIntervalFired/formatDecision',
    '· `wake:true` 必须带非空 prompt，否则整轮被丢弃（上面 cro-missing-prompt 说的就是这条）',
    '· 硬超时 60 秒，外部取数请自带更短的超时',
    '· 改完不必通知谁，下一轮 tick 自动用新代码',
  ].join('\n')
}

/**
 * 跑一次判据：spawn 本包的 runner，把判据文件路径作为参数。
 * 语义与旧形态一致：返回 `CroRunResult`，stdout 是一行决策 JSON。
 */
export async function runCroRule(
  ruleAbs: string,
  stdinJson: string,
  timeoutMs: number,
): Promise<CroRunResult> {
  const env = croArtifactEnv()
  const runner = env.CRO_RUNNER_PATH
  if (!runner) {
    return {
      ok: false,
      stdout: '',
      error: '找不到 CRO runner（lib/cro-runner.js 缺失）⇒ 无法执行判据',
      code: 'cro-no-runner',
    }
  }
  const runners: Array<[string, string[]]> = [
    ['bun', [runner, ruleAbs]],
    [process.execPath, [runner, ruleAbs]],
  ]
  for (const [cmd, args] of runners) {
    const res = await spawnOnce(cmd, args, stdinJson, timeoutMs, env)
    if (!res.ok && res.code === 'ENOENT') continue
    return res
  }
  return { ok: false, stdout: '', error: 'CRO 执行失败（bun 与 node 均不可用）', code: 'cro-no-runner' }
}

/** 单次 spawn（Promise 化 + 超时 kill + 截断 + 绝不抛）—— 与 core.ts 同款语义 */
function spawnOnce(
  cmd: string,
  args: string[],
  stdinJson: string,
  timeoutMs: number,
  env: Record<string, string>,
): Promise<CroRunResult> {
  return new Promise((done) => {
    let settled = false
    let stdout = ''
    let stderr = ''
    let child: ReturnType<typeof spawn> | null = null
    try {
      child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], env })
    } catch (err) {
      return done({ ok: false, stdout: '', error: String(err), code: 'SPAWN_ERR' })
    }
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child?.kill('SIGKILL')
      done({
        ok: false,
        stdout,
        error: `CRO 执行超时（>${Math.round(timeoutMs / 1000)}s，已 kill）`,
        code: 'cro-timeout',
      })
    }, timeoutMs)
    child.stdin?.on('error', () => {})
    try {
      child.stdin?.write(stdinJson)
      child.stdin?.end()
    } catch {
      /* 程序提前退出 */
    }
    child.stdout?.on('data', (d: Buffer) => {
      stdout = (stdout + d.toString()).slice(0, 64 * 1024)
    })
    child.stderr?.on('data', (d: Buffer) => {
      stderr = (stderr + d.toString()).slice(0, 64 * 1024)
    })
    child.on('error', (err: NodeJS.ErrnoException) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      done({ ok: false, stdout, error: String(err.message ?? err), code: err.code })
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      done(
        code === 0
          ? { ok: true, stdout, error: null }
          : { ok: false, stdout, error: (stderr || `exit ${code}`).slice(0, 500), code: 'cro-exit' },
      )
    })
  })
}
