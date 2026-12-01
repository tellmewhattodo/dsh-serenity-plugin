/**
 * browser/xvfb.ts — **Xvfb 虚拟显示器**：锁屏时仍能出帧的显示后端（2026-12-01）
 *
 * ## 它解决什么（真机取证，⛔ 非推断）
 *
 * 锁屏时 headed Chrome 在 **Wayland** 下**停止合成帧**（`Page.captureScreenshot` 三路全超时），
 * 而 **CDP 通道是活的**（`text` / `eval` / `Storage.getCookies` 正常，实测取到 63 条 / 28 域）。
 * 既有 `headless-rescue` 的应对是**另起一个空 profile 的浏览器** ⇒ 登录态没了 ⇒ 带登录的页面全白。
 *
 * **实测对照（同一锁屏时段）**：
 *   · Wayland 槽位 `shot`              ⇒ `via headless-rescue`（原页出不了帧）
 *   · 同一 profile 起在 Xvfb（x11）    ⇒ **90 KB / 48ms**，**63 条 cookie / 28 域逐数相同**
 *   · 滚动后再拍两张                  ⇒ 两张不同（证明不是一张冻结的旧帧）
 *
 * ## 判据：**换显示器 ≠ 换浏览器**
 *
 * | 方案 | 换掉的是 | 后果 |
 * |---|---|---|
 * | `headless-rescue` | **浏览器**（新 profile） | 登录态/滚动/表单/SPA 内存全丢 |
 * | **Xvfb** | **显示器**（同 profile） | 全在；只是没人肉眼看得到 |
 *
 * ⇒ Xvfb 是"锁屏期间仍要**同一会话**取证"的正确答案。
 *
 * ## 🔴 三条边界（写死在实现里，⛔ 不许被"优化"掉）
 *
 * ① **只在 Linux 存在**。Xvfb 没有 macOS / Windows 版本 ⇒ `findXvfb()` 在其它平台
 *    **恒返回 null**，调用方据此零变化。这是"不影响兼容性"的机械保证，不是靠调用方自觉。
 * ② **⛔ 不做默认后端**。槽位的核心价值是"人能在屏幕上看见它"；Xvfb 是**隐形**的。
 *    ⇒ 它是**显式选择**的后端，⛔ 不许因为"它能出帧"就悄悄接管所有槽位。
 * ③ **同一个 profile 不能被两个实例同时用**。Xvfb 后端是**槽位启动时**的选择，
 *    ⛔ 不是"截图时旁挂一个实例" —— 那会抢 profile，Chrome 会拒绝或产生两个真相源。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { SLOT_RESOLUTION } from './state.js'

/** Xvfb 二进制的常见落点（顺序即优先级；全是**绝对路径**，⛔ 不走 PATH 查找以免受 shell 影响） */
export const XVFB_CANDIDATES = [
  '/usr/bin/Xvfb',
  '/usr/local/bin/Xvfb',
  '/usr/bin/Xvfb.wrap',
] as const

/**
 * 显示号分配（**确定性**，S↑：同一槽位每次得到同一个）：
 *   槽位 b1 ⇒ `:91`，b20 ⇒ `:110`。
 * 🔴 刻意避开 `:0`（真实桌面）与 `:1..:9`（Xwayland 常用段），
 *    ⛔ 不许改成"随机找一个空闲号" —— 那就是"状态存在内存里"的同族缺陷。
 */
export function xvfbDisplayFor(slot: number): string {
  return `:${90 + slot}`
}

/**
 * 本槽位 Xvfb 的 pid 文件（派生路径，随槽位目录走）。
 *
 * @param homeDir **槽位根目录**（不是全局家，也不是 `bN` 目录本身）；
 *        缺省 = `~/.dsh/serenity-browser-slots`（与 `slotsHomeDir()` 同一处）。
 *        🔴 判据：签名与 `slotPaths(n, homeDir)` 保持**同一语义**，
 *        否则调用方传了同一个值却落到两个不同的目录（本文件第一版就这么错过）。
 */
export function xvfbPidPath(slot: number, homeDir?: string): string {
  const base = homeDir ?? join(homedir(), '.dsh', 'serenity-browser-slots')
  return join(base, `b${slot}`, 'xvfb.pid')
}

/** X 显示号对应的 socket 路径（存在 ⇒ 该显示号**此刻真有一个 server 在跑**） */
export function xSocketPath(display: string): string {
  const n = display.replace(/^:/, '')
  return `/tmp/.X11-unix/X${n}`
}

/**
 * 本机有没有 Xvfb（**纯函数，可注入 `exists`** —— 承 `resolveDisplay` 的既有先例：
 * 判不了后端与"通过"在读数上同形，所以存在性必须可注入）。
 *
 * @param platform 可注入：否则 mac/win 的分支在 Linux 上永远读不出对错
 * @returns 可用路径；null = 本平台没有 Xvfb（**不是错误**，是常态）
 */
export function findXvfb(
  platform: string = process.platform,
  exists: (p: string) => boolean = existsSync,
): string | null {
  // 🔴 边界①：Xvfb 只在 Linux。macOS 走 Cocoa、Windows 走 DWM ⇒ 这两个平台**恒 null**。
  if (platform === 'darwin' || platform === 'win32') return null
  for (const p of XVFB_CANDIDATES) if (exists(p)) return p
  return null
}
/** `ensureXvfb` 的结果（分级，**不是 boolean** —— 调用方要能说出是哪一半失败） */
export type XvfbOutcome =
  | { ok: true; display: string; pid: number; alreadyRunning: boolean }
  | { ok: false; detail: string }

export interface XvfbDeps {
  /** 可注入：平台（默认 `process.platform`） */
  platform?: string
  /** 可注入：存在性判断 */
  exists?: (p: string) => boolean
  /** 可注入：spawn（测试用；默认 node `spawn`） */
  spawnFn?: typeof spawn
  /** 可注入：槽位家目录 */
  homeDir?: string
  /** 等待 socket 出现的最长时间（默认 5s；有界，⛔ 不无限等） */
  waitMs?: number
  /** 轮询间隔（默认 100ms） */
  pollMs?: number
  /** 屏幕尺寸（默认取 `SLOT_RESOLUTION(slot)`；仅测试注入） */
  resolution?: { width: number; height: number }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/**
 * 确保某槽位的 Xvfb 在跑（**幂等**：已在跑就直接复用，⛔ 不重复起）。
 *
 * 判据「已在跑」= **X socket 存在**（不是"pid 文件在"）：pid 文件是冗余记录，
 * 而 socket 是**内核侧事实** —— 进程死了 socket 会消失，pid 文件不会。
 */
export async function ensureXvfb(slot: number, deps: XvfbDeps = {}): Promise<XvfbOutcome> {
  const platform = deps.platform ?? process.platform
  const exists = deps.exists ?? existsSync
  const bin = findXvfb(platform, exists)
  if (bin === null) {
    return {
      ok: false,
      detail: platform === 'darwin' || platform === 'win32'
        ? `本平台（${platform}）没有 Xvfb —— 这是**预期**的，不是故障`
        : '未找到 Xvfb 二进制（候选：' + XVFB_CANDIDATES.join(' / ') + '）',
    }
  }

  const display = xvfbDisplayFor(slot)
  const sock = xSocketPath(display)
  const pidPath = xvfbPidPath(slot, deps.homeDir)

  // 已在跑 ⇒ 直接复用（幂等）
  if (exists(sock)) {
    const pid = readPid(pidPath)
    return { ok: true, display, pid, alreadyRunning: true }
  }

  const home = deps.homeDir ?? join(homedir(), '.dsh', 'serenity-browser-slots')
  try { mkdirSync(join(home, `b${slot}`), { recursive: true }) } catch { /* 忽略：已存在 */ }

  const spawnFn = deps.spawnFn ?? spawn
  // 🔴 屏幕尺寸**必须**取该槽位的约定分辨率（`SLOT_RESOLUTION`），⛔ 不许写死一个：
  //    槽位 = 稳定的观测条件（截图像素级可比），写死会让 b11–b20（420×900 竖屏档）
  //    的图变成另一种尺寸，而"尺寸变了"在图上与"页面变了"分不开。
  const { width, height } = deps.resolution ?? SLOT_RESOLUTION(slot)
  // `-nolisten tcp` 是**安全默认**（虚拟屏不该开网络监听）
  const child = spawnFn(bin, [display, '-screen', '0', `${width}x${height}x24`, '-nolisten', 'tcp'], {
    detached: true,
    stdio: 'ignore',
  })
  try { child.unref() } catch { /* 忽略 */ }
  const pid = child.pid ?? 0
  if (pid > 0) {
    try { writeFileSync(pidPath, String(pid), 'utf8') } catch { /* 忽略：冗余记录 */ }
  }

  // 有界等待 socket 出现（⛔ 不固定 sleep，也不无限等）
  const deadline = Date.now() + (deps.waitMs ?? 5000)
  const poll = deps.pollMs ?? 100
  while (Date.now() < deadline) {
    await sleep(poll)
    if (exists(sock)) return { ok: true, display, pid, alreadyRunning: false }
  }
  return {
    ok: false,
    detail: `Xvfb 已 spawn（pid ${pid || '未知'}）但 ${deps.waitMs ?? 5000}ms 内 ${sock} 未出现`,
  }
}

/** 读 pid 文件（**冗余记录**，读不到就是 0；⛔ 不拿它当存活判据） */
function readPid(pidPath: string): number {
  try {
    const n = Number(readFileSync(pidPath, 'utf8').trim())
    return Number.isFinite(n) && n > 0 ? n : 0
  } catch {
    return 0
  }
}

/**
 * 停掉某槽位的 Xvfb（**幂等**：没在跑就什么都不做）。
 *
 * ⚠️ 只按 pid 文件 + socket 处置；⛔ 不做全机 `pkill Xvfb` ——
 *    那会杀掉别的槽位/别人的虚拟屏（本仓 `pkill` 自伤的先例）。
 */
export function stopXvfb(slot: number, homeDir?: string): { killed: boolean; detail: string } {
  const pidPath = xvfbPidPath(slot, homeDir)
  const pid = readPid(pidPath)
  if (pid === 0) {
    try { rmSync(pidPath, { force: true }) } catch { /* 忽略 */ }
    return { killed: false, detail: '没有 pid 记录 ⇒ 视为未在跑' }
  }
  try {
    process.kill(pid, 'SIGTERM')
  } catch {
    try { rmSync(pidPath, { force: true }) } catch { /* 忽略 */ }
    return { killed: false, detail: `pid ${pid} 已不存在` }
  }
  try { rmSync(pidPath, { force: true }) } catch { /* 忽略 */ }
  return { killed: true, detail: `已结束 pid ${pid}` }
}

// ─────────────────────────────────────────────────────────────────────────────
// 自动识别（owner 2026-12-01：「做成机械的自动识别并使用，不要影响兼容性」）
// ─────────────────────────────────────────────────────────────────────────────

/** 自动识别的判断结果（**纯函数**产出，可变异） */
export type DisplayPolicy =
  | { useXvfb: true; reason: string }
  | { useXvfb: false; reason: string }

export interface PolicyInput {
  /** `process.platform`（可注入：否则 mac/win 分支在 Linux 上永远判不了） */
  platform: string
  /** `findXvfb()` 的结果（null = 本机没有） */
  xvfbBin: string | null
  /** 当前是否真要自动启用（owner 令 / 配置开关） */
  enabled: boolean
}

/**
 * 🔴 **要不要在这个槽位启动时自动换用 Xvfb** —— 判据全在这里，⛔ 不散在调用点。
 *
 * 三条**必须同时成立**：
 *   ① **有 Xvfb**（`xvfbBin !== null`）—— 而这在 mac/win 上**恒 false**，
 *      因为 `findXvfb()` 已经按平台门住了 ⇒ **兼容性由那一处保证**，不是靠这里再写一遍平台判断。
 *   ② **显式启用**（`enabled`）—— 见下方"为什么默认不开"。
 *   ③ 平台不是 darwin/win32（**冗余**的一道，用于在 `xvfbBin` 被人为注入时仍不越界）。
 *
 * ## 🔴 为什么**默认不开**（这条是要被后人质疑的地方，写清楚）
 *
 * 槽位的核心价值是**人能在屏幕上看见它**（`process.ts` 文件头逐字：「直接后台开一个
 * headless 是最省事的方案，但那会让这个槽位失去意义」）。
 * Xvfb 是**隐形屏** ⇒ 它解决了"锁屏能出帧"，却**牺牲了"看得见"**。
 * ⇒ 这是一个**权衡开关**，⛔ 不是一处无条件的改进。
 * ⇒ 判据形态：**可以自动识别"能不能用"，但⛔ 不能自动替人决定"要不要牺牲可见性"**。
 *    所以 `enabled` 由调用方（owner / CCC 配置）给，⛔ 不在这里猜。
 */
export function decideDisplayPolicy(input: PolicyInput): DisplayPolicy {
  if (input.platform === 'darwin' || input.platform === 'win32') {
    return { useXvfb: false, reason: `本平台（${input.platform}）没有 Xvfb，走原生显示栈` }
  }
  if (input.xvfbBin === null) {
    return { useXvfb: false, reason: '本机没有 Xvfb（Linux 上也可不装）⇒ 沿用既有后端' }
  }
  if (!input.enabled) {
    return {
      useXvfb: false,
      reason:
        '本机有 Xvfb，但自动启用**未开启** ⇒ 沿用既有后端。' +
        '（理由：Xvfb 是**隐形屏**，会让槽位失去"人能在屏幕上看见它"这一价值，' +
        '属权衡，⛔ 不由本函数替人决定）',
    }
  }
  return { useXvfb: true, reason: `有 Xvfb（${input.xvfbBin}）且已启用 ⇒ 槽位跑在虚拟显示器上` }
}
