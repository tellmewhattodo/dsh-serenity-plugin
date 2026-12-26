/**
 * sidecar/runner-core.ts — Sidecar 子进程侧的信道与加载逻辑（进程无关，可单测）
 *
 * 职责只有两件：
 *  ① `createSidecarChannel` —— NDJSON 帧 ⇄ 简单的 onMessage / inject / note API（程序不碰 stdio）；
 *  ② `runSidecarProgram` —— 加载 `<轨迹目录>/sidecar.ts` 的默认导出并调它。
 * 任何异常都交回 runner-entry 落 stderr + 非零退出（ACC 记日志并按退避重启）。
 */

import {
  SIDECAR_VERSION,
  parseAccSidecarLine,
  serializeSidecarFrame,
  type SidecarDelivery,
  type SidecarInjectFrame,
  type SidecarNoteFrame,
} from './protocol.js'

export interface SidecarIncomingMessage {
  id: string
  text: string
  ts: string
}

/** 模型回复的流式文本增量（channel.onDelta 收到的事件） */
export interface SidecarIncomingDelta {
  id: string
  delta: string
  done: boolean
  /** done=true 时带：stop | tool-calls | max-tokens | aborted | error */
  finish?: string
}

export interface SidecarInjectOptions {
  text: string
  reason?: string
  delivery?: SidecarDelivery
}

export interface SidecarAckResult {
  ok: boolean
  how?: string
  detail?: string
}

export interface SidecarChannel {
  /** 注册轨迹 → Sidecar 消息的处理函数（返回注销函数） */
  onMessage(handler: (msg: SidecarIncomingMessage) => void): () => void
  /** 订阅模型回复的文本增量流（首次注册时自动向 ACC 发 subscribe 帧；返回注销函数） */
  onDelta(handler: (event: SidecarIncomingDelta) => void): () => void
  /** Sidecar → 轨迹：写一帧 inject，并等 ACC 的 ack */
  inject(options: SidecarInjectOptions): Promise<SidecarAckResult>
  /** 写一行日志（ACC 落到 sidecar-log.log） */
  note(text: string): void
}

export interface SidecarChannelConfig {
  write: (text: string) => void
  /** ack 等待上限（默认 30s）；超时不抛，返回 ok:false */
  ackTimeoutMs?: number
  onProtocolError?: (message: string) => void
}

export interface SidecarChannelRuntime {
  channel: SidecarChannel
  /** 喂入 ACC 写到 stdin 的一行（runner-entry 的 readline 调用它） */
  handleLine: (line: string) => void
}

const DEFAULT_ACK_TIMEOUT_MS = 30_000

export function createSidecarChannel(config: SidecarChannelConfig): SidecarChannelRuntime {
  const handlers: Array<(msg: SidecarIncomingMessage) => void> = []
  const deltaHandlers: Array<(event: SidecarIncomingDelta) => void> = []
  const pending = new Map<string, { resolve: (result: SidecarAckResult) => void; timer: ReturnType<typeof setTimeout> }>()
  let seq = 0
  const write = (text: string): void => { config.write(text) }
  const onProtocolError = config.onProtocolError ?? ((): void => {})

  const channel: SidecarChannel = {
    onMessage(handler) {
      handlers.push(handler)
      return () => {
        const i = handlers.indexOf(handler)
        if (i >= 0) handlers.splice(i, 1)
      }
    },
    onDelta(handler) {
      deltaHandlers.push(handler)
      try {
        write(serializeSidecarFrame({ v: SIDECAR_VERSION, type: 'subscribe', events: ['delta'] }))
      } catch (err) {
        onProtocolError(`subscribe write failed: ${String((err as Error)?.message ?? err)}`)
      }
      return () => {
        const i = deltaHandlers.indexOf(handler)
        if (i >= 0) deltaHandlers.splice(i, 1)
      }
    },
    inject(options) {
      const text = typeof options?.text === 'string' ? options.text : ''
      if (text.trim() === '') {
        return Promise.reject(new Error('inject: text 必须是非空字符串'))
      }
      seq += 1
      const id = `inj-${process.pid}-${seq}`
      const frame: SidecarInjectFrame = {
        v: SIDECAR_VERSION,
        type: 'inject',
        id,
        text,
        ...(typeof options.reason === 'string' && options.reason.trim() !== '' ? { reason: options.reason.trim() } : {}),
        ...(options.delivery === 'wake-now' || options.delivery === 'next-turn' ? { delivery: options.delivery } : {}),
      }
      return new Promise<SidecarAckResult>((resolve) => {
        const timeoutMs = config.ackTimeoutMs ?? DEFAULT_ACK_TIMEOUT_MS
        const timer = setTimeout(() => {
          if (!pending.has(id)) return
          pending.delete(id)
          resolve({ ok: false, detail: `ack timeout (${timeoutMs}ms)` })
        }, timeoutMs)
        timer.unref?.()
        pending.set(id, { resolve, timer })
        try {
          write(serializeSidecarFrame(frame))
        } catch (err) {
          clearTimeout(timer)
          pending.delete(id)
          resolve({ ok: false, detail: `write failed: ${String((err as Error)?.message ?? err)}` })
        }
      })
    },
    note(text) {
      const t = typeof text === 'string' ? text : ''
      if (t.trim() === '') return
      const frame: SidecarNoteFrame = { v: SIDECAR_VERSION, type: 'note', text: t }
      try {
        write(serializeSidecarFrame(frame))
      } catch (err) {
        onProtocolError(`note write failed: ${String((err as Error)?.message ?? err)}`)
      }
    },
  }

  function handleLine(line: string): void {
    const parsed = parseAccSidecarLine(line)
    if (parsed.kind === 'message') {
      const msg: SidecarIncomingMessage = { id: parsed.frame.id, text: parsed.frame.text, ts: parsed.frame.ts }
      for (const handler of [...handlers]) handler(msg)
      return
    }
    if (parsed.kind === 'delta') {
      const event: SidecarIncomingDelta = {
        id: parsed.frame.id,
        delta: parsed.frame.delta,
        done: parsed.frame.done,
        ...(parsed.frame.finish === undefined ? {} : { finish: parsed.frame.finish }),
      }
      for (const handler of [...deltaHandlers]) handler(event)
      return
    }
    if (parsed.kind === 'ack') {
      const p = pending.get(parsed.frame.id)
      if (p === undefined) return
      pending.delete(parsed.frame.id)
      clearTimeout(p.timer)
      p.resolve({
        ok: parsed.frame.ok,
        ...(parsed.frame.how === undefined ? {} : { how: parsed.frame.how }),
        ...(parsed.frame.detail === undefined ? {} : { detail: parsed.frame.detail }),
      })
      return
    }
    if (parsed.kind === 'error') onProtocolError(`${parsed.code}: ${parsed.error}`)
    // hello / ignore ⇒ 无事可做
  }

  return { channel, handleLine }
}

export interface SidecarProgramDeps {
  /** 进程参数：`[argv0, entry, <sidecarPath>]` */
  argv: readonly string[]
  exists: (absPath: string) => boolean
  loadModule: (absPath: string) => Promise<{ default?: unknown }>
  channel: SidecarChannel
  fail: (message: string) => void
}

/** 加载 sidecar.ts 并调用它的默认导出；成功 true / 已走 fail false */
export async function runSidecarProgram(deps: SidecarProgramDeps): Promise<boolean> {
  const scriptPath = deps.argv[2]
  if (!scriptPath) {
    deps.fail('缺少 sidecar 文件路径参数')
    return false
  }
  if (!deps.exists(scriptPath)) {
    deps.fail(`sidecar 文件不存在：${scriptPath}`)
    return false
  }
  let mod: { default?: unknown }
  try {
    mod = await deps.loadModule(scriptPath)
  } catch (err) {
    deps.fail(`sidecar 模块加载失败：${String((err as Error)?.message ?? err)}`)
    return false
  }
  const fn = mod.default
  if (typeof fn !== 'function') {
    deps.fail('sidecar.ts 必须 export default 一个函数（({ channel }) => …）')
    return false
  }
  try {
    await (fn as (arg: { channel: SidecarChannel }) => unknown)({ channel: deps.channel })
  } catch (err) {
    deps.fail(`sidecar 程序抛错：${String((err as Error)?.message ?? err)}`)
    return false
  }
  return true
}
