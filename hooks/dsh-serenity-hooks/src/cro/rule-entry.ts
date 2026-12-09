/**
 * cro/rule-entry.ts — 被打包成 `lib/cro-runner.js` 的**子进程入口**。
 *
 * 用法（由 `cro/runner.ts` spawn，轨迹不需要自己调）：
 *   bun lib/cro-runner.js <判据文件绝对路径>
 *   stdin = 心跳快照 JSON；stdout = 一行决策 JSON
 *
 * ## 它替轨迹做掉的事（这就是它存在的全部理由）
 *
 * 读 stdin → 解析快照 → 加载判据模块 → 读 state → 调判据 → 校验并序列化输出
 * → 写回 state → 写 stdout。**轨迹只写一个纯函数。**
 *
 * ## 为什么判据文件里 `import` 不到本包的库
 *
 * 判据文件在 CCC 里，没有 node_modules。⇒ 库不在那里 import，
 * 而是**由本入口 import 好、作为参数交给判据**（`{ snap, state, lib }`）。
 * 这样判据文件除了自己的判断，一行 import 都不需要。
 *
 * ## 失败语义（与旧形态一致）
 *
 * 任何异常 ⇒ stderr 一行 + exit 1；上层（ACC）记为"本轮跳过"，
 * ⛔ 绝不影响 send-later / send-now 等既有机制。
 */

import { existsSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as lib from './lib.js'

/** 判据返回的决策（宽松校验在下面做，⛔ 不信任用户函数的返回值） */
interface RuleDecision {
  wake?: unknown
  prompt?: unknown
  reason?: unknown
}

type Rule = (ctx: { snap: unknown; state: Record<string, unknown>; lib: typeof lib }) => unknown

function die(msg: string): never {
  process.stderr.write(`cro-runner: ${msg}\n`)
  process.exit(1)
}

async function main(): Promise<void> {
  const rulePath = process.argv[2]
  if (!rulePath) die('缺少判据文件路径参数')
  if (!existsSync(rulePath)) die(`判据文件不存在：${rulePath}`)

  // ── 1. 读快照（stdin 只读一次，⛔ 不等待用户输入） ──
  const raw = await readStdin()
  let snap: { identity?: { cccRoot?: string; dirName?: string } }
  try {
    snap = JSON.parse(raw) as typeof snap
  } catch (err) {
    die(`快照不是合法 JSON：${String((err as Error)?.message ?? err)}`)
  }
  if (!snap?.identity?.cccRoot || !snap?.identity?.dirName) {
    die('快照缺少 identity.cccRoot / identity.dirName')
  }

  // ── 2. 加载判据模块（动态 import，支持 .ts / .mjs / .js） ──
  let mod: { default?: unknown }
  try {
    mod = (await import(/* @vite-ignore */ pathToFileURL(rulePath).href)) as typeof mod
  } catch (err) {
    die(`判据模块加载失败：${String((err as Error)?.message ?? err)}`)
  }
  const rule = mod.default
  if (typeof rule !== 'function') {
    die(
      '判据文件必须 `export default` 一个函数 —— 详见 cognitive_trajectory 的 cro-guide 动作' +
        '（⚠️ 旧形态 continuous-re-occurrence.ts 已不再执行，⛔ 别改回那个名字：改了也不会生效）',
    )
  }

  // ── 3. 读 state（进函数之前就读好，函数里不必操心 IO） ──
  const state = lib.readState(snap as never)

  // ── 4. 调判据：它只做判断 ──
  let decision: RuleDecision
  try {
    decision = ((await (rule as Rule)({ snap, state, lib })) ?? {}) as RuleDecision
  } catch (err) {
    die(`判据函数抛错：${String((err as Error)?.message ?? err)}`)
  }

  // ── 5. 校验并序列化（契约只在这里验一次，⛔ 不交给每个判据自己记） ──
  const wake = decision.wake === true
  const prompt = typeof decision.prompt === 'string' ? decision.prompt : undefined
  const reason = typeof decision.reason === 'string' ? decision.reason : undefined
  let out: string
  try {
    out = lib.formatDecision(wake ? { wake: true, prompt, reason } : { wake: false, reason })
  } catch (err) {
    die(String((err as Error)?.message ?? err))
  }

  // ── 6. state 回写由判据用 lib.markIntervalFired / writeState 自己做（它知道该记什么） ──
  process.stdout.write(out)
}

/** 一次读完 stdin（有上限，防一个坏输入把内存吃光） */
function readStdin(): Promise<string> {
  return new Promise((done, fail) => {
    let buf = ''
    process.stdin.setEncoding('utf-8')
    process.stdin.on('data', (c: string) => {
      buf += c
      if (buf.length > 2_000_000) fail(new Error('stdin 超过 2MB，拒绝'))
    })
    process.stdin.on('end', () => done(buf))
    process.stdin.on('error', (e) => fail(e))
    // 没有 stdin（直接跑）时不该永久挂住
    setTimeout(() => {
      if (buf === '') done('')
    }, 3_000).unref()
  })
}

void main().catch((err) => die(String((err as Error)?.message ?? err)))

/** 供测试引用（⛔ 不参与运行） */
export { readFileSync as __readFileSyncForTest }
