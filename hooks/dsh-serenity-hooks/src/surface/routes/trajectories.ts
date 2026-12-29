/**
 * surface/routes/trajectories.ts — 轨迹四条路由：`/serenity/trajectories`、
 * `/serenity/trajectory-catalog`、`/serenity/trajectory-detail`、`/serenity/trajectory-action`。
 */

import type { Context } from 'cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { hostService, hostSessions } from '../../host/access.js'
import { cccRootForCwd } from '../../kernel/ccc-roots.js'
import {
  writeTrajectoryName, archiveSession, activeTrajectoryDirPath, createSession, sessionsRoot,
} from '../../trajectory/core.js'
import { setTrajectoryPinned } from '../../trajectory/pins.js'
import { buildTrajectoryDetailAsync } from '../../trajectory/detail.js'
import { hostAliveProbe } from '../../trajectory/alive.js'
import { claimBinding, findTrajectoryHolding, readBindDeclaration } from '../../trajectory/bind-file.js'
import { archiveCarrierSession } from '../../trajectory/session-archive.js'
import { readSessionTitle } from '../../trajectory/live.js'
import { sendJson } from '../http-io.js'
import {
  describeActiveTrajectoriesAsync, pathOfWorkspaceId, readBody, requireWebUi,
  type RouteTable, type StatusApiOptions,
} from '../shared-read.js'

const TRAJECTORIES_PATH = '/serenity/trajectories'
/** `/serenity/trajectory-catalog` —— CCC 工作区的活跃轨迹清单（侧边栏轨迹主体视图的数据源）。 */
const TRAJECTORY_CATALOG_PATH = '/serenity/trajectory-catalog'
/** `/serenity/trajectory-detail` —— 轨迹详情面板的详情数据源（PROMPT.md / 绑定 / 约束 / 待唤醒）。 */
const TRAJECTORY_DETAIL_PATH = '/serenity/trajectory-detail'
/** `/serenity/trajectory-action` —— 轨迹级写动作（置顶/重命名/归档），侧边栏轨迹行右键菜单的服务端（2026-12-16）。 */
const TRAJECTORY_ACTION_PATH = '/serenity/trajectory-action'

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

export function registerTrajectoriesRoutes(webServer: RouteTable, ctx: Context, opts: StatusApiOptions): void {
  const { notifyCatalog } = opts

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
}
