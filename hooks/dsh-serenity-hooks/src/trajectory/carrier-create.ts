/**
 * trajectory/carrier-create.ts — 就地建载体并按路径找工作区（从 wake/carrier-workspace.ts 下沉：
 * trajectory/reconstruct.ts 需要 createAndBindTarget，而 trajectory 不得 import wake；
 * 共用助手由本文件 export 给 wake/carrier-workspace.ts）。
 */

import type { Agent } from '@deepseek-ai/dsh-agent'
import { join } from 'node:path'
import { realpathSync } from 'node:fs'
import { parseTrajectoryCode, trajectoryDescOf } from './core.js'
import { appendBound } from './bound.js'
import { buildCarrierOpening, deliverCarrierOpening } from './user-carrier.js'
import { hostAliveProbe } from './alive.js'
import { hostService } from '../host/access.js'
import { workspaceDirectoryOf, type HostWorkspaceRegistryLike, type HostWorkspaceRow } from '../host/workspace-path.js'
import type { HostSessionController } from '../host/session-controller.js'

/**
 * 宿主 `workspaceRegistry.list()` 条目的最小形状（只用本模块真要的那几个字段）。
 * 0.4.0-rc.1 起 `path` 已不在记录上，主目录经 `environments.mainDirectory(defaultEnvironmentId)`。
 */
type WorkspaceLike = HostWorkspaceRow

/**
 * 🆕 **给一条「从未被激活过」的轨迹就地建一条 dsh 会话并绑定它**（2026-10-16 owner 令，S142）。
 *
 * 何时用：**只有** `send-now` 在 `acquireWakeAgent` 报「无绑定会话记录」时（见该处的判据说明）。
 *
 * ## 🔴 2026-10-18 根治：改成**和用户操作完全同一个调用形态**
 *
 * owner 原话：「应当和用户操作唤起的会话完全一样才行」。
 *
 * 上一版（v1.62.1）传的是 `{ cwd: root }`，然后**事后补** `attachSession()` 去挂工作区。
 * 那是**补救**，不是"一样" —— 宿主里那条路径（`sessionController.create` 的
 * `if (workspace !== void 0) await workspace.attachSession(sessionId)`）**只在 `workspaceId` 分支执行**：
 *
 *   ```js
 *   if (request.workspaceId !== void 0) workspace = registry.get(request.workspaceId)
 *   const cwd = workspace?.path ?? request.cwd ?? this.defaultCwd
 *   ...
 *   if (workspace !== void 0) await workspace.attachSession(sessionId)   // ← 只有这条分支
 *   ```
 *
 * 而**用户在 UI 里新建会话传的正是 `workspaceId`**（见 `client/sessions/service.d.ts` 的
 * `create({ workspaceId?, cwd?, ... })`）⇒ 用户那条路天然会走到 `attachSession`。
 *
 * ⇒ 现在与用户**同一条分支**：先由 CCC 根查出 `workspaceId`，再用 `{ workspaceId }` 建。
 *   **`attachToWorkspace` 降级为兜底**（只在"该目录还没有工作区登记"时才会用上），
 *   不再是主路径 —— 因为主路径已经由宿主自己做完。
 *
 * ## 三步（顺序不可换）
 *   ① `sessionController.create({ workspaceId })` —— 与用户同一形态；宿主替我们挂工作区。
 *      **idempotently adopt** ⇒ 重复调用不会建出第二条（不必自造"先查再建"的竞态窗口）。
 *   ② `resolveAgent(sessionId)` —— 拿到**真 agent**。`create` 只返回 id，不给 agent。
 *   ③ `appendBound(...)` —— 落绑定。**必须由本函数写**：`listBoundSessionIds` 是
 *      `acquireWakeAgent` 的唯一选人依据，不写绑定则下一条消息**还是**找不到它
 *      （那就成了"建了但永远用不上"，比不建更坏）。
 *
 * 🔴 **为什么定位到 CCC 根这一级、不是轨迹目录**：会话的 cwd 决定它落在哪个 CCC
 *    （`cccRootForCwd` 上溯 `.serenity`）。目标轨迹本就住在该 CCC 的 `AGENT_SESSIONS/` 下
 *    ⇒ 落到 CCC 根才让它**进同一个 CCC**；落到轨迹目录会让它变成一个**不同 CCC**的会话。
 *
 * @returns 命中返回 agent 与取得方式；任一步失败返回**带原因**的 error（不静默、不误报成功）
 */
export async function createAndBindTarget(
  ctx: unknown,
  root: string,
  dirName: string,
  /**
   * 🆕 `reconstruct` 换代用（2026-11-06）：**允许顶掉该轨迹此刻仍在位的旧载体**。
   *
   * 为什么必须显式传：`claimBinding` 的「轨迹唯一」判据在旧载体**还活着**时会把无 takeover 的
   * 写入判成 `TRAJECTORY_OCCUPIED`。而 `send-now` 那条路的语义恰恰是"只在**从未有过**载体时自建"
   * （`carrierState !== 'never'` 就拒）⇒ 它**永远**不会走到"顶掉活载体"这一格，
   * 故缺省 `false` 是它的正确取值，不受影响。
   *
   * ⚠️ `reconstruct` 与 `rebuild` 是**唯二**该传 `true` 的调用方：它们都是"载体换代"这个
   * 显式声明的动作。静默换代正是"一条轨迹长出两个载体"的成因（见 `bind-file.ts` 头注）。
   */
  opts: {
    takeover?: boolean
    /**
     * 🆕 **2026-11-10（owner 报障「这个东西不应当排队，应当直接进」）：把手上的继续锚点插在
     * 开场白**之前**。**
     *
     * 🔴 **缺陷现场**（platform-9047，真日志）：换代时先投开场白（`followup` ⇒ `next-turn`），
     * 再投继续锚点（也是 `followup` ⇒ `next-turn`）—— 而宿主 `inbox.claim('next-turn', …)`
     * **每个 turn 只认领 1 条**（`core/agent/src/inbox.ts`）。⇒ 新载体的**第 1 轮只拿到开场白**，
     * 而开场白的正文就是「接着它 SESSION.md 里的工作往下做」⇒ 模型**在读到锚点之前就开始干活**，
     * 锚点则在排队区里等到第 2 轮才被认领（owner 截图里那条被红框圈住的就是它）。
     *
     * ⇒ 顺序必须是「锚点进 `next-step` → 再投开场白（`next-turn`）」：`claim` 的返回顺序是
     *   **`next-step` 全部在前、`next-turn` 取 1 条在后** ⇒ 第 1 轮第 1 步同时拿到
     *   `[锚点, 开场白]`，**锚点在前**。这才叫"直接进"。
     *
     * ⚠️ 回调里做什么由换代方决定（它才知道自己那条 `Injection` 怎么声明）——
     * 本函数**不引入 Injection 的知识**（否则两个模块会互相依赖）。
     * ⚠️ 回调抛错**不阻断**建会话：锚点没插上是真问题，但"会话建了却没投递"更坏；
     * 失败原因写进回执，不静默。
     */
    beforeOpening?: (agent: Agent) => void
  } = {},
): Promise<{ agent: Agent; how: string } | { error: string; notReady?: boolean }> {
  const sc = hostService<HostSessionController>(ctx, 'sessionController')
  const create = sc?.create
  if (typeof create !== 'function') {
    return {
      error:
        `目标无活跃 dsh 会话，且 sessionController.create 不可用（绑定 id: 无）` +
        `——无法就地创建载体；请先对该轨迹执行一次 trajectory use`,
      notReady: true,
    }
  }
  // 🔴 **与用户同一条分支**：能查到工作区 id 就传 workspaceId（宿主自己挂），查不到才退回 cwd。
  const ws = findWorkspaceByPath(workspaceRegistryOf(ctx), listWorkspaces(ctx) ?? [], root)
  const workspaceId = typeof ws?.id === 'string' && ws.id !== '' ? ws.id : undefined
  let sessionId = ''
  try {
    const out = await create.call(sc, workspaceId !== undefined ? { workspaceId } : { cwd: root })
    sessionId = String(out?.sessionId ?? '')
  } catch (err) {
    return { error: `就地创建会话失败（${dirName}）: ${String((err as Error)?.message ?? err)}` }
  }
  if (!sessionId) return { error: `就地创建会话未返回 sessionId（${dirName}）` }
  // ② 取 agent（create 只给 id；真 agent 要再解析一次，与冷载入同一条通路）
  const resolved = sc?.resolveAgent
  if (typeof resolved !== 'function') {
    return { error: `会话已建（${sessionId}）但 sessionController.resolveAgent 不可用`, notReady: true }
  }
  let agent: Agent | undefined
  try {
    const out = await resolved.call(sc, sessionId)
    agent = out?.agent
    if (!agent) return { error: `会话已建（${sessionId}）但 resolveAgent 未返回 agent: ${String(out?.error ?? '未知原因')}` }
  } catch (err) {
    return { error: `会话已建（${sessionId}）但载入失败: ${String((err as Error)?.message ?? err)}` }
  }
  // ③ 落绑定（`appendBound` 需要 `header.id` + `header.cwd`，故此处构造同形对象）
  const bound = appendBound(
    { header: { id: sessionId, cwd: root } },
    'activate',
    {
      dirName,
      mdPath: join(root, 'AGENT_SESSIONS', dirName, 'SESSION.md'),
      note: 'auto-created by send-now',
      // 🔴 布尔事实：这条载体是 ACC 以"用户开场白"形态建的（D171）。
      //    不从 `note` 文案推 —— 文案会改，判据不能长在文案上（D151 同族）。
      createdAsUser: true,
      // reconstruct 换代：顶掉仍在位的旧载体（缺省 false ⇒ send-now 语义一字不变）
      ...(opts.takeover === true ? { takeover: true } : {}),
      // 🔴 **必须传宿主存活探针**：不传 ⇒ `claimBinding` 沿用"文件在就算占用"的旧语义
      //    （保守拒绝）⇒ 换代在旧载体仍活着时**必然**被判 `TRAJECTORY_OCCUPIED`
      //    ⇒ 新会话建出来了却没绑上，而回执只显示一句 `⚠️ 绑定写入失败`。
      alive: hostAliveProbe(ctx, root),
    },
  )
  // ③b′ 🔴 **先插继续锚点（`next-step`），再投开场白（`next-turn`）** —— owner 2026-11-10 报障。
  //    ⚠️ **顺序不可换**：宿主 `claim()` 先整批取 `next-step`、再取 1 条 `next-turn`
  //    ⇒ 这样第 1 轮第 1 步拿到的是 `[锚点, 开场白]`，**锚点在前**。
  //    反过来（先开场白）时，`next-turn` 每轮只认领 1 条 ⇒ 第 1 轮只拿到开场白，
  //    而开场白正文本身就是"接着往下干" ⇒ 模型在**读到锚点之前**就开工，锚点排队到第 2 轮。
  //    真机读数：platform-9047 换代后 seq 12（next-turn）是开场白、seq 76（next-step）才是锚点，
  //    owner 截图里被红框圈住的那条"排队中的 REBUILD"就是它。
  let preOpeningNote = ''
  if (opts.beforeOpening !== undefined) {
    try {
      opts.beforeOpening(agent)
      preOpeningNote = ', anchor-first'
    } catch (err) {
      // 不阻断：锚点没插上是真问题，但"会话建了却没投递"更坏 ⇒ 出声，不静默。
      preOpeningNote = `, ⚠️ 锚点前置失败（${String((err as Error)?.message ?? err)}）`
    }
  }
  // ③b 🔴 **投一条"用户形态"开场白**（D171 / owner 裁 B）。
  //
  // 为什么必须做：宿主的自动命名与 `titleInput` 投影只认 `source.kind === 'user'`。
  // 不投这条 ⇒ 建出来的会话在宿主眼里**从来没有真人说过话** ⇒ 标题恒 null、
  // `titleInput.count` 恒 0（实测：用户建的 6，我们建的 0）。
  //
  // ⚠️ 顺序：必须在 `resolveAgent` 之后、**真正的那条消息之前**投。
  //    agent 此刻是新建的、没有历史 ⇒ 宿主 `agent/inbox/inserted` 会先注入假首轮，
  //    再把这条开场白排在其后（prepend 语义）⇒ 两者都成立。
  //
  // ⚠️ 失败不阻断投递：开场白是"让投影一致"的增强，拿不到就把原因写进回执，
  //    不许因此把一条能送达的消息判成失败。
  const opening = deliverCarrierOpening(
    agent as unknown as { followup?: (msg: unknown) => void },
    buildCarrierOpening(parseTrajectoryCode(dirName) ?? dirName, trajectoryDescOf(dirName)),
  )
  const openingNote = opening ? ', opening-as-user' : ', ⚠️ 开场白未投递'
  // ③c 🔴 **把标题钉成与 `use` 完全同一形态**（2026-10-21，owner 报「send-now 建的会话标题不规范」）。
  //
  // ## 为什么必须有这一步（不是锦上添花）
  //
  // ③b 投开场白**解决了"没有标题"**，却顺手制造了**"标题难看"**：
  // 宿主的自动取名器只拿到那一条开场白当素材（`messageSeqs:[465]`），
  // 于是开场白那句「`[ACC 代用户开场] 激活认知轨迹 <编码>（<职能>），接着它 SESSION.md 里的工作往下做。`」
  // 被切成 **`激活 <职能>会话`** —— 既没有轨迹编码，也没有真正的职能描述。
  // ⇒ **投开场白是"让会话有标题"的手段，而它成了唯一的取名素材**。修 bug 的动作制造了新 bug。
  //
  // ## 修法：用宿主自己的 `sessionTitle.rename`，而不是去调开场白的措辞
  //
  // 为什么不改开场白文案：那条正文有**三个用途**（人工可辨／语料排除判据／单测反向钉住，
  // 见 `user-carrier.ts` 的 `CARRIER_OPENING_MARK` 注释），为了标题去改它，
  // 会把一个**机器判据**（语料排除）绑上排版考虑 —— 判据不该长在措辞上。
  //
  // 为什么 `rename` 就够（宿主源码取证，`dsh-session-title/lib/index.js`）：
  // - `rename()` 追加 `session/title` 且 `source:{kind:'user'}`；
  // - 它先 `supersede(state, …)` ⇒ **abort 在飞的自动生成并 `delete state.pending`**；
  // ④ **兜底**：只在"查不到工作区 id、退回 cwd 建会话"时，才由我们自己补挂。
  //    走 `workspaceId` 分支时宿主已经挂好了（= 用户那条路），这里只是幂等确认、不产生写。
  const wsNote = workspaceId !== undefined ? '' : await attachToWorkspace(ctx, root, sessionId)
  const viaNote = workspaceId !== undefined ? ', via-workspaceId(=用户同一形态)' : ', via-cwd+attach'
  const how = `auto-create(${sessionId}${bound.ok ? ', bound' : `, ⚠️ 绑定写入失败（${bound.code}）`}${viaNote}${preOpeningNote}${openingNote}${wsNote})`
  return { agent, how }
}

/**
 * 把刚建的会话挂进 **cwd 所属的那个工作区**（2026-10-17 缺陷修复）。
 *
 * 🔴 **为什么必须我们自己做（宿主源码取证，不是推断）**：
 *   `sessionController.create()` 里 `attachSession` **只在 `workspaceId` 分支执行** ——
 *   `dsh-api-session-controller/lib/index.js` 的 `create()`：
 *     ```
 *     if (request.workspaceId !== void 0) workspace = registry.get(request.workspaceId)
 *     const cwd = workspace?.path ?? request.cwd ?? this.defaultCwd
 *     ...
 *     if (workspace !== void 0) await workspace.attachSession(sessionId)   // ← 只有这条分支挂工作区
 *     ```
 *   我们传的是 `{ cwd }`（**必须如此**：`workspaceId` 与 `cwd` 互斥，而工作区 id 是宿主的内部 uuid，
 *   我们又得按"这条轨迹住在哪个 CCC"来建会话）⇒ **建出来的会话从不登记进任何工作区**。
 *
 * 🔴 **症状（现场实证，本机真实数据）**：`send-now` 自动建出的那条会话
 *   （`note` = `auto-created by send-now`）header `cwd` 确实是某个 CCC 根，
 *   **却不在**该工作区的 `sessionIds` 里
 *   （同一个 CCC 的另外两条会话都在）⇒ WebUI 里它不属于那个工作区。
 *
 * 🔴 **为什么按 `path` 找而不是"拿第一个"**：多个 CCC 并存（本机实有 5 个工作区）
 *   ⇒ 拿第一个必然挂错。判据 = `workspace.path === root`（宿主 `Workspace.path` 是
 *   **realpath 规范化**后的规范路径；`root` 已是 `cccRootForCwd` 上溯出来的真实目录，
 *   两侧同一来源，故可直接比）。
 *
 * ⚠️ **失败不阻断投递**：工作区归属影响的是"在 WebUI 里归哪个工作区"，
 *   而消息投递已经完成 ⇒ 把原因**如实写进回执**，不吞、也不把成功改成失败。
 *
 * @param ctx 插件上下文
 * @param root CCC 根（= 该会话的 cwd）
 * @param sessionId 刚建出来的会话 id
 * @returns 追加到回执里的短注记（成功/跳过为空串，失败带原因）
 */
async function attachToWorkspace(ctx: unknown, root: string, sessionId: string): Promise<string> {
  const workspaces = listWorkspaces(ctx)
  if (workspaces === undefined) return ', ⚠️ 工作区未挂载（workspaceRegistry 不可用）'
  const match = findWorkspaceByPath(workspaceRegistryOf(ctx), workspaces, root)
  // 没有登记该目录的工作区是**正常状态**（宿主只为见过的目录建工作区）⇒ 不是错误
  if (match === undefined) return ''
  if (typeof match.attachSession !== 'function') return ', ⚠️ 工作区未挂载（attachSession 不可用）'
  // 幂等：已经在册 ⇒ 不必再写（宿主 attachSession 本身也幂等，这里只是省一次写）
  if (Array.isArray(match.sessionIds) && match.sessionIds.includes(sessionId)) return ''
  try {
    await match.attachSession(sessionId)
    return ', workspace-attached'
  } catch (err) {
    // 🔴 不吞：回执里如实报出（现场缺陷正是"静默不挂"）
    return `, ⚠️ 工作区挂载失败: ${String((err as Error)?.message ?? err)}`
  }
}

/** `ctx.workspaceRegistry` 的读取收口（带 0.4.0 的 `environments`；不可用返回 `undefined`） */
export function workspaceRegistryOf(ctx: unknown): HostWorkspaceRegistryLike | undefined {
  const reg = hostService<HostWorkspaceRegistryLike>(ctx, 'workspaceRegistry')
  return typeof reg?.list === 'function' ? reg : undefined
}

/** `workspaceRegistry.list()` 的读取收口（不可用返回 `undefined`，**与"空列表"区分**） */
export function listWorkspaces(ctx: unknown): WorkspaceLike[] | undefined {
  const reg = workspaceRegistryOf(ctx)
  if (reg === undefined) return undefined
  try {
    return reg.list?.() ?? []
  } catch {
    return undefined
  }
}

/**
 * 在 `workspaceRegistry.list()` 里找 **path 等于该 CCC 根** 的那一个。
 *
 * 🔴 **为什么要 realpath 归一（不是画蛇添足）**：宿主的 `Workspace.path` 是
 *   **`fs.realpath` 规范化**过的（`entity.d.ts` 逐字：*"Canonical directory path: the
 *   `fs.realpath` of the path given at create time (trailing slashes, `..`, and symlinks
 *   all resolved)"*）。而 `root` 来自 `cccRootForCwd` 的上溯——**上溯用的是字面路径**。
 *   ⇒ 当 CCC 根是一个**符号链接**（部署上常见：家目录/项目目录被链到别处），
 *   两侧**逐字不等**，只比字符串会**挂错或挂不上**。
 *
 * ⚠️ 归一失败（路径不存在等）时**回落字面比较** —— 不改既有语义，只是多给一次机会。
 *
 * @param workspaces registry.list() 的返回
 * @param root CCC 根
 * @returns 命中的工作区，无则 undefined
 */
export function findWorkspaceByPath<T extends HostWorkspaceRow>(
  registry: HostWorkspaceRegistryLike | undefined,
  workspaces: readonly T[],
  root: string,
): T | undefined {
  const dirOf = (ws: T): string | undefined => workspaceDirectoryOf(registry, ws)
  const direct = workspaces.find((ws) => dirOf(ws) === root)
  if (direct !== undefined) return direct
  const canonical = (p: string): string => {
    try {
      return realpathSync(p)
    } catch {
      return p
    }
  }
  const want = canonical(root)
  return workspaces.find((ws) => {
    const dir = dirOf(ws)
    return typeof dir === 'string' && canonical(dir) === want
  })
}
