/**
 * surface/http.ts — HTTP 状态接口（WebUI 停靠栏数据源/开关通道 + 文件落盘）
 *
 * 路由：
 *   GET  /serenity/status            ?workspace=<路径>  → 状态（root/accVersion/safeModeOn/...）
 *   POST /serenity/status            { workspace, on }  → 切换安全模式（WebUI 专属头）
 *   POST /serenity/file-upload       { workspace?, name, data(base64) } → 文件写 _tmp/files_from_user/（client 专属）
 *
 * 经 ctx.webServer（webserver 服务，公开版由 httpServer 改名）注册；客户端与服务器同源，调用无信任围栏问题。
 */

import type { Context } from 'cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { extname, join } from 'node:path'
// 类型引用：拉入 webserver / session 包的 cordis 声明增强（ctx.webServer / ctx.sessions）；运行时擦除
import type {} from '@deepseek-ai/dsh-host-webserver'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { hostService, hostSessions } from '../host/access.js'
import { withRouteDisposal } from '../host/effect.js'
import { workspaceDirectoryOf, type HostWorkspaceRegistryLike } from '../host/workspace-path.js'
import { getStatus, setSafeMode } from './status.js'
import { environmentRoute } from './session-worktrees/route.js'
import { DEFAULT_SERENITY_CONFIG_PATHS, readTrajectorySubscriptions } from '../kernel/ccc.js'
import {
  parseTrajectoryCode, trajectoryDescOf, listActiveTrajectories,
  writeTrajectoryName, archiveSession, activeTrajectoryDirPath, createSession, sessionsRoot,
  listActiveTrajectoriesAsync, type TrajectorySummary,
} from '../trajectory/core.js'
import { readTrajectoryPins, readTrajectoryPinsAsync, setTrajectoryPinned } from '../trajectory/pins.js'
import { croRulePath, isCroEnabled } from '../cro/core.js'
import { hasTrajectoryPrompt, trajectoryPromptPath } from '../trajectory/prompt.js'
import { buildTrajectoryDetailAsync } from '../trajectory/detail.js'
import { readTrajectoryConstraintAt, readTrajectoryConstraintAtAsync } from '../trajectory/policy/profile.js'
import { hostAliveProbe } from '../trajectory/alive.js'
import { claimBinding, findTrajectoryHolding, readBindDeclaration } from '../trajectory/bind-file.js'
import { archiveCarrierSession } from '../trajectory/session-archive.js'
import { readSessionTitle } from '../trajectory/live.js'
import { listWakes } from '../wake/registry.js'
import { resolveWakeTarget } from '../wake/scheduler.js'
import { subscriptionStats, subscriptionEval } from '../trajectory/subscriptions.js'
// C2（CCC 发现面归一）：L1 单根解析 / L2 枚举一律问 ccc-roots（本文件不再自写上溯包裹）
import { cccRootForCwd, listCccs } from '../kernel/ccc-roots.js'
import { readAdvancedSettings, toWire, applyWirePatch, projectKnownWorkspaces } from '../kernel/config.js'
import { isoLocal, localFileStamp } from '../kernel/time.js'

const ROUTE_PATH = '/serenity/status' // 非 /api：/api 前缀由 connection 路由拥有
const FILE_UPLOAD_PATH = '/serenity/file-upload'
const CONFIG_PATH = '/serenity/config'
const CCCS_PATH = '/serenity/cccs'
const WEIXIN_PATH = '/serenity/weixin'
const EMAIL_PATH = '/serenity/email'
const SUBSCRIPTIONS_PATH = '/serenity/subscriptions'
/**
 * `/serenity/trajectories` —— 侧边栏双层行 + 右键轨迹详情的数据源（2026-12-13）。
 *
 * 🔴 **为什么必须有这个端点**（而不是让浏览器自己算）：
 *   ① 「哪条会话属于哪条轨迹」的真相源 = `current.dsh_session_bind`（**宿主侧 fs 事实**），
 *      浏览器读不到；
 *   ② 「这个会话在不在 CCC 里」的真相源 = `cccRootForCwd`（同上）；
 *   ③ 侧边栏同时列**多个工作区**的会话 ⇒ **必须逐条判归属**，
 *      ⛔ 不能用"当前会话属于哪个 CCC"当作全局闸门（那会把别的 CCC 的行一起装饰掉）。
 * ⇒ 服务端逐条解析、浏览器只渲染（与 `/serenity/status`、`/serenity/subscriptions` 同规格）。
 */
const TRAJECTORIES_PATH = '/serenity/trajectories'
/** `/serenity/trajectory-catalog` —— CCC 工作区的活跃轨迹清单（侧边栏轨迹主体视图的数据源）。 */
const TRAJECTORY_CATALOG_PATH = '/serenity/trajectory-catalog'
/** `/serenity/trajectory-detail` —— 轨迹详情面板的详情数据源（PROMPT.md / 绑定 / 约束 / 待唤醒）。 */
const TRAJECTORY_DETAIL_PATH = '/serenity/trajectory-detail'
/** `/serenity/trajectory-action` —— 轨迹级写动作（置顶/重命名/归档），侧边栏轨迹行右键菜单的服务端（2026-12-16）。 */
const TRAJECTORY_ACTION_PATH = '/serenity/trajectory-action'
/** 文件落盘目录（CCC 根相对；v1.24.1 粘贴任意文件自动落盘——agent 经 CCC 既有 MSM（pdf-extract/archive-extract 等）自主处理） */
export const FILE_UPLOAD_DIR = '_tmp/files_from_user'
/** 拒绝的可执行/危险扩展名（安全边界：不落盘可执行文件，防 agent 被诱导执行） */
const BLOCKED_FILE_EXTS = new Set([
  'exe', 'dll', 'msi', 'bat', 'cmd', 'ps1', 'com', 'scr', 'lnk', 'sh', 'vbs', 'bin', 'app', 'deb', 'rpm', 'jar',
])
const MAX_FILE_BYTES = 10 * 1024 * 1024 // 单文件 10MB 上限

/**
 * 文件名脱敏（路径逃逸 + 非法字符）：取 basename（去 / 与 \），剥离前导点/空，
 * 非法字符 → '-',限长。返回空则 'file'。
 */
export function sanitizeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? ''
  const cleaned = base
    .replace(/[<>:"|?*\u0000-\u001f]/g, '-')
    .replace(/^\.+/, '')
    .trim()
  if (cleaned === '') return 'file'
  return cleaned.slice(0, 100)
}

/**
 * 任意文件落盘核心逻辑（可测）：文件名校验 + 可执行扩展名拒绝 + base64 解码 +
 * 大小上限（10MB）→ 写 CCC 根 _tmp/files_from_user/<ts>-<rand>-<safeName>，返回相对路径。
 * 校验失败抛 Error（handler 转 400）。
 */
export function saveFileToTmp(root: string, fileName: string, data: string): string {
  if (typeof fileName !== 'string' || fileName.length === 0) {
    throw new Error('missing file name')
  }
  const ext = extname(fileName).slice(1).toLowerCase()
  if (ext !== '' && BLOCKED_FILE_EXTS.has(ext)) {
    throw new Error(`blocked executable file type: .${ext}`)
  }
  if (typeof data !== 'string' || data.length === 0) {
    throw new Error('missing file data')
  }
  const bytes = Buffer.from(data, 'base64')
  if (bytes.length === 0 || bytes.length > MAX_FILE_BYTES) {
    throw new Error(`file size out of range: ${bytes.length} bytes (max ${MAX_FILE_BYTES})`)
  }
  const dir = join(root, FILE_UPLOAD_DIR)
  mkdirSync(dir, { recursive: true })
  const safeName = sanitizeFileName(fileName)
  const filename = `${localFileStamp()}-${Math.random().toString(36).slice(2, 8)}-${safeName}`
  writeFileSync(join(dir, filename), bytes)
  return `${FILE_UPLOAD_DIR}/${filename}`
}

function readBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = ''
    req.on('data', (chunk: Buffer) => {
      data += chunk.toString('utf-8')
      if (data.length > maxBytes) {
        reject(new Error('body too large'))
        req.destroy()
      }
    })
    req.on('end', () => resolve(data))
    req.on('error', reject)
  })
}

function sendJson(res: ServerResponse, code: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(payload)
}

/**
 * 轨迹的**展示名**（v1.111.0）：`2026-10-23--butler--家庭容器治理管家` → `butler · 家庭容器治理管家`。
 *
 * 🔴 为什么要它（owner 原话：「功能正常，但太丑陋了 这怎么让人看得懂呢」）：
 *   面板是 420px 窄栏，而原始目录名 20+ 字符 ⇒ 被截断成 `2026-10-23--butler--家庭容器…`，
 *   用户看到的是**一串日期**，而身份信息（谁）被挤到看不见的地方。
 *   日期前缀是**排序/归档信息，不是身份** ⇒ 展示时让位。
 *
 * 判据：解析走 {@link parseTrajectoryCode} / {@link trajectoryDescOf} 两个**既有**函数
 *   —— 它们与 `create --id` 的写入侧同源（互逆）。⛔ 不在这里另写剥日期的正则：
 *   那会长出第二份会漂的实现（同 `resolveWorkspace` 那条纪律）。
 *
 * @param name 轨迹编码（`S142` / `butler`）**或** AGENT_SESSIONS 目录名（配置里两种都允许）
 * @returns 展示名；解析不出（不是目录名形态）⇒ **原样返回**（不吞信息，也不假装认识它）
 */
export function trajectoryLabel(name: string): string {
  const code = parseTrajectoryCode(name)
  if (code === null) return name // 已经是编码，或形态不认识 ⇒ 原样（⛔ 不猜）
  const desc = trajectoryDescOf(name)
  return desc === '' ? code : `${code} · ${desc}`
}

/**
 * WebUI 专属动作的来源判别（C4 块 C：此前 **9 处内联** `req.headers['x-serenity-ui'] !== '1'`）。
 *
 * ⚠️ 语义边界（勿误读为认证）：这是**客户端判别头**——任何本机能发 HTTP 的进程都可自带它
 * （无密钥、无签名、不校验来源，见现状取证 §② 面 A "认证与守卫"）。它区分的是
 * "WebUI 触发的动作"与"agent/curl 触发的动作"（如 safe-mode 不可由 agent 自行开关）。
 * 本 helper 只做**同一判据的归一**，不放宽也不收紧：判据、状态码、文案均由调用方给出。
 */
function senderIsWebUi(req: IncomingMessage): boolean {
  return req.headers['x-serenity-ui'] === '1'
}

/**
 * WebUI 闸门：非 WebUI 来源 → 回 403（文案由调用方给，**响应体逐字不变**）并返回 false。
 * 用法：`if (!requireWebUi(req, res, '<原文案>')) return`
 */
function requireWebUi(req: IncomingMessage, res: ServerResponse, message: string): boolean {
  if (senderIsWebUi(req)) return true
  sendJson(res, 403, { error: message })
  return false
}

interface StatusApiRegistration {
  configPaths?: string[]
  /** 轨迹清单变了（写动作落盘后）时唤醒 `serenityTrajectory/catalog` 流立刻重算。 */
  notifyCatalog?: () => void
}

/**
 * 从请求参数解析 workspace：sessionId → 会话 header.cwd；其次 workspace 参数；
 * 再次**唯一**的 CCC 会话 cwd；最后进程 cwd。
 *
 * 🔴🔴 **2026-10-18 修缺陷（owner 报「在别的 CCC 点开显示的还是 home-serenity 的信息」）**：
 * 旧实现第 ③ 步是「**遍历 live sessions 找第一个 CCC 会话的 cwd**」—— 那是**跨工作区猜测**：
 * 只要 sessionId 缺失或那条会话查不到（ACP/轨迹约束会话、尚未 materialize 的会话、远程访问），
 * 它就会**静默返回另一个 CCC 的路径**，于是面板把**别人的轨迹/技能/安全模式**当成你的显示出来。
 * 这比"显示未激活"危险得多 —— 用户会据此做判断（以为自己的 safe-mode 开着、以为那是自己的轨迹）。
 *
 * 修法与既有先例一致（`trajectory/rebuild.ts` 对"跨轨迹猜测"的裁决：**响亮失败优于静默接错**）：
 * **多个候选 ⇒ 不猜**。只有当 live sessions 里的 CCC 根**唯一**时才采用它
 * （那正是 v1.22.2 要救的场景：单 CCC 部署 + 远程访问缺 sessionId）；
 * 一旦出现**两个及以上**不同 CCC 根，就退回进程 cwd（→ 面板显示"未激活"），绝不挑一个顶替。
 *
 * @param sessionCwd sessionId 查到的会话 cwd（最权威）
 * @param workspaceParam 显式 workspace 参数
 * @param listCwds 枚举 live sessions 的 cwd（用于"唯一 CCC"兜底）
 * @param fallback 最后兜底（进程 cwd）
 */
export function resolveWorkspaceCore(
  sessionCwd: string | undefined,
  workspaceParam: string | undefined,
  listCwds: () => string[],
  fallback: string,
): string {
  if (sessionCwd) return sessionCwd
  if (workspaceParam) return workspaceParam
  // ③ **唯一** CCC 根才兜底；多候选一律不猜（见上方注释）
  const roots = new Set<string>()
  for (const cwd of listCwds()) {
    if (!cwd) continue
    const r = cccRootForCwd(cwd)
    if (r) roots.add(r)
  }
  if (roots.size === 1) return [...roots][0] as string
  return fallback
}

/**
 * 解析本次请求所属的 workspace。
 * 🔴 2026-10-18：导出给 `registerVoyageApi` 复用（航行页词表按当前 CCC 注入）——
 * **单一真相源**，⛔ 不让调用方另写一份"找 CCC"的逻辑。
 */
/**
 * 某个工作区**管着哪些会话** —— 只服务**旧客户端兼容档**（见端点里的 `legacyWsId` 段）。
 *
 * ⚠️ 它不是 v1.142.6 删掉的那个 `ownedSessionIdsOf` 复活：那个函数当时是**归属判据本身**，
 * 而"当前工作区"这个输入只能由客户端从 DOM 反推（那正是「又消失」的病根）。
 * 这里它只是**把旧参数翻译成 sessionId 列表**，最终判归属仍走
 * 「每条会话自己的 `header.cwd` 上溯 CCC 根」—— 判据没退化。
 *
 * @returns 该工作区管的会话 id；台账不可用 / 工作区不在台账 ⇒ `null`（= 无法判定）
 */
function sessionIdsOwnedByWorkspace(ctx: Context, workspace: string): string[] | null {
  if (!workspace) return null
  try {
    const registry = hostService<HostWorkspaceRegistryLike>(ctx, 'workspaceRegistry')
    const rows = registry?.list?.() ?? []
    const hit = rows.find((w) => workspaceDirectoryOf(registry, w) === workspace)
    if (hit === undefined) return null
    return [...(hit.sessionIds ?? [])]
  } catch {
    return null
  }
}

/**
 * 按宿主的**工作区 id** 取它的规范目录。取不到 ⇒ `undefined`（调用方回落既有链路）。
 *
 * 🔴 为什么需要这一档（v1.142.3，owner 裁 A144=① 之后的最后一环）：
 * v1.142.1 起客户端不传任何 workspace，服务端只能按「当前会话 cwd」兜底，
 * 而那个 cwd 恒是本会话所在工作区 ⇒ 用户把侧栏切到别的工作区也没用（真机第 4 格红的真因）。
 * 而侧栏的工作区行 DOM 里**有稳定的 `data-row-key="workspace:<uuid>"`**（实测 6 条全带）
 * ⇒ 客户端把 uuid 传上来 + `workspaceRegistry.get(id).path` 就能精确落在「用户此刻在哪个工作区」。
 *
 * ⛔ **不用工作区标题做键**：`WorkspaceEntity` 注释逐字
 * *Different canonical paths may share a display title* ⇒ 标题可改、可重名，改名后静默接错。
 */
export function pathOfWorkspaceId(ctx: Context, workspaceId: string): string | undefined {
  if (!workspaceId) return undefined
  try {
    const registry = hostService<HostWorkspaceRegistryLike>(ctx, 'workspaceRegistry')
    // ① 宿主有 get(id)（`WorkspaceRegistry` 逐字有，见 dsh-workspace 的 d.ts）
    const one = registry?.get?.(workspaceId)
    const byGet = workspaceDirectoryOf(registry, one)
    if (byGet !== undefined) return byGet
    // ② 回落：按 id 在 list() 里找（不同宿主版本形状可能不同，⛔ 不因此判死）
    const hit = (registry?.list?.() ?? []).find((w) => w.id === workspaceId)
    const byList = workspaceDirectoryOf(registry, hit)
    if (byList !== undefined) return byList
  } catch {
    /* 台账不可用 ⇒ 回落既有链路（与 ownedSessionIdsOf 的保守方向一致） */
  }
  return undefined
}

export function resolveWorkspace(
  ctx: Context,
  params: { sessionId?: string; workspace?: string; workspaceId?: string },
): string {
  // ① **workspaceId 优先**：它精确指向"用户此刻在哪个工作区"，是唯一能区分多工作区的信号
  if (params.workspaceId) {
    const byId = pathOfWorkspaceId(ctx, params.workspaceId)
    if (byId !== undefined) return byId
  }
  let sessionCwd: string | undefined
  if (params.sessionId) {
    const session = hostSessions(ctx)?.get?.(params.sessionId as SessionId)
    sessionCwd = session?.header?.cwd
  }
  let listCwds: () => string[] = () => []
  try {
    const sessions = hostSessions(ctx)
    if (typeof sessions?.list === 'function') {
      listCwds = () => sessions.list!().map((s) => s.header?.cwd ?? '').filter(Boolean)
    }
  } catch {
    /* 遍历失败 → 空列表 */
  }
  return resolveWorkspaceCore(sessionCwd, params.workspace, listCwds, process.cwd())
}

/**
 * 该 CCC 根下全部活跃轨迹的描述行。
 *
 * 单一构造点：`/serenity/trajectories`（按会话取值）与 `/serenity/trajectory-catalog`（按工作区取全量）
 * 共用同一份信号逻辑，避免两边各自演化。字段口径与原 `/serenity/trajectories` 逐条一致。
 */
export interface TrajectoryCatalogEntry {
  dirName: string
  code: string
  name: string
  carrierSessionId: string | null
  carrierAlive: boolean | null
  ageDays: number
  hasSessionMd: boolean
  nextWakeAt?: string | null
  pendingWakes?: number
  cro: boolean
  hasPrompt: boolean
  resident: boolean
  model?: string
  /** 轨迹级置顶（`.trajectory-pins.json`；与宿主的 session pin 是两套） */
  pinned: boolean
}

interface TrajectoryCatalogFacts {
  name: string
  resident: boolean
  model?: string
  cro: boolean
  hasPrompt: boolean
}

function collectWakesByDir(root: string): { wakesByDir: Map<string, string[]>; wakeOk: boolean } {
  const wakesByDir = new Map<string, string[]>()
  let wakeOk = true
  try {
    const { entries } = listWakes(root, { pendingOnly: true })
    for (const e of entries) {
      const dir = resolveWakeTarget(root, e.target)?.dirName
      if (dir === undefined) continue
      const list = wakesByDir.get(dir) ?? []
      list.push(e.at)
      wakesByDir.set(dir, list)
    }
  } catch {
    /* 读不到注册表 ⇒ 该维作废（omit 字段），⛔ 不冒充成"没有唤醒" */
    wakeOk = false
  }
  return { wakesByDir, wakeOk }
}

function buildCatalogEntry(
  t: TrajectorySummary,
  facts: TrajectoryCatalogFacts,
  pins: ReadonlySet<string>,
  wakesByDir: Map<string, string[]>,
  wakeOk: boolean,
): TrajectoryCatalogEntry {
  const at = wakesByDir.get(t.dirName)
  const nextWakeAt = at === undefined || at.length === 0
    ? null
    : [...at].sort((a, b) => Date.parse(a) - Date.parse(b))[0]!
  return {
    dirName: t.dirName,
    code: t.sessionId === '' ? t.dirName : t.sessionId,
    name: facts.name,
    carrierSessionId: t.carrierSessionId,
    carrierAlive: t.carrierAlive,
    ageDays: t.ageDays,
    hasSessionMd: t.hasSessionMd,
    cro: facts.cro,
    hasPrompt: facts.hasPrompt,
    resident: facts.resident,
    pinned: pins.has(t.dirName),
    ...(facts.model !== undefined ? { model: facts.model } : {}),
    ...(wakeOk ? { nextWakeAt, pendingWakes: at?.length ?? 0 } : {}),
  }
}

async function isCroEnabledAsync(root: string, dirName: string): Promise<boolean> {
  try {
    await access(croRulePath(root, dirName))
    return true
  } catch {
    return false
  }
}

async function hasTrajectoryPromptAsync(root: string, dirName: string): Promise<boolean> {
  try {
    await access(trajectoryPromptPath(root, dirName))
    return true
  } catch {
    return false
  }
}

export function describeActiveTrajectories(root: string, ctx: Context): TrajectoryCatalogEntry[] {
  const alive = hostAliveProbe(ctx, root)
  const pins = new Set(readTrajectoryPins(root))
  const { wakesByDir, wakeOk } = collectWakesByDir(root)
  return listActiveTrajectories(root, alive).map((t) => {
    let resident = false
    let model: string | undefined
    try {
      const prof = readTrajectoryConstraintAt(join(root, 'AGENT_SESSIONS', t.dirName), root)
      resident = prof?.resident?.serves !== undefined
      if (prof?.model !== undefined) model = prof.model
    } catch {
      /* 约束文件读不到 ⇒ 两项按"没有"报 */
    }
    return buildCatalogEntry(t, {
      name: t.name,
      cro: isCroEnabled(root, t.dirName),
      hasPrompt: hasTrajectoryPrompt(root, t.dirName),
      resident,
      ...(model !== undefined ? { model } : {}),
    }, pins, wakesByDir, wakeOk)
  })
}

export async function describeActiveTrajectoriesAsync(
  root: string,
  ctx: Context,
): Promise<TrajectoryCatalogEntry[]> {
  const alive = hostAliveProbe(ctx, root)
  const pins = new Set(await readTrajectoryPinsAsync(root))
  const { wakesByDir, wakeOk } = collectWakesByDir(root)
  const summaries = await listActiveTrajectoriesAsync(root, alive)
  const out: TrajectoryCatalogEntry[] = []
  for (const t of summaries) {
    let resident = false
    let model: string | undefined
    try {
      const prof = await readTrajectoryConstraintAtAsync(join(root, 'AGENT_SESSIONS', t.dirName), root)
      resident = prof?.resident?.serves !== undefined
      if (prof?.model !== undefined) model = prof.model
    } catch {
      /* 约束文件读不到 ⇒ 两项按"没有"报 */
    }
    out.push(buildCatalogEntry(t, {
      name: t.name,
      cro: await isCroEnabledAsync(root, t.dirName),
      hasPrompt: await hasTrajectoryPromptAsync(root, t.dirName),
      resident,
      ...(model !== undefined ? { model } : {}),
    }, pins, wakesByDir, wakeOk))
  }
  return out
}

/**
 * 「创建并绑定轨迹」：普通会话行右键触发 —— 建 `AGENT_SESSIONS/<日期>--<码>--<描述>/`
 * 并把该会话写成它的当前载体（`current.dsh_session_bind`，唯一写入口 = `claimBinding`）。
 * 建目录用 `createSession`（码分配/重码守卫的唯一实现），不另写一套命名。
 * @param ctx - 插件上下文（读宿主会话）。
 * @param root - 已校验的 CCC 根。
 * @param body - 请求体：`sessionId` 必填；`desc` 缺省用会话标题。
 * @returns HTTP 状态码与响应体（成功 `{ ok:true, dirName, name }`）。
 */
async function createAndBindTrajectory(
  ctx: Context,
  root: string,
  body: { sessionId?: unknown; desc?: unknown },
): Promise<{ status: number; payload: Record<string, unknown> }> {
  const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
  if (sessionId === '') return { status: 400, payload: { error: 'createAndBind requires sessionId' } }
  const session = hostSessions(ctx)?.get?.(sessionId as SessionId)
  const liveCwd = session?.header?.cwd
  let cwd: string | undefined = typeof liveCwd === 'string' && liveCwd !== '' ? liveCwd : undefined
  // 归属是磁盘事实（D14）：今晨真机 404 的正是「有持久化日志、不在进程内」的老会话 ——
  // ⛔ 只认 live 会让 32 条会话里 26 条老载体都点不动。持久化层读不到才判「不存在」。
  if (cwd === undefined) {
    try {
      const sp = hostService<{ list?: () => Promise<Array<{ header?: { id?: string; cwd?: string } }>> }>(
        ctx,
        'sessionPersistence',
      )
      const hit = ((await sp?.list?.()) ?? []).find(snap => snap?.header?.id === sessionId)
      const persistedCwd = hit?.header?.cwd
      if (typeof persistedCwd === 'string' && persistedCwd !== '') cwd = persistedCwd
    } catch {
      /* 持久化不可用 ⇒ 回落 live（降级，⛔ 不是"会话不存在"） */
    }
  }
  if (cwd === undefined) {
    return { status: 404, payload: { error: `session not found: ${sessionId}` } }
  }
  if (cccRootForCwd(cwd) !== root) {
    return { status: 400, payload: { error: `session ${sessionId} is not in CCC root ${root}` } }
  }
  const sessionsDir = sessionsRoot(root)
  const holder = findTrajectoryHolding(sessionsDir, sessionId)
  if (holder !== null) {
    return {
      status: 409,
      payload: { error: `session ${sessionId} is already bound to ${holder}`, code: 'SESSION_TAKEN', dirName: holder },
    }
  }
  const requested = typeof body.desc === 'string' ? body.desc.trim() : ''
  // 标题只在 live 会话的事件日志里（⛔ 不在列表条目上）⇒ 老会话取不到，desc 由调用方给
  const title = session == null ? '' : (readSessionTitle(session) ?? '')
  const desc = (requested !== '' ? requested : title).slice(0, 120)
  const label = desc !== '' ? desc : `会话 ${sessionId.slice(0, 8)}`
  let created: ReturnType<typeof createSession>
  try {
    created = createSession({ root, desc: label, dryRun: false })
  } catch (error) {
    return { status: 400, payload: { error: error instanceof Error ? error.message : String(error) } }
  }
  const claimed = claimBinding(
    sessionsDir,
    created.dirName,
    { sessionId, at: Date.now(), action: 'create', note: 'created and bound from the sidebar' },
    { alive: hostAliveProbe(ctx, root) },
  )
  if (!claimed.ok) {
    try {
      rmSync(created.sessionPath, { recursive: true, force: true })
    } catch {
      /* 回滚失败不改判定：绑定本身已被拒 */
    }
    return { status: 409, payload: { error: claimed.detail, code: claimed.code } }
  }
  return { status: 200, payload: { ok: true, action: 'createAndBind', dirName: created.dirName, name: label } }
}

export function registerStatusApi(ctx: Context, opts: StatusApiRegistration = {}): void {
  const configPaths = opts.configPaths ?? DEFAULT_SERENITY_CONFIG_PATHS
  const notifyCatalog = opts.notifyCatalog ?? (() => {})

  // 🔴 2026-11-24 真机事故修复：本函数注册 9 条路由，此前**全部丢弃 disposer**
  //    ⇒ 插件卸下时无人摘除，同进程再装配即撞宿主那条 duplicate route throw（整份插件判失败）。
  //    修法 = 经 withRouteDisposal 转发，路由定义一字未改。见 host/effect.ts 的成因全文。
  const webServer = withRouteDisposal(ctx, 'serenity status api routes', ctx.webServer)

  // /serenity/session-worktrees：会话环境卡片（轨迹/容器/工作树/工单/时间线）的只读采集路由。
  webServer.register(environmentRoute({
    service: <T>(name: string) => hostService<T>(ctx, name),
    sessions: () => hostSessions(ctx),
    rootFor: (cwd: string) => cccRootForCwd(cwd),
    workspacePath: (workspaceId: string) => pathOfWorkspaceId(ctx, workspaceId),
    webUiAllowed: (req: IncomingMessage, res: ServerResponse) =>
      requireWebUi(req, res, '环境信息仅限 WebUI（client 专用）'),
  }, () => ({})))

  // 🔴 2026-10-14：`GET /serenity/cheap-workers` 已随 background 模式一并退场 ——
  // 它是**进度文件**的读口，而进度文件只由 background 写；该模式删除后永不会有生产者。
  // 🔴 2026-10-28：cheap-worker 工具本体也整条下线 ⇒ 这条路的两个端点都**永远不会有消费者**。
  // ⇒ 路由与 `listActiveCheapWorkers()` 同批删除（不留"永远返回空表"的死端点）。

  // /serenity/file-upload：任意文件落盘（v1.24.1——粘贴非图片文件自动存
  // _tmp/files_from_user/，agent 经 CCC 既有 MSM（pdf-extract/archive-extract 等）自主处理）。
  // client 专属（x-serenity-ui 头）；可执行扩展名拒绝 + 10MB 上限 + CCC 根内写入。
  webServer.register({
    kind: 'exact',
    path: FILE_UPLOAD_PATH,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      try {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'method not allowed' })
          return
        }
        if (!requireWebUi(req, res, '文件落盘仅限 WebUI（client 专用）')) return
        const raw = await readBody(req, 20 * 1024 * 1024)
        const body = JSON.parse(raw) as { sessionId?: string; workspace?: string; name?: string; data?: string }
        const workspace = resolveWorkspace(ctx, { sessionId: body.sessionId, workspace: body.workspace })
        const root = cccRootForCwd(workspace)
        if (!root) {
          sendJson(res, 404, { error: `no CCC found from workspace: ${workspace}` })
          return
        }
        const path = saveFileToTmp(root, body.name ?? '', body.data ?? '')
        sendJson(res, 200, { path })
      } catch (err: any) {
        sendJson(res, 400, { error: err.message ?? String(err) })
      }
    },
  })

  webServer.register({
    kind: 'exact',
    path: ROUTE_PATH,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      try {
        if (req.method === 'GET') {
          const url = new URL(req.url ?? '/', 'http://127.0.0.1')
          const workspace = resolveWorkspace(ctx, { sessionId: url.searchParams.get('sessionId') ?? undefined, workspace: url.searchParams.get('workspace') ?? undefined })
          // 🔴 2026-12-13：把**唯一判活入口** `hostAliveProbe(ctx)` 传进去 ——
          //    侧边栏双层行要显示「在跑 / 空闲 / 未知」三态，靠的就是轨迹项的
          //    `carrierAlive`。⛔ 不在这里另判"文件在不在"（那会长出第二份会漂的判据）。
          const status = getStatus(workspace, configPaths, hostAliveProbe(ctx))
          // P2-7：附加 codeRuntime 装配态（WebUI 停靠栏可显示 PTC/Code Mode 是否可用）
          const runtime = ctx.get('codeRuntime') as { language?: string; isolation?: string } | undefined
          sendJson(res, 200, {
            ...status,
            ...runtime === undefined ? { codeRuntime: null } : { codeRuntime: { language: runtime.language, isolation: runtime.isolation } },
          })
          return
        }
        if (req.method === 'POST') {
          // safe-mode 是用户能力：POST 需 WebUI 专属头，agent 工具/curl 无法自行开关
          if (!requireWebUi(req, res, 'safe-mode 切换仅限 WebUI（agent 不可自行开关）')) return
          const raw = await readBody(req, 64 * 1024)
          const body = JSON.parse(raw) as { sessionId?: string; workspace?: string; on?: boolean }
          const workspace = resolveWorkspace(ctx, { sessionId: body.sessionId, workspace: body.workspace })
          const root = cccRootForCwd(workspace)
          if (!root) {
            sendJson(res, 404, { error: `no CCC found from workspace: ${workspace}` })
            return
          }
          const on = body.on === true
          const result = setSafeMode(root, on)
          sendJson(res, 200, { ...getStatus(workspace, configPaths), ...result })
          return
        }
        sendJson(res, 405, { error: 'method not allowed' })
      } catch (err: any) {
        sendJson(res, 400, { error: err.message ?? String(err) })
      }
    },
  })

  // /serenity/config：plugin 全局配置读写（v1.21 面板数据源；v1.22 全局化——
  // 归属原则：账号密码/gateway 监听是 plugin 级能力，存 ~/.dsh/serenity-hooks.json，
  // 不依赖任何具体 CCC。client 专属头）
  // GET  → wire 形态（密码 hash 永不返回；accounts 只含 id/user/hasPassword）
  // PUT  → wire patch 应用（新账号必须带 pass；既有账号 pass 空=保留原 hash）
  webServer.register({
    kind: 'exact',
    path: CONFIG_PATH,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      try {
        if (!requireWebUi(req, res, '高级设定仅限 WebUI（client 专用）')) return
        if (req.method === 'GET') {
          // v1.28.0 适配 0.1.2-rc.1 A2 方案 A′：响应附 knownWorkspaces（host workspaceRegistry
          // 投影 + 白名单过滤）——rc.1 workspace.list unary 删除，AccountsEditor 白名单下拉
          // 数据源改走 gateway 自有配置接口，零 WS 介入。
          const settings = readAdvancedSettings()
          let known: Array<{ path: string; title: string }> = []
          try {
            const registry = hostService<HostWorkspaceRegistryLike>(ctx, 'workspaceRegistry')
            const rows = (registry?.list?.() ?? []).map((w) => ({
              path: workspaceDirectoryOf(registry, w),
              title: w.title,
            }))
            known = projectKnownWorkspaces(rows, settings.gateway.workspaces)
          } catch {
            /* workspace 服务不可用 → 空列表（面板显示"暂无可选工作区"） */
          }
          sendJson(res, 200, { config: toWire(settings), knownWorkspaces: known })
          return
        }
        if (req.method === 'PUT') {
          const raw = await readBody(req, 128 * 1024)
          const body = JSON.parse(raw) as { config?: Partial<ReturnType<typeof toWire>> }
          const saved = applyWirePatch(body.config ?? {})
          // 通知 gateway 重建（第二监听器配置/账号变化后立即生效）
          try {
            (ctx as unknown as { emit?: (name: string, payload?: unknown) => void }).emit?.('serenity/config-updated')
          } catch {
            /* 事件通知失败不影响保存结果 */
          }
          sendJson(res, 200, { config: toWire(saved) })
          return
        }
        sendJson(res, 405, { error: 'method not allowed' })
      } catch (err: any) {
        sendJson(res, 400, { error: err.message ?? String(err) })
      }
    },
  })

  // /serenity/cccs：候选认知容器列表（v1.26.2；**原**为设置面板「开放容器」白名单选择的数据源——
  // 该面板区已随面 E 退役，2026-10-15；本端点本身保留，仍是 CCC 枚举的只读口）
  // 只读；与 轨迹约束调试页/微信桥**同一** listCccs——工作区注册表 ∪ 持久化会话 ∪ live）
  webServer.register({
    kind: 'exact',
    path: CCCS_PATH,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      try {
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: 'method not allowed' })
          return
        }
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        const workspace = resolveWorkspace(ctx, { sessionId: url.searchParams.get('sessionId') ?? undefined, workspace: url.searchParams.get('workspace') ?? undefined })
        const root = cccRootForCwd(workspace) ?? ''
        // C2：枚举归 ccc-roots（不再绕 trajectory-debug.js 加载整条 轨迹约束链）；
        // CccEntry 带 name + roles ⇒ 面板选择器需要的字段齐备（与旧 discoverCccs 输出同形）。
        const cccs = await listCccs(ctx, { defaultRoot: root, withRoles: true })
        sendJson(res, 200, { cccs })
      } catch (err: any) {
        sendJson(res, 400, { error: err.message ?? String(err) })
      }
    },
  })

  // /serenity/trajectories?workspace=<路径>：侧边栏双层行的**只读**数据源（2026-12-13）
  //
  // 返回**逐会话**的归属解析结果：`{ sessionId, code, name, dirName, carrierAlive, ageDays, hasSessionMd }`。
  // 🔴 `workspace` 为空 ⇒ 返回 `{ root: null, sessions: [] }`（**不在 CCC ⇒ 一条都不装饰**）。
  // 🔴 这是「只对 CCC 工作空间生效」的**服务端闸门**：判定用既有的 `cccRootForCwd`，
  //    ⛔ 不让浏览器自己拼路径（它会猜错 symlink / 相对路径 / 大小写）。
  webServer.register({
    kind: 'exact',
    path: TRAJECTORIES_PATH,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      try {
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: 'method not allowed' })
          return
        }
        /**
         * 🔴🔴 **v1.142.6 架构重做：归属判定按「会话自己的身份」，⛔ 不再按「当前展开了哪个工作区」**
         *
         * 旧设计（v1.142.0~.5）要客户端从侧栏 DOM 的 `aria-expanded` 反推"用户此刻在哪个工作区"
         * 再传上来。那条路有三个结构性毛病，全部在真机上咬过人：
         *  ① 宿主每重渲染一次会话列表（时间戳「5 分钟」→「刚刚」）都会重写 `aria-expanded`，
         *     中间存在 0 / 2 个展开的**瞬时窗口** ⇒ 一次坏采样就答 `root:null` ⇒ 整屏装饰被撤。
         *  ② `root:null` 同时代表「这不是 CCC 工作区」与「我没采到」，客户端**分不开**。
         *  ③ 它让浏览器承担**判定**职责 —— 而归属本来就只有服务端知道（`cccRootForCwd`）。
         *
         * 新设计：**每个会话自己就有 `header.cwd`**，`cccRootForCwd(cwd)` 就能判它属于哪个 CCC。
         * 于是客户端**不需要知道任何工作区信息**，它只问"这些 sessionId 里哪些是轨迹载体"。
         * ⇒ 客户端退回纯渲染层；「只对 CCC 生效」这条硬规矩**在服务端逐条成立**，
         *   而且**与用户的展开/折叠状态完全无关**。
         *
         * 判据：行的归属 = 它自己的 cwd 上溯出的 CCC 根，⛔ 不是"用户此刻看着哪个分组"。
         */
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        const idsParam = url.searchParams.get('sessionIds') ?? ''
        const wanted = idsParam.split(',').map((s: string) => s.trim()).filter((s: string) => s !== '')

        /**
         * 🔴🔴 **v1.142.8 兼容档：旧客户端仍在用 `?workspaceId=` / `?workspace=` 打这个端点。**
         *
         * 真机事实（2026-12-13 14:5x，owner 报「完全没好」）：v1.142.6 把这个入口**整个删掉**了，
         * 而浏览器子资源走 HTTP 缓存 ⇒ owner 那次 `F5` 之后**加载的仍是旧 bundle**，
         * 旧 bundle 发 `?workspaceId=<uuid>` ⇒ 新端点只认真 `sessionIds` ⇒ 答 `root:null`
         * ⇒ **客户端一条都不装饰**。实测三档同一页面：
         *   `?workspaceId=<uuid>` ⇒ root:null / 0 条     （旧客户端，坏）
         *   无 query                ⇒ root:null / 0 条      （旧客户端，坏）
         *   `?sessionIds=<id>`      ⇒ root 有值 / 正常     （新客户端，好）
         *
         * ⇒ **删旧入口等于让在途页面变成废物**。兼容档不是"留旧实现"，而是把旧参数
         * **翻译成新判据**：`?workspaceId=` ⇒ 该工作区路径 ⇒ `ownedSessionIdsOfWorkspace`
         * 拿到它管的会话 ⇒ 再走同一条「按会话身份判归属」的链路。
         * ⚠️ 它只服务"还开着的旧页面"，新客户端不会走这里；一旦确认无人使用即可再删。
         */
        const legacyWsId = url.searchParams.get('workspaceId') ?? undefined
        const legacyWsPath = url.searchParams.get('workspace') ?? undefined
        if (wanted.length === 0 && (legacyWsId !== undefined || legacyWsPath !== undefined)) {
          const wsPath = legacyWsId !== undefined ? pathOfWorkspaceId(ctx, legacyWsId) : legacyWsPath
          const legacyIds = wsPath === undefined ? null : sessionIdsOwnedByWorkspace(ctx, wsPath)
          if (legacyIds === null) {
            // 判不出这个工作区管着谁 ⇒ 无法判定，⛔ 不冒充"不在 CCC"
            sendJson(res, 200, { root: null, sessions: [], reason: 'multi-root' })
            return
          }
          wanted.push(...legacyIds)
        }

        // 客户端把侧栏现存的会话行 id 一次报上来；空 ⇒ 没行可装饰（不是"不在 CCC"）
        if (wanted.length === 0) {
          sendJson(res, 200, { root: null, sessions: [] })
          return
        }
        /**
         * 🔴🔴 **v1.142.9 修：归属判定改从「持久化会话头」取 cwd，⛔ 不再只查进程内对象。**
         *
         * 真机缺陷（2026-12-13 16:1x，owner 截图「部分有部分没」）：旧 `relOf` 用
         * `sessions.get(id).header.cwd`，而 `get` **只查进程内对象**。于是——
         *
         *   ① 轨迹载体**允许不在跑**（`carrierAlive:false` 就是「空闲」态，面板专为它画 `◦`）；
         *   ② 但只要它此刻不在内存里，`get` 就返回 `undefined` ⇒ `null` ⇒ 不进任何分组
         *      ⇒ 客户端那行查不到轨迹 ⇒ **不装饰，且没有任何错误信号**。
         *
         * 实测（本机）：把侧栏现存的一批载体 id 一次打给这个端点，**只回答其中 live 的几个** ——
         * 恰好等于 `dashboard diag` 的 live 会话集合。有 bind ＋ 磁盘日志、只是不在内存的
         * 载体**全部被静默跳过**（去标识化：不写具体角色名／会话 id）。
         *
         * ⇒ **归属是磁盘事实，不是运行时状态**：`sessionPersistence.list()` 从持久化层读
         * 全部会话头（宿主启动时正是用它建 `workspaceRegistry` 的索引），进程内查询只作补充。
         * 判据：**「这个事实在我重启宿主之后还成立吗」** —— 成立的是磁盘层。
         *
         * ⚠️ 三处都取不到 ⇒ `null`（不在 CCC）。这与「读不到」在响应里**仍然同形**，
         *    所以下面单独给出 `unresolved` 计数，让「读不到」在界面外可被判读。
         */
        const persistedCwd = new Map<string, string>()
        try {
          const sp = hostService<{ list?: () => Promise<Array<{ header?: { id?: string; cwd?: string } }>> }>(
            ctx,
            'sessionPersistence',
          )
          for (const snap of (await sp?.list?.()) ?? []) {
            const id = snap?.header?.id
            const cwd = snap?.header?.cwd
            if (typeof id === 'string' && typeof cwd === 'string' && cwd !== '') persistedCwd.set(id, cwd)
          }
        } catch {
          /* 持久化不可用 ⇒ 回落 live（降级，⛔ 不是"不在 CCC"） */
        }
        /**
         * sessionId → 它自己所属的 CCC 根。
         * @returns `{cwd, root}`；`root:null` = **确定**不属于任何 CCC；
         *   `undefined` = **读不到这个会话的 cwd**（与"不在 CCC"是两件事）
         */
        const relOf = (sessionId: string): { cwd: string; root: string | null } | undefined => {
          // ① 持久化层（覆盖全部历史会话，⛔ 不要求进程内 live）
          let cwd = persistedCwd.get(sessionId)
          // ② 回落：进程内 live（持久化缺这条时仍有机会；双源比单源好）
          if (cwd === undefined) {
            const session = hostSessions(ctx)?.get?.(sessionId as SessionId)
            const live = session?.header?.cwd
            if (typeof live === 'string' && live !== '') cwd = live
          }
          if (cwd === undefined) return undefined
          return { cwd, root: cccRootForCwd(cwd) }
        }
        /**
         * 🔴🔴 **v1.142.8：逐会话判定 ＋ 按 CCC 分组，⛔ 不再「整个请求只服务一个根」。**
         *
         * 旧实现只要发现两个不同 CCC 根就答 `reason:'multi-root'`、`root:null` ⇒ **一条都不装饰**。
         * 而 owner 的侧栏**同时展开多个 CCC**（本机实测：多个 CCC 分组同时可见），
         * 那几家的会话行都在 DOM 里 ⇒ 一次请求必然带多个根 ⇒ **整屏失去装饰**。
         * 真机原话：「别的 CCC 我不激活就没效果」—— 一句话点出这是形状错，不是某个 CCC 的特例。
         *
         * 错在设计的形状：我把"归属"当成**请求级**的一个值，而它本来就该是**行级**的。
         * ⇒ 现在按会话逐条判根、把结果**分组**返回；每一行只看**它自己那组**。
         * 「只对 CCC 生效」仍然逐条成立（非 CCC 的行根本不出现在任何组里）。
         */
        const wantedSet = new Set(wanted)
        const byRoot = new Map<string, typeof wanted>()
        /** 报上来的行里，**读不到 cwd** 的条数（既不是"在 CCC"也不是"不在 CCC"） */
        const unresolved: string[] = []
        /** 有 cwd 但不在任何 CCC 里（确定性否定） */
        let outside = 0
        for (const sid of wantedSet) {
          const rel = relOf(sid)
          if (rel === undefined) {
            unresolved.push(sid)
            continue
          }
          if (rel.root === null) {
            outside++
            continue
          }
          const list = byRoot.get(rel.root) ?? []
          list.push(sid)
          byRoot.set(rel.root, list)
        }
        if (byRoot.size === 0) {
          // 这些行**逐条都不是 CCC 会话** ⇒ 确定性否定（客户端可以干净退回）。
          // 🔴 `unresolved` 非空时，这个"空"里混着「读不到」⇒ 一次性把两件事分开报出来，
          //    否则这一响应与"确实不在 CCC"在客户端完全同形（v1.142.5 修过网络层，这里是对象层）。
          sendJson(res, 200, {
            root: null,
            sessions: [],
            groups: [],
            ...(unresolved.length > 0 ? { unresolved, outside } : {}),
          })
          return
        }
        const groups: Array<{ root: string; sessions: unknown[] }> = []
        for (const [root, ids] of byRoot) {
          const owned = new Set(ids)
          const sessions = (await describeActiveTrajectoriesAsync(root, ctx))
            .filter((t) => t.carrierSessionId !== null && owned.has(t.carrierSessionId))
            .map((t) => ({
              sessionId: t.carrierSessionId,
              code: t.code,
              name: t.name,
              dirName: t.dirName,
              carrierAlive: t.carrierAlive,
              ageDays: t.ageDays,
              hasSessionMd: t.hasSessionMd,
              ...(t.nextWakeAt === undefined ? {} : { nextWakeAt: t.nextWakeAt }),
              ...(t.pendingWakes === undefined ? {} : { pendingWakes: t.pendingWakes }),
              cro: t.cro,
              hasPrompt: t.hasPrompt,
              resident: t.resident,
              ...(t.model === undefined ? {} : { model: t.model }),
            }))
          groups.push({ root, sessions })
        }
        // `root` / `sessions` 两格保留给**旧客户端**（它们只认平铺形状）；
        // 多组时它们是不完整的，所以新客户端一律读 `groups`。
        const flat = groups.flatMap((g) => g.sessions)
        sendJson(res, 200, {
          root: groups.length === 1 ? groups[0]!.root : null,
          sessions: flat,
          groups,
          ...(unresolved.length > 0 ? { unresolved, outside } : {}),
        })
      } catch (err: any) {
        sendJson(res, 400, { error: err.message ?? String(err) })
      }
    },
  })

  // /serenity/trajectory-catalog?workspace=<path>|workspaceId=<id>：
  // 侧边栏「轨迹主体」视图的只读数据源 —— 按工作区路径解析 CCC 根，返回该 CCC 全部活跃轨迹
  // （含尚无载体的轨迹）。归属判定在服务端，客户端只渲染；非 CCC 工作区 ⇒ `{root:null, trajectories:[]}`。
  webServer.register({
    kind: 'exact',
    path: TRAJECTORY_CATALOG_PATH,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      try {
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: 'method not allowed' })
          return
        }
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        const workspaceId = url.searchParams.get('workspaceId') ?? undefined
        const workspacePath = workspaceId !== undefined && workspaceId !== ''
          ? pathOfWorkspaceId(ctx, workspaceId)
          : url.searchParams.get('workspace') ?? undefined
        const root = workspacePath === undefined || workspacePath === ''
          ? null
          : cccRootForCwd(workspacePath)
        if (root === null) {
          sendJson(res, 200, { root: null, trajectories: [] })
          return
        }
        sendJson(res, 200, { root, trajectories: await describeActiveTrajectoriesAsync(root, ctx) })
      } catch (err: any) {
        sendJson(res, 400, { error: err.message ?? String(err) })
      }
    },
  })

  // /serenity/trajectory-detail?workspace=<path>|workspaceId=<id>&dirName=<目录名>：
  // 「查看轨迹详情」面板的只读详情（2026-12-20，owner 令：支持看 PROMPT.md＋更详情）。
  webServer.register({
    kind: 'exact',
    path: TRAJECTORY_DETAIL_PATH,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      try {
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: 'method not allowed' })
          return
        }
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        const workspaceId = url.searchParams.get('workspaceId') ?? undefined
        const workspacePath = workspaceId !== undefined && workspaceId !== ''
          ? pathOfWorkspaceId(ctx, workspaceId)
          : url.searchParams.get('workspace') ?? undefined
        const root = workspacePath === undefined || workspacePath === ''
          ? null
          : cccRootForCwd(workspacePath)
        if (root === null) {
          sendJson(res, 404, { error: `not a CCC workspace: ${workspacePath ?? ''}` })
          return
        }
        const dirName = url.searchParams.get('dirName') ?? ''
        const detail = await buildTrajectoryDetailAsync(root, dirName)
        if (detail === null) {
          sendJson(res, 404, { error: `trajectory not found in active list: ${dirName}` })
          return
        }
        sendJson(res, 200, detail)
      } catch (err: any) {
        sendJson(res, 400, { error: err.message ?? String(err) })
      }
    },
  })

  // /serenity/trajectory-action：轨迹级写动作（置顶/取消置顶/重命名/归档）—— 轨迹行右键菜单的服务端（2026-12-16）。
  //
  // 闸门三条：只收 WebUI 客户端（`x-serenity-ui`，与 file-upload 同规格）；root 必须是真 CCC 根
  // （`cccRootForCwd(root) === root`）；dirName 必须是活跃轨迹目录名（无路径分隔、非 `_`/`.` 前缀、
  // 真实存在）。动作集合封闭四值。归档 = 单向移入 `_archived/`，随后清掉它的置顶记录。
  webServer.register({
    kind: 'exact',
    path: TRAJECTORY_ACTION_PATH,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      try {
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'method not allowed' })
          return
        }
        if (!requireWebUi(req, res, '轨迹动作仅限 WebUI（client 专用）')) return
        const raw = await readBody(req, 64 * 1024)
        let body: {
          root?: unknown; dirName?: unknown; action?: unknown; name?: unknown
          sessionId?: unknown; desc?: unknown
        }
        try {
          body = JSON.parse(raw) as typeof body
        } catch {
          sendJson(res, 400, { error: 'invalid JSON body' })
          return
        }
        const root = typeof body.root === 'string' ? body.root : ''
        if (root === '' || cccRootForCwd(root) !== root) {
          sendJson(res, 400, { error: `not a CCC root: ${root}` })
          return
        }
        const action = typeof body.action === 'string' ? body.action : ''
        if (action === 'createAndBind') {
          const outcome = await createAndBindTrajectory(ctx, root, body)
          if (outcome.status === 200) notifyCatalog()
          sendJson(res, outcome.status, outcome.payload)
          return
        }
        const dirName = typeof body.dirName === 'string' ? body.dirName : ''
        if (activeTrajectoryDirPath(root, dirName) === null) {
          sendJson(res, 404, { error: `trajectory not found in active list: ${dirName}` })
          return
        }
        switch (action) {
          case 'pin':
            setTrajectoryPinned(root, dirName, true)
            break
          case 'unpin':
            setTrajectoryPinned(root, dirName, false)
            break
          case 'rename': {
            const name = writeTrajectoryName(root, dirName, typeof body.name === 'string' ? body.name : '')
            notifyCatalog()
            sendJson(res, 200, { ok: true, action, dirName, name })
            return
          }
          case 'archive': {
            const carrierSessionId = readBindDeclaration(join(sessionsRoot(root), dirName))?.sessionId ?? null
            const result = archiveSession(root, dirName, false)
            setTrajectoryPinned(root, dirName, false)
            const carrierArchive = carrierSessionId === null
              ? null
              : await archiveCarrierSession(ctx, carrierSessionId)
            if (carrierArchive !== null && carrierArchive.outcome !== 'archived' && carrierArchive.outcome !== 'already-archived') {
              console.warn(
                `[serenity-hooks] trajectory archive: carrier session ${carrierSessionId} not archived (${carrierArchive.outcome})`
                + `${carrierArchive.detail === undefined ? '' : `: ${carrierArchive.detail}`}`,
              )
            }
            notifyCatalog()
            sendJson(res, 200, {
              ok: true,
              action,
              dirName,
              to: result.to,
              carrierSessionId,
              ...(carrierArchive === null ? {} : { carrierArchive }),
            })
            return
          }
          default:
            sendJson(res, 400, { error: `unknown trajectory action: ${action}` })
            return
        }
        notifyCatalog()
        sendJson(res, 200, { ok: true, action, dirName })
      } catch (err: any) {
        sendJson(res, 400, { error: err.message ?? String(err) })
      }
    },
  })

  // /serenity/subscriptions：轨迹消息订阅的**只读**读数（v1.108.0，owner 2026-11-01 P3）  //
  // 🔴 为什么必须有这个端点（而不是让面板自己读文件）：
  //    ① **投递计数只存在于插件进程内**（`trajectory/subscriptions.ts` 的模块级表），
  //       面板是浏览器里跑的，**读不到进程内存**；② `privacy-scan` 与「取数单一出口」都要求
  //       面板不自己解析 CCC 配置。⇒ 服务端取数、面板只渲染（与 `/serenity/status` 同规格）。
  //
  // ⚠️ **只读**：本端点**不接受写**。订阅表是**配置**，改了要热生效的语义尚未定义
  //    （CRO 开关那种热生效是另一套机制，⛔ 不要顺手把它当模板）⇒ 只读先上线，
  //    写面等 owner 明确要"页面里改订阅"再做（D85：一次只改一件事）。
  webServer.register({
    kind: 'exact',
    path: SUBSCRIPTIONS_PATH,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      try {
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: 'method not allowed' })
          return
        }
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        const workspace = resolveWorkspace(ctx, {
          sessionId: url.searchParams.get('sessionId') ?? undefined,
          workspace: url.searchParams.get('workspace') ?? undefined,
        })
        const root = cccRootForCwd(workspace) ?? ''
        // 配置（**渲染成"谁盯谁"的意图**）＋ 投递读数（**实际发生了没有**）——两者必须分开给：
        // 一个配了但从未出现在读数里的订阅 = 还没触发过，⛔ 不是"在工作"。
        const { subs, problems } = root ? readTrajectorySubscriptions(root) : { subs: [], problems: [] }
        sendJson(res, 200, {
          root,
          // 🔴 每条轨迹同时给**原始名**与**展示名**（v1.111.0，owner：面板「太丑陋了…怎么让人看得懂呢」）。
          //    原始目录名形如 `2026-10-23--butler--家庭容器治理管家`（20+ 字符）⇒ 在 420px 窄栏里
          //    被 `text-overflow: ellipsis` 截成一团，**看不懂谁盯谁**。
          //    展示名 = 编码（`butler`）＋ `--` 之后的描述（`家庭容器治理管家`），日期前缀是**排序信息**，不是身份。
          //    ⚠️ 解析用 `trajectory/core.ts` 的既有函数（`parseTrajectoryCode` / `trajectoryDescOf`）——
          //    ⛔ 不在这里另写一份"剥日期"的逻辑：那会长出第二份会漂的实现（同 `resolveWorkspace` 的理由）。
          //    ⚠️ 原始名**仍然保留**：配置里写的就是它，用户要按它去 serenity.json 改。
          subscriptions: subs.map((s) => ({
            watcher: s.watcher,
            members: s.members,
            note: s.note ?? null,
            watcherLabel: trajectoryLabel(s.watcher),
            memberLabels: s.members.map((m) => trajectoryLabel(m)),
          })),
          problems,
          // 投递键是 `watcher←member`（两端都是原始名）；展示名在面板侧按同一函数解析。
          deliveries: subscriptionStats(),
          // 🔴 评估计数：回答「**这个机制到底有没有在跑**」。
          //    只有 deliveries 时，「没装配」与「装配了但从未命中」在面板上完全同形（都空）。
          eval: subscriptionEval(),
        })
      } catch (err: any) {
        sendJson(res, 400, { error: err.message ?? String(err) })
      }
    },
  })

  // 原 `/serenity/public-ask` 端点（建议问答页配置信息：GET key/地址/白名单、PUT 轮换 key）已随
  // **面 E 整体退役**删除（2026-10-15，owner 裁「砍掉外部问答」）。它的唯一消费方是设置面板的
  // 「ACP / 建议问答」区块 + `PublicAskEditor.tsx`，两者同批删除。
  // 替代路径 = 官方 `dsh --profile acp`（纯 stdio、零认证）＋ 隧道/Cloudflare Access 层认证，
  // 因此**不再需要**由本插件发放 key——认证的落点从"应用层 key"移到"隧道接入层"。

  // 原 `/serenity/trajectory` 端点（Autopilot Trajectory 状态 + 唤醒注册表 + 手动立即唤起）已随
  // ACC 侧 autopilot 退场整体删除（2026-09-15）：它的两个半边——`status`（autopilot 状态）与
  // POST `action:'wake'`（手动唤起）——的唯一消费方是设置面板的「Autopilot Trajectory」区块，
  // 该区块同批删除。`wakes`（唤醒注册表）半边同样失去面板消费方；注册表本身的真相源仍是
  // `AGENT_SESSIONS/wake-registry.json`，运行态可见性走 `acc-diag` ③ 段。

  // /serenity/weixin：微信桥 CCC 级配置（F4c-3，v1.27.0 实验性；S142 用户拍板——
  // 配置归 CCC + 显式 ccc 参数 + 面板扫码）。全部 x-serenity-ui 头限定（client 专属）。
  // GET ?ccc=<root> → { enabled, accounts[]（脱敏）, routes[], bridgeStatus[] }
  // POST { action: 'login-start', ccc } → { qrcode, qrcode_img_content, loginKey }
  // GET /serenity/weixin/login?key=<loginKey> → { status, accountId?, tokenSaved?, error? }
  // POST { action: 'remove-account', ccc, accountId } → 移除（serenity.json + localstore + 停桥）
  // POST { action: 'save-routes', ccc, routes } / { action: 'set-enabled', ccc, enabled }
  webServer.register({
    kind: 'exact',
    path: WEIXIN_PATH,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      try {
        if (!requireWebUi(req, res, '微信桥配置仅限 WebUI（client 专用）')) return
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')

        if (req.method === 'GET') {
          const rootParam = url.searchParams.get('ccc') ?? undefined
          const chk = requireCcc(rootParam)
          if (!chk.ok) {
            sendJson(res, 400, { error: chk.error })
            return
          }
          const { readWeixinSettings } = await import('../im/route.js')
          const { weixinBridgeStatus } = await import('../im/bridge.js')
          const settings = readWeixinSettings(chk.root)
          const bridge = weixinBridgeStatus().find((b) => b.ccc === chk.root)
          // accounts 脱敏：只回元信息 + 是否已绑定（token 永不落 wire）
          //
          // 🔴 **2026-10-19（P2 面板）修：必须回 `channel`** —— 原先这里不发这个字段，
          //    而面板按 `a.channel` 选显示名与表单（扫码 vs 凭据）。缺字段 ⇒ 面板把**每个账号
          //    都当微信**：QQ 账号显示成「微信」、且只提供扫码绑定（对 QQ 无意义）。
          //    症状极像"QQ 没配"，实际是**读数面缺一格**（同族：D151 引用失效、T4 promptSource）。
          const { imCredentialBound } = await import('../im/route.js')
          const { normalizeAccountChannel } = await import('../im/accounts.js')
          const accounts = (settings.accounts ?? []).map((a) => {
            const channel = normalizeAccountChannel((a as { channel?: string }).channel)
            return {
              accountId: a.accountId,
              name: a.name ?? undefined,
              enabled: a.enabled !== false,
              channel,
              bound: imCredentialBound(chk.root, a.accountId, channel),
            }
          })
          const { listImBindingRows } = await import('../im/route.js')
          const { findDirNameByCode } = await import('../trajectory/policy/profile.js')
          const bindings = listImBindingRows(chk.root).map((b) => {
            let targetExists = false
            try {
              targetExists = findDirNameByCode(chk.root, b.trajectory) !== null
            } catch {
              targetExists = false
            }
            return { ...b, targetExists }
          })
          sendJson(res, 200, {
            enabled: settings.enabled === true,
            botType: settings.botType ?? undefined,
            accounts,
            routes: settings.routes ?? [],
            bindings,
            bridge: bridge?.accounts ?? [],
          })
          return
        }

        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'method not allowed' })
          return
        }

        const raw = await readBody(req, 128 * 1024)
        const body = JSON.parse(raw) as {
          action?: string
          ccc?: string
          accountId?: string
          routes?: Array<{ user: string; role: string }>
          enabled?: boolean
          /** add-qq-account：QQ 开放平台机器人 appId */
          appId?: string
          /** add-qq-account：机器人 appSecret（**凭据**，只落 localstore，不回 wire） */
          appSecret?: string
          /** add-qq-account：展示名（可选） */
          name?: string
        }
        const chk = requireCcc(body.ccc)
        if (!chk.ok) {
          sendJson(res, 400, { error: chk.error })
          return
        }
        const root = chk.root

        // login-start：出码（进程内调 iLink get_bot_qrcode；无需凭据）→ 存 loginKey 供轮询
        if (body.action === 'login-start') {
          const { fetchQRCode } = await import('../im/ilink.js')
          const { randomUUID } = await import('node:crypto')
          // 清理过期登录
          for (const [key, v] of weixinLogins) {
            if (Date.now() - v.startedAt > WEIXIN_LOGIN_TTL_MS) weixinLogins.delete(key)
          }
          const { readWeixinSettings } = await import('../im/route.js')
          const settings = readWeixinSettings(root)
          const qr = await fetchQRCode({ botType: settings.botType ?? undefined })
          const loginKey = randomUUID()
          weixinLogins.set(loginKey, { root, qrcode: qr.qrcode, startedAt: Date.now(), polling: false })
          sendJson(res, 200, { qrcode: qr.qrcode, qrcode_img_content: qr.qrcode_img_content, loginKey })
          return
        }

        // remove-account：移除账号（serenity.json 结构 + localstore 凭据 + 停桥重建）
        if (body.action === 'remove-account') {
          if (!body.accountId) {
            sendJson(res, 400, { error: 'missing accountId' })
            return
          }
          const { removeWeixinAccount } = await import('../im/route.js')
          const { syncCccBridge } = await import('../im/bridge.js')
          removeWeixinAccount(root, body.accountId)
          syncCccBridge(ctx, root)
          sendJson(res, 200, { removed: body.accountId })
          return
        }

        // save-routes：保存路由表（整体替换；校验目标轨迹存在）
        if (body.action === 'save-routes') {
          const raw = body.routes ?? []
          if (!Array.isArray(raw)) {
            sendJson(res, 400, { error: 'invalid routes (expected [{user, trajectory}, ...])' })
            return
          }
          // 🔴 2026-10-19：路由目标从「轨迹约束角色名」改为**认知轨迹编码**（owner 重做令：
          //    「微信桥的路由表修改为 user → 认知轨迹的映射」）。
          //    读侧接受旧 `role` 作过渡别名（面板/脚本存量），但**落盘统一写 `trajectory`**。
          const routes: Array<{ user: string; trajectory: string }> = []
          for (const r of raw as Array<{ user?: unknown; trajectory?: unknown; role?: unknown }>) {
            const user = typeof r?.user === 'string' ? r.user : ''
            const code = typeof r?.trajectory === 'string' && r.trajectory !== ''
              ? r.trajectory
              : (typeof r?.role === 'string' ? r.role : '')
            if (user === '' || code === '') {
              sendJson(res, 400, { error: 'invalid routes (each row needs non-empty user and trajectory)' })
              return
            }
            routes.push({ user, trajectory: code })
          }
          const { saveWeixinRoutes } = await import('../im/route.js')
          const { findDirNameByCode } = await import('../trajectory/policy/profile.js')
          for (const r of routes) {
            if (findDirNameByCode(root, r.trajectory) === null) {
              sendJson(res, 400, { error: `unknown trajectory: ${r.trajectory} (no such trajectory code in ${root})` })
              return
            }
          }
          saveWeixinRoutes(root, routes)
          sendJson(res, 200, { saved: routes.length })
          return
        }

        // set-enabled：切换总开关（启用时无账号/无路由 → 400 提示先绑定）
        if (body.action === 'set-enabled') {
          const enabled = body.enabled === true
          const { readWeixinSettings, setWeixinEnabled } = await import('../im/route.js')
          const { syncCccBridge } = await import('../im/bridge.js')
          const settings = readWeixinSettings(root)
          if (enabled && (settings.accounts ?? []).length === 0) {
            sendJson(res, 400, { error: '启用前请先扫码绑定至少一个账号' })
            return
          }
          setWeixinEnabled(root, enabled)
          if (enabled) syncCccBridge(ctx, root)
          else {
            const { stopCccBridge } = await import('../im/bridge.js')
            stopCccBridge(root)
          }
          sendJson(res, 200, { enabled })
          return
        }

        // QQ 账号：面板表单提交
        //
        // 微信靠扫码出账号；QQ 没有扫码形态 ⇒ 表单收 AppID + AppSecret，否则用户只能手写 localstore。
        // 落点（与装配处同源，勿另造）：结构进 serenity.json 的账号行（含 channel:'qq'），
        // 凭据进 localstore（`QQ_<A>_APPID|SECRET`）。
        if (body.action === 'add-qq-account') {
          const appId = (body.appId ?? '').trim()
          const appSecret = (body.appSecret ?? '').trim()
          if (appId === '' || appSecret === '') {
            sendJson(res, 400, { error: 'appId 与 appSecret 都必须填（只填一个等于没绑）' })
            return
          }
          const { readWeixinSettings, upsertWeixinAccount, writeQqCredential, nextQqAccountId } = await import('../im/route.js')
          const { syncCccBridge } = await import('../im/bridge.js')
          const before = readWeixinSettings(root)
          const accountId = (body.accountId ?? '').trim() !== '' ? body.accountId!.trim() : nextQqAccountId(before)
          // ① 结构：追加一行（channel 显式写 'qq'——缺省会被归一成 weixin）
          upsertWeixinAccount(root, {
            accountId,
            name: (body.name ?? '').trim() !== '' ? body.name!.trim() : undefined,
            channel: 'qq',
            enabled: true,
          } as never)
          // ② 凭据：写 localstore
          writeQqCredential(root, accountId, { appId, appSecret })
          // ③ 起桥（已启用才起；未启用只落配置——与微信扫码路径同款）
          if (before.enabled) syncCccBridge(ctx, root)
          sendJson(res, 200, { accountId, channel: 'qq', saved: true })
          return
        }

        // 飞书账号：面板表单提交（与 QQ 同形：App ID + App Secret → localstore；
        // 配置时顺带检查必要权限，结果随回执返回给面板直接提示）
        if (body.action === 'add-feishu-account') {
          const appId = (body.appId ?? '').trim()
          const appSecret = (body.appSecret ?? '').trim()
          if (appId === '' || appSecret === '') {
            sendJson(res, 400, { error: 'appId 与 appSecret 都必须填（只填一个等于没绑）' })
            return
          }
          const { readWeixinSettings, upsertWeixinAccount, writeFeishuCredential, nextFeishuAccountId } = await import('../im/route.js')
          const { syncCccBridge } = await import('../im/bridge.js')
          const { checkFeishuPermissions } = await import('../im/feishu-permissions.js')
          const before = readWeixinSettings(root)
          const accountId = (body.accountId ?? '').trim() !== '' ? body.accountId!.trim() : nextFeishuAccountId(before)
          upsertWeixinAccount(root, {
            accountId,
            name: (body.name ?? '').trim() !== '' ? body.name!.trim() : undefined,
            channel: 'feishu',
            enabled: true,
          } as never)
          writeFeishuCredential(root, accountId, { appId, appSecret })
          if (before.enabled) syncCccBridge(ctx, root)
          const permission = await checkFeishuPermissions({ appId, appSecret })
          sendJson(res, 200, { accountId, channel: 'feishu', saved: true, permission })
          return
        }

        // 飞书账号权限检查（配置后重查：补齐权限/发布版本后点面板「检查权限」）
        if (body.action === 'check-feishu-permissions') {
          const accountId = (body.accountId ?? '').trim()
          if (accountId === '') {
            sendJson(res, 400, { error: 'missing accountId' })
            return
          }
          const { readFeishuCredential } = await import('../im/route.js')
          const { checkFeishuPermissions } = await import('../im/feishu-permissions.js')
          const cred = readFeishuCredential(root, accountId)
          if (!cred) {
            sendJson(res, 400, { error: `飞书账号未绑定凭据: ${accountId}` })
            return
          }
          const permission = await checkFeishuPermissions(cred)
          sendJson(res, 200, { accountId, permission })
          return
        }

        sendJson(res, 400, { error: `unsupported action: ${body.action ?? ''}` })
      } catch (err: any) {
        sendJson(res, 400, { error: err.message ?? String(err) })
      }
    },
  })

  // GET /serenity/weixin/login?key=<loginKey>：扫码状态轮询（面板 1s 间隔）
  // /serenity/email：ACC 邮箱桥面板数据（全局账号只读 + 本 CCC email 路由/hook 编辑 + 测试连接）
  webServer.register({
    kind: 'exact',
    path: EMAIL_PATH,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      try {
        if (!requireWebUi(req, res, '邮箱桥配置仅限 WebUI（client 专用）')) return
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        if (req.method === 'GET') {
          const chk = requireCcc(url.searchParams.get('ccc') ?? undefined)
          if (!chk.ok) {
            sendJson(res, 400, { error: chk.error })
            return
          }
          const { readSimpleSettings } = await import('./settings.js')
          const { readCccEmailSettings } = await import('../email/route.js')
          const { accountBound, isAccountAllowedForCcc } = await import('../email/accounts.js')
          const { emailPollerStatus } = await import('../email/poller.js')
          const { findDirNameByCode } = await import('../trajectory/policy/profile.js')
          const { readCccName } = await import('../kernel/ccc.js')
          const { readAccountBindings } = await import('../trajectory/account-binding.js')
          const global = readSimpleSettings().email
          const ccc = readCccEmailSettings(chk.root)
          const name = readCccName(chk.root)
          const bindings = readAccountBindings(chk.root, 'email').bindings.map((b) => ({
            trajectory: b.code,
            dirName: b.dirName,
            accountId: b.accountId,
            accountExists: global.accounts.some((a) => a.accountId === b.accountId),
            targetExists: (() => {
              try {
                return findDirNameByCode(chk.root, b.code) !== null
              } catch {
                return false
              }
            })(),
          }))
          sendJson(res, 200, {
            global: { enabled: global.enabled, pollIntervalSec: global.pollIntervalSec },
            accounts: global.accounts.map((a) => ({
              accountId: a.accountId,
              address: a.address,
              name: a.name ?? null,
              enabled: a.enabled !== false,
              bound: accountBound(a),
              allowed: isAccountAllowedForCcc(a, name, chk.root),
              allowCccs: a.allowCccs ?? ['*'],
            })),
            pollers: emailPollerStatus(),
            ccc: {
              enabled: ccc.enabled,
              hook: ccc.hook ?? null,
              bindings,
              routes: ccc.routes.map((r) => ({
                ...r,
                targetExists: (() => {
                  try {
                    return findDirNameByCode(chk.root, r.trajectory) !== null
                  } catch {
                    return false
                  }
                })(),
              })),
            },
          })
          return
        }
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'method not allowed' })
          return
        }
        const body = JSON.parse(await readBody(req, 64 * 1024)) as {
          action?: string
          ccc?: string
          enabled?: boolean
          hook?: string
          routes?: Array<Record<string, unknown>>
          accountId?: string
        }
        const chk = requireCcc(body.ccc)
        if (!chk.ok) {
          sendJson(res, 400, { error: chk.error })
          return
        }
        const root = chk.root
        if (body.action === 'save-ccc') {
          const { readCccEmailSettings, saveCccEmailSettings } = await import('../email/route.js')
          const existing = readCccEmailSettings(root)
          // 面板不再编辑路由表（改用轨迹目录 `email-account` 绑定文件）；
          // body.routes **未提供 = 保留旧 routes**（向前兼容，⛔ 不能当成 [] 抹掉存量配置）。
          let routes = existing.routes
          if (body.routes !== undefined) {
            if (!Array.isArray(body.routes)) {
              sendJson(res, 400, { error: 'invalid routes (expected array)' })
              return
            }
            const parsed: Array<{ account?: string; from?: string; to?: string; subject?: string; trajectory: string }> = []
            for (const r of body.routes) {
              const trajectory = typeof r?.trajectory === 'string' ? r.trajectory.trim() : ''
              if (trajectory === '') {
                sendJson(res, 400, { error: 'each email route needs a non-empty trajectory' })
                return
              }
              const route: { account?: string; from?: string; to?: string; subject?: string; trajectory: string } = { trajectory }
              for (const key of ['account', 'from', 'to', 'subject'] as const) {
                if (typeof r?.[key] === 'string' && (r[key] as string).trim() !== '') route[key] = (r[key] as string).trim()
              }
              if (route.account === undefined && route.from === undefined && route.to === undefined && route.subject === undefined) {
                sendJson(res, 400, { error: 'each email route needs at least one match condition (account/from/to/subject)' })
                return
              }
              const { findDirNameByCode } = await import('../trajectory/policy/profile.js')
              if (findDirNameByCode(root, trajectory) === null) {
                sendJson(res, 400, { error: `unknown trajectory: ${trajectory} (no such trajectory code in ${root})` })
                return
              }
              parsed.push(route)
            }
            routes = parsed
          }
          const hook = typeof body.hook === 'string' && body.hook.trim() !== '' ? body.hook.trim() : undefined
          saveCccEmailSettings(root, { enabled: body.enabled === true, routes, ...(hook ? { hook } : {}) })
          sendJson(res, 200, { saved: routes.length, enabled: body.enabled === true })
          return
        }
        if (body.action === 'test-account') {
          const { readSimpleSettings } = await import('./settings.js')
          const { resolveEmailAccount } = await import('../email/accounts.js')
          const { testEmailAccount } = await import('../email/bridge.js')
          const { readCccName } = await import('../kernel/ccc.js')
          const resolved = resolveEmailAccount(readSimpleSettings().email, {
            ...(typeof body.accountId === 'string' ? { accountId: body.accountId } : {}),
            cccName: readCccName(root),
            cccRoot: root,
          })
          if (!resolved.ok) {
            sendJson(res, 400, { ok: false, code: resolved.code, error: resolved.error })
            return
          }
          const result = await testEmailAccount(resolved.account)
          sendJson(res, result.ok ? 200 : 502, result)
          return
        }
        sendJson(res, 400, { error: `unsupported action: ${body.action ?? ''}` })
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) })
      }
    },
  })

  webServer.register({
    kind: 'exact',
    path: `${WEIXIN_PATH}/login`,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      try {
        if (!requireWebUi(req, res, '微信桥配置仅限 WebUI（client 专用）')) return
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: 'method not allowed' })
          return
        }
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        const key = url.searchParams.get('key') ?? ''
        const login = weixinLogins.get(key)
        if (!login) {
          sendJson(res, 404, { error: 'login not found or expired' })
          return
        }
        if (Date.now() - login.startedAt > WEIXIN_LOGIN_TTL_MS) {
          weixinLogins.delete(key)
          sendJson(res, 200, { status: 'expired' })
          return
        }

        const { pollQRStatus } = await import('../im/ilink.js')
        const { readWeixinSettings } = await import('../im/route.js')
        const settings = readWeixinSettings(login.root)
        const status = await pollQRStatus({ baseUrl: undefined, qrcode: login.qrcode })

        switch (status.status) {
          case 'confirmed': {
            // confirmed → 写凭据（localstore）+ 账号元信息（serenity.json）→ 停桥重建
            if (!status.bot_token) {
              sendJson(res, 200, { status: 'error', error: 'confirmed but no bot_token' })
              return
            }
            const { upsertWeixinAccount, writeWeixinCredential, nextWeixinAccountId } = await import('../im/route.js')
            const { syncCccBridge } = await import('../im/bridge.js')
            // 多账号：每次扫码生成最小未占用 id（移除中间账号后复用，不冲突）
            const accountId = nextWeixinAccountId(settings)
            upsertWeixinAccount(login.root, { accountId, name: `微信 ${accountId}`, enabled: true })
            writeWeixinCredential(login.root, accountId, {
              token: status.bot_token,
              baseUrl: status.baseurl ?? '',
              userId: status.ilink_user_id,
            })
            syncCccBridge(ctx, login.root)
            weixinLogins.delete(key)
            sendJson(res, 200, { status: 'confirmed', accountId, tokenSaved: true })
            return
          }
          case 'expired':
            weixinLogins.delete(key)
            sendJson(res, 200, { status: 'expired' })
            return
          default:
            sendJson(res, 200, { status: status.status ?? 'wait' })
            return
        }
      } catch (err: any) {
        sendJson(res, 400, { error: err.message ?? String(err) })
      }
    },
  })

  // ── 旧会话清理（v1.29 需求③，S142 用户拍板：lastActive 基准 + 手动按钮 + 直接物理删）──
  // GET  → 预览（dryRun：列出将删会话，不删）
  // POST { action:'cleanup', olderThanDays } → 执行物理删（x-serenity-ui 头限定——WebUI 按钮）
  const SESSION_CLEANUP_PATH = '/serenity/session-cleanup'
  webServer.register({
    kind: 'exact',
    path: SESSION_CLEANUP_PATH,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      try {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        const daysParam = Number(url.searchParams.get('olderThanDays') ?? '30')
        const days = Number.isFinite(daysParam) && daysParam >= 1 ? daysParam : 30
        // live 会话保护：删除前取当前 live id 集合（安全底线——绝不动正在跑的会话）
        // 🔴 2026-09-25 走收口层（F-06 残留收敛）：原先直接 `ctx.get('sessions')`，
        //    绕过了 `host/access` 的**唯一读取入口**（该层会吞掉 getter 抛错 ⇒ 失败模式一致为"缺失"）。
        //    行为无影响：`sessions` 是 injected 服务 ⇒ `hostSessions` 先属性读、再回落 `ctx.get`（超集）。
        const sessions = hostSessions(ctx)
        const liveIds = new Set<string>()
        if (sessions?.list) {
          for (const s of sessions.list()) {
            const id = s.id ?? s.header?.id
            if (id) liveIds.add(id)
          }
        }
        const { sessionsRootDir, collectEligibleSessions, performCleanupAsync, cutoffDaysAgo } = await import('../trajectory/cleanup.js')
        const root = sessionsRootDir()

        if (req.method === 'GET') {
          const { candidates } = await performCleanupAsync(root, cutoffDaysAgo(days), liveIds, { dryRun: true })
          sendJson(res, 200, {
            root,
            olderThanDays: days,
            dryRun: true,
            count: candidates.length,
            candidates: candidates.map((c) => ({
              id: c.id,
              project: c.project,
              lastActive: isoLocal(c.lastActiveMs),
            })),
          })
          return
        }

        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'method not allowed' })
          return
        }
        if (!requireWebUi(req, res, '会话清理仅限 WebUI（client 专用）')) return
        const { result } = await performCleanupAsync(root, cutoffDaysAgo(days), liveIds)
        sendJson(res, 200, {
          root,
          olderThanDays: days,
          dryRun: false,
          deleted: result!.deleted,
          errors: result!.errors,
        })
      } catch (err: any) {
        sendJson(res, 400, { error: err.message ?? String(err) })
      }
    },
  })
}

// ── 微信桥（F4c-3，v1.27.0 实验性；CCC 级配置——显式 ccc 参数）──

/** 进行中的扫码登录（loginKey → 状态；进程内，5min 有效） */
const weixinLogins = new Map<string, {
  root: string
  qrcode: string
  startedAt: number
  polling: boolean
}>()

const WEIXIN_LOGIN_TTL_MS = 5 * 60_000

/** 校验微信桥面板操作的头/参数（x-serenity-ui + ccc 必填） */
function requireCcc(root: string | undefined): { ok: true; root: string } | { ok: false; error: string } {
  if (!root || root.trim() === '') return { ok: false, error: 'missing ccc param' }
  const serenityRoot = cccRootForCwd(root)
  if (!serenityRoot) return { ok: false, error: `no CCC found from: ${root}` }
  return { ok: true, root: serenityRoot }
}
