/**
 * sidecar/manager.ts — Sidecar 常驻进程管理（ACC 侧，机械的）
 *
 * 判据（docs/sidecar-design.md §0/§2）：
 *  · 文件在 = 启用（`<轨迹目录>/sidecar.ts`），不在 = 停；
 *  · 每目录至多一个常驻子进程；文件变了 = 重启；
 *  · 机器绑定沿用 `resolveCroHostBinding`（fail-closed）；不套 `croEnabled`；
 *  · 早退退避重启（1s→…→30s 封顶），连续 5 次早退放弃并通知轨迹；
 *  · 任何失败绝不影响既有链路（每个入口 try/catch）。
 * 零 LLM、零判定：只做搬运（帧、投递、回执、日志、生命周期）。
 */

import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import type { Dirent } from 'node:fs'
import { hostname } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ACC_VERSION } from '../kernel/constants.js'
import { resolveInside } from '../kernel/ccc.js'
import { isoLocal } from '../kernel/time.js'
import { sessionsRoot } from '../trajectory/core.js'
import { resolveCroHostBinding } from '../trajectory/cro-host.js'
import {
  SIDECAR_FILENAME,
  SIDECAR_MAX_LINE_BYTES,
  SIDECAR_VERSION,
  parseChildSidecarLine,
  serializeSidecarFrame,
  type SidecarAckFrame,
  type SidecarDeltaFrame,
  type SidecarDelivery,
  type SidecarFrame,
  type SidecarInjectFrame,
  type SidecarRelayFrame,
  type SidecarRelaySendFrame,
} from './protocol.js'
import { appendSidecarLog } from './log.js'
import { readAdvancedSettings } from '../kernel/config.js'
import { readPeer } from '../relay/peers.js'
import { appendAudit, enqueueOutbound, listInbox } from '../relay/store.js'
import { setRelayInboundHandler } from '../relay/handoff.js'
import { setStreamBridge } from '../relay/stream-handoff.js'
import { relayStreamHandleChildFrame, relayStreamSlotClosed } from '../relay/stream.js'
import { validateTrajectoryDir } from '../relay/paths.js'
import { RELAY_INLINE_TEXT_MAX_BYTES, type RelayInboundItem } from '../relay/types.js'

export interface SidecarInjectInput {
  root: string
  dirName: string
  text: string
  reason: string | null
  delivery: SidecarDelivery
  /** true = ACC 自己的机械通知（固定模板），false/缺省 = Sidecar 程序发来的 inject */
  notice?: boolean
}

export interface SidecarInjectResult {
  ok: boolean
  detail: string
  how?: string
  notReady?: boolean
}

export type SidecarInjectDeliver = (input: SidecarInjectInput) => Promise<SidecarInjectResult>

/** ACC 侧对子进程的最小形状（便于测试注入替身） */
export interface SidecarChildLike {
  readonly pid?: number
  readonly stdin: { write(chunk: string): boolean; end?(): void } | null
  readonly stdout: { on(event: 'data', listener: (chunk: unknown) => void): unknown } | null
  readonly stderr: { on(event: 'data', listener: (chunk: unknown) => void): unknown } | null
  on(event: 'exit', listener: (code: number | null, signal: string | null) => void): unknown
  on(event: 'error', listener: (err: Error) => void): unknown
  kill(signal?: NodeJS.Signals): boolean
}

export type SidecarSpawner = (
  cmd: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
) => Promise<{ child: SidecarChildLike } | { error: NodeJS.ErrnoException }>

/** 单行缓冲上限（无换行的洪水输入直接丢弃，防内存撑爆） */
const STDOUT_BUFFER_MAX = SIDECAR_MAX_LINE_BYTES * 2

/** 连续早退判定：进程活不到这么久算"早退" */
const EARLY_EXIT_MS = 10_000
const MAX_EARLY_EXITS = 5
const BACKOFF_CAP_MS = 30_000

/** ack/id 去重窗与容量（内存表，有界） */
const DEDUPE_TTL_MS = 5 * 60 * 1000
const DEDUPE_MAX = 128

export const SIDECAR_RUNNER_BASENAME = 'sidecar-runner.js'

interface SidecarSlot {
  root: string
  dirName: string
  fingerprint: string
  child: SidecarChildLike | null
  startedAt: number | null
  restarts: number
  earlyExits: number
  gaveUp: boolean
  stopping: boolean
  timer: ReturnType<typeof setTimeout> | null
  stdoutBuf: string
  stderrTail: string
  lastError: string | null
  deliver: SidecarInjectDeliver
  ackCache: Map<string, { at: number; ack: SidecarAckFrame }>
  /** 当前子进程是否已订阅 delta 流（channel.onDelta 发的 subscribe 帧置真） */
  deltaSubscribed: boolean
  /** 订阅代次（子进程重启 / 订阅开关都换新值；流式路由据此判定中途换人） */
  deltaEpoch: number
  /** 当前子进程是否已订阅 relay（channel.onRelay 发的 subscribe 帧置真） */
  relaySubscribed: boolean
  /** 当前子进程是否已订阅 stream（channel.onStream 发的 subscribe 帧置真） */
  streamSubscribed: boolean
}

const slots = new Map<string, SidecarSlot>()
const hostSkipLogged = new Set<string>()
let deltaEpochSeq = 0

function slotKey(root: string, dirName: string): string {
  return `${root}\u0000${dirName}`
}

/** 轨迹目录里的 sidecar 文件绝对路径（带根内校验；escaped ⇒ 抛错由调用方吞） */
export function sidecarFilePath(root: string, dirName: string): string {
  return resolveInside(root, join('AGENT_SESSIONS', dirName, SIDECAR_FILENAME))
}

/** 扫描启用了 Sidecar 的轨迹目录名（文件在 = 启用；跳过 `_` / `.` 前缀） */
export function listSidecarTrajectories(root: string): string[] {
  let entries: Dirent[]
  try {
    entries = readdirSync(sessionsRoot(root), { withFileTypes: true })
  } catch {
    return []
  }
  const out: string[] = []
  for (const e of entries) {
    if (!e.isDirectory()) continue
    if (e.name.startsWith('_') || e.name.startsWith('.')) continue
    try {
      if (existsSync(sidecarFilePath(root, e.name))) out.push(e.name)
    } catch {
      /* 单条读不到 ⇒ 跳过 */
    }
  }
  return out.sort()
}

/** 文件指纹（内容 sha1；读不到 ⇒ null） */
function fingerprintOf(path: string): string | null {
  try {
    const raw = readFileSync(path)
    return createHash('sha1').update(raw).digest('hex')
  } catch {
    return null
  }
}

function safeHostname(): string {
  try {
    return hostname()
  } catch {
    return ''
  }
}

function artifactDir(): string {
  try {
    const here = dirname(fileURLToPath(import.meta.url))
    if (existsSync(join(here, SIDECAR_RUNNER_BASENAME))) return here
    const built = join(here, '..', '..', 'lib')
    if (existsSync(join(built, SIDECAR_RUNNER_BASENAME))) return built
    return here
  } catch {
    return ''
  }
}

/** 默认 runner 产物定位（源码态回落包根 lib/；找不到 ⇒ null，调用方报错不静默） */
export function defaultSidecarRunnerPath(): string | null {
  const dir = artifactDir()
  if (dir === '') return null
  const p = join(dir, SIDECAR_RUNNER_BASENAME)
  return existsSync(p) ? p : null
}

const defaultSpawner: SidecarSpawner = (cmd, args, env) =>
  new Promise((resolve) => {
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(cmd, [...args], { stdio: ['pipe', 'pipe', 'pipe'], env })
    } catch (err) {
      resolve({ error: err as NodeJS.ErrnoException })
      return
    }
    let settled = false
    child.once('spawn', () => {
      if (settled) return
      settled = true
      resolve({ child: child as unknown as SidecarChildLike })
    })
    child.once('error', (err: NodeJS.ErrnoException) => {
      if (settled) return
      settled = true
      resolve({ error: err })
    })
  })

interface SidecarManagerDeps {
  spawner: SidecarSpawner
  runnerPath: () => string | null
  selfHost: () => string
  now: () => number
}

const DEFAULT_DEPS: SidecarManagerDeps = {
  spawner: defaultSpawner,
  runnerPath: defaultSidecarRunnerPath,
  selfHost: safeHostname,
  now: () => Date.now(),
}

let managerDeps: SidecarManagerDeps = { ...DEFAULT_DEPS }

/** 测试注入钩子（生产零调用）；传 null 恢复默认 */
export function __setSidecarManagerDepsForTest(patch: Partial<SidecarManagerDeps> | null): void {
  managerDeps = patch === null ? { ...DEFAULT_DEPS } : { ...managerDeps, ...patch }
}

function createSlot(root: string, dirName: string, fingerprint: string, deliver: SidecarInjectDeliver): SidecarSlot {
  return {
    root,
    dirName,
    fingerprint,
    child: null,
    startedAt: null,
    restarts: 0,
    earlyExits: 0,
    gaveUp: false,
    stopping: false,
    timer: null,
    stdoutBuf: '',
    stderrTail: '',
    lastError: null,
    deliver,
    ackCache: new Map(),
    deltaSubscribed: false,
    deltaEpoch: 0,
    relaySubscribed: false,
    streamSubscribed: false,
  }
}

function writeToChild(slot: SidecarSlot, frame: SidecarFrame): boolean {
  const stdin = slot.child?.stdin
  if (!stdin) return false
  try {
    stdin.write(serializeSidecarFrame(frame))
    return true
  } catch (err) {
    slot.lastError = `写子进程 stdin 失败：${String((err as Error)?.message ?? err)}`
    return false
  }
}

function ackFrame(id: string, ok: boolean, how?: string, detail?: string): SidecarAckFrame {
  return {
    v: SIDECAR_VERSION,
    type: 'ack',
    id,
    ok,
    ...(how === undefined ? {} : { how }),
    ...(detail === undefined ? {} : { detail }),
  }
}

function pruneAckCache(slot: SidecarSlot, now: number): void {
  for (const [id, v] of slot.ackCache) {
    if (now - v.at > DEDUPE_TTL_MS) slot.ackCache.delete(id)
  }
  while (slot.ackCache.size > DEDUPE_MAX) {
    const first = slot.ackCache.keys().next().value
    if (first === undefined) break
    slot.ackCache.delete(first)
  }
}

async function handleInject(slot: SidecarSlot, frame: SidecarInjectFrame): Promise<void> {
  const now = managerDeps.now()
  pruneAckCache(slot, now)
  const cached = slot.ackCache.get(frame.id)
  if (cached !== undefined) {
    writeToChild(slot, cached.ack)
    return
  }
  const delivery: SidecarDelivery = frame.delivery ?? 'wake-now'
  let result: SidecarInjectResult
  try {
    result = await slot.deliver({
      root: slot.root,
      dirName: slot.dirName,
      text: frame.text,
      reason: frame.reason ?? null,
      delivery,
    })
  } catch (err) {
    result = { ok: false, detail: `inject 投递抛错：${String((err as Error)?.message ?? err)}` }
  }
  const ack = ackFrame(frame.id, result.ok, result.how, result.detail)
  slot.ackCache.set(frame.id, { at: now, ack })
  writeToChild(slot, ack)
  appendSidecarLog(
    slot.root,
    slot.dirName,
    {
      result: result.ok ? 'ok' : result.notReady === true ? 'not-ready' : 'fail',
      how: result.how ?? delivery,
      reason: frame.reason ?? null,
      text: frame.text,
    },
    now,
  )
}

function handleChildLine(slot: SidecarSlot, line: string): void {
  const parsed = parseChildSidecarLine(line)
  if (parsed.kind === 'ignore') return
  if (parsed.kind === 'error') {
    slot.lastError = `${parsed.code}: ${parsed.error}`
    appendSidecarLog(slot.root, slot.dirName, { result: 'error', how: parsed.code, reason: parsed.error }, managerDeps.now())
    if (parsed.id !== undefined) writeToChild(slot, ackFrame(parsed.id, false, undefined, parsed.error))
    return
  }
  if (parsed.kind === 'note') {
    appendSidecarLog(slot.root, slot.dirName, { result: 'note', how: 'note', text: parsed.frame.text }, managerDeps.now())
    return
  }
  if (parsed.kind === 'subscribe') {
    if (parsed.frame.events.includes('delta') && !slot.deltaSubscribed) {
      slot.deltaSubscribed = true
      slot.deltaEpoch = ++deltaEpochSeq
      appendSidecarLog(slot.root, slot.dirName, { result: 'note', how: 'subscribe', text: 'delta' }, managerDeps.now())
    }
    if (parsed.frame.events.includes('relay') && !slot.relaySubscribed) {
      slot.relaySubscribed = true
      appendSidecarLog(slot.root, slot.dirName, { result: 'note', how: 'subscribe', text: 'relay' }, managerDeps.now())
      // 订阅/重连后发 inbox 全量快照（at-least-once；幂等由 sidecar 按 item.id 负责）
      for (const item of listInbox(slot.root, slot.dirName)) writeToChild(slot, relayFrame(slot.root, item))
    }
    if (parsed.frame.events.includes('stream') && !slot.streamSubscribed) {
      slot.streamSubscribed = true
      appendSidecarLog(slot.root, slot.dirName, { result: 'note', how: 'subscribe', text: 'stream' }, managerDeps.now())
    }
    return
  }
  if (parsed.kind === 'relay_send') {
    void handleRelaySend(slot, parsed.frame)
    return
  }
  if (parsed.kind === 'stream_send' || parsed.kind === 'stream_control' || parsed.kind === 'stream_end') {
    relayStreamHandleChildFrame(slot.root, slot.dirName, parsed.frame)
    return
  }
  void handleInject(slot, parsed.frame)
}

function relayFrame(root: string, item: RelayInboundItem): SidecarRelayFrame {
  return {
    v: SIDECAR_VERSION,
    type: 'relay',
    item: {
      id: item.id,
      peer_id: item.peer_id,
      bytes: item.bytes,
      sha256: item.sha256,
      path: item.path,
      root,
      ...(item.content_type === undefined ? {} : { content_type: item.content_type }),
      ...(item.kind === undefined ? {} : { kind: item.kind }),
      ...(item.meta === undefined ? {} : { meta: item.meta }),
      ...(item.created_at === undefined ? {} : { created_at: item.created_at }),
    },
  }
}

async function handleRelaySend(slot: SidecarSlot, frame: SidecarRelaySendFrame): Promise<void> {
  const limits = readAdvancedSettings().relay
  const fail = (detail: string, code: string): void => {
    writeToChild(slot, ackFrame(frame.id, false, undefined, detail))
    appendAudit(slot.root, { peer_id: frame.to, action: 'relay_send_rejected', ...(frame.item_id === undefined ? {} : { item_id: frame.item_id }), result: 'fail', error: code }, limits, managerDeps.now())
  }
  if (!validateTrajectoryDir(slot.dirName)) {
    fail('BAD_REQUEST: invalid trajectory dir', 'BAD_REQUEST')
    return
  }
  const peer = readPeer(slot.root, frame.to)
  if (peer === null) {
    fail(`PEER_NOT_FOUND: peer "${frame.to}" not found`, 'PEER_NOT_FOUND')
    return
  }
  if (!peer.enabled) {
    fail(`PEER_DISABLED: peer "${frame.to}" is disabled`, 'PEER_DISABLED')
    return
  }
  let bytes: Buffer
  if (typeof frame.file === 'string') {
    let abs: string
    try {
      abs = resolveInside(slot.root, frame.file)
    } catch {
      fail('BAD_REQUEST: file path escapes the CCC root', 'BAD_REQUEST')
      return
    }
    try {
      if (!existsSync(abs)) {
        fail(`NOT_FOUND: file not found: ${frame.file}`, 'NOT_FOUND')
        return
      }
      const st = statSync(abs)
      if (!st.isFile()) {
        fail(`BAD_REQUEST: file is not a regular file: ${frame.file}`, 'BAD_REQUEST')
        return
      }
      if (st.size > limits.maxItemBytes) {
        fail(`TOO_LARGE: file exceeds maxItemBytes (${limits.maxItemBytes})`, 'TOO_LARGE')
        return
      }
      bytes = readFileSync(abs)
    } catch (err) {
      fail(`UNAVAILABLE: failed to read file: ${String((err as Error)?.message ?? err)}`, 'UNAVAILABLE')
      return
    }
  } else {
    const text = typeof frame.text === 'string' ? frame.text : ''
    if (Buffer.byteLength(text, 'utf-8') > RELAY_INLINE_TEXT_MAX_BYTES) {
      fail(`TOO_LARGE: inline text exceeds ${RELAY_INLINE_TEXT_MAX_BYTES} bytes; use { file } instead`, 'TOO_LARGE')
      return
    }
    bytes = Buffer.from(text, 'utf-8')
  }
  const res = await enqueueOutbound(slot.root, slot.dirName, frame.to, bytes, {
    ...(frame.item_id === undefined ? {} : { itemId: frame.item_id }),
    ...(frame.content_type === undefined ? {} : { contentType: frame.content_type }),
    ...(frame.kind === undefined ? {} : { kind: frame.kind }),
    ...(frame.meta === undefined ? {} : { meta: frame.meta }),
    limits,
    requireBound: true,
  })
  if (!res.ok) {
    fail(`${res.code}: ${res.detail}`, res.code)
    return
  }
  writeToChild(
    slot,
    ackFrame(frame.id, true, 'relay', JSON.stringify({ item_id: res.item.id, seq: res.item.seq, bytes: res.item.bytes, sha256: res.item.sha256 })),
  )
  appendAudit(slot.root, { peer_id: frame.to, action: 'send', item_id: res.item.id, bytes: res.item.bytes, result: 'ok' }, limits, managerDeps.now())
}

function drainStdoutLines(slot: SidecarSlot): void {
  for (;;) {
    const idx = slot.stdoutBuf.indexOf('\n')
    if (idx < 0) break
    const line = slot.stdoutBuf.slice(0, idx)
    slot.stdoutBuf = slot.stdoutBuf.slice(idx + 1)
    handleChildLine(slot, line)
  }
  if (slot.stdoutBuf.length > STDOUT_BUFFER_MAX) {
    slot.lastError = `Sidecar stdout 单行超过缓冲上限（丢弃 ${slot.stdoutBuf.length} 字符）`
    appendSidecarLog(slot.root, slot.dirName, { result: 'error', how: 'stdout-buffer-overflow', reason: slot.lastError }, managerDeps.now())
    slot.stdoutBuf = ''
  }
}

function notifyGaveUp(slot: SidecarSlot): void {
  const text = [
    `[Sidecar 待修] 你的 sidecar 程序连续 ${slot.earlyExits} 次启动后很快退出，ACC 已停止重启它。`,
    '',
    `最近错误：${slot.lastError ?? '（无）'}`,
    '',
    `检查 AGENT_SESSIONS/${slot.dirName}/${SIDECAR_FILENAME}：必须 export default 一个函数，且不要在启动时抛错。`,
    '改完文件（内容变化）后下一次调度 tick 会自动重新拉起。',
  ].join('\n')
  void slot
    .deliver({
      root: slot.root,
      dirName: slot.dirName,
      text,
      reason: 'sidecar-startup-failed',
      delivery: 'wake-now',
      notice: true,
    })
    .catch(() => {})
}

function scheduleRespawn(slot: SidecarSlot): void {
  const key = slotKey(slot.root, slot.dirName)
  if (slot.gaveUp || slot.stopping || slot.timer !== null) return
  const delay = Math.min(BACKOFF_CAP_MS, 1000 * 2 ** Math.min(slot.restarts, 5))
  slot.restarts += 1
  const timer = setTimeout(() => {
    slot.timer = null
    if (slot.gaveUp || slot.stopping || slots.get(key) !== slot) return
    const fp = fingerprintOf(sidecarFilePath(slot.root, slot.dirName))
    if (fp === null || fp !== slot.fingerprint) return
    void startChild(slot)
  }, delay)
  timer.unref?.()
  slot.timer = timer
}

function registerEarlyFailure(slot: SidecarSlot, message: string): void {
  slot.lastError = message
  appendSidecarLog(slot.root, slot.dirName, { result: 'fail', how: 'spawn', reason: message }, managerDeps.now())
  slot.earlyExits += 1
  if (slot.earlyExits >= MAX_EARLY_EXITS) {
    slot.gaveUp = true
    slot.lastError = `${message}；连续 ${slot.earlyExits} 次早退，停止重启`
    notifyGaveUp(slot)
    return
  }
  scheduleRespawn(slot)
}

function recordEarlyExit(slot: SidecarSlot, message: string): void {
  slot.lastError = message
  slot.earlyExits += 1
  if (slot.earlyExits >= MAX_EARLY_EXITS) {
    slot.gaveUp = true
    slot.lastError = `${message}；连续 ${slot.earlyExits} 次早退，停止重启`
    notifyGaveUp(slot)
    return
  }
  scheduleRespawn(slot)
}

async function startChild(slot: SidecarSlot): Promise<void> {
  if (slot.child !== null || slot.stopping || slot.gaveUp) return
  const key = slotKey(slot.root, slot.dirName)
  const runner = managerDeps.runnerPath()
  if (runner === null) {
    registerEarlyFailure(slot, '找不到 sidecar runner（lib/sidecar-runner.js 缺失）')
    return
  }
  const scriptPath = sidecarFilePath(slot.root, slot.dirName)
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    SIDECAR_DIR: slot.dirName,
    SIDECAR_CCC_ROOT: slot.root,
    SIDECAR_SCRIPT: scriptPath,
  }
  const attempts: Array<[string, string[]]> = [
    ['bun', [runner, scriptPath]],
    [process.execPath, [runner, scriptPath]],
  ]
  let child: SidecarChildLike | null = null
  let lastErr: NodeJS.ErrnoException | null = null
  for (const [cmd, args] of attempts) {
    let res: Awaited<ReturnType<SidecarSpawner>>
    try {
      res = await managerDeps.spawner(cmd, args, env)
    } catch (err) {
      res = { error: err as NodeJS.ErrnoException }
    }
    if ('child' in res) {
      child = res.child
      break
    }
    lastErr = res.error
    if (res.error?.code !== 'ENOENT') break
  }
  if (child === null) {
    registerEarlyFailure(slot, `sidecar 子进程起不来：${String(lastErr?.message ?? lastErr ?? 'unknown')}`)
    return
  }
  if (slot.stopping || slots.get(key) !== slot) {
    try {
      child.kill('SIGKILL')
    } catch {
      /* 已停止的槽位：杀掉新起的进程即可 */
    }
    return
  }
  slot.child = child
  slot.startedAt = managerDeps.now()
  slot.stdoutBuf = ''
  slot.stderrTail = ''
  slot.deltaSubscribed = false
  slot.deltaEpoch = 0
  slot.relaySubscribed = false
  slot.streamSubscribed = false
  child.stdout?.on('data', (chunk: unknown) => {
    if (slot.child !== child) return
    slot.stdoutBuf += String(chunk)
    drainStdoutLines(slot)
  })
  child.stderr?.on('data', (chunk: unknown) => {
    slot.stderrTail = (slot.stderrTail + String(chunk)).slice(-2000)
  })
  child.on('error', (err: Error) => {
    slot.lastError = `sidecar 进程错误：${String(err?.message ?? err)}`
  })
  child.on('exit', (code: number | null, signal: string | null) => {
    if (slot.child !== child) return
    slot.child = null
    slot.deltaSubscribed = false
    slot.deltaEpoch = 0
    slot.relaySubscribed = false
    slot.streamSubscribed = false
    relayStreamSlotClosed(slot.root, slot.dirName)
    if (slot.stopping) return
    const now = managerDeps.now()
    const lived = slot.startedAt === null ? 0 : now - slot.startedAt
    slot.startedAt = null
    const tail = slot.stderrTail.trim().slice(0, 300)
    const message = `sidecar 进程退出（code=${String(code)}, signal=${String(signal)}）${tail === '' ? '' : `：${tail}`}`
    appendSidecarLog(slot.root, slot.dirName, { result: 'fail', how: 'exit', reason: message }, now)
    if (lived < EARLY_EXIT_MS) {
      recordEarlyExit(slot, message)
      return
    }
    slot.earlyExits = 0
    slot.lastError = message
    scheduleRespawn(slot)
  })
  writeToChild(slot, {
    v: SIDECAR_VERSION,
    type: 'hello',
    dirName: slot.dirName,
    cccRoot: slot.root,
    accVersion: ACC_VERSION,
  })
}

function stopSlot(slot: SidecarSlot): void {
  slot.stopping = true
  slot.deltaSubscribed = false
  slot.deltaEpoch = 0
  slot.relaySubscribed = false
  slot.streamSubscribed = false
  relayStreamSlotClosed(slot.root, slot.dirName)
  if (slot.timer !== null) {
    clearTimeout(slot.timer)
    slot.timer = null
  }
  const child = slot.child
  slot.child = null
  if (child !== null) {
    try {
      child.kill('SIGKILL')
    } catch {
      /* 子进程可能已退出 */
    }
  }
}

/**
 * 每个调度 tick 对每个 CCC 根对账一次：新增启动 / 删除停止 / 内容变化重启 / 机器绑定未通过跳过。
 * **永不抛**（内部逐条 try/catch），只把变化写进 `log`（人读一行）。
 */
export async function reconcileSidecars(
  root: string,
  deliver: SidecarInjectDeliver,
  log: string[] = [],
): Promise<void> {
  let dirs: string[]
  try {
    dirs = listSidecarTrajectories(root)
  } catch {
    return
  }
  const wanted = new Set(dirs)

  // 先停掉"文件已删"或"机器绑定不再通过"的槽位
  for (const [key, slot] of [...slots.entries()]) {
    if (slot.root !== root) continue
    let stop = !wanted.has(slot.dirName)
    if (!stop) {
      try {
        const verdict = resolveCroHostBinding(root, slot.dirName, managerDeps.selfHost())
        if (!verdict.allowed) {
          log.push(`· ${root}: sidecar ${slot.dirName} → 机器绑定未通过（${verdict.code}），已停止`)
          stop = true
        }
      } catch {
        /* 绑定判定失败 ⇒ 沿用现有进程 */
      }
    }
    if (stop) {
      stopSlot(slot)
      slots.delete(key)
    }
  }

  for (const dirName of dirs) {
    try {
      const key = slotKey(root, dirName)
      const path = sidecarFilePath(root, dirName)
      const fingerprint = fingerprintOf(path)
      if (fingerprint === null) continue
      let slot = slots.get(key)
      if (slot !== undefined && slot.fingerprint !== fingerprint) {
        stopSlot(slot)
        slots.delete(key)
        slot = undefined
        log.push(`· ${root}: sidecar ${dirName} → 文件变化，重启`)
      }
      if (slot !== undefined) {
        slot.deliver = deliver
        if (slot.gaveUp) continue
        if (slot.child === null && slot.timer === null && !slot.stopping) {
          await startChild(slot)
        }
        continue
      }
      const verdict = resolveCroHostBinding(root, dirName, managerDeps.selfHost())
      if (!verdict.allowed) {
        if (!hostSkipLogged.has(key)) {
          hostSkipLogged.add(key)
          log.push(`· ${root}: sidecar ${dirName} → 机器绑定未通过（${verdict.code}）：${verdict.detail}`)
        }
        continue
      }
      hostSkipLogged.delete(key)
      slot = createSlot(root, dirName, fingerprint, deliver)
      slots.set(key, slot)
      log.push(`· ${root}: sidecar ${dirName} → 启动`)
      await startChild(slot)
    } catch (err) {
      log.push(`· ${root}: sidecar ${dirName} → 对账失败（已忽略）：${String((err as Error)?.message ?? err)}`)
    }
  }
}

export interface SidecarStatus {
  file: boolean
  host: { allowed: boolean; code: string; detail: string }
  running: boolean
  pid: number | null
  startedAt: string | null
  restarts: number
  earlyExits: number
  gaveUp: boolean
  lastError: string | null
}

/** 只读状态（供 `sidecar status` 命令与诊断） */
export function sidecarStatus(root: string, dirName: string): SidecarStatus {
  let file = false
  try {
    file = fingerprintOf(sidecarFilePath(root, dirName)) !== null
  } catch {
    file = false
  }
  let host: { allowed: boolean; code: string; detail: string }
  try {
    const v = resolveCroHostBinding(root, dirName, managerDeps.selfHost())
    host = { allowed: v.allowed, code: v.code, detail: v.detail }
  } catch (err) {
    host = { allowed: false, code: 'read-error', detail: String((err as Error)?.message ?? err) }
  }
  const slot = slots.get(slotKey(root, dirName))
  return {
    file,
    host,
    running: slot?.child != null,
    pid: slot?.child?.pid ?? null,
    startedAt: slot?.startedAt != null ? isoLocal(slot.startedAt) : null,
    restarts: slot?.restarts ?? 0,
    earlyExits: slot?.earlyExits ?? 0,
    gaveUp: slot?.gaveUp ?? false,
    lastError: slot?.lastError ?? null,
  }
}

export interface SidecarSendResult {
  ok: boolean
  code?: string
  detail: string
}

/** 轨迹 → Sidecar：写一帧 message；无连接 ⇒ 明确 `SIDECAR_NOT_CONNECTED`（不排队、不假装成功） */
export function sendSidecarMessage(root: string, dirName: string, text: string): SidecarSendResult {
  const t = typeof text === 'string' ? text : ''
  if (t.trim() === '') {
    return { ok: false, code: 'SIDECAR_EMPTY_TEXT', detail: 'text 不能为空' }
  }
  const slot = slots.get(slotKey(root, dirName))
  if (slot === undefined || slot.child === null || slot.gaveUp) {
    const why = slot?.gaveUp === true ? '（连续早退后已放弃重启）' : slot === undefined ? '（未启动）' : '（进程未在跑）'
    return {
      ok: false,
      code: 'SIDECAR_NOT_CONNECTED',
      detail: `${dirName} 的 Sidecar 未连接${why} —— 确认 AGENT_SESSIONS/${dirName}/${SIDECAR_FILENAME} 存在且机器绑定通过`,
    }
  }
  const frame: SidecarFrame = {
    v: SIDECAR_VERSION,
    type: 'message',
    id: `msg-${randomUUID()}`,
    text: t,
    ts: isoLocal(managerDeps.now()),
  }
  if (!writeToChild(slot, frame)) {
    return { ok: false, code: 'SIDECAR_WRITE_FAILED', detail: `${dirName} 的 Sidecar 连接写入失败（进程可能已退出）` }
  }
  appendSidecarLog(root, dirName, { result: 'note', how: 'trajectory->sidecar', text: t }, managerDeps.now())
  return { ok: true, detail: `已送达 ${dirName} 的 Sidecar` }
}

/** 该轨迹 Sidecar 的 delta 订阅代次：已订阅且进程在跑 ⇒ >0；否则 null */
export function sidecarDeltaEpoch(root: string, dirName: string): number | null {
  const slot = slots.get(slotKey(root, dirName))
  if (slot === undefined || slot.child === null || slot.gaveUp || !slot.deltaSubscribed || slot.deltaEpoch <= 0) return null
  return slot.deltaEpoch
}

/** 流式文本增量：写一帧 delta；仅订阅且在跑的 Sidecar 收得到（逐帧不进 sidecar-log） */
export function sendSidecarStreamDelta(
  root: string,
  dirName: string,
  input: { id: string; delta: string; done: boolean; finish?: string },
): boolean {
  const slot = slots.get(slotKey(root, dirName))
  if (slot === undefined || slot.child === null || slot.gaveUp || !slot.deltaSubscribed) return false
  const frame: SidecarDeltaFrame = {
    v: SIDECAR_VERSION,
    type: 'delta',
    id: input.id,
    delta: input.delta,
    done: input.done,
    ...(input.finish === undefined ? {} : { finish: input.finish }),
  }
  return writeToChild(slot, frame)
}

/**
 * 流式结束的终帧全文 message（仅订阅者、id 同流、text 与 delta 累积逐字一致）。
 * 不写日志——起止摘要由调用方记（避免与 onMessage 的普通 message 日志混淆）。
 */
export function sendSidecarStreamMessage(root: string, dirName: string, id: string, text: string): boolean {
  const slot = slots.get(slotKey(root, dirName))
  if (slot === undefined || slot.child === null || slot.gaveUp || !slot.deltaSubscribed) return false
  const frame: SidecarFrame = { v: SIDECAR_VERSION, type: 'message', id, text, ts: isoLocal(managerDeps.now()) }
  return writeToChild(slot, frame)
}

/** 停止全部 Sidecar 子进程并清表（插件 dispose 时调用；也用于测试复位） */
export function disposeSidecars(): void {
  for (const slot of slots.values()) stopSlot(slot)
  slots.clear()
  hostSkipLogged.clear()
}

/** 测试复位：停全部 + 恢复默认依赖 */
export function __resetSidecarsForTest(): void {
  disposeSidecars()
  __setSidecarManagerDepsForTest(null)
}

/**
 * 装配 relay 桥：入站交接（只向在线且订阅 relay 的 slot 写 relay 帧）与流式面处理器门/帧写。
 * 模块加载即注册（幂等）；未订阅/无 sidecar ⇒ 不写帧、不报错。
 */
function registerRelayBridges(): void {
  setRelayInboundHandler((root, dirName, item) => {
    const slot = slots.get(slotKey(root, dirName))
    if (slot === undefined || slot.child === null || slot.gaveUp || slot.stopping || !slot.relaySubscribed) return
    writeToChild(slot, relayFrame(root, item))
  })
  setStreamBridge({
    isProcessorAvailable: (root, dirName) => {
      const slot = slots.get(slotKey(root, dirName))
      return slot !== undefined && slot.child !== null && !slot.gaveUp && !slot.stopping && slot.streamSubscribed
    },
    writeFrame: (root, dirName, frame) => {
      const slot = slots.get(slotKey(root, dirName))
      if (slot === undefined || slot.child === null || slot.gaveUp || slot.stopping) return false
      return writeToChild(slot, frame)
    },
  })
}

registerRelayBridges()
