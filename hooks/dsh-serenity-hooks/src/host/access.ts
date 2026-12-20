/**
 * host/access.ts — 宿主访问收口（S142 review F-06）
 *
 * 为什么存在：dsp 此前在 30+ 个文件里各自用 `(ctx as unknown as {…})` 断言读取宿主
 * 服务——契约表达分散、失败模式各异（多数静默 undefined）。本模块是**唯一**读取宿主
 * 的入口：所有 `ctx.get` / `ctx.<service>` 的形状断言集中在此，调用点只拿类型化结果。
 *
 * 约定：
 *  - 只读、无副作用；服务缺失一律返回 `undefined`（调用方决定降级策略），**不抛错**
 *    （宿主对插件 apply 抛错 = 整个 dsh 启动失败，访问层不能成为单点）。
 *  - 形状以 `AI_LAB/dsh-harness-public` @ 0.1.2-rc.1 为准；成员缺失由
 *    `host/contract.ts` 的探针在装载时与 `dashboard health` 中报告。
 *  - 迁移是渐进的：新代码必须走本模块；旧调用点逐轮收敛（F-06 轮次记录见 CHANGELOG）。
 */

/** 通用读取：`ctx.get(name)`（含异常吞掉——服务 getter 抛错视为不可用） */
export function hostService<T = unknown>(ctx: unknown, name: string): T | undefined {
  const c = ctx as { get?: (n: string) => unknown } | undefined
  if (typeof c?.get !== 'function') return undefined
  try {
    return c.get(name) as T | undefined
  } catch {
    return undefined
  }
}

/**
 * 直接属性读取（injected 服务：`ctx.<name>`），属性缺失**或读取抛错**时回落 `ctx.get`。
 *
 * v1.31.4 修复（R↓，实证 v1.31.3 真机首测）：cordis 的 Context 是 Proxy，
 * `ReflectService.handler.get`（`vendor/cordis/src/reflect.ts`）对**未经 `inject` 声明**
 * 的服务名会沿 fiber 链查找，找不到时**抛错**而非返回 undefined：
 *
 *   cannot get property "<name>" without inject
 *
 * 于是"先直接属性读、失败回落 ctx.get"的写法在**真实 cordis** 下永远走不到回落分支——
 * 异常直接逃逸（`hostService` 的 try/catch 被绕过）。v1.31.3 的 `hostSubagents`
 * 正是这样炸的：`subagents` 是 lazy 服务（不在插件 `inject` 列表内）。
 * （该函数已于 2026-10-28 随 cheap-worker 删除；这段教训仍是本模块的**存在理由**。）
 * 现有 fake ctx 单测（普通对象无 getter）复现不了 → 真 cordis 用例见
 * `tests/host/cordis-access.test.ts`。
 *
 * 为什么吞掉异常而不是让它冒泡：本模块的契约是"服务缺失一律返回 undefined，**不抛错**"
 * （宿主对插件 apply 抛错 = 整个 dsh 启动失败）。读取失败 = 服务不可用，等价于缺失。
 */
export function hostInjected<T = unknown>(ctx: unknown, name: string): T | undefined {
  const c = ctx as Record<string, unknown> | undefined
  try {
    const direct = c?.[name]
    if (direct !== undefined) return direct as T
  } catch {
    // cordis 代理对未声明 inject 的服务名抛错 → 回落 ctx.get（docstring：
    // "Read a service from the store without the inject requirement"）
  }
  return hostService<T>(ctx, name)
}

// ── 常用服务的类型化读取器（形状对照宿主 rc.1）──

interface HostSessionLike {
  id?: string
  header?: { cwd?: string; id?: string }
  snapshotEvents?: () => unknown[]
}

interface HostSessions {
  list?: () => HostSessionLike[]
  get?: (id: unknown) => HostSessionLike | undefined
  create?: (...args: unknown[]) => unknown
}

interface HostAgents {
  create?: (...args: unknown[]) => unknown
  get?: (id: string) => unknown
  resume?: (...args: unknown[]) => unknown
}

interface HostWebServer {
  register?: (registration: unknown) => unknown
  port?: number
}

/** `ctx.settings`（v0.1.7 起为 `SettingsForms`：按条目 Config 投影表单 + 页策略） */
interface HostSettings {
  /** 页策略（本插件用它关掉自动生成页；v0.1.7 前无此成员） */
  configure?: (presentation: { auto?: boolean }, owner?: unknown) => unknown
  /** 读各条目表单（含 live 值 / 用户层）；保留可选读取，供诊断面取证 */
  describe?: (options?: { redactSecrets?: boolean }) => unknown
  /** 写一个条目的 config（宿主负责落 profile 文档 + 校验） */
  update?: (ns: string, patch: object, expectedRevision?: number) => Promise<void>
}

/** `ctx.web.search` 的返回源（形状对照宿主 dsh-web WebSearchSource） */
export interface HostWebSearchSource {
  readonly url: string
  readonly title?: string
  readonly snippet?: string
  readonly publishedAt?: string
}

/** `ctx.web.search` 的返回（形状对照宿主 dsh-web WebSearchResult） */
export interface HostWebSearchResult {
  readonly content?: string
  readonly sources: readonly HostWebSearchSource[]
  readonly truncated: boolean
}

/** `ctx.web`（injected；v1.30.12：fetch provider 注册通道；2026-12-21：web_search 也走它的 `search`） */
interface HostWeb {
  registerFetchProvider?: (provider: unknown) => unknown
  registerSearchProvider?: (provider: unknown) => unknown
  /** 宿主 web seam 的检索执行面（宿主 tool-web 的 web_search 也走它） */
  search?: (
    request: { query: string; maxResults?: number },
    signal?: AbortSignal,
  ) => Promise<HostWebSearchResult>
}

/** `ctx.sessions`（injected） */
export function hostSessions(ctx: unknown): HostSessions | undefined {
  return hostInjected<HostSessions>(ctx, 'sessions')
}

/** `ctx.agents`（injected） */
export function hostAgents(ctx: unknown): HostAgents | undefined {
  return hostInjected<HostAgents>(ctx, 'agents')
}

/** `ctx.webServer`（injected） */
export function hostWebServer(ctx: unknown): HostWebServer | undefined {
  return hostInjected<HostWebServer>(ctx, 'webServer')
}

/** `ctx.settings`（injected；提供 settings 面板装配通道） */
export function hostSettings(ctx: unknown): HostSettings | undefined {
  return hostInjected<HostSettings>(ctx, 'settings')
}

/** `ctx.web`（injected；v1.30.12 web_fetch provider 注册通道） */
export function hostWeb(ctx: unknown): HostWeb | undefined {
  return hostInjected<HostWeb>(ctx, 'web')
}

/**
 * 🔴 **`hostSubagents` / `HostSubagents` 已于 2026-10-28 删除**
 * （owner 令「下线 cheap-worker，完全删掉」）。
 *
 * 它是 cheap-worker 前台委派的**专属**取证面 —— 全仓 grep 确认：cheap-worker 删除后
 * `hostSubagents` **零消费者**（只剩定义与注释）。留着就是"接线断了却看不出来"的形态
 * （本仓同族先例：`cheapWorkerPresetInheritance` 零调用点）。
 *
 * ⚠️ **但 `start` / `startActivation` 的双档形状知识不能丢**：它记录的是**宿主契约演进**
 * （0.2.1-rc.1 起 `start` 消失、改由 `startActivation` 承担）。将来若再有委派需求，
 * 这份对照仍是唯一说明书 ⇒ **知识移到 `host/contract.ts` 的契约条目里，代码不留。**
 */

/**
 * `ctx.agentDefaultModel`（**刻意不进 `inject`**，v1.105.0）。
 *
 * 契约原文（`dsh-agent-default-model/lib/types/index.d.ts` 逐字）：
 *   *"Default model selection for Agents created **without an explicit model**."*
 * ⇒ **这正是「没指定时该用什么」的权威出处**，不该由我们另造一份真相源。
 *
 * 为什么不进 `inject`：它是**可选**服务 —— 进了 inject 就把"可选"变"必需"，
 * 服务缺失会让整个 fiber 挂起（同 ACP 面 `resolveAcpSelection` 的既有裁决）。
 * 本仓先例：`host/access.ts` 的教训 —— cordis 对未声明 inject 的服务名
 * **直接属性读会抛错**，故必须走 `hostInjected`（先属性读、抛错回落 `ctx.get`）。
 */
interface HostAgentDefaultModel {
  /** 返回 `{ provider, model, reasoningEffort? }`（detached） */
  currentSelection?: () => { provider?: string; model?: string; reasoningEffort?: string } | undefined
}

/**
 * 宿主默认模型选择（**没显式指定模型时**该用的那个）。
 *
 * 🔴 为什么需要这个读取器（v1.105.0，P0 回归修复）：
 * `agents.create` **不传** `agentOptions` ⇒ `agent.options.model === undefined`
 * ⇒ 宿主的 persona 模板 `powered by the {{model}} model` **严格插值抛错** ⇒ 整轮失败。
 * ⇒ 「不传」不等于「安全」：**下游有依赖方要求这个值必须存在**。
 * 详见 `trajectory/session.ts` 的 `resolveAgentModel`。
 */
export function hostAgentDefaultModel(ctx: unknown): HostAgentDefaultModel | undefined {
  return hostInjected<HostAgentDefaultModel>(ctx, 'agentDefaultModel')
}

/**
 * 会话 cwd 列表（live 会话；形状不符时返回空数组而非抛错）
 */
export function hostSessionCwds(ctx: unknown): string[] {
  try {
    const list = hostSessions(ctx)?.list?.()
    if (!Array.isArray(list)) return []
    return list.map((s) => s?.header?.cwd).filter((c): c is string => typeof c === 'string')
  } catch {
    return []
  }
}
