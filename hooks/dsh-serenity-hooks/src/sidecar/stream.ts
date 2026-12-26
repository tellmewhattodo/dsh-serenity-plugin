/**
 * sidecar/stream.ts — 把模型回复的 assistant 文本增量转给已订阅的 Sidecar（docs/sidecar-design.md）
 *
 * 监听宿主 `agent/assistant-stream`（按 agent 作用域）：start / chunk / end。
 * 每个 attempt 一组 delta 帧 {id, delta, done, finish}；只转发 text-delta（不转 reasoning / tool-call 参数）。
 * attempt 结束且文本非空时补 done + 同 id 的终帧 message（text 与 delta 累积逐字一致）。
 * 空文本 attempt 不发任何帧（esp32 2026-12-26 约定）。
 * 订阅闸：只对调过 channel.onDelta（child→ACC subscribe 帧）且在跑的 Sidecar 转发；
 * 未订阅的 Sidecar 零新增帧，完全兼容。
 */

import type { Context } from 'cordis'
import { cccRootForCwd } from '../kernel/ccc-roots.js'
import { readLastBound } from '../trajectory/bound.js'
import { appendSidecarLog } from './log.js'
import { sendSidecarStreamDelta, sendSidecarStreamMessage, sidecarDeltaEpoch } from './manager.js'

export interface AssistantStreamEventLike {
  agent?: unknown
  frame?: {
    type?: string
    attemptId?: string
    chunk?: { type?: string; text?: string; reason?: { kind?: string } }
    outcome?: { kind?: string; eventType?: string }
  }
}

export interface SidecarStreamTarget {
  root: string
  dirName: string
}

export interface SidecarStreamDeps {
  resolveTarget: (agent: unknown) => SidecarStreamTarget | null
  epochOf: (root: string, dirName: string) => number | null
  pushDelta: (
    root: string,
    dirName: string,
    input: { id: string; delta: string; done: boolean; finish?: string },
  ) => boolean
  pushMessage: (root: string, dirName: string, id: string, text: string) => boolean
  log: (root: string, dirName: string, how: string, text: string) => void
}

interface ActiveStream {
  id: string
  epoch: number
  text: string
  finish: string | null
  loggedStart: boolean
}

export interface SidecarStreamRouter {
  handle(payload: AssistantStreamEventLike): void
  reset(): void
  activeCount(): number
}

function targetKey(t: SidecarStreamTarget): string {
  return `${t.root}\u0000${t.dirName}`
}

export function createSidecarStreamRouter(deps: SidecarStreamDeps): SidecarStreamRouter {
  const active = new Map<string, ActiveStream>()

  const close = (t: SidecarStreamTarget, s: ActiveStream, finish: string): void => {
    if (s.text === '') return
    deps.pushDelta(t.root, t.dirName, { id: s.id, delta: '', done: true, finish })
    deps.pushMessage(t.root, t.dirName, s.id, s.text)
    deps.log(t.root, t.dirName, 'stream-end', `id=${s.id} chars=${[...s.text].length} finish=${finish}`)
  }

  const handle = (payload: AssistantStreamEventLike): void => {
    const frame = payload?.frame
    if (frame === undefined || typeof frame.attemptId !== 'string' || frame.attemptId === '') return
    const target = deps.resolveTarget(payload?.agent)
    if (target === null) return
    const key = targetKey(target)
    const epoch = deps.epochOf(target.root, target.dirName)
    if (epoch === null) {
      active.delete(key)
      return
    }
    const cur = active.get(key)
    if (frame.type === 'start') {
      if (cur !== undefined) {
        // 上一个 attempt 没收到 end（正常由宿主保证）：防御性补收尾，避免老流悬挂
        if (cur.epoch === epoch) close(target, cur, 'aborted')
        active.delete(key)
      }
      active.set(key, { id: frame.attemptId, epoch, text: '', finish: null, loggedStart: false })
      return
    }
    if (cur === undefined || cur.id !== frame.attemptId) return
    if (cur.epoch !== epoch) {
      active.delete(key)
      return
    }
    if (frame.type === 'chunk') {
      const chunk = frame.chunk
      if (chunk === undefined) return
      if (chunk.type === 'text-delta') {
        const text = typeof chunk.text === 'string' ? chunk.text : ''
        if (text === '') return
        if (!cur.loggedStart) {
          cur.loggedStart = true
          deps.log(target.root, target.dirName, 'stream-start', `id=${cur.id}`)
        }
        cur.text += text
        deps.pushDelta(target.root, target.dirName, { id: cur.id, delta: text, done: false })
        return
      }
      if (chunk.type === 'finish' && typeof chunk.reason?.kind === 'string' && chunk.reason.kind !== '') {
        cur.finish = chunk.reason.kind
      }
      return
    }
    if (frame.type === 'end') {
      const outcome = frame.outcome
      let finish: string
      if (outcome?.kind === 'abandoned') finish = 'aborted'
      else if (cur.finish !== null) finish = cur.finish
      else finish = outcome?.eventType === 'assistant/attempt' ? 'error' : 'stop'
      close(target, cur, finish)
      active.delete(key)
    }
  }

  return { handle, reset: () => active.clear(), activeCount: () => active.size }
}

function resolveAgentTarget(agent: unknown): SidecarStreamTarget | null {
  const session = (agent as { session?: { header?: { cwd?: string } } } | undefined)?.session
  const cwd = session?.header?.cwd
  if (typeof cwd !== 'string') return null
  const root = cccRootForCwd(cwd)
  if (root === null) return null
  try {
    const bound = readLastBound(session)
    if (bound === null || bound.dirName === '') return null
    return { root, dirName: bound.dirName }
  } catch {
    return null
  }
}

export function registerSidecarStream(ctx: Context): void {
  const router = createSidecarStreamRouter({
    resolveTarget: resolveAgentTarget,
    epochOf: sidecarDeltaEpoch,
    pushDelta: sendSidecarStreamDelta,
    pushMessage: sendSidecarStreamMessage,
    log: (root, dirName, how, text) => {
      appendSidecarLog(root, dirName, { result: 'note', how, text })
    },
  })
  ctx.on('agent/assistant-stream', (payload) => {
    try {
      router.handle(payload as unknown as AssistantStreamEventLike)
    } catch {
      /* 旁路容忍：流式失败不影响主链路 */
    }
  })
}
