/**
 * sidecar — serenity_bash 的 `sidecar` 原生命令能力壳。
 *
 * 只做能力壳：文档（`help sidecar` 用）＋ 调 `sidecar/manager.ts`。
 * 目标轨迹 = 当前会话绑定的轨迹（`readLastBound`，与 `trajectory` 同源）；未绑定 ⇒ 明确报错。
 */

import type { SerenityCapability } from './serenity-bash/capability.js'
import { readLastBound } from '../trajectory/bound.js'
import { sendSidecarMessage, sidecarStatus } from '../sidecar/manager.js'
import { SIDECAR_FILENAME } from '../sidecar/protocol.js'
import { SIDECAR_GUIDE } from '../sidecar/guide.js'

export const SIDECAR_ACTIONS = ['status', 'send', 'guide'] as const

function boundDirNameOf(exec: unknown): string | null {
  const e = exec as { agent?: { session?: unknown } } | undefined
  const session = e?.agent?.session
  if (!session) return null
  try {
    return readLastBound(session)?.dirName ?? null
  } catch {
    return null
  }
}

export const SIDECAR_CAPABILITY: SerenityCapability = {
  doc: {
    details:
      'Mechanical sidecar attached to THIS trajectory: a resident child process that talks both ways with the trajectory '
      + 'over stdin/stdout NDJSON (no port, no token, no LLM, no decisions — see docs/04-lifecycle.md). '
      + 'Opt-in: `' + SIDECAR_FILENAME + '` in the trajectory directory enables it; the machine binding '
      + '(`cro.host` in trajectory.yaml — legacy trajectory.json still read — or the cro-host-binding file) must allow this host. '
      + '`sidecar status` reports file/host/running/pid/restarts/lastError; '
      + '`sidecar send <text>` writes one message frame to the child (no queue; no connection ⇒ SIDECAR_NOT_CONNECTED). '
      + '`sidecar guide` prints the ACC built-in authoring guide (how to write sidecar.ts). '
      + 'Messages the child injects come back with default delivery wake-now (running ⇒ steer into the current turn; idle ⇒ start a turn at once).',
    parameters: {
      action: { type: 'string', enum: [...SIDECAR_ACTIONS], required: true, description: 'status / send / guide' },
      text: { type: 'string', description: 'send: message text delivered to the sidecar child' },
    },
  },
  run(args, env) {
    const action = typeof args.action === 'string' ? args.action : ''
    if (!(SIDECAR_ACTIONS as readonly string[]).includes(action)) {
      throw new Error(`SIDECAR_UNKNOWN_ACTION: unknown sidecar action "${action}" (status / send / guide)`)
    }
    if (action === 'guide') {
      return { ok: true, guide: SIDECAR_GUIDE }
    }
    const dirName = boundDirNameOf(env.exec)
    if (dirName === null) {
      throw new Error('SIDECAR_NO_TRAJECTORY: 当前会话没有绑定认知轨迹 —— 先 `trajectory use <code>`（或 create）再调 sidecar')
    }
    if (action === 'status') {
      return { ok: true, dirName, ...sidecarStatus(env.root, dirName) }
    }
    const text = typeof args.text === 'string' ? args.text : ''
    const result = sendSidecarMessage(env.root, dirName, text)
    if (!result.ok) {
      throw new Error(`${result.code ?? 'SIDECAR_SEND_FAILED'}: ${result.detail}`)
    }
    return { ok: true, dirName, detail: result.detail }
  },
}
