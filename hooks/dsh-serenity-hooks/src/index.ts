/**
 * dsh-serenity-hooks — 宁静号 ACC harness（Native Cordis 插件，DSH 运行时）
 *
 * 形态（DSH 官方 native hook 约定）：name / inject / Config / apply，无 default export。
 *
 * 能力：
 *   1. 真实 DSH 工具注册（2026-12-21 起 1 个工具）：serenity_bash（唯一 ACC 操作入口，
 *      其余能力与收编的宿主工具/原 im-bridge 工具都是它的原生命令）
 *   2. 拦截缝机械约束：tools/pre-execute + ctx.tools.guard（安全模式/黑名单/路径守卫）
 *
 * 加载：~/.dsh/config.yaml 加 insert 行（免改 DSH 源码），插件包装入 DSH node_modules。
 *
 * 配置：进程级 Config（cordis.yml 提供）+ 运行时读取 CCC 的 .opencode/serenity.json（规范位置，.dsh 回退）。
 */

import type { Context } from 'cordis'
import type { Config } from './config-schema.js'
import { registerGuards } from './seams/guards.js'
import { registerBootstrap } from './seams/bootstrap.js'
import { registerKeeper } from './seams/cognitive-trajectory-lifecycle.js'
import { registerSessionMdFullRead } from './seams/session-md-full-read.js'
import { registerUncappedResultRestore } from './seams/uncapped-result-restore.js'
import { registerSkillMsmNotice } from './seams/msm-skill-notice.js'
import { registerContext } from './seams/context.js'
import { registerEntrySkillSectionGlobal } from './seams/system-prompt.js'
import { registerTrajectoryNameHint } from './seams/trajectory-name-hint.js'
import { registerBoundSessionNoCompaction } from './seams/no-compaction.js'
import { registerStatusApi, resolveWorkspace } from './surface/http.js'
import { registerVoyageApi } from './surface/voyage/page.js'
import { registerEnv } from './seams/env.js'
import { registerOpencodeSkills } from './seams/opencode-skills.js'
import { normalizeHostToolAllocation } from './trajectory/policy/rules.js'
import { cccRootForCwd } from './kernel/ccc-roots.js'
// C4 块 B：端口只从集中端口表取（默认值不再散写）。
// ⚠️ 2026-10-19：本文件**不再直接引用任何端口常量** —— 两个消费方都随 轨迹约束调试面（3099）退役：
// `MAIN_WEB_PORT`（原 `readWebPort()` 的回退值）与 `RETIRED_SK_DEBUG_PORT`（原调试面默认端口）。
// 端口表本身仍保留，`surface/` 各处照旧从 `kernel/ports.ts` 派生。
import { hostContractReport, summarizeHostContract } from './host/contract.js'
import { readDshVersion } from './surface/status.js'
import { registerSettingsSection } from './surface/settings.js'
import { registerGateway } from './gateway/server.js'
import { registerRelay } from './relay/server.js'
import { SerenityTrajectoryCatalog } from './trajectory/catalog-stream.js'
import { registerRebuildTurnHook } from './trajectory/rebuild.js'
import { registerReconstructTurnHook } from './trajectory/reconstruct.js'
import { registerWakeScheduler, sendToCognitiveTrajectory } from './wake/scheduler.js'
import { disposeSidecars } from './sidecar/manager.js'
import { registerSidecarStream } from './sidecar/stream.js'
import { registerDisposer } from './host/effect.js'
import { registerCroTurnTracking } from './cro/turns.js'
import { registerTrajectorySubscriptions, defaultSubscriptionDeps } from './trajectory/subscriptions.js'
import { registerWeixinBridge } from './im/bridge.js'
import { registerEmailBridge } from './email/poller.js'
import { registerWeixinSendApi } from './im/send.js'
import { registerWeixinOutputGuard } from './im/guard.js'
import { registerLifecycle } from './seams/lifecycle.js'
import { registerOpencodeAutoConfig } from './patches/opencode-provider.js'
import { registerDeepseekVisionPatch } from './patches/deepseek-vision.js'
import { registerImChannel } from './im/channels.js'
import { weixinChannel } from './im/weixin-channel.js'
import { qqChannel } from './im/qq-channel.js'
import { feishuChannel } from './im/feishu-channel.js'
import { createSerenityBashTool } from './tools/serenity-bash/index.js'
// v1.128.0（owner 2026-11-09 令）：ACC 级浏览器槽位管理器。**放在 ACC 而不是某个 skill 里**，
// 因为"浏览器进程属于谁 / 哪个会话忘了关"是跨 CCC 的问题 —— 而忘了关浏览器的代价
// （整机功耗异常、风扇长转）是**容器级**的，不是某条轨迹的。
import { registerSlotWatchman } from './tools/browser-slot/index.js'
// （C4 块 A 顺带清理：`registerDisposer` 的 import 自 C2 删掉 轨迹约束 root 重试定时器后已无使用点）

export const name = 'dsh-serenity-hooks'

/** 主动调用的服务；其余（agent 事件）随 harness 装配必然存在
 *  （v1.28.0 适配 0.1.2-rc.1：+ 'settings'——B4 settings 服务由 provider 插件加载后才有）
 *
 *  🔴 2026-12-11 移除 `agentLoop`：全 `src/` 零调用（`tests/host-call-sites.test.ts` 判出），
 *  契约条目此前已删。它留在 `inject` 里的唯一后果是**无谓地要求一个宿主可能删掉的服务**
 *  —— 宿主 0.3.0-alpha.1 明说「移除 agent-loop 工厂方法」，真删了 ⇒ 我们的插件**装载失败**，
 *  而功能本不需要它。删的是**我们的声明**，⛔ 不是宿主能力。 */
export const inject = ['tools', 'webServer', 'sessions', 'shellEnv', 'skills', 'agents', 'systemPrompt', 'sessionProjections', 'settings', 'web']
// 配置形状（类型 ＋ schemastery schema）住在 `config-schema.ts`；这里原样 re-export 保持公共 API。
export type {
  CccLifecycleConfig,
  HumanChannelAccountConfig,
  HumanChannelConfig,
  HumanChannelSubscriptionConfig,
} from './config-schema.js'
export {
  Config,
  cccLifecycleSchema,
  emailAccountSchema,
  emailSubscriptionSchema,
  hostToolAllocationSchema,
  humanChannelAccountSchema,
  humanChannelSubscriptionSchema,
} from './config-schema.js'

export function apply(ctx: Context, config: Config): void {
  // review F-05（v1.30.7）：装载时核对宿主契约（服务/成员/宿主版本）——把"静默漂移"
  // 变成启动可见信号。探针自身永不抛错：宿主对插件 apply 抛错会导致整个 dsh 启动失败
  // （app-boot 的 "plugin(s) failed to load" 语义），探针不能成为新的单点。
  try {
    // C5（2026-09-15）：宿主契约走统一取数口 `hostContractReport`——**每次现探，不缓存答案**。
    // v1.34.2 纠正：装载瞬间 `lazy` 服务尚未实例化，把这次观测缓存下来会让 `dashboard health`
    // 长期渲染假阴性（实测：快照报 workspaceRegistry 缺失，而 /serenity/cccs 同时正常返回 4 个工作区）。
    const report = hostContractReport(ctx, readDshVersion())
    if (report !== null && report.issues.length > 0) console.warn(`[serenity-hooks] ${summarizeHostContract(report)}`)
  } catch {
    /* 探针失败不阻断插件装载 */
  }
  // v1.31.0（S142 用户洞察「微信桥是 ACC 提供的，发送能力也应是 ACC 的工具」）：
  // IM 通道注册必须发生在工具装配**之前**——`im-bridge` 的 description 读通道枚举
  // （imChannelIds）。可见性不在这里判定：未配置通道的 CCC 由 guards 逐 agent
  // `tools.restrict({deny:['im-bridge']})` 从清单中移除（未配置 = 模型看不到）。
  registerImChannel(weixinChannel)
  // QQ **出站**通道（官方 QQ Bot）：注册进同一张通道表，`im-bridge({channel:"qq"})` 才可见。
  registerImChannel(qqChannel)
  // 飞书**出站**通道（官方飞书机器人）：同一个注册表，`im-bridge({channel:"feishu"})` 可见。
  registerImChannel(feishuChannel)
  if (config.tools) {
    // v1.158.0（owner 2026-12-16 19:28 令）＋ 2026-12-21 收编：ACC 的能力全是 serenity_bash 的原生命令
    // （文件操作 ＋ dashboard/praxis/ontology/git/msm/localstore/skill/trajectory/admin/diagram/browser
    //  ＋ read/grep/read_image/web_fetch/im-bridge）——注册面 = 1 个常驻工具。
    ctx.tools.register(createSerenityBashTool(ctx))
    // 🔴 2026-12-17 owner 裁「browser_slot 搬进去」：浏览器能力是 serenity_bash 的 `browser` 原生命令，
    //    不再是独立注册的工具（工具名 browser_slot 已从注册面消失）。
  }
  const hostToolAllocation = normalizeHostToolAllocation(config.hostToolAllocation)
  if (config.guards) {
    registerGuards(ctx, { configPaths: config.serenityConfigPaths, hostToolAllocation })
  }
  if (config.keeper) {
    registerKeeper(ctx, { configPaths: config.serenityConfigPaths, defaultThreshold: config.keeperThreshold })
  }
  if (config.context) {
    registerContext(ctx, { configPaths: config.serenityConfigPaths, entrySkillMaxChars: config.entrySkillMaxChars, hostToolAllocation })
  }
  // 全局注册入口 skill 系统提示词 section（任何会话自动获得 xx-serenity 全文）
  registerEntrySkillSectionGlobal(ctx)
  // 轨迹命名提示：绑定的轨迹没有 name.md 时，经 additionalContexts 在工具结果后提醒它起名
  registerTrajectoryNameHint(ctx)
  // 绑定轨迹的会话由 ACC rebuild 接管，宿主 compaction-basic 不得再自动压一次。
  // 手动 /compact 仍走 compactNow，保留为人明确要求的逃生口。
  registerBoundSessionNoCompaction(ctx)
  if (config.api) {
    // 侧边栏轨迹清单的推送面（typert remote stream `serenityTrajectory/catalog`）：
    // 写动作落盘后经 notifyCatalog 唤醒流立刻重算（见 docs/sidebar-trajectory-stream-design.md）。
    const trajectoryCatalog = new SerenityTrajectoryCatalog(ctx)
    registerStatusApi(ctx, {
      configPaths: config.serenityConfigPaths,
      notifyCatalog: () => { trajectoryCatalog.notify() },
    })
    // S142 §12.44：宁静号航行动画（ACC 层静态资产）——
    // /serenity/voyage 发 assets/serenity-voyage.html（无参=全屏版 / ?card=1=卡片模式），
    // 供会话头部状态胶囊展开卡片（SafeModePanel 的 sp-pop）当背景层用。
    // 🔴 2026-10-18：词表按**请求所属 CCC** 运行时注入（owner 报「别的 CCC 也显示 home-serenity」）。
    //   根解析**复用 surface/http.ts 的 resolveWorkspace** —— 与状态面板同一套判据（单一真相源），
    //   ⛔ 不在这里另写一份"找 CCC"的逻辑（那会长出第二份会漂的实现）。
    registerVoyageApi(ctx, {
      resolveRoot: (req) => {
        const url = new URL(req.url ?? '/', 'http://localhost')
        const ws = resolveWorkspace(ctx, {
          sessionId: url.searchParams.get('sessionId') ?? undefined,
          workspace: url.searchParams.get('workspace') ?? undefined,
        })
        return cccRootForCwd(ws)
      },
    })
  }
  // v1.21 分层：简单配置（开关/阈值）注册到 dsh 原生设置面板（零改 DSH；
  // 旧 RC 白名单存在时 client 侧自动降级，账号复杂配置走宁静号面板不受影响）
  registerSettingsSection(ctx, config)
  // 🔴🔴 **`reconstruct` 工具面已于 2026-11-20 整条删除**（owner 令「同意，工具面删掉即可」）。
  //
  // ## 为什么删（判据链，⛔ 不是"少一个工具更干净"）
  //   ① **它没有提供 `rebuild` 入口提供不了的东西**：`cognitive_trajectory` 的 `case 'rebuild'`
  //      在累计量 ≥ 阈值时**已经机械改道**成换代，而本工具的 `execute` 也只是调同一个
  //      `queueReconstruct` —— 两条路终点是同一行代码、连阈值都是同一个常量
  //      ⇒ **可见条件与改道条件恰好同域**，工具面是纯冗余。
  //   ② **它与本轨迹自己的裁定冲突**：交接提醒那条（owner 2026-11-17 裁 1.A）**只指名 `rebuild`**，
  //      理由逐字是「**模型不需要第二个动作名**」。留着一个我们不指望模型用的动作名，
  //      正是 D151「退役功能的残留引用是零信号熵」。
  //   ③ 它还只在超预算时冒出来、没有任何提示解释它是干什么的 ⇒ 模型看到它只会多一次犹豫。
  //
  // ## 删掉的是什么、留下的是什么（⚠️ 别把"删工具"读成"删能力"）
  //   · **删**：`src/tools/reconstruct.ts` 整个文件 ＋ 本处的注册 ＋
  //     `trajectory/reconstruct.ts` 的 `makeReconstructWhen` / `supportsActivation`（只被它使用）
  //     ＋ 那个「注册带准入条件」的机制（本插件**唯一**使用者，至此零使用者）。
  //   · **留**：`queueReconstruct` / `performReconstruct` / turn-stopping 执行点 —— **换代能力一字未动**，
  //     它现在**只有一个入口**：模型调 `rebuild`，超阈值自动改道。
  //
  // ## 🔴 一处必须补的（⛔ 否则是净损失）：观测面
  //   `makeReconstructWhen` 原是**唯一**写诊断快照的地方（那 `when` 每步都跑 ⇒ 读数密集）。
  //   删掉它 ⇒ 只剩"超阈值才落"的那一次。⇒ 已把**观测搬到改道那一支**
  //   （`tools/cognitive-trajectory.ts` 的 `case 'rebuild'`），并在那里补齐 `activation` 之外的字段。
  //   ⚠️ 如实登记的代价：**取样密度下降**（从"每步节流 60s"变成"每次改道一次"）。
  //      但那条读数的用途本来就是"证实机制读到了数"，而**改道那一刻正是唯一有用的时刻**。
  // v1.21 F1：双端口网关（第二监听器 + 登录 + 反代；v1.22 起 plugin 全局——
  // enabled 读 DSH settings 开关，host/port/accounts 读全局文件，不依赖具体 CCC；
  // 旧 CCC localstore 配置在首个 agent/session-start 时一次性迁移）
  registerGateway(ctx)
  registerRelay(ctx)
  // v1.22.4 定稿：cognitive_trajectory rebuild（原 session_rebuild）排队 → agent/turn-stopping 时执行真正清空（复用旧会话原地重来）
  registerRebuildTurnHook(ctx)
  // 🆕 v1.121.0：reconstruct 的换代执行点（与 rebuild 同形：**无 pending 零开销**）
  registerReconstructTurnHook(ctx)
  // 🔴 v1.139.11（owner 2026-11-30 令「这个 guard 下掉，它配套功能都下掉了」）：**输出守卫整条下线**。
  //    原 v1.26.3「最终输出敏感词检测 + steer 打回重生成」。
  //    判据（实测，两条各自独立成立）：
  //    ① **它的触发面是空集** —— `isExternalFaceSession()` 的两个分支：`isTrajectoryConstrained()`
  //       依赖 `<轨迹目录>/trajectory-constraint.json`，而全容器实测 **0 个**该文件；
  //       `sessionId.startsWith('rebuild-')` 的 `rebuild-` 前缀**全仓零生产者**（grep 只命中本判据自身）——
  //       与 2026-11-15 删掉的 `acp-` 分支是**同一种死代码**，只是当时没顺手查这一个。
  //    ② **它正是 owner 截图里那条"太浪费智能"的打回** —— 每条命中都要模型整段重写一遍。
  //    ⚠️ **连带退役**（同批，避免留半死的词表/常量）：`guard/filter.ts` ＋ `guard/seam.ts` 整目录、
  //       注入点 #7、`tests/output-guard.test.ts`。
  // 🆕 v1.137.13（owner 2026-11-20 令）：**读 SESSION.md 一次给全文**。
  //    「由于 SESSION.md 的本质，无论多大都需要一次全读，故节约的是调用次数」
  //    ⇒ 机械层无视 `limit`/`offset`，恒给全文；**模型的调用习惯不必改**。
  //    🔴 只改模型读的那一面（content），⛔ 不动结构化 value（那会用打断用量统计）。
  registerSessionMdFullRead(ctx)
  // 🆕 2026-12-16 22:5x（owner 令）：`serenity_bash` 的 uncapped 命令（praxis）不被宿主 spill-policy 折叠
  //    「加大限制量到不超 或者专门给 praxis 豁免」⇒ 取豁免（只动我们自己的命令；全局 12500 预算不动）。
  registerUncappedResultRestore(ctx)
  // 🆕 2026-12-01（MSM × Skill 面 C，owner 六轮原话之一）：
  //    「加载 skill 自动列出 msm 不用去重，因为 skill 加载频率远低于 msm 执行频率」
  //    ⇒ `skill` 工具成功后，把它持有的 MSM 清单作为**独立一条** `additionalContexts` 追加。
  //    🔴 **不去重**是刻意的：低频事件去重会把"我要再看一眼"变成沉默（判据见该文件头注）。
  //    ⛔ 不覆盖 `content`（那是面 B 与 full-read 的地盘，各改各的字段）。
  registerSkillMsmNotice(ctx)
  // v1.21 F3：use 激活宁静号会话时同步重命名当前 dsh 会话（在 createCognitiveTrajectoryTool 内实现，
  // naming.enabled 简单配置门控；sessionTitle 可选服务守卫）
  if (config.env) {
    registerEnv(ctx)
  }
  if (config.opencodeSkills) {
    registerOpencodeSkills(ctx)
  }
  // Anchored Standard 两阶段工具目录（S137，移植 xiaobright/dsh-anchored-standard）：
  // 协议固有（S142 用户原则：任何 CCC 抽象层都是宁静号/ACC）——默认开启不可关、
  // 零配置面，锚定消息与机制参数全部代码固化（旧 serenity.json bootstrap 段 v1.19.5 起忽略）
  registerBootstrap(ctx)
  // ⛔ F4 轨迹约束调试面（v1.25.0 实验性，端口 3099）**已于 2026-10-19 整条退役** ——
  // owner 令「面板里 轨迹约束的内容不要了，下掉吧，功能也检查下，应该下掉了」。
  // 墓碑与完整边界说明见**本文件最末尾**那一段（删了什么／没删什么／旧配置残留怎么处置）。
  // F4c ACP / F4d 建议问答页（v1.26.0 实验性，**2026-10-15 owner 裁「砍掉外部问答」⇒ 整面退役**）：
  // `acp-core.ts` / `acp-http.ts` / `PublicAskEditor.tsx` 连同本处装配、面板键与配置链**一并删除**。
  // 旧配置里若残留 `acpEnabled`/`acpHttpPort`/`publicAskEnabled`/`acp.*`/`publicAsk.*`
  // ⇒ **静默忽略**（同 `rebuildEnabled`／`wakeSchedulerEnabled` 的处置；schemastery 非 strict）。
  // 🔴 退役理由与替代路径：本仓"ACP"当年是**自造 HTTP＋HTML**（无官方 SDK、无生态），而官方
  // `@deepseek-ai/dsh-acp` 现已发布且与本机宿主同档 ⇒ 外部接入改走**官方 ACP ＋ 现成客户端**。
  // 判据与代价（失去"按角色提问"）见 S142 `2026-10-14T2255-…-external-ask-retirement-and-acp-research.md`。
  // Autopilot Trajectory（ACC 周期自唤醒，v1.26.12 实验 → v1.27.4 正式化）已于 2026-09-15
  // 整段退场（所有者裁决 (a)）——ACC 不再提供周期自唤醒：机制/时钟/`container_admin autopilot`
  // 域/面板区块全部删除。CCC 侧的自主巡航改走 `msm autopilot-round`（S151 自管理链，
  // 真相源 = S151 SESSION.md §1/§1b/§1c）。此处**不得**再注册任何周期时钟。
  // CRO（Continuous Re-Occurrence，S142 §7.8 / `docs/cro-design.md`；owner 2026-09-19
  // 令「在 dsp 做一版实现」）：让一条轨迹**自带一段程序**，由调度器每 tick 跑它、由其判定
  // 该不该唤起。归属 = **机制属 ACC / 程序属 CCC**；运行契约 = **只 spawn，从不 import**
  // （设计 §2.3 B 案：进程边界同时挡掉"ACC 依赖 CCC 源码路径"与"用户程序语法错放倒 ACC"）。
  // 🔴 本行**必须在 `registerWakeScheduler` 之前**：后者会立刻跑第一次 tick，而 CRO 快照的
  // `binding.runningSessionIds` 唯一数据源就是这张表（晚装 = 首拍读到空表 = 谎报"没在跑"）。
  // 评估与投递面在 tick 内（`wake/scheduler.ts` 的 `runCroPhase`），本行只装"是否正在跑轮次"。
  registerCroTurnTracking(ctx)
  // cognitive trajectory 唤醒注册表（D58，v1.32.0）：中心调度器——5min tick 投递「未来时刻 + 一条
  // message」的一次性唤醒（可自唤醒、可跨 cognitive trajectory）。冷会话经 ctx.sessionController
  // 载入后投递。🔴 **本钟无闸**（2026-09-21 所有者令砍掉 `wakeSchedulerEnabled`）⇒ **恒武装**、
  // 永不因闸跳过；tick 内**另一层**总闸是 CRO 阶段的 `croEnabled`（只停 CRO，**不影响**本注册表
  // 投递）。这是 ACC 唯一的轨迹调度机制。
  registerWakeScheduler(ctx)
  // Sidecar 常驻子进程（docs/sidecar-design.md）：插件的装卸点统一收口 —— dispose 时全部 kill
  registerDisposer(ctx, 'Sidecar 常驻进程', () => disposeSidecars())
  // Sidecar 流式文本增量（docs/sidecar-design.md §7）：监听宿主 agent/assistant-stream，
  // 只转发给已订阅（channel.onDelta）且在跑的 Sidecar；未订阅零新增帧。
  registerSidecarStream(ctx)
  // 🆕 v1.107.0 轨迹消息订阅（owner 2026-11-01 令）：观察者盯一组轨迹，
  // **任一成员「一轮结束」就通知观察者**。⚠️ 它是**通知不是控制** —— 不带"它做了什么"，
  // 也不赋予指挥权。判据复用 `agent/status` running→idle（D244 已定死：turn-stopping 不是轮结束），
  // ⛔ 不另立判据。配置 = `.opencode/serenity.json` 的 `trajectorySubscriptions`。
  // 🔴 放在 `registerWakeScheduler` **之后**：订阅的投递走调度器的 `sendToCognitiveTrajectory`，
  //    时钟先武装再挂订阅，避免"事件来了但投递通道还没起"的窗口。
  // ⚠️ **root 不在装配期固定**：一个宿主进程可能服务多个 CCC（实测 3 个），
  //    装配期只拿得到一个根 ⇒ 必然错。⇒ 每次事件按**该会话自己的 cwd** 解析根
  //    （注入 `rootForSession`，见下方 `defaultSubscriptionDeps`）。
  registerTrajectorySubscriptions(ctx, defaultSubscriptionDeps(ctx, sendToCognitiveTrajectory))
  // 🆕 v1.128.0 浏览器槽位看守（owner 2026-11-09 令）：5min 一拍，找"长期不动 / CPU 过高 /
  // 占用超时 / 进程已死"的槽位，**反向向占用它的轨迹注入一条提醒**。
  // 🔴 它只提醒、**不代为释放** —— 只有占用者知道那个浏览器还有没有用。
  // 🔴🔴 **v1.128.2：这里原先是 `cccRootForCwd(process.cwd())`，那是个静默失效** ——
  //    宿主进程 cwd 是**用户家目录**（不在任何 CCC 内）⇒ 恒返回 null ⇒ tick 第一行就 return
  //    ⇒ **看守一次都没工作过**，且没有任何日志。现在改为由看守自己在每拍用
  //    `listCccs(ctx)` 枚举全部 CCC 根（那是"本机有哪些 CCC"的唯一权威枚举）。
  //    ⚠️ 不在这里固定根：一个宿主服务多个 CCC（实测 3 个），装配期定一个必然是错的。
  registerSlotWatchman(ctx)
  // F4c-3 微信桥（v1.27.0 实验性）：CCC 级配置（serenity.json weixin + localstore 凭据）→
  // 多账号 iLink 轮询 + 消息路由到 轨迹约束 role。enabled=false 未配置 → 零资源占用。
  registerWeixinBridge(ctx)
  // ACC 级邮箱桥：全局账号 + 每账号收件 poller（配置热生效；未启用零资源占用）
  registerEmailBridge(ctx)
  // v1.30.9（S142 用户需求"微信桥支持被调用发消息给指定用户"）：主动发送入口——
  // 只绑 127.0.0.1 的独立监听器（默认 3082；plugin 全局配置 weixinApi），供**非 agent 调用者**
  // （外部脚本/集成）使用。v1.31.0 起 agent 侧统一走 im-bridge 工具（进程内直调 + 记录），
  // 旧 CCC MSM weixin-send 已退役；此 HTTP 入口保留（发送与记录都经桥，outgoing hook source=proactive）。
  registerWeixinSendApi(ctx)
  // 🔴 面 E（官方 ACP）**已整面删除**（owner 2026-10-19 裁「完整删除整个 ACP 的实现」）。
  // 退役理由（实测，非口味）：`dsh-acp` 无 `session/load` 且 `session/resume` **不回放历史**
  // ⇒ ACP 客户端每次连上只能**新建会话**，看不到既有对话；上游 discussion #6324 同证。
  // 对一个"长期轨迹"系统，这个客户端体验无法接受 ⇒ 整面移除，IM 通道只剩微信。
  // ⚠️ 旧配置残留 `acpFace*` / `im.*` ⇒ **静默忽略**（schemastery 非 strict，同既有退役键处置）。
  // v1.30.16（S142 用户"约束不够，LLM 不听"）：手动输出模式机械闸门——turn-stopping 检查
  // 本轮是否真的成功调用过输出工具（im-bridge，v1.30.x 为 weixin-send），未发送则 steer 打回
  // （≤2 次）。**措辞归 CCC 角色提示词**（本闸门只给机制事实 + 已填参数标记），与"ACC 管机制 /
  // CCC 管内容"边界一致。
  registerWeixinOutputGuard(ctx)
  // review F-08（v1.30.8）：生命周期——agent/session 销毁清理 per-会话状态 +
  // 插件卸载/HMR 停掉自起资源（轨迹约束调试页/微信桥；否则端口占用与重复轮询）
  registerLifecycle(ctx)
  // v1.31.7（S142 用户"dsp 装好就自动配上，省得用户配"）：opencode zen/go 路由头自动配置——
  // DSH 用的 pi-ai **库**本身不发 opencode 路由头（pi CLI 是应用层自己加的），
  // 缺 `x-opencode-session` 时 /zen/go 直接 400。本步经官方 settings 面补齐头；
  // 环境有 OPENCODE_API_KEY 时自动建 opencode-go 路由。缺省开，缺省值以下才跳过。
  if (config.opencodeProvider?.autoConfigure !== false) {
    registerOpencodeAutoConfig(ctx)
  }
  // v1.40.x（S142 §26 §0x-9，owner 2026-09-19 令「临时的我允许」）：DeepSeek 多模态补丁——
  // 给 id 含 `deepseek` 的模型补 `input` 的 `image`，因为"模型能否收图"在 DSH 里靠**声明**
  // （`declaredInput(entry.input) ?? base?.input ?? [...defaultInput]`），而**不在内置目录**的模型
  // 走 `DEFAULT_INPUT = ["text"]` 兜底 ⇒ 支持图片的模型被当成只能收文字。
  // 与上一条同款通道（`settings.update` 写 `llm-pi-ai`）、同款"永不抛错"纪律。
  // 🔴 临时功能，缺省开；`visionPatch.enabled=false` 停止再补（不回滚已写入的值）。
  if (config.visionPatch?.enabled !== false) {
    registerDeepseekVisionPatch(ctx, true)
  }
}

// ⛔ 【2026-10-19 整条退役】F4 轨迹约束调试服务（面 D / 端口 3099）已删除。
//
// owner 令（逐字）：「面板里 轨迹约束的内容不要了，下掉吧，功能也检查下，应该下掉了」
//
// ── 删了什么 ────────────────────────────────────────────────────────────────
//   · 装配：`registerTrajectoryDebug()`（连同它依赖的 `resolveTrajectoryRoot` 与 `readWebPort`，两者只为它服务）
//   · 面本体：`surface/debug.ts` 整文件（原 `role/轨迹约束/debug.ts`，S11 搬来）：listener/路由/HTML
//   · 配置键：`轨迹约束Enabled` / `轨迹约束DebugPort`（provenance 见 `surface/settings.ts`）
//   · 界面：设置面板「轨迹约束调试」行（`client/SettingsSection.tsx`）
//
// ── ⚠️ 没有删什么（这个区分是本次最重要的一条）─────────────────────────────────
//   `trajectory-constraint.json` 那套**轨迹约束面机制**（工具白名单 / 模型 / 纪律参与项）**仍在用**：
//     · 判据与读盘 = `trajectory/policy/profile.ts`（`trajectoryConstraintForSession`）
//     · 施加点     = `seams/guards.ts`（工具面收窄）、`seams/cognitive-trajectory-lifecycle.ts`（纪律）
//   ⇒ 退役的是"一个调试 HTTP 面"，**不是**"轨迹约束 这个约束面"。
//   两者同名不是同一件事：面是给人手工问答用的窗口，约束面是轨迹自己的能力边界。
//
// ── 旧配置残留 ──────────────────────────────────────────────────────────────
//   `轨迹约束Enabled` / `轨迹约束DebugPort` 写了也不认（schemastery 非 strict ⇒ 静默忽略），
//   与 `rebuildEnabled` / `wakeSchedulerEnabled` / `acpEnabled` 同款处置，**不写迁移代码**。
//
// ── 为什么整段删而不是留空壳 ────────────────────────────────────────────────
//   留壳会让下一个人以为"开关还在、只是没接"，而它其实**已经没有实现面**了。
//   本轨判据：**留死行比删更坏**（它会在下次出现同名模块时静默豁免）。
//
// ── 历史（供追溯，不再是活文档）──────────────────────────────────────────────
//   该面曾解决两个真缺陷：v1.30.13「CCC root 解析失败永不重试」与
//   v1.30.14「同拍双次 start → EADDRINUSE」。两个缺陷的修法形态（反应式再触发 /
//   在飞标志 / 持久来源兜底）随面退役而**失效**，教训已登记在维护 skill 的
//   `references/55-criteria-discipline.md`。
