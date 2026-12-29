/**
 * surface/shared-read.ts — `/serenity/*` 各路由共用的取数与闸门助手（唯一份）。
 *
 * 含 workspace 解析、轨迹目录条目构造、WebUI 闸门、请求体读取与 CCC 根校验；
 * 路由模块与 `http.ts`（re-export）共用这一份，避免拆文件后长出第二套判据。
 */

import type { Context } from 'cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { hostService, hostSessions } from '../host/access.js'
import { workspaceDirectoryOf, type HostWorkspaceRegistryLike } from '../host/workspace-path.js'
import { parseTrajectoryCode, trajectoryDescOf } from '../trajectory/core.js'
import { cccRootForCwd } from '../kernel/ccc-roots.js'
import { sendJson } from './http-io.js'

export { describeActiveTrajectories, describeActiveTrajectoriesAsync, type TrajectoryCatalogEntry } from '../trajectory/catalog.js'

/** 路由注册器最小形状（宿主 `ctx.webServer` 与测试替身都满足） */
export interface RouteTable {
  register(route: {
    kind: 'exact' | 'prefix'
    path: string
    handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
  }): unknown
}

/** `registerStatusApi` 传给各路由建立模块的共享参数 */
export interface StatusApiOptions {
  configPaths: string[]
  /** 轨迹清单变了（写动作落盘后）时唤醒 `serenityTrajectory/catalog` 流立刻重算。 */
  notifyCatalog: () => void
}

export function readBody(req: IncomingMessage, maxBytes: number): Promise<string> {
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
export function requireWebUi(req: IncomingMessage, res: ServerResponse, message: string): boolean {
  if (senderIsWebUi(req)) return true
  sendJson(res, 403, { error: message })
  return false
}

/**
 * 校验微信桥/邮箱桥面板操作的头/参数（x-serenity-ui + ccc 必填）。
 */
export function requireCcc(root: string | undefined): { ok: true; root: string } | { ok: false; error: string } {
  if (!root || root.trim() === '') return { ok: false, error: 'missing ccc param' }
  const serenityRoot = cccRootForCwd(root)
  if (!serenityRoot) return { ok: false, error: `no CCC found from: ${root}` }
  return { ok: true, root: serenityRoot }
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

/**
 * 解析本次请求所属的 workspace。
 * 🔴 2026-10-18：导出给 `registerVoyageApi` 复用（航行页词表按当前 CCC 注入）——
 * **单一真相源**，⛔ 不让调用方另写一份"找 CCC"的逻辑。
 */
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
