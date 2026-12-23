/**
 * sidecar/runner-entry.ts — 被打包成 `lib/sidecar-runner.js` 的子进程入口。
 *
 * 用法（由 ACC 的 `sidecar/manager.ts` spawn，轨迹不需要自己调）：
 *   bun|node lib/sidecar-runner.js <sidecar.ts 绝对路径>
 * ACC → stdin：NDJSON 帧（hello / message / ack）；stdout → ACC：inject / note 帧。
 * 与 cro/rule-entry.ts 同款：入口只做接线，判据/逻辑在 runner-core.ts。
 */

import { existsSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { createInterface } from 'node:readline'
import { createSidecarChannel, runSidecarProgram } from './runner-core.js'

function die(msg: string): never {
  process.stderr.write(`sidecar-runner: ${msg}\n`)
  process.exit(1)
}

const runtime = createSidecarChannel({
  write: (text) => { process.stdout.write(text) },
  onProtocolError: (message) => { process.stderr.write(`sidecar-runner: ${message}\n`) },
})

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
rl.on('line', (line) => {
  try {
    runtime.handleLine(line)
  } catch (err) {
    die(`消息处理抛错：${String((err as Error)?.message ?? err)}`)
  }
})
rl.on('close', () => { process.exit(0) })

void runSidecarProgram({
  argv: process.argv,
  exists: existsSync,
  loadModule: (p) => import(/* @vite-ignore */ pathToFileURL(p).href) as Promise<{ default?: unknown }>,
  channel: runtime.channel,
  fail: (msg) => die(msg),
}).catch((err) => die(String((err as Error)?.message ?? err)))
