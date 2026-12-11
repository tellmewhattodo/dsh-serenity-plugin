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
 *
 * ## 🔴 2026-12-11：本文件只剩「真实现 + 一次调用」
 *
 * 全部逻辑已抽到 `cro/rule-run.ts`（依赖全注入）。**本文件现在是本仓最短的文件之一**，
 * 且它**故意不被覆盖率要求**：子进程入口 import 即执行，行级覆盖率看不到它。
 *
 * 抽取过程分两步，第二步是被**读数逼出来**的（记在这里，因为"我当时的推断"是错的）：
 *   ① 先抽纯校验到 `rule-contract.ts` ⇒ 那个文件 **100%**，但本文件仍 **0%**；
 *      我当时断言"入口只剩接线、分支趋近于零" —— **被数据否掉**（它还有 100+ 条语句，
 *      而且里面四条错误分支全是"判据写错时轨迹会看到什么"）。
 *   ② 于是把接线也做成**注入式**（`rule-run.ts`）⇒ 那四条错误分支终于可以在进程内逐条钉。
 *
 * ⚠️ **行为逐字未变**：错误文案、退出码、输出格式全部保持原样（`cro/rule-run.test.ts` 钉住）。
 */

import { existsSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import * as lib from './lib.js'
import { runRule } from './rule-run.js'

function die(msg: string): never {
  process.stderr.write(`cro-runner: ${msg}\n`)
  process.exit(1)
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

void runRule({
  argv: process.argv,
  readStdin,
  exists: existsSync,
  loadModule: (p) => import(/* @vite-ignore */ pathToFileURL(p).href) as Promise<{ default?: unknown }>,
  lib,
  write: (text) => process.stdout.write(text),
  fail: (msg) => die(msg),
}).catch((err) => die(String((err as Error)?.message ?? err)))
