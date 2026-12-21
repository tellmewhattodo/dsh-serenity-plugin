/**
 * trajectory/cleanup.ts — DSH 平台旧会话自动清理（v1.29，S142 需求③）
 *
 * 背景（实证）：DSH 会话物理存储 = `$DSH_HOME/sessions/`（缺省 ~/.dsh/sessions；
 * base bundle cordis.patch.yml root: dshHomePath('sessions')）。磁盘布局：
 *   <root>/--<project-slug>--/<encoded-session-id>/session[.vN].jsonl(.zstd)
 * **世代（v1.31.13 补）**：宿主自 DSH 0.1.5 起按世代写文件，且迁移**保留源文件**
 * ⇒ 一个会话目录常见 v0 与 v3 两个文件并存。本模块用 `sessionLogArtifacts()` 统一枚举世代。
 * DSH **无删除会话 API**（PersistenceCoordinator 仅 create/append/load/inspect/borrow，
 * 无 delete/purge；workspace archiveSession 只加归档集不删文件）——物理删除只能直接
 * 删文件。删除后一致性（利好）：sessionPersistence.list() = readdir 扫描磁盘现存 →
 * 物理删后 list 不再返回；WorkspaceRegistry 下次启动重建 header index 自动消失。
 *
 * 方案（S142 用户拍板）：lastActive 基准 + 手动触发 + 不过滤不归档直接物理删；
 * 安全底线 = live 会话保护跳过（删正在运行的会话 = 灾难）。
 *
 * 本模块纯逻辑（零 ctx 依赖）：传入 sessionsRoot + liveIds，可单测。
 */

import { existsSync, readdirSync, statSync, rmSync } from 'node:fs'
import { access, readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'

/** DSH 会话 root：env DSH_HOME → ~/.dsh（config-ops globalConfigPath 同款推导） */
export function sessionsRootDir(): string {
  const dshHome = process.env.DSH_HOME ?? join(process.env.HOME ?? '', '.dsh')
  return join(dshHome, 'sessions')
}

/** 一天的毫秒数 */
const DAY_MS = 24 * 60 * 60 * 1000

/** 一个候选会话（删除前预览信息） */
interface CandidateSession {
  /** 会话 id（目录名） */
  id: string
  /** 项目目录（父目录名，如 --home-yh-home-home-serenity--） */
  project: string
  /** 会话日志文件绝对路径 */
  logPath: string
  /** 最后活动（mtime 退化——日志只追加，mtime ≈ 最后写） */
  lastActiveMs: number
}

/**
 * 扫描 sessions root，列出可清理候选：
 * - 递归 `<root>/<project>/<session-id>/session.jsonl(.zstd)`（任意深度下找 *session* 文件）
 * - 过滤 live（liveIds 集合）——安全底线
 * - 过滤 lastActive >= cutoffMs（最后活动未达阈值 → 保留）
 * root 不存在/为空 → 返回 []（非错误）。
 */
export function collectEligibleSessions(
  root: string,
  cutoffMs: number,
  liveIds: ReadonlySet<string> = new Set(),
): CandidateSession[] {
  if (!existsSync(root)) return []
  const out: CandidateSession[] = []
  for (const project of readdirSync(root, { withFileTypes: true })) {
    if (!project.isDirectory()) continue
    const projectPath = join(root, project.name)
    for (const entry of readdirSync(projectPath, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const dirPath = join(projectPath, entry.name)
      // 只认会话目录（含任意世代日志 session[.vN].jsonl[.zstd]）
      const artifacts = sessionLogArtifacts(dirPath)
      if (artifacts.length === 0) continue
      const log = findSessionLog(dirPath)
      if (log === null) continue
      if (liveIds.has(entry.name)) continue // live 保护
      // lastActive = **全部世代的最大 mtime**（保守：任一世代被写过就算"最近活动"，
      // 避免多世代并存时因只看当前世代而误删仍在写入的会话）
      let mtime = Number.NEGATIVE_INFINITY
      for (const artifact of artifacts) {
        try {
          mtime = Math.max(mtime, statSync(artifact.path).mtimeMs)
        } catch {
          /* 文件消失/不可读 → 跳过该世代（竞态） */
        }
      }
      if (!Number.isFinite(mtime)) continue
      if (mtime >= cutoffMs) continue // 最后活动未达阈值
      out.push({ id: entry.name, project: project.name, logPath: log, lastActiveMs: mtime })
    }
  }
  return out
}

/** {@link collectEligibleSessions} 的异步版：同一遍历顺序、筛选与 lastActive 判据。 */
export async function collectEligibleSessionsAsync(
  root: string,
  cutoffMs: number,
  liveIds: ReadonlySet<string> = new Set(),
): Promise<CandidateSession[]> {
  try {
    await access(root)
  } catch {
    return []
  }
  const out: CandidateSession[] = []
  for (const project of await readdir(root, { withFileTypes: true })) {
    if (!project.isDirectory()) continue
    const projectPath = join(root, project.name)
    for (const entry of await readdir(projectPath, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const dirPath = join(projectPath, entry.name)
      let names: string[]
      try {
        names = await readdir(dirPath)
      } catch {
        continue
      }
      const artifacts = sessionLogArtifactsFrom(dirPath, names)
      if (artifacts.length === 0) continue
      const log = artifacts[artifacts.length - 1]!.path
      if (liveIds.has(entry.name)) continue // live 保护
      let mtime = Number.NEGATIVE_INFINITY
      for (const artifact of artifacts) {
        try {
          mtime = Math.max(mtime, (await stat(artifact.path)).mtimeMs)
        } catch {
          /* 文件消失/不可读 → 跳过该世代（竞态） */
        }
      }
      if (!Number.isFinite(mtime)) continue
      if (mtime >= cutoffMs) continue // 最后活动未达阈值
      out.push({ id: entry.name, project: project.name, logPath: log, lastActiveMs: mtime })
    }
  }
  return out
}

/**
 * 会话日志文件名识别：`session.jsonl` / `session.jsonl.zstd`（= **v0 世代**）/
 * `session.v<N>.jsonl[.zstd]`（= 第 N 世代，DSH 0.1.5 起按世代写文件）。
 * 出处：`@deepseek-ai/dsh-session-persistence-jsonl` 的 `parseSessionFormatLogFilename` 同款形态。
 */
const SESSION_LOG_RE = /^session(?:\.v(\d+))?\.jsonl(\.zstd)?$/

/** 从目录项名字选出全部日志世代（排序规则见 {@link sessionLogArtifacts}）；同步与异步入口共用，判据只有这一份 */
function sessionLogArtifactsFrom(
  sessionDirPath: string,
  names: string[],
): Array<{ name: string; generation: number; path: string }> {
  const out: Array<{ name: string; generation: number; path: string }> = []
  for (const name of names) {
    const m = SESSION_LOG_RE.exec(name)
    if (m === null) continue
    out.push({ name, generation: m[1] === undefined ? 0 : Number(m[1]), path: join(sessionDirPath, name) })
  }
  return out.sort((a, b) => a.generation - b.generation
    || (a.name.endsWith('.zstd') ? 1 : 0) - (b.name.endsWith('.zstd') ? 1 : 0))
}

/**
 * 列出会话目录下的**全部日志世代**，按代递增排序（同代内 `.jsonl` 在前、`.zstd` 在后 = 后者更代表"当前书写格式"）。
 *
 * 为什么需要（R↓，v1.31.13 修复）：宿主自 0.1.5 起改成**按世代写文件**，且迁移**保留源文件**
 * ⇒ 同一会话常见 `session.jsonl.zstd`（v0）与 `session.v3.jsonl.zstd`（v3）**并存**。
 * 旧实现只认前两个名字 → 新格式会话对本模块**完全不可见**（静默 no-op：清理永远不生效、磁盘只涨）。
 */
export function sessionLogArtifacts(sessionDirPath: string): Array<{ name: string; generation: number; path: string }> {
  let names: string[]
  try {
    names = readdirSync(sessionDirPath)
  } catch {
    return [] // 目录不可读/消失 → 视为无日志（竞态）
  }
  return sessionLogArtifactsFrom(sessionDirPath, names)
}

/**
 * 在会话目录下找 session 日志文件；无 → null。
 * 多世代并存时返回**最高世代**（= 宿主 `findLog` 选中的当前世代；旧行为对单文件目录完全一致）。
 */
export function findSessionLog(sessionDirPath: string): string | null {
  const artifacts = sessionLogArtifacts(sessionDirPath)
  const latest = artifacts[artifacts.length - 1]
  return latest === undefined ? null : latest.path
}

/**
 * {@link findSessionLog} 的异步版：同一判据（共用 {@link sessionLogArtifactsFrom}），只把 readdir 换成 fs/promises。
 * 60s tick 路径用它，同步 readdir 会卡住事件循环。
 */
export async function findSessionLogAsync(sessionDirPath: string): Promise<string | null> {
  let names: string[]
  try {
    names = await readdir(sessionDirPath)
  } catch {
    return null // 目录不可读/消失 → 无日志（与同步版同向）
  }
  const artifacts = sessionLogArtifactsFrom(sessionDirPath, names)
  const latest = artifacts[artifacts.length - 1]
  return latest === undefined ? null : latest.path
}

/** 删除执行结果 */
interface CleanupResult {
  deleted: string[]
  /** 尝试删除但失败的会话目录（权限/竞态） */
  errors: Array<{ id: string; reason: string }>
}

/**
 * 执行清理（用户拍板：直接物理删，不过滤不归档；dryRun 预览不删）。
 * 删除 = rmSync 整个会话目录（recursive + force）。失败逐个记 errors 不中断。
 */
export function performCleanup(
  root: string,
  cutoffMs: number,
  liveIds: ReadonlySet<string> = new Set(),
  opts: { dryRun?: boolean } = {},
): { candidates: CandidateSession[]; result: CleanupResult | null } {
  const candidates = collectEligibleSessions(root, cutoffMs, liveIds)
  if (opts.dryRun) return { candidates, result: null }
  const result: CleanupResult = { deleted: [], errors: [] }
  for (const c of candidates) {
    const dir = dirOf(c.logPath)
    try {
      rmSync(dir, { recursive: true, force: true })
      result.deleted.push(c.id)
    } catch (e) {
      result.errors.push({ id: c.id, reason: (e as Error).message })
    }
  }
  return { candidates, result }
}

/** {@link performCleanup} 的异步版：扫描与删除都走 fs/promises，返回字段与错误文案不变。 */
export async function performCleanupAsync(
  root: string,
  cutoffMs: number,
  liveIds: ReadonlySet<string> = new Set(),
  opts: { dryRun?: boolean } = {},
): Promise<{ candidates: CandidateSession[]; result: CleanupResult | null }> {
  const candidates = await collectEligibleSessionsAsync(root, cutoffMs, liveIds)
  if (opts.dryRun) return { candidates, result: null }
  const result: CleanupResult = { deleted: [], errors: [] }
  for (const c of candidates) {
    const dir = dirOf(c.logPath)
    try {
      await rm(dir, { recursive: true, force: true })
      result.deleted.push(c.id)
    } catch (e) {
      result.errors.push({ id: c.id, reason: (e as Error).message })
    }
  }
  return { candidates, result }
}

/** 从日志路径取会话目录（父目录） */
function dirOf(logPath: string): string {
  return logPath.slice(0, logPath.lastIndexOf('/')) || logPath
}

/**
 * 某一 dsh 会话（目录名 / 会话 id）的**当前世代日志体积**（字节）。
 *
 * 为什么要它（S142 §0y「旧会话累积 ⇒ dsh 内存崩溃」，所有者令）：
 *   · 宿主恢复/继续一条会话必须**重放全部事件**（`scanLog` → `materializeAppendBatch`）
 *     ⇒ **代价 ∝ 日志体积**；
 *   · 实测（`_tmp/measure-session-load.mjs`，照宿主 `scanZstdFrames` 复刻）：
 *     一条 **72.2 MB**（zstd）的日志 = 35 559 个 frame / 252.6 MB 文本 / 62 680 条事件，
 *     **光是读一遍峰值 RSS +1 175 MB**（探针什么都不保留）；
 *   · 而宿主的解析缓存 `COLD_LOG_MEMO_MAX_ENTRIES = 2` 是**按条数限、不按字节限**的
 *     （`dsh-session-persistence-jsonl/lib/index.js:2175`）⇒ 两条巨日志 = 上限内。
 * 🔴 **在本函数之前，ACC 侧没有任何地方知道"绑定的这条会话日志多大"——这个信号根本不存在。**
 * 这是"靠 agent 自觉 rebuild 不够"的机制层原因（keeper 的 K 量的是**模型上下文**，压缩后回落；
 * 而**日志文件只增不减** ⇒ rebuild 提醒永远不会因为"日志 72 MB"触发）。
 *
 * 🔴 **会话 id 有两种形态，目录名不能靠补前缀猜**（2026-10-23 owner 报「载体明明在，却报不在了」）：
 *   · 普通会话 = `session-<uuid>`，目录名与 id **逐字相同**；
 *   · skiff 会话 = `skiff-*`，同样**逐字相同**。
 * 旧实现无条件 `session-${id}` ⇒ 对 `skiff-weixin-…` 拼出一个**从不存在的目录**
 * ⇒ `hasSessionLogById` 判 false ⇒ 一条**活得好好的**载体被判成「曾经有过、此刻不在了」
 * ⇒ 调用方（`send-now` / CRO 自举闸门）据此**拒绝投递并拒绝建载体**，
 * 而错误文案说「把那个会话恢复」—— 一个不存在的问题。
 *
 * ⇒ 判据改为：**先按本名找，找不到再试 `session-` 前缀形态**。
 * 两个方向都试的理由 = 我们**不知道**调用方手里的串是 id 还是目录名；
 * 而 `stat` 一个不存在的目录成本可忽略，误判的代价却是一整条轨迹被锁死。
 * ⚠️ 仍找不到 ⇒ `null`（"这条会话的日志不在"），与"读不到"同口径，由调用方决定降级。
 *
 * 只认会话目录（含任意世代日志）；返回**最高世代**的日志（= 宿主 `findLog` 选中的当前世代）。
 * 未命中 / 不可读 → null（非错误，调用方按"未知"处理）。
 * @param root - DSH 会话 root（{@link sessionsRootDir}）
 * @param sessionId - 会话 id 或会话目录名（`session-*` / `skiff-*` 都按本名找）
 * @returns 字节数 + 日志绝对路径；未命中 → null
 */
export function sessionLogBytesById(
  root: string,
  sessionId: string,
): { bytes: number; path: string } | null {
  if (sessionId === '' || !existsSync(root)) return null
  // 🔴 **本名优先**，补前缀只是回退（见上方 2026-10-23 的缺陷说明）。
  //    ⛔ 不要改回"先补前缀"：那会让所有 skiff 会话重新被判成"不在了"。
  const candidates = sessionId.startsWith('session-')
    ? [sessionId] // 已经带前缀 ⇒ 它本来就是目录名形态，补一次只会得到 session-session-…
    : [sessionId, `session-${sessionId}`]
  for (const dirName of candidates) {
    for (const project of readdirSync(root, { withFileTypes: true })) {
      if (!project.isDirectory()) continue
      const log = findSessionLog(join(root, project.name, dirName))
      if (log === null) continue
      try {
        return { bytes: statSync(log).size, path: log }
      } catch {
        return null // 文件消失（竞态）→ 视为未知
      }
    }
  }
  return null
}

export async function sessionLogBytesByIdAsync(
  root: string,
  sessionId: string,
): Promise<{ bytes: number; path: string } | null> {
  if (sessionId === '') return null
  try {
    await access(root)
  } catch {
    return null
  }
  const candidates = sessionId.startsWith('session-')
    ? [sessionId]
    : [sessionId, `session-${sessionId}`]
  const projects = await readdir(root, { withFileTypes: true })
  for (const dirName of candidates) {
    for (const project of projects) {
      if (!project.isDirectory()) continue
      const log = await findSessionLogAsync(join(root, project.name, dirName))
      if (log === null) continue
      try {
        return { bytes: (await stat(log)).size, path: log }
      } catch {
        return null
      }
    }
  }
  return null
}

/**
 * **(c) 绑定一致性兜底**的判据：某会话的日志**是否仍在磁盘上**。
 *
 * 🔴 **fail-closed**：sessions root 本身不存在时**一律返回 true（当作"在"）**——
 * 否则换 `DSH_HOME` / 换机器会让"全部绑定看起来都悬空"，进而误清整张绑定表。
 * 只有"root 在、而这个会话目录确实不在"才算悬空。
 * @param sessionRoot - DSH 会话 root（{@link sessionsRootDir}）
 * @param sessionId - 会话目录名（`.bindings.json` 的键）或裸 id
 */
export function hasSessionLogById(sessionRoot: string, sessionId: string): boolean {
  if (!existsSync(sessionRoot)) return true
  return sessionLogBytesById(sessionRoot, sessionId) !== null
}

export async function hasSessionLogByIdAsync(sessionRoot: string, sessionId: string): Promise<boolean> {
  try {
    await access(sessionRoot)
  } catch {
    return true
  }
  return (await sessionLogBytesByIdAsync(sessionRoot, sessionId)) !== null
}

/**
 * 只在**指定 project 目录**里找这条会话的日志（同 {@link hasSessionLogById} 的语义，但 O(1)）。
 *
 * 2026-12-17（owner 报「都慢」）：旧判据扫 sessions root 下**全部** project 目录（本机 865 个）——
 * 每条绑定一次全扫，ccc 里有几百条轨迹 × 每个 tick 一次 ⇒ 事件循环被同步读盘卡死。
 * 载体会话的 cwd 就是它那条轨迹的 CCC 根 ⇒ project 目录可由 root 直接推导，只查这一个。
 *
 * fail-closed 方向同 {@link hasSessionLogById}：root 不存在 ⇒ true（换 DSH_HOME 别把绑定判死）。
 * @param sessionRoot - DSH sessions root
 * @param projectDir - project 目录名（`--<ccc path slug>--`，见 `projectDirNameForCwd`）
 * @param sessionId - 会话目录名或裸 id
 * @returns 该 project 下有日志 ⇒ true
 */
export function hasSessionLogInProject(sessionRoot: string, projectDir: string, sessionId: string): boolean {
  if (!existsSync(sessionRoot)) return true
  if (sessionId === '' || projectDir === '') return false
  const candidates = sessionId.startsWith('session-')
    ? [sessionId]
    : [sessionId, `session-${sessionId}`]
  for (const dirName of candidates) {
    try {
      if (findSessionLog(join(sessionRoot, projectDir, dirName)) !== null) return true
    } catch {
      return true // 读盘失败 ⇒ 保守判活（同 hasSessionLogById 的方向）
    }
  }
  return false
}

export async function hasSessionLogInProjectAsync(
  sessionRoot: string,
  projectDir: string,
  sessionId: string,
): Promise<boolean> {
  try {
    await access(sessionRoot)
  } catch {
    return true
  }
  if (sessionId === '' || projectDir === '') return false
  const candidates = sessionId.startsWith('session-')
    ? [sessionId]
    : [sessionId, `session-${sessionId}`]
  for (const dirName of candidates) {
    try {
      if ((await findSessionLogAsync(join(sessionRoot, projectDir, dirName))) !== null) return true
    } catch {
      return true
    }
  }
  return false
}

/** 便捷：默认 N 天前为 cutoff（供 API/调用方） */
export function cutoffDaysAgo(days: number, nowMs = Date.now()): number {
  return nowMs - days * DAY_MS
}
