/**
 * host/contract.ts — 宿主契约声明 + 运行时探针（S142 review F-05/F-06）
 *
 * 为什么存在（R↓）：dsp 与宿主（DeepSeek Harness）的契约此前以**散落的类型断言**
 * 表达——37 个文件里 80 处 `as unknown as`，类型检查被断言抹掉、运行时无校验，
 * 于是宿主改名/移除成员时 dsp **静默失效**：v1.30.5 的错误码漂移
 * （`attachment-error` → `session/attachment-invalid`）与更早的 `Session.events`
 * → `snapshotEvents()` 都是这一类。
 *
 * 本模块把契约集中声明为**数据**（单一真相源），并提供纯函数探针
 * `probeHostContract(ctx)`：在插件装载时与 `dashboard health` 中核对
 * "运行中的宿主是否仍满足 dsp 依赖的服务与成员"。
 *
 * 设计约束：
 *  - **零宿主 import**：只用结构化读取（`ctx.get` / 属性），因此 peer-only 打包
 *    （宿主依赖不进 dsp 的 node_modules）下也成立。
 *  - **事件名不在运行时探**：宿主事件是字符串键，`ctx.on` 对未知名不报错——
 *    事件名的正确性由**编译期契约测试**保证（tests/host-contract.test.ts 用真实
 *    宿主类型断言），此处只登记清单供文档/测试共用。
 *  - **缺失分级**：`required` = 缺失即 ACC 核心能力失效；否则为可降级能力。
 */

import type { Events } from 'cordis'
import { hostInjected, hostService } from './access.js'

type HostAccess = 'injected' | 'lazy'

interface HostMember {
  name: string
  kind: 'function' | 'value'
  /**
   * 成员所属的「互斥族」标签（可选）。**同族成员满足任一即可**。
   *
   * 🔴 为什么需要（v1.61，S151 2026-10-17 报告）：
   *   宿主会**给同一个能力改名**并保留旧名作回退。`subagents` 就是实例：
   *   `0.2.1-rc.*+` 的正门叫 `startActivation`，`start` 仅作旧宿主回退。
   *   （原双路消费者 `tools/cheap-worker.ts` 的 `resolveSubagentStarter()` 已随
   *     cheap-worker 下线删除 —— **知识留在这里，代码不留**；将来再有委派需求照此双路写。）
   *   若契约把某一个具体名字钉成"必须有"，宿主改名后 ⇒ **探针报假故障，而功能是好的**。
   *   ⇒ 判据必须是「**这一族里至少有一个能用**」，不是「这个名字必须在」。
   */
  anyOf?: string
}

export interface HostServiceContract {
  /** 稳定标识（报告用） */
  id: string
  /** 服务名（`ctx.get(name)` 或 `ctx.<name>`） */
  name: string
  /** injected = cordis inject 保证存在；lazy = 运行期按需取（可能 undefined） */
  access: HostAccess
  /**
   * 服务所在的上下文面：缺省 'host'（node 进程 · 探针逐项核）；'client' = 浏览器半
   * （vendored ui-workspace 用到的 client 服务）——只在 host-call-sites 契约表登记，
   * node 探针**跳过**（浏览器服务在 node ctx 上本就不存在，探了只会恒报假故障）。
   */
  surface?: 'host' | 'client'
  /** 依赖的成员（空 = 只要求服务存在） */
  members: readonly HostMember[]
  /** 缺失时的后果（人读，进 health 报告） */
  impact: string
  /** 缺失是否致命 */
  required: boolean
  /**
   * 🔴 **谁在用它**（2026-12-11 新增，工程化缺口补丁）。
   *
   * ## 为什么必须有这一栏（而 `members` 不够）
   *
   * `members` 只能回答"这个服务上哪些成员必须存在"，**答不了"我们到底用它做了什么"**。
   * 后果实测（0.3.0-alpha.1 调研轮）：宿主把 `sessionProjections.snapshot` 标成
   * `@deprecated`，而 `probeHostContract` **一个字都不会报** —— 因为成员**依然存在且是函数**。
   * 我最后是靠 78 行 `grep` 手工拼出调用面才敢下结论，而 grep 恰好是本仓
   * **最不可靠**的证据形式（D-10：递归 grep 默认跳过隐藏目录，曾害 4 个 MSM 静默失效）。
   *
   * ⇒ 本栏把"调用面"变成**契约数据**，使三件事可机械判定：
   *   ① 代码用了、契约没登记 ⇒ **红**（挡住"偷偷用了没声明的宿主能力"）
   *   ② 契约登记了、代码没用 ⇒ **红**（挡住 `agentLoop` 那种陈旧声明）
   *   ③ 用了标记为 `deprecated` 的成员 ⇒ **红**（升级前就能看见）
   *
   * 判定器 = `tests/host-call-sites.test.ts`（扫描 `src/`，与本栏对读）。
   *
   * ## 写法约定（⛔ 不是装饰，判定器按它解析）
   *
   * 每项 = **相对 `src/` 的文件路径**（不带扩展名），可带 `#<成员名>` 限定成员。
   * 路径必须**逐字存在于磁盘**（判定器会 stat）—— 这一条防的是"改名后本栏悄悄过期"。
   */
  callSites: readonly string[]
}

/** dsp 依赖的宿主服务与成员（对照 `_tmp/host-0.1.5-rc.1/`（`dsh-develop host-fetch` 产物）逐一核对） */
export const HOST_SERVICES: readonly HostServiceContract[] = [
  {
    id: 'tools',
    name: 'tools',
    access: 'injected',
    callSites: ['index', 'seams/guards', 'seams/system-prompt', 'seams/tool-visibility'],
    members: [{ name: 'register', kind: 'function' }, { name: 'guard', kind: 'function' }],
    impact: '10 个 ACC 工具无法注册 / 机械守卫失效',
    required: true,
  },
  {
    id: 'sessions',
    name: 'sessions',
    access: 'injected',
    callSites: [
      'host/access',
      'kernel/ccc-roots',
      'surface/http',
      'trajectory/live',
      'trajectory/rebuild',
      'trajectory/reconstruct-guard',
    ],
    members: [
      { name: 'list', kind: 'function' },
      { name: 'get', kind: 'function' },
      // 🔴 **2026-12-13 删除 `create`**（0.3.0 把会话创建整体上移到 `ctx.agents`）。
      //
      // ## 为什么必须从**契约表**里删，而不是只删类型断言
      // 这两处是**两套规则、两个扫描域**（本轮 docker 真机实测抓住的）：
      //   · `host/type-contract.ts` 的 `_SessionsCreate` 是**编译期**断言 ⇒ 删它 `typecheck` 就绿了；
      //   · **本表**是**运行期**契约 ⇒ `probeHostContract` 每次装载都去 `ctx.sessions` 上找这个成员。
      // 上一轮我只删了前者 ⇒ 六项门禁全绿，而容器里**一直**印着：
      //   「host contract BROKEN (1 required): service "sessions" is missing function "create"」
      // ⇒ 🔴 **`typecheck` 绿与"运行期契约没坏"是两回事**（成员名是运行时字符串，tsc 看不见它）。
      //
      // ## 为什么是删而不是补替代
      // `grep -r 'sessions\.create' src/` 零调用（唯一命中是本行注释）⇒ 我们没有用它。
      // 为一个不用的能力守契约，等于每次装载都主动报一条假故障，并且**污染 health 的 required 面**。
      // 📌 知识留在原地：会话创建现在走 `ctx.agents`（见 `host/type-contract.ts` 同处注释 ＋ 报告 §5.6）。
    ],
    impact: '会话定位/rebuild/CCC 解析失效',
    required: true,
  },
  {
    id: 'agents',
    name: 'agents',
    access: 'injected',
    callSites: ['host/access', 'trajectory/alive', 'trajectory/goal-continuity', 'trajectory/session', 'wake/scheduler'],
    members: [{ name: 'create', kind: 'function' }, { name: 'get', kind: 'function' }],
    impact: '轨迹约束无法创建或复用 agent',
    required: true,
  },
  {
    // owner 2026-12-22 两条令：中断兜底遇 goal 自动续；reconstruct 新会话重提 goal。
    // 宿主 `ctx.goals`（GoalService）是 lazy（dsp 的 inject 列表不含它）⇒ access:'lazy'，
    // 只能经 hostService 读；服务缺失时自动续/重提降级为不动作，不阻断主流程。
    id: 'goals',
    name: 'goals',
    access: 'lazy',
    callSites: ['trajectory/goal-continuity'],
    members: [{ name: 'get', kind: 'function' }, { name: 'resume', kind: 'function' }],
    impact: '中断兜底不重新武装宿主 goal；reconstruct 新会话不带 goal 重提提示（降级，不阻断主流程）',
    required: false,
  },
  {
    id: 'webServer',
    name: 'webServer',
    access: 'injected',
    callSites: ['gateway/server', 'host/access', 'surface/http', 'surface/voyage/page'],
    members: [{ name: 'register', kind: 'function' }, { name: 'port', kind: 'value' }],
    impact: '状态接口/网关端口发现失效',
    required: true,
  },
  {
    id: 'settings',
    name: 'settings',
    access: 'injected',
    callSites: ['host/access', 'patches/deepseek-vision', 'patches/opencode-provider', 'surface/settings'],
    members: [
      // 🔴 0.1.7 硬切：`installSection` 与 `get` **已被宿主删除**（`SettingsProvider` → `SettingsForms`）。
      //   本表只列**两个宿主世代都提供**的成员 —— 这一条是**跨版本纪律**，理由见下。
      //   · 读面 = `describe`（按**条目 id** 取表单，其 `value` 为已解析配置）；
      //     它在 **0.1.5 就存在**（`SettingsProvider.describe`）⇒ 换过去是**共同面**，不是新能力。
      //   · 写面 = `update`（两代同名同形）。
      // ⚠️ 2026-09-23 实测教训（**本表漏改的代价**）：漏改 ⇒ 契约恒报 `BROKEN (2 required)`
      //   ⇒ `hostService(ctx,'settings')` 判"不可用" ⇒ opencode 自动配置与多模态补丁**双双静默跳过**
      //   （不崩、不报错，只是什么都不做）。🔴 **typecheck 看不见它**（成员名是运行时字符串），
      //   只有**真机上跑一次**才看得见 —— 这正是 Docker 测试台存在的理由（bench V6）。
      // 🔴🔴 **2026-09-24 修正（我上一版自己引入的回归）**：本表**曾**把 `configure` 也列为 required。
      //   实测（`sys curl file://…/@deepseek-ai/dsh-settings/lib/index.js`，本机装机 = 0.1.5-rc.2）：
      //   **`configure` 根本不存在于 `SettingsProvider`**（它是 0.1.7 的 `SettingsForms` 才有的**页策略**）
      //   ⇒ 若把它算 required，则**在仍然在跑的老宿主上**，`settings` 会被判"不可用"，
      //   两条功能**又**变成静默跳过 —— 即：**修好了新宿主，却弄坏了老宿主**。
      //   ⇒ 判据（本条的一般化）：**`required` 成员必须是"两代都提供"的交集**；
      //     只在某一代存在的成员，**不得**进 required（它若真的必需，应由调用点自己守卫）。
      //   · `configure` 的调用点 = `surface/settings.ts`，**本就写成 `settings?.configure?.({auto:false})`**
      //     （可选链 + try/catch）⇒ **不要求它，零损失**：老宿主上只是多出一张宿主自动生成的设置页。
      { name: 'describe', kind: 'function' },
      { name: 'update', kind: 'function' },
    ],
    impact: '设置面板不装配 → 所有开关静默 no-op；opencode 路由自动配置与多模态补丁失效',
    required: true,
  },
  {
    // v1.30.12：web_fetch provider 接管（fake-ip 网络下宿主内置 provider 恒拒）
    id: 'web',
    name: 'web',
    access: 'injected',
    callSites: ['host/access', 'patches/web-fetch'],
    members: [{ name: 'registerFetchProvider', kind: 'function' }],
    impact: 'web_fetch provider 无法注册 → fake-ip 网络下 web_fetch 不可用',
    required: false,
  },
  {
    id: 'systemPrompt',
    name: 'systemPrompt',
    access: 'injected',
    callSites: ['seams/system-prompt', 'seams/context', 'trajectory/session'],
    members: [],
    impact: 'Induction（入口 skill 段）注入失效',
    required: true,
  },
  {
    id: 'sessionProjections',
    name: 'sessionProjections',
    access: 'injected',
    callSites: ['seams/cognitive-trajectory-lifecycle', 'trajectory/reconstruct'],
    members: [{ name: 'snapshot', kind: 'function' }],
    impact: '上下文压力读数失效 → rebuild 提醒不再触发',
    required: false,
  },
  {
    id: 'skills',
    name: 'skills',
    access: 'injected',
    callSites: ['seams/opencode-skills'],
    members: [],
    impact: 'opencode skill 兼容层（.opencode/skills 注册）失效',
    required: false,
  },
  {
    id: 'shellEnv',
    name: 'shellEnv',
    access: 'injected',
    callSites: ['seams/env'],
    members: [],
    impact: 'DSH_SERENITY_* 环境事实注入失效',
    required: false,
  },
  // ── 🔴 2026-12-11 删除两条「零调用陈旧声明」（由 tests/host-call-sites.test.ts 判出）──
  //
  // ① `agentLoop`（injected，members: []）
  //    **删因**：全 `src/` 零调用。它进 `inject` 的唯一后果是**无谓地要求一个宿主可能删掉的服务**
  //    —— 宿主真删了，我们的插件**装载就失败**，而功能本不需要它。
  //    0.3.0-alpha.1 明说「移除 agent-loop 工厂方法」，上一轮我靠人肉 grep 判"没踩到"；
  //    现在这条判据变成**机械的**。
  //    ⚠️ 宿主里 `agentLoop` 服务本身仍在（`dsh-agent-loop/lib/types/index.d.ts:15`）
  //    ⇒ 删的是**我们的声明**，不是宿主能力。
  //
  // ② `subagents`（lazy，members: startActivation | start 双路）
  //    **删因**：运行时零调用，只在 `host/type-contract.ts:125` 的**类型断言**里出现
  //    （校验宿主类型形状 ≠ 调用）。其 impact 字段自己就写着「现无消费者，仅备将来」——
  //    一条**自陈没有消费者**的声明。
  //    🔴 **双档知识不能丢**（`start` → `startActivation` 的改名史是宿主契约演进的实证）：
  //    该知识已在 `host/access.ts` 的 `hostSubagents` 删除注释 ＋ 本文件 `HostMember.anyOf`
  //    的文档里完整保留 ⇒ **代码不留、知识留在原地**（与当初删 `hostSubagents` 同口径）。
  {
    id: 'tokenMeter',
    name: 'tokenMeter',
    access: 'lazy',
    callSites: ['trajectory/rebuild'],
    members: [{ name: 'estimateMessage', kind: 'function' }],
    impact: 'rebuild shadow-price 定价失效（计量不准）',
    required: false,
  },
  {
    id: 'workspaceRegistry',
    name: 'workspaceRegistry',
    access: 'lazy',
    callSites: [
      'kernel/ccc-roots',
      'surface/http',
      'trajectory/alive',
      'trajectory/reconstruct',
      'wake/scheduler',
    ],
    // 🔴 2026-10-20（owner 裁决「死必须包含归档判断」）：`archivedSessionIds` 从
    //    "可选增强"升为**判活判据的一半**。宿主 `dsh-workspace` 的归档只往该集合加 id、
    //    **日志逐字节不动** ⇒ 只问"日志在不在"的实现在归档上必然判错。
    //    ⚠️ 它是 **getter**（`get archivedSessionIds()`），故 kind 记 `value`：
    //    探针读的是属性，不是调用。
    members: [
      { name: 'list', kind: 'function' },
      { name: 'archivedSessionIds', kind: 'value' },
      // 0.4.0-rc.1 起 Workspace 记录不再带 `path`，主目录经 environments.mainDirectory 读
      // （`host/workspace-path.ts`）；缺它 ⇒ 工作区按路径匹配恒失败（会话落「未分组」）。
      { name: 'environments', kind: 'value' },
    ],
    impact: 'CCC 自动发现回落失效 ＋ **归档状态不可知**（已归档会话会被误判成活载体）',
    required: false,
  },
  {
    id: 'sessionPersistence',
    name: 'sessionPersistence',
    access: 'lazy',
    callSites: ['kernel/ccc-roots'],
    members: [{ name: 'list', kind: 'function' }],
    impact: 'CCC 自动发现回落失效（诊断面受限）',
    required: false,
  },
  {
    id: 'sessionController',
    name: 'sessionController',
    access: 'lazy',
    callSites: ['wake/scheduler'],
    members: [{ name: 'resolveAgent', kind: 'function' }],
    impact: 'cognitive trajectory 冷会话唤醒不可用（只能唤醒已加载的 live 会话）——唤醒注册表投递降级',
    required: false,
  },
  {
    // 🆕 2026-12-20（owner 令「重启自动恢复要照顾到别的会话的 subagent」）：
    //    sessionController 对 origin=subagent 冷会话直接拒绝，只能经树根调 sendMessage 恢复投递。
    // 🆕 2026-12-23：`listDescendants` 供 reconstruct 守卫判「载体会话下是否还有 running 后代」。
    id: 'subagents',
    name: 'subagents',
    access: 'lazy',
    callSites: ['wake/scheduler', 'trajectory/reconstruct-guard'],
    members: [
      { name: 'sendMessage', kind: 'function' },
      { name: 'listDescendants', kind: 'function' },
    ],
    impact: '被打断的 subagent 会话无法自动续跑 ＋ reconstruct 守卫判不明（fail-safe 退回原地清空）',
    required: false,
  },
  {
    // 🆕 2026-12-20：读冷会话头部（origin/parentSession）找 subagent 树根；不改载入状态。
    id: 'sessionQuery',
    name: 'sessionQuery',
    access: 'lazy',
    callSites: ['wake/scheduler'],
    members: [{ name: 'observeSession', kind: 'function' }],
    impact: '冷 subagent 的身份/树根判不出 ⇒ 打断的中断兜底退回旧路径并失败',
    required: false,
  },
  {
    /**
     * 🔴 **2026-12-13 第四版（owner 裁「按 A」）**：网关的身份来源是**进程内 Peer**，不是 cookie。
     *
     * 四版沿革（每一版都被真机推翻前一次假设，⛔ 别再押宿主"可能有"的东西）：
     * - v1.28.2 押 `connection.authenticatedUrl` ＋ `authorizeIndex` ⇒ **0.3.0 删了这两个成员**；
     * - v1.141.0 押 `webApp.getAdvertisedUrl()` ⇒ **该装配没有 `webApp` 服务**
     *   （装载时 degraded 行逐字报过，是我没读）；
     * - v1.141.1 押 `connection.createPeer` ⇒ Peer **造出来了，但反代一次都没读它**
     *   ⇒ 真机仍 `401 unauthorized`（12 B 纯文本，与本条 impact 描述的症状互证）；
     * - **本版（v1.141.2）**：`createPeer` **＋** `connection.authentication.register`——
     *   把 `serenity_session` 注册成宿主认的凭据校验器。**造钥匙还要插进锁孔**，
     *   只造不插等于没做（这条是本条登记的核心理由）。
     *
     * ⚠️ 本条 `required: false`：缺它只是"网关退化为匿名反代"，⛔ 不该让整份插件起不来。
     */
    id: 'connection',
    name: 'connection',
    access: 'lazy',
    callSites: ['gateway/dsh-peer', 'gateway/server'],
    members: [{ name: 'createPeer', kind: 'function' }],
    impact: '双端口网关拿不到进程内 Peer → 外部反代按匿名处理（页面可用，受保护数据 401 unauthorized）',
    required: false,
  },
  {
    /**
     * 🔴 **v1.141.2 新增**：`connection` 的**凭据校验注册表**（不再是"造个 Peer 就算数"）。
     *
     * 为什么单列一条而不是并进 `connection`：
      * ① 它是**独立服务**（`ctx['connection:authentication']`，自带 inject 与 fiber 归属），
     *    宿主 `client-connection` 用 `new ConnectionAuthentication(ctx)` 单独 provide；
     * ② **缺失后果不同**：缺 `connection` ⇒ 连 Peer 都造不出；缺这一条 ⇒ 有 Peer 但宿主不认。
     *    并进一条会把两种降级糊成一种，真机排障时读不出差在哪。
     *
     * 消费点 = `registerSessionVoucher`：把 `serenity_session`（已过 TOTP/CSRF/失败锁定的真凭据）
     * 注册成 provider，返回 owner Peer。宿主 `authenticate()` 遍历 provider，**首个返回 Peer 的胜出**。
     *
     * 🔴 失败方向：取不到 ⇒ **不注册**，网关照常监听但受保护 API 恒 401。
     * ⛔ 不伪造 cookie（v1.28.2/v1.141.0 两次都栽在这条路上）。
     */
    id: 'connection:authentication',
    name: 'connection:authentication',
    access: 'lazy',
    callSites: ['gateway/dsh-peer'],
    members: [{ name: 'register', kind: 'function' }],
    impact: '网关会话无法注册为宿主凭据 → 3081 登录后受保护 API 恒 401 unauthorized（页面外壳仍可用）',
    required: false,
  },
  {
    /**
     * 🔴 **2026-12-11 补登记**（由 `tests/host-call-sites.test.ts` 判出"用了但没登记"）。
     *
     * 为什么之前漏了：它是**通过专用读取器** `hostAgentDefaultModel(ctx)` 访问的，
     * 而读取器住在 `host/access.ts` 里，**不在本表** ⇒ 契约只登记了"有读取器"，没登记"这是个依赖"。
     * 这正是本次工程化补丁要堵的那个洞：**读取器的存在不等于依赖被声明**。
     *
     * 消费点：`trajectory/session.ts` 的 `resolveAgentModel`。
     * 🔴 缺它的后果**不是**"少个默认值"，而是**整轮失败**：
     * `agents.create` 不传 `agentOptions` ⇒ `agent.options.model === undefined`
     * ⇒ 宿主 persona 模板 `powered by the {{model}} model` **严格插值抛错**。
     */
    id: 'agentDefaultModel',
    name: 'agentDefaultModel',
    access: 'lazy',
    callSites: ['host/access', 'trajectory/session'],
    members: [{ name: 'currentSelection', kind: 'function' }],
    impact: '模型热切换后旧会话载体的默认模型读不到 ⇒ 宿主 persona 严格插值抛错 ⇒ 整轮失败',
    required: false,
  },
  {
    /**
     * 绑定轨迹会话禁自动压缩（`seams/no-compaction.ts`）：从 agent 所属 preset 的隔离组
     * 取压缩引擎。缺它 ⇒ 无法接管，宿主仍会对绑定轨迹的会话自动压缩。
     */
    id: 'agentPresets',
    name: 'agentPresets',
    access: 'lazy',
    callSites: ['seams/no-compaction'],
    members: [{ name: 'serviceFor', kind: 'function' }],
    impact: '绑定轨迹的会话无法拦截宿主自动压缩（仍会被自动压缩）',
    required: false,
  },
  {
    /**
     * 🔴 **2026-12-11 补登记**（同批由调用面探针判出）。
     *
     * 消费点：`tools/diagram.ts`（把渲染好的 PNG 存进宿主附件域，返回可引用的 ref）。
     * 访问方式 = `ctx.get('attachments')` 结构化读取（**非** injected）。
     *
     * 缺失后果已由调用点自己降级处理（`skip(...)`）⇒ `required: false`。
     * ⚠️ `imageLimits.mediaTypes` 被读来判"宿主收不收 PNG"—— 那是**能力探测**，
     * 清单没列它是因为它是个**属性**而调用点做了存在性判断，与 members 的
     * "缺失即判不可用"语义不同。
     */
    id: 'attachments',
    name: 'attachments',
    access: 'lazy',
    callSites: ['tools/diagram'],
    members: [{ name: 'saveImage', kind: 'function' }],
    impact: 'diagram 图片无法落盘为宿主附件（降级为不产图，不影响文本交付）',
    required: false,
  },
  {
    // §0L（S142 2026-09-19）：「会话 ↔ 轨迹」绑定的宿主侧载体。
    //
    // 为什么登记（R↓）：§0L 实施后，**轨迹身份映射改存宿主的存储域**
    // （`~/.dsh/storages/`，与宿主自己的 `workspace.json` 同处同类），
    // 不再放 CCC 的 `.bindings.json`（owner 裁「放 CCC 不合适」）。
    // ⇒ storageDomain 由**可选**变为**真实依赖**，故与 tools/sessions 同级进表：
    //   将来宿主改名/移除时，`dashboard health` 与装载期告警会**响亮报出**，
    //   而不是让绑定读写静默失效。
    //
    // access 取 `lazy` 的依据（实测，非推测）：dsp 的 `inject` 列表
    // （src/index.ts L68）**不含** storageDomain ⇒ 属性直读 `ctx.storageDomain`
    // 在真实 cordis 下会**抛错** `cannot get property ... without inject`
    // （同 v1.31.4 的 subagents 陷阱）；产品侧必须走 `hostService`（= `ctx.get`）。
    // 实测（`tests/host/storage-domain.test.ts`，真实 cordis **兄弟 fiber** 拓扑）：
    // `hostService(ctx,'storageDomain')` 取到 `DomainFacility`。
    // 🔴 **引用更正（2026-09-25）**：原文写 `storage-domain-probe.test.ts` —— 那是**一次性探针**，
    //    已于 2026-09-19 **转化**为长期契约用例 `storage-domain.test.ts`（该文件头部第 10 行自述此事）
    //    ⇒ 原引用指向**已不存在的对象**。本处**只修引用**，结论与语义逐字未动。
    //
    // 域名约束（实测，实施时勿违）：`UNIT_NAME_RE = /^[a-z][a-z0-9_]*$/`
    // ⇒ 域名为 `serenity_bindings`（**下划线**；连字符 `serenity-bindings` 非法）。
    id: 'storageDomain',
    name: 'storageDomain',
    access: 'lazy',
    callSites: ['host/storage-domain'],
    members: [{ name: 'open', kind: 'function' }],
    impact: '轨迹绑定无处可存 → §0L 整体不可用（须退回"写会话日志"备选方案）',
    required: false,
  },
  // ── 浏览器半依赖的宿主 client 服务（2026-12-16 vendored ui-workspace 入账）──────────
  // 它们不在 node 宿主 ctx 上 ⇒ surface:'client' ⇒ probeHostContract 跳过。
  {
    id: 'remote',
    name: 'remote',
    access: 'injected',
    surface: 'client',
    callSites: ['client/workspace/index'],
    members: [{ name: 'directoryPicker', kind: 'value' }, { name: '$host', kind: 'value' }],
    impact: '左侧工作区/会话浏览与目录选择失效',
    required: false,
  },
  {
    id: 'slots',
    name: 'slots',
    access: 'injected',
    surface: 'client',
    callSites: ['client/workspace/index', 'client/workspace/shortcuts', 'client/workspace/toast/register'],
    members: [
      { name: 'register', kind: 'function' },
      { name: 'inject', kind: 'function' },
      { name: 'provideRoot', kind: 'function' },
      { name: 'entries', kind: 'function' },
      { name: 'subscribe', kind: 'function' },
      { name: 'registerFactory', kind: 'function' },
    ],
    impact: '左侧会话列表槽注册失效',
    required: false,
  },
  {
    id: 'remoteAccess',
    name: 'remoteAccess',
    access: 'injected',
    surface: 'client',
    callSites: ['client/workspace/index', 'client/workspace/session-actions/context-menus', 'client/workspace/shortcuts'],
    members: [{ name: 'source', kind: 'function' }],
    impact: '工作区/会话动作的权限判定失效',
    required: false,
  },
  {
    id: 'locale',
    name: 'locale',
    access: 'injected',
    surface: 'client',
    callSites: ['client/workspace/index', 'client/workspace/navigation', 'client/workspace/session-actions/context-menus', 'client/workspace/shortcuts'],
    members: [{ name: 'register', kind: 'function' }, { name: 'bind', kind: 'function' }],
    impact: '左侧列表文案字典注册失败',
    required: false,
  },
  {
    id: 'uiSession',
    name: 'uiSession',
    access: 'injected',
    surface: 'client',
    callSites: ['client/workspace/index', 'client/workspace/navigation', 'client/workspace/session-actions/context-menus', 'client/workspace/shortcuts'],
    members: [{ name: 'sessionStatus', kind: 'value' }],
    impact: '会话已读/运行状态的使用与展示失效',
    required: false,
  },
  {
    id: 'contextMenus',
    name: 'contextMenus',
    access: 'injected',
    surface: 'client',
    callSites: ['client/workspace/index', 'client/workspace/session-actions/context-menus'],
    members: [{ name: 'register', kind: 'function' }, { name: 'opener', kind: 'value' }],
    impact: '右侧/会话右键菜单项缺失',
    required: false,
  },
  {
    id: 'shortcuts',
    name: 'shortcuts',
    access: 'injected',
    surface: 'client',
    callSites: ['client/workspace/index', 'client/workspace/shortcuts'],
    members: [{ name: 'catalog', kind: 'value' }],
    impact: '工作区快捷键注册失效',
    required: false,
  },
  {
    id: 'layout',
    name: 'layout',
    access: 'injected',
    surface: 'client',
    callSites: ['client/workspace/navigation', 'client/workspace/shortcuts'],
    members: [{ name: 'beginNavigation', kind: 'function' }],
    impact: '会话切换导航 guard 失效',
    required: false,
  },
  {
    id: 'workspaces',
    name: 'workspaces',
    access: 'injected',
    surface: 'client',
    callSites: ['client/workspace/session-actions/context-menus', 'client/workspace/shortcuts'],
    members: [
      { name: 'list', kind: 'function' },
      { name: 'rename', kind: 'function' },
      { name: 'delete', kind: 'function' },
      { name: 'create', kind: 'function' },
      { name: 'insertBefore', kind: 'function' },
    ],
    impact: '工作区重命名/删除/创建/排序失效',
    required: false,
  },
] as const

interface HostEventContract {
  name: HostEventName
  /** 订阅方（文件） */
  site: string
  impact: string
  required: boolean
}

/**
 * **编译期契约**：事件名必须存在于宿主合并后的 `Events` 映射。
 *
 * 这是运行时无法验证的那一半——宿主事件是字符串键，`ctx.on('typo')` 不会报错，
 * 只会静默不订阅。`satisfies readonly (keyof Events)[]` 让 `dsh-develop typecheck`
 * 在名字写错/宿主改名时**编译失败**（v1.30.7，review F-04/F-05）。
 * 该 import 为 type-only，编译期擦除，不产生运行时依赖。
 */
export const HOST_EVENT_NAMES = [
  'agent/created',
  'agent/pre-step',
  'agent/assistant-stream',
  'agent/turn-stopping',
  'agent/status',
  'agent/inbox/inserted',
  // 🔴 v1.63.3：`agent/inbox/claimed` 已移出 —— 唯一订阅方（`unattended-seam.ts`）随无人值守功能
  // 整条退役。⚠️ **不是"该事件不存在了"**：宿主照常发它，只是 dsp 不再关心（本清单 = *我们订阅的*，
  // 不是宿主的全量事件表）。将来谁要再订阅，须同批加回这里 ＋ HOST_EVENTS ＋ type-contract 的字段钉。
  'agent/disposed',
  'session/event',
  'session/created',
  'session/disposed',
  'settings/document-updated',
  'tools/pre-execute',
  'tools/post-execute',
  'system-prompt/assemble',
] as const satisfies readonly (keyof Events)[]

type HostEventName = (typeof HOST_EVENT_NAMES)[number]

/**
 * dsp 订阅的宿主事件清单（与 HOST_EVENT_NAMES 同源；impact/site 供 health 报告与文档）。
 */
export const HOST_EVENTS: readonly HostEventContract[] = [
  { name: 'agent/created', site: 'seams/context.ts, gateway.ts, index.ts, seams/no-compaction.ts', impact: 'ACC 身份播种失效（identity + 工具可见性/restrict 不播种）', required: true },
  { name: 'agent/pre-step', site: 'seams/context.ts, seams/bootstrap.ts, seams/no-compaction.ts', impact: '上下文注入/首轮锚定失效', required: true },
  { name: 'agent/assistant-stream', site: 'sidecar/stream.ts', impact: 'sidecar 流式文本增量转发失效（sidecar 收不到 delta / 终帧 message）', required: false },
  { name: 'agent/turn-stopping', site: 'rebuild.ts', impact: 'rebuild 不执行', required: true },
  { name: 'agent/status', site: 'trajectory-session.ts, cro-turns.ts, seams/no-compaction.ts', impact: '等待空闲逻辑失效 / CRO「在跑」表恒空', required: false },
  { name: 'agent/inbox/inserted', site: 'seams/bootstrap.ts', impact: 'fake-initial-turns 注入失效', required: false },
  { name: 'agent/disposed', site: 'seams/lifecycle.ts', impact: 'per-会话内存态不清理（长跑泄漏）', required: false },
  { name: 'session/event', site: 'seams/bootstrap.ts', impact: '晋升状态失效', required: false },
  { name: 'session/created', site: 'weixin-bridge.ts', impact: '定时器/桥同步失效', required: false },
  { name: 'session/disposed', site: 'seams/lifecycle.ts', impact: 'per-会话内存态不清理（长跑泄漏）', required: false },
  { name: 'settings/document-updated', site: 'opencode-provider.ts, deepseek-vision-patch.ts（ns 过滤复评）', impact: 'opencode 路由 / 多模态补丁热改不再自愈（自动配置仍覆盖首次）', required: false },
  { name: 'tools/pre-execute', site: 'seams/guards.ts', impact: '机械守卫（safe-mode/路径/白名单）失效', required: true },
  { name: 'tools/post-execute', site: 'seams/cognitive-trajectory-lifecycle.ts, seams/trajectory-name-hint.ts, seams/msm-skill-notice.ts, seams/session-md-full-read.ts, seams/uncapped-result-restore.ts', impact: 'cognitive-trajectory-assistant 计分失效 / 轨迹命名提示与 MSM 清单不注入 / praxis 全文被宿主折叠', required: false },
  { name: 'system-prompt/assemble', site: 'seams/bootstrap.ts', impact: '工具目录两阶段装配失效', required: false },
] as const

/**
 * dsp **被验证过的宿主版本档**（单一真相源）—— 每档 = 一个半开区间 `[floor, ceiling)`。
 *
 * 🔴🔴 **2026-12-13：收敛为单档 `^0.3.0-rc.1` —— 主动放弃 0.2.x 兼容**（owner 令，逐字：
 * 「我认为不必保留对0.2.2的兼容」）。
 *
 * ## 为什么能"单档"（前几轮的顾虑在这一轮不成立了）
 * 历史上的多档是为了**不把本机正在跑的宿主堵死**（`^0.2.0-rc.1` 会硬拒本机的 `0.1.7-rc.2`）。
 * 而现在的情形完全不同：**0.3.0 是升级目标本身**，本机要么升上去、要么不装新版 dsp ——
 * 两者不共存，所以不需要"同时声明两个档"。
 *
 * ## 为什么必须显式加这一档（⛔ 不能靠旧档"包含"它）
 * 宿主门用的是**真 semver**：`semver.satisfies(runtime, range, { includePrerelease: true })`。
 * 而 `^0.2.1-rc.1` 对**预发布**只放行**同一 `major.minor.patch`** ⇒ **`0.3.0-rc.1` 不满足它**。
 * 🔴 这一点已被 **docker bench 实测证实**（2026-12-13，宿主 0.3.0-rc.1 容器内）：
 * 装着旧 peer 范围的插件包被**整包拒绝 ＋ 回滚**，日志逐字：
 * 「installation rejected: … is incompatible with dsh 0.3.0-rc.1 … restored package.json, pnpm-lock.yaml, and node_modules.」
 * ⇒ 这不是推断，是**真机读数**。
 *
 * ## 2026-12-29：底档抬到 `0.4.0-rc.1`（仍单档；放弃 0.3.x 兼容）
 * 0.4.0-rc.1 删掉 `ISessions.search` 与 `selectSessionDirectory`（0.3.x 没有
 * `searchStream` / `listedWorkingDirectory`），双档无法同时编过两套类型 ⇒ 照 0.3.0 先例硬切。
 * 上界 `0.5.0` 覆盖 `0.4.0` 正式版与整条 `0.4.x` minor 线（D98／D99 同口径）。
 *
 * ## ⛔ 被否的方案
 * - **保留 `^0.1.7 || ^0.2.0 || ^0.2.1 || ^0.3.0` 多档**：owner 已明令"不必保留 0.2.2 兼容"；
 *   留着它还会让我们**继续为一个不再支持的宿主维护断言**（成本持续，收益为零）。
 * - **只写 `^0.3.0-rc.1` 而不改 peerDependencies**：会"代码支持但装不上"（§5.2 实测过的形态）。
 *   ⇒ 两者**必须同批改**：本文件是唯一真相源，`REQUIRED_HOST_RANGE` 由它派生。
 */
export const VERIFIED_HOST_BANDS: readonly { floor: string; ceiling: string }[] = [
  // 2026-12-29 0.4.0-rc.1 适配（owner 令单档硬切，照 0.3.0 先例）：searchStream /
  // listedWorkingDirectory / SessionSearchItem 在 0.3.x 不存在，0.3.x 兼容因此放弃。
  { floor: '0.4.0-rc.1', ceiling: '0.5.0' },
]

/**
 * 与 `package.json` 的 `peerDependencies` **逐字同串**的宿主版本范围（由 {@link VERIFIED_HOST_BANDS} 派生）。
 *
 * 🔴 这个字符串**就是**宿主门（`evaluatePluginCompatibility`）拿去跑 `semver.satisfies` 的那个串
 * ⇒ 它与档表**必须一致**（"声明 union、判定单档"是一种自相矛盾）。
 * 一致性由 `tests/host-contract.test.ts` 的**跨文件对账用例**钉住（读 package.json 逐字比对）。
 */
export const REQUIRED_HOST_RANGE = VERIFIED_HOST_BANDS.map((b) => `^${b.floor}`).join(' || ')

/**
 * 与 `peerDependencies['@deepseek-ai/cordis']` **逐字同串**的 cordis 范围。
 *
 * 🔴 **2026-12-29 升 `^4.2.0` → `^4.3.0`**：0.4.0-rc.1 的 `@deepseek-ai/dsh` 依赖
 * `@deepseek-ai/cordis: ~4.3.0`（其 loader/include peer 同步抬至 `~4.3.0`）；
 * 本仓类型基准必须与运行时同 minor，否则 4.3.0 改签的 API 会"类型合法、运行时错"。
 *
 * ⚠️ **为什么单列一个常量而不是各测试各钉字面量**：
 * 升级时两份测试各写一份 `^4.0.4` ⇒ **改一处必漏另一处**（本轮就是两条红同时炸）。
 * 与 {@link VERIFIED_HOST_BANDS} 同口径：**声明一处，判据派生**。
 */
export const REQUIRED_CORDIS_RANGE = '^4.3.0'

interface HostContractIssue {
  id: string
  kind: 'service' | 'member' | 'version'
  detail: string
  impact: string
  required: boolean
}

export interface HostContractReport {
  ok: boolean
  checked: number
  hostVersion: string | null
  versionOk: boolean
  issues: HostContractIssue[]
}

/** 最小 semver 比较（无依赖）：返回 -1 / 0 / 1；解析失败返回 null */
export function compareSemver(a: string, b: string): number | null {
  const parse = (v: string): [number, number, number, string] | null => {
    const m = /^(\d+)\.(\d+)\.(\d+)(?:-(.*))?$/.exec(v.trim())
    if (!m) return null
    return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ?? '']
  }
  const pa = parse(a)
  const pb = parse(b)
  if (!pa || !pb) return null
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return (pa[i] as number) < (pb[i] as number) ? -1 : 1
  }
  // 预发布版本低于同版本正式版
  const ra = pa[3]
  const rb = pb[3]
  if (ra === rb) return 0
  if (ra === '') return 1
  if (rb === '') return -1
  return ra < rb ? -1 : 1
}

/**
 * 宿主版本是否落在 dsp **被验证过的档**（{@link VERIFIED_HOST_BANDS}）之内。
 * 无版本信息 → 视为未知（ok=false，detail 说明），不猜测。
 *
 * 🔴 **逐档判**（v1.50.x，0.2.0-rc.1 适配轮）：判据 = "∃ 档：`version >= floor ∧ version < ceiling`"。
 * 曾经的做法是"从 `REQUIRED_HOST_RANGE` 剥前缀取一个 floor ＋ 一个显式 ceiling"——
 * **单档假设一旦不成立（改联合范围），那个正则就会取到垃圾**（详见 {@link VERIFIED_HOST_BANDS}
 * 的注释）⇒ 故本函数**只读档表**，不再从范围串反推。
 * ⚠️ 手写比较器**不实现 semver 的 range 语义**（本条只做"区间内/外"），这也是必须逐档判的原因。
 */
export function checkHostVersion(version: string | null): { ok: boolean; detail: string } {
  if (version === null) return { ok: false, detail: `host version unknown (required ${REQUIRED_HOST_RANGE})` }
  let matched = false
  let belowEveryFloor = true
  let unparseable = false
  for (const band of VERIFIED_HOST_BANDS) {
    const floor = compareSemver(version, band.floor)
    const ceiling = compareSemver(version, band.ceiling)
    if (floor === null || ceiling === null) {
      unparseable = true
      break
    }
    if (floor >= 0) {
      belowEveryFloor = false
      if (ceiling < 0) {
        matched = true
        break
      }
    }
  }
  if (unparseable) {
    return { ok: false, detail: `host version "${version}" not parseable (required ${REQUIRED_HOST_RANGE})` }
  }
  if (matched) return { ok: true, detail: `host ${version} within ${REQUIRED_HOST_RANGE}` }
  // 连**最低一档的下限**都没够到 ⇒ 用 "below the verified floor"（这是最老的宿主形态）
  if (belowEveryFloor) return { ok: false, detail: `host ${version} is below the verified floor (required ${REQUIRED_HOST_RANGE})` }
  // 够到了某档下限、但不落在任何档内（如高于最高档的 ceiling）
  return { ok: false, detail: `host ${version} is outside the verified range (required ${REQUIRED_HOST_RANGE})` }
}

/** 结构化读取宿主服务（lazy → ctx.get；injected → 直接属性，属性缺失再试 ctx.get） */
function readService(ctx: unknown, name: string, access: HostAccess): unknown {
  return access === 'lazy' ? hostService(ctx, name) : hostInjected(ctx, name)
}

/**
 * 探针：核对运行中的宿主是否仍满足 dsp 依赖的服务与成员。
 *
 * @param ctx 宿主插件上下文（真实 cordis Context；测试可传结构化替身）
 * @param hostVersion 运行中宿主版本（`readDshVersion()` 结果；null = 未知）
 * @param services 要核对的契约（**缺省 = 全局 {@link HOST_SERVICES}**）。
 *
 * 🔴 为什么允许注入（2026-12-11 加）：`anyOf` 是**契约机制**，不是某个服务的属性。
 * 原来那组 `anyOf` 测试拿 `subagents` 当标本，而它作为"零调用陈旧声明"被删了 ——
 * 若跟着删测试，**机制就再也没有判据**（下次有人改坏 anyOf 分支时不会有任何红）。
 * ⇒ 让探针收一份契约入参：测试可以喂**合成的契约条目**去验机制，
 * 而生产路径不传参数、行为完全不变。
 */
export function probeHostContract(
  ctx: unknown,
  hostVersion: string | null = null,
  services: readonly HostServiceContract[] = HOST_SERVICES,
): HostContractReport {
  const issues: HostContractIssue[] = []
  let checked = 0
  for (const svc of services) {
    if (svc.surface === 'client') continue
    checked += 1
    let value: unknown
    try {
      value = readService(ctx, svc.name, svc.access)
    } catch {
      value = undefined
    }
    if (value === undefined || value === null) {
      issues.push({
        id: svc.id,
        kind: 'service',
        detail: `service "${svc.name}" not available (${svc.access})`,
        impact: svc.impact,
        required: svc.required,
      })
      continue
    }
    for (const member of svc.members) {
      checked += 1
      const actual = (value as Record<string, unknown>)[member.name]
      const ok = member.kind === 'function' ? typeof actual === 'function' : actual !== undefined
      if (!ok) {
        // 🔴 `anyOf` 族：**同族任一可用即算通过**（宿主改名的双路实现，见 HostMember.anyOf）
        if (member.anyOf !== undefined) {
          const siblings = svc.members.filter((m) => m.anyOf === member.anyOf)
          const anyOk = siblings.some((m) => {
            const v = (value as Record<string, unknown>)[m.name]
            return m.kind === 'function' ? typeof v === 'function' : v !== undefined
          })
          if (anyOk) continue
          issues.push({
            id: `${svc.id}.${member.anyOf}`,
            kind: 'member',
            detail: `service "${svc.name}" is missing every ${member.kind} of "${member.anyOf}" `
              + `(${siblings.map((m) => m.name).join(' | ')})`,
            impact: svc.impact,
            required: svc.required,
          })
          continue
        }
        issues.push({
          id: `${svc.id}.${member.name}`,
          kind: 'member',
          detail: `service "${svc.name}" is missing ${member.kind} "${member.name}"`,
          impact: svc.impact,
          required: svc.required,
        })
      }
    }
  }
  const version = checkHostVersion(hostVersion)
  if (!version.ok) {
    issues.push({ id: 'host.version', kind: 'version', detail: version.detail, impact: '契约未经该宿主版本验证（漂移风险）', required: false })
  }
  const ok = issues.every((i) => !i.required)
  return { ok, checked, hostVersion, versionOk: version.ok, issues }
}

// ── 宿主契约的统一取数口（C5「观察面归一」，S142 2026-09-15；v1.34.2 纠正其缓存设计）──

/**
 * 取宿主契约报告——**每次调用现探**（`ctx` 决定"问谁"，**不缓存"答案"**）。
 *
 * 为什么**不缓存**（R↓：一个被实测推翻的设计，留档以免重犯）：
 * v1.34.1 曾把 `apply()` 时的探针结果存为模块级快照，理由是"两者对**同一个已装载的宿主**
 * 问同一个问题，第二次计算的答案**不可能不同**，成本却是一次全服务遍历"。
 * **该前提被实测证伪**（本机 2026-09-15，v1.34.1 部署后）：
 *  - `apply()` 跑在装载早期，表中 `access:'lazy'` 的服务**尚未实例化**（`ctx.get` 返回 undefined）
 *    ⇒ 启动探针把它们记为 `not available (lazy)`；
 *  - 到 `dashboard health` 被调用时它们早已可用 ⇒ **现探给的是相反结论**。
 *  - 实测差异：快照 = `checked 36 / issues 3`（含 `workspaceRegistry not available` ＋ 后果
 *    "工作区白名单下拉为空"），而**同一时刻** `GET /serenity/cccs` 正常返回 **4 个工作区**
 *    （含 3 个无 live 会话的冷 CCC）⇒ 快照渲染出的是**假阴性**。
 * ⇒ 「两次探针」**不是重复计算，问的是两个时刻**；缓存答案 = 把装载瞬间的观测冒充运行态事实。
 *
 * 保留统一入口的收益（这才是 C5 的正确部分）：取数口唯一——`container-status` / `kit-ops`
 * 只问这一个函数；将来若要"筛掉装载期噪声"，只需改这一处。
 *
 * @param ctx 宿主上下文；**未给** ⇒ 返回 `null`（不猜、不暗跑探针）
 * @param hostVersion 运行中宿主版本（`readDshVersion()`；null = 未知）
 */
export function hostContractReport(ctx?: unknown, hostVersion: string | null = null): HostContractReport | null {
  if (ctx === undefined) return null
  return probeHostContract(ctx, hostVersion)
}

/** 单行摘要（启动告警用） */
export function summarizeHostContract(report: HostContractReport): string {
  if (report.ok && report.issues.length === 0) {
    return `host contract ok (${report.checked} checks, host ${report.hostVersion ?? 'unknown'})`
  }
  const required = report.issues.filter((i) => i.required)
  const optional = report.issues.filter((i) => !i.required)
  const head = required.length > 0 ? `host contract BROKEN (${required.length} required)` : `host contract degraded (${optional.length} optional)`
  return `${head}: ${report.issues.map((i) => i.detail).join('; ')}`
}
