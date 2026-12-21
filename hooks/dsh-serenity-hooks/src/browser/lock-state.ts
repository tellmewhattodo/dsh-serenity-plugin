/**
 * browser/lock-state.ts — **这台机器此刻锁屏了没有**（2026-12-01）
 *
 * ## 它解决什么
 *
 * `xvfb.ts` 把 Xvfb 做成了**显式开关**，理由是「槽位的核心价值是人能在屏幕上看见它，
 * 而 Xvfb 是隐形屏」⇒ 那是个**权衡**，⛔ 不该由代码替人决定。
 *
 * 🔴 owner 2026-12-01 把那个权衡一刀解开了：「如果启动的时候发现锁屏，则自动启用 Xvfb」。
 *
 * **为什么这不是把权衡偷偷推翻**（这条要写死在源码里，否则后人会以为是后来者越权）：
 *   锁屏那一刻，**"人能在屏幕上看见它"这件事本来就不存在** —— 没有人看着那块屏。
 *   ⇒ 隐形屏在此刻**不牺牲任何东西**，权衡自动消解。
 *   ⇒ 判据：**这个开关只在"可见性价值本来就为零"的时候才生效**，不是"悄悄接管所有槽位"。
 *   相应地，`enabled` 的语义从「开/关」变成三档：`on` / `off` / `auto`，
 *   而 `auto` 只在**锁屏**时才选隐形屏。
 *
 * ## 为什么探测要分"读不到"一档（⛔ 不许两档）
 *
 * `loginctl` / `gdbus` / dbus 在不同桌面/容器/无 systemd 的机器上**会静默返回空**，
 * 而"读不到"与"没锁"在 boolean 上**完全同形** —— 这正是本轨迹反复踩的假绿形态（判据 ⑮）。
 * ⇒ 本模块的返回是**三态** `locked | unlocked | unknown`，且 `unknown` 的处置必须是
 *   **显式**写在 `decideDisplayPolicy` 里（默认：保持可见），⛔ 不许折叠成 `unlocked`。
 */
import { execFileAsync } from './exec-async.js'

/**
 * 锁屏三态。
 *
 * 🔴 `unknown` **不是错误**：无 systemd / 无 GNOME / 权限不足都会得到它，那是常态。
 * ⚠️ 但它在读数上必须与 `unlocked` **分开**——否则"探不到"会被读成"没锁"。
 */
export type LockState = 'locked' | 'unlocked' | 'unknown'

/** 一次探测的结果（`via` 让回执能说出"凭哪条通道判的"） */
export interface LockProbe {
  state: LockState
  /** 哪条通道给的结论（`loginctl` / `gdbus` / `none`） */
  via: string
  /** 人话（进日志与回执；⛔ 不要让下一个我重查一遍） */
  detail: string
}

// ─────────────────────────────────────────────────────────────────────────────
// 纯解析层（可变异：把判定行弄坏，测试必须红）
// ─────────────────────────────────────────────────────────────────────────────

/**
 * 解析 `loginctl show-session <id> -p LockedHint` 的输出。
 *
 * 形如 `"Name=yh\nType=wayland\nActive=yes\nState=active\nLockedHint=no"`。
 *
 * 🔴 **必须按行锚定，⛔ 不许 `includes('yes')`**：
 *    同一段输出里 `Active=yes` 天然存在 ⇒ 用包含判断会让**每个未锁屏的会话都判成锁屏**。
 *    这是本函数唯一容易写错的地方，也是它必须被单独变异的原因。
 *
 * 多会话（多个 session id 各自输出一段）时：**任一会话说 yes 即 locked** ——
 *   因为"屏幕锁着"这件事本身就是"至少有一个图形会话报告锁了"。
 *
 * @returns `locked` / `unlocked`；**一个 `LockedHint=` 都没读到 ⇒ `unknown`**（⛔ 不是 unlocked）
 */
export function parseLoginctlLockedHint(out: string): LockState {
  const hits = [...out.matchAll(/^\s*LockedHint=(yes|no)\s*$/gim)]
  if (hits.length === 0) return 'unknown'
  return hits.some((m) => (m[1] ?? '').toLowerCase() === 'yes') ? 'locked' : 'unlocked'
}

/**
 * 解析 `gdbus call … GetActive` / `dbus-send` 的布尔输出。
 *
 * 形如 `"(true,)"` / `"(false,)"` / `"   boolean false"`。
 * @returns 解析不出来 ⇒ `unknown`（同样⛔ 不折叠）
 */
export function parseBooleanReply(out: string): LockState {
  const g = out.match(/^\(\s*(true|false)\s*,?\s*\)$/i)
  if (g) return (g[1] ?? '').toLowerCase() === 'true' ? 'locked' : 'unlocked'
  const d = out.match(/^\s*boolean\s+(true|false)\s*$/im)
  if (d) return (d[1] ?? '').toLowerCase() === 'true' ? 'locked' : 'unlocked'
  return 'unknown'
}

// ─────────────────────────────────────────────────────────────────────────────
// 执行层（可注入，⛔ 不在测试里真起子进程）
// ─────────────────────────────────────────────────────────────────────────────

/** 一次命令执行的结果（只留判据要用的两格） */
export interface ExecResult {
  code: number | null
  out: string
}

/**
 * 执行器签名（**唯一测试注入点**；默认走异步 `execFile`，带硬超时）。
 *
 * ⚠️ 返回值允许同步或 Promise：测试里的假执行器是同步的（逐字未改），
 *    生产默认是异步的 —— `detectLock` 统一 `await`，两种都吃得下。
 */
export type LockExec = (cmd: string, args: string[]) => ExecResult | Promise<ExecResult>

const defaultExec: LockExec = async (cmd, args) => {
  const r = await execFileAsync(cmd, args, { timeout: 4000 })
  return { code: r.code, out: r.stdout.trim() }
}

export interface LockDetectDeps {
  /** 可注入：平台（非 Linux 直接 unknown —— 那两条通道都是 Linux/桌面专有） */
  platform?: string
  /** 可注入：执行器 */
  exec?: LockExec
}

/**
 * 探测锁屏状态：**两条通道依次试，第一条给出确定结论的胜出**。
 *
 * 顺序（⛔ 不要随意调换，理由在各自的注释里）：
 *   ① `loginctl` —— 不绑桌面环境，GNOME/KDE/Sway 只要有 systemd-logind 就有；
 *      它读的是 logind 的 `LockedHint`，**是"会话被锁"这件事的权威记录**。
 *   ② `gdbus org.gnome.ScreenSaver.GetActive` —— 只在 GNOME 系有，但它是**桌面的直接回答**；
 *      放在第二条是因为别的桌面根本没有这个名字的 bus，调了只会 fail（无副作用）。
 *
 * ⚠️ **两条都拿不到确定结论 ⇒ `unknown`**，⛔ 不许"猜一个"。
 *    探测本身**永不抛错**：它只回答"读到什么"，不负责替调用方做决定。
 */
export async function detectLock(deps: LockDetectDeps = {}): Promise<LockProbe> {
  const platform = deps.platform ?? process.platform
  const exec = deps.exec ?? defaultExec

  // macOS / Windows：这两条通道都不存在 ⇒ **unknown 是预期**，且调用方不会用（platform 门在前）
  if (platform === 'darwin' || platform === 'win32') {
    return { state: 'unknown', via: 'none', detail: `本平台（${platform}）无 systemd-logind / GNOME bus` }
  }

  // ① loginctl：先枚举会话，再逐个问 LockedHint（`list-sessions` 的输出格式稳定：`ID UID USER ...`）
  try {
    const ls = await exec('loginctl', ['list-sessions', '--no-legend'])
    if (ls.code === 0 && ls.out !== '') {
      const ids = ls.out
        .split('\n')
        .map((l) => (l.trim().split(/\s+/)[0] ?? ''))
        .filter((s) => /^\d+$/.test(s))
      if (ids.length > 0) {
        let combined = ''
        for (const id of ids) {
          const r = await exec('loginctl', ['show-session', id, '-p', 'LockedHint'])
          // 权限不足（别人的会话）⇒ code!=0，跳过；⛔ 不据此判"没锁"
          if (r.code === 0) combined += r.out + '\n'
        }
        const s = parseLoginctlLockedHint(combined)
        if (s !== 'unknown') {
          return {
            state: s,
            via: 'loginctl',
            detail: `loginctl：${ids.length} 个会话，LockedHint → ${s}`,
          }
        }
      }
    }
  } catch { /* 落到下一条通道 */ }

  // ② gdbus（GNOME）：只有它能回答时才采信
  try {
    const g = await exec('gdbus', [
      'call', '--session',
      '--dest', 'org.gnome.ScreenSaver',
      '--object-path', '/org/gnome/ScreenSaver',
      '--method', 'org.gnome.ScreenSaver.GetActive',
    ])
    if (g.code === 0) {
      const s = parseBooleanReply(g.out)
      if (s !== 'unknown') {
        return { state: s, via: 'gdbus', detail: `org.gnome.ScreenSaver.GetActive → ${s}` }
      }
    }
  } catch { /* 两条都失败 */ }

  return {
    state: 'unknown',
    via: 'none',
    detail: 'loginctl 与 gdbus 都没给出确定结论（无 systemd-logind / 非 GNOME / 权限不足都可能）',
  }
}
