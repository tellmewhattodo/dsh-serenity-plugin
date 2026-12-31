/**
 * config-schema.ts — 插件 Config 的**机器级**形状：类型面 ＋ schemastery schema。
 *
 * 为什么从 `index.ts` 拆出来（ACC 重构 拍 3 分层重组）：index.ts 只留插件入口
 * （name / inject / apply 装配体）；配置形状是**独立的一层**（面板层 / 部署层 / 读取面
 * 都按它对账），与装配顺序无关。公共 API 不变：index.ts 原样 re-export 本文件的全部导出
 * （含同名类型 `Config` 与常量 `Config`）。
 */
import type { Volatile } from 'cordis'
import z from '@deepseek-ai/schemastery'
import { DEFAULT_SERENITY_CONFIG_PATHS } from './kernel/ccc.js'
import type { EmailAccountSettings, EmailAuth, EmailEndpoint, EmailSettings, EmailSubscriptionSettings } from './email/types.js'

/**
 * human-channel（人机信道）的**机器级**配置形状（2026-09-26 owner 定案 ⇒ 实现方案 §2.2）。
 *
 * ## 为什么落在这里
 * **插件 Config 本身就是机器级的**（宿主 `serenity-hooks` 命名空间，一个 dsh 进程一份），
 * 而 human-channel 的三张表（账号 ／ 订阅 ／ 主控）天然是**跨 CCC** 的 ⇒ 不必新造文件。
 *
 * ## 为什么只有一种拼写（与 `gatewayEnabled` ／ `gateway.enabled` 那对刻意不同）
 * 那一对是「面板层扁平键」与「部署层嵌套段」的分工；human-channel 是**结构化表**，
 * 面板整块读写它 ⇒ **多一种拼写就多一个会漂的真相源**。
 *
 * ## 各字段为什么一律不 `.required()`
 * schemastery 的「不 `.required()` 即可选」⇒ 手写 Config ／ 部署 bundle 里可以整段不给。
 * 🔴 **实测更正（2026-09-26，真 schemastery）**：经宿主 Loader 解析后**本段恒存在** ——
 *    `Config({}).humanChannel` = `{accounts:[],subscriptions:[],relay:{},sending:{allow:['*']}}`
 *    （子段对象被**物化**、数组取各自缺省）。⇒ 「没设过」在**解析面上不可观测**；那与
 *    「面板层扁平键刻意无缺省」（`gatewayEnabled` 那一类，为的是让位给部署层）是**两回事**。
 * ⇒ 由此两条纪律：① 缺省值**只在 schema 写一次**（读取面的缺省与它同值，不各写一套）；
 *    ② 读取面仍要能处理「整段不存在」（手写 Config ／ 未走宿主解析的调用方）。
 *    ⚠️ 另实测：显式 `sending.allow: []` **穿过解析仍为 `[]`**（`.default()` 不吞显式空数组）——
 *    这是「谁都不许」语义的地基。
 *
 * 🔴 **`relay.ccc` = 唯一主控**：人设（机器级），**CCC 不得自声明**（自声明 = 自己给自己发通行证）。
 * 🔴 **`sending.allow` 缺省 `['*']`** = 所有 CCC 都能发给人（owner Q7 裁决）；显式 `[]` = 谁都不许
 *    （**不是**"回退到 `*`" —— 见投影的 `??` 语义）。
 */
/**
 * human-channel **账号表的一行**（机器级）。
 * 🔴 声明成 `type` 而**不是** `interface`：`type` 的对象字面量形态带**隐式索引签名**
 * ⇒ 才满足 schemastery 内部 `ObjectS<X extends Dict>` 对 `Dict` 的约束（`interface` 不带）。
 */
export type HumanChannelAccountConfig = {
  /** 账号 id（机器内唯一；订阅表按它引用） */
  id?: string
  /** 渠道实现名（注册表里的 id；`weixin` ／ `qq` ／ 将来的 `mail`） */
  channel?: string
  /** 该账号轮询开关（缺省 true —— 投影归一为定值布尔） */
  enabled?: boolean
  /** 凭据（owner Q3：落插件 Config，机器级；面板可编辑） */
  token?: string
  /** 渠道侧的用户标识（iLink 的 `ilink_user_id`） */
  userId?: string
}

/** human-channel **订阅表的一行**：`(账号, 用户) → (CCC, 角色)`（声明为 `type` 的理由同上） */
export type HumanChannelSubscriptionConfig = {
  /** 账号 id（∈ `accounts[].id`） */
  account?: string
  /** 渠道侧的用户标识（如 `userA@im.wechat`；`*` = 通配兜底） */
  user?: string
  /** 目标 CCC（别名） */
  ccc?: string
  /** 目标 轨迹约束角色名（∈ 该 CCC 的 `轨迹约束.roles`） */
  role?: string
}

export interface HumanChannelConfig {
  /** 账号表（`id` 是订阅表引用它的键；`channel` 是渠道实现名，如 `weixin`） */
  accounts?: HumanChannelAccountConfig[]
  /**
   * 订阅表：`(账号, 用户) → (CCC, 角色)` —— **收到**谁的消息。
   * 🔴 机器级**显式表**，**不得**由"该 CCC 有没有 轨迹约束角色"推断（owner 2026-09-26 更正）：
   * 轨迹约束 用途很多（传话员只是其一），推断会让**为别的目的建的 轨迹约束 被静默误接上微信**。
   */
  subscriptions?: HumanChannelSubscriptionConfig[]
  /** 主控（relay）：**唯一**可做跨 CCC 动作的 CCC */
  relay?: {
    /** CCC 别名（空白 ／ 缺省 ⇒ 无主控，投影归一为 `null`） */
    ccc?: string
  }
  /** 出站（CCC → 人）：谁能给人发消息 */
  sending?: {
    /** 白名单（`*` = 全体；缺省 `['*']`）；显式 `[]` = 谁都不许 */
    allow?: string[]
  }
}

/** 插件配置（cordis.yml 提供；进程级） */
export interface Config {
  /** CCC 配置相对路径（运行时从根读取）；缺省 .opencode/serenity.json（规范）+ .dsh/serenity.json（回退） */
  serenityConfigPaths?: string[]
  /** 注册真实工具 */
  tools?: boolean
  /** 注册拦截缝守卫 */
  guards?: boolean
  /** 注册 session-keeper DCP 提醒 */
  keeper?: boolean
  /** keeper 缺省阈值 */
  keeperThreshold?: number
  /** 注册 ACC 上下文注入（session-start + prompt-submit） */
  context?: boolean
  /** 注册 HTTP 状态接口（WebUI 停靠栏） */
  api?: boolean
  /** 身份注入时并入 CCC 入口 skill 内容（0 = 不注入） */
  entrySkillMaxChars?: number
  /** 注册 shell.env（DSH_SERENITY_* 环境事实） */
  env?: boolean
  /** 兼容 opencode skill 标准（provider：.opencode/skills 扫描注册） */
  opencodeSkills?: boolean
  /** F1 双端口网关（简单配置；entry 默认值，运行时经 DSH settings） */
  gateway?: { enabled?: boolean }
  /** F2 超限重建（entry 默认值，运行时经 DSH settings） */
  rebuild?: { enabled?: boolean; thresholdK?: number }
  /** F4 轨迹约束（实验性）：调试服务启停（entry 默认值，运行时经 DSH settings） */
  轨迹约束?: { enabled?: boolean; debugPort?: number }
  /**
   * v1.31.7 opencode 路由自动配置（plugin 全局；S142 用户"省得用户配"）：
   * 补 `llm-pi-ai.providers.<opencode 路由>.headers` 的路由头；环境有 OPENCODE_API_KEY 时建路由。
   * 缺省开（`!== false` 判定）；关闭后一切回到"用户手抄"。
   */
  opencodeProvider?: { autoConfigure?: boolean }
  /**
   * v1.40.x DeepSeek 多模态临时补丁（plugin 全局；S142 owner 2026-09-19 令）：
   * 给 id 含 `deepseek` 的模型补 `input: [...,"image"]`——因为 DSH 里"模型能否收图"靠**声明**，
   * 而**不在内置目录里**的模型走 `DEFAULT_INPUT = ["text"]` 兜底 ⇒ 明明支持图片却被当成只能收文字。
   * 缺省开（`!== false` 判定）。🔴 **临时功能**：owner「以后 dsh 做得更完善了我们这个功能再下掉」
   * ⇒ 关闭 = 停止再补；**不回滚已写入的值**（写的是"该模型支持图片"这个**事实**，不是偏好）。
   */
  visionPatch?: { enabled?: boolean }
  /** human-channel（人机信道；**机器级**；2026-09-26 owner 定案）—— 见 `HumanChannelConfig` */
  humanChannel?: HumanChannelConfig
  /** ACC 全局邮箱桥（机器级；凭据在账号行；同 humanChannel 落点）
   *  🔴 面板可读写（owner 2026-12-21 令）⇒ schema 标 `.volatile()` ⇒ 解析后是 Volatile 包装，
   *  读取面经 `surface/settings.ts` 的 `unwrapVolatile` 解包。 */
  email?: Volatile<EmailSettings>
  /**
   * **宿主级按轨迹分配工具**（`hostToolAllocation`，owner 2026-12-18）—— **机器级**（插件 Config）。
   *
   * 与 CCC 级 `toolAllocation`（`.opencode/serenity.json`）同一语义（分配=独占），
   * 但作用域是整台 dsh 宿主：所有 CCC 的会话 + 非 CCC 会话都受它管。
   * 形态：`{ "<cccName>/<轨迹编码或目录名>": ["<工具名>", …] }`（也可省略 `<cccName>/`）。
   * 表内工具只有命中目标的会话可见+可调；其余会话（别的 CCC、未绑定、非 CCC）一律隐藏+拒。
   * 为什么需要它：CCC 级配置只管本 CCC；别的 CCC 的配置里没有这张表 ⇒
   * 第三方插件的工具（如 computer_*）在那儿照常露出。这张表把「只给谁用」提到一处。
   */
  hostToolAllocation?: Record<string, string[]>
  /**
   * **按 CCC 的生命周期配置**（owner 2026-12-19，实验性）—— 机器级，键 = CCC 名（`.serenity` 首行）。
   *
   * 面板「轨迹生命周期」按 CCC 逐项设定后写在这里。🔴 必须 `.volatile()`：宿主设置面的读写
   * 只认 volatile 字段（非 volatile 既不上表单，`configForms.set` 也会被拒
   * 「Config field cccLifecycle is not volatile」）。读取优先级：CCC 值覆盖全局
   * `rebuildThresholdK`；quiet rebuild 开关缺省关。读侧唯一入口 = `surface/settings.ts` 的
   * `resolveRebuildThresholdK` / `resolveQuietRebuild`（已解包 Volatile）。
   */
  cccLifecycle?: Volatile<Record<string, CccLifecycleConfig>>
  // ── 设置面板层（扁平键）────────────────────────────────────────────────
  // 🔴 这些键是**旧 `settings.yaml` 的段名/字段名，故意原样保留**（v1.47 A 案）：
  //    0.1.7 起设置页由「profile 条目 Config」投影而来，而本插件条目 id 逐字 = `serenity-hooks`
  //    （= 旧 settings.yaml 的段名）⇒ 宿主的 `importLegacyDocument()` 会把旧值导入同一命名空间，
  //    声明了这些键 ⇒ **旧值零迁移自动生效**（schemastery 非 strict 会保留未声明键，但读取需要声明）。
  //    ⚠️ **一律不带 `.default()`**：带上就永远非 undefined，部署层（`gateway.enabled` 等）
  //    会被无声压死。读取优先级见 `surface/settings.ts`：面板层 > 部署层 > 内建缺省。
  /** F1 双端口网关总开关（面板层；部署层同义键 = `gateway.enabled`） */
  gatewayEnabled?: Volatile<boolean | undefined>
  // 🔴 v1.49.0（owner 2026-09-26 裁决）：`rebuildEnabled` 的**声明也删掉**（不只删 schema）——
  //    该键已退役、**无任何读取方**；留着声明只会让"旧值仍被导入"看起来像还有这个功能。
  //    旧配置残留该键 ⇒ 静默忽略（schemastery 非 strict ⇒ 未声明键不会让旧文档被拒）。
  /** F2 触发阈值（K token；面板层；部署层同义键 = `rebuild.thresholdK`） */
  rebuildThresholdK?: Volatile<number | undefined>
  // ⛔ 2026-10-19：`轨迹约束Enabled` / `轨迹约束DebugPort` **已删除**（轨迹约束调试面 3099 整条退役）。
  //    旧配置残留这两个键 ⇒ 静默忽略（schemastery 非 strict），同上面 `rebuildEnabled` 的处置。
  //    🔴 注意区分：退役的是**调试面**；`trajectory-constraint.json` 的**轨迹约束面机制**仍在用
  //    （判据 = `trajectory/policy/profile.ts`），只是它本来就不经这两个键。
  /** CRO（轨迹自编程唤起）总闸（面板层；无部署层同义键；缺省开） */
  croEnabled?: Volatile<boolean | undefined>
  // 🔴 v1.63.3（owner 2026-10-18 裁「砍掉无人值守功能，整个砍掉，已经证实没意义了」）：
  //    `unattendedEnabled` 的**声明也删掉**（不只删 schema）—— 该功能已整条退役、**无任何读取方**。
  //    旧配置残留该键 ⇒ **静默忽略**（schemastery 非 strict，同 `rebuildEnabled` / `wakeSchedulerEnabled` 的处置）。
}

// 🔴 **刻意不写 `z<Config>` 标注**（v1.47.2 起）：volatile 键的**输入形状**（裸 `boolean`）与
// **解析后形状**（`Volatile<boolean | undefined>`）**必然不同**，而 `z<Config>` 只用**一个**
// 类型参数同时充当两侧 ⇒ 一加 `.volatile()` 就是 TS2322（实测：`required().default` 两侧互不兼容）。
// 与宿主自己的做法一致：`dsh-agent-default-model` 也是「`Config` 声明解析后形状（带 `Volatile`）
// ＋ `static Config: z<ObjectS<…>, ObjectT<…>, 'plain'>` 走推导」，**不手写 `z<Config>`**。
// ⇒ **schema ↔ 解析后接口的对账改由机械 pin 承担** = `tests/config-volatile.test.ts`。
// 🔴 **human-channel 的行 schema 必须「具名 ＋ 显式类型标注」**（2026-09-26 实测，别改回去）：
//    `Config` 是 `declaration: true` 下的**导出常量**，其**推导类型**里只要出现
//    `z.array(z.object({…}))`，tsc 就**无法命名**该类型 —— 报
//    `TS2742: The inferred type of 'Config' cannot be named without a reference to …cosmokit`。
//    根因在 schemastery 的类型面：`array<X>` 展开成 `Schema<TypeS<X>[], …>`，而
//    `TypeS<X>` 落到 `ObjectS<X> = {…} & Dict`，`Dict` 来自 cosmokit，**schemastery 的公开
//    类型面没有按名再导出它**（`ObjectS` 在全局命名空间里，`Dict` 不在）。
//    ⇒ 标注成 `Schemastery.Schema<…>`（**全局命名空间**里的名字 ⇒ 可命名）。
//    ⚠️ 实测**不**可行的写法（别重试）：① 内联 `z.array(z.object({…}))` ② 具名但不标注
//       ③ 把常量 `export` 出去 ④ `Schemastery.Schema<…>` / `Schemastery.Schemastery<…>`
//       （命名空间里没有这两个名字）。可用的名字 = **全局接口 `Schemastery<S,T>`**
//       （它在 `declare global` 里与同名命名空间并存）⇒ 本文件起别名 `SchemaOf`。
/** schemastery 的 schema 类型（别名只为可读；**名字取自全局命名空间**，见上方 TS2742 说明） */
type SchemaOf<S, T = S> = Schemastery<S, T>
/** human-channel 账号行 schema（行形状 = `HumanChannelAccountConfig`） */
export const humanChannelAccountSchema: SchemaOf<HumanChannelAccountConfig> = z.object({
  id: z.string(),
  channel: z.string(),
  enabled: z.boolean().default(true),
  token: z.string(),
  userId: z.string(),
})
/** human-channel 订阅行 schema：`(账号, 用户) → (CCC, 角色)` */
export const humanChannelSubscriptionSchema: SchemaOf<HumanChannelSubscriptionConfig> = z.object({
  account: z.string(),
  user: z.string(),
  ccc: z.string(),
  role: z.string(),
})
/** 宿主级按轨迹分配 schema（行形状 = `Record<string, string[]>`）；TS2742：须显式标注 */
export const hostToolAllocationSchema: SchemaOf<Record<string, string[]>> = z.dict(z.array(z.string())).default({})

const emailEndpointSchema: SchemaOf<EmailEndpoint> = z.object({
  host: z.string(),
  port: z.number(),
  security: z.string().default('tls'),
}) as unknown as SchemaOf<EmailEndpoint>
const emailAuthSchema: SchemaOf<EmailAuth> = z.object({
  kind: z.string(),
  username: z.string(),
  password: z.string(),
  clientId: z.string(),
  refreshToken: z.string(),
  tokenEndpoint: z.string(),
  scope: z.string(),
}) as unknown as SchemaOf<EmailAuth>
export const emailAccountSchema: SchemaOf<EmailAccountSettings> = z.object({
  accountId: z.string(),
  address: z.string(),
  name: z.string(),
  enabled: z.boolean().default(true),
  imap: emailEndpointSchema,
  smtp: emailEndpointSchema,
  auth: emailAuthSchema,
  folders: z.array(z.string()).default(['INBOX']),
  allowCccs: z.array(z.string()).default(['*']),
  markRead: z.boolean().default(false),
  maxAttachmentMB: z.number(),
})
export const emailSubscriptionSchema: SchemaOf<EmailSubscriptionSettings> = z.object({
  account: z.string(),
  from: z.string(),
  to: z.string(),
  subject: z.string(),
  ccc: z.string(),
  trajectory: z.string(),
})

/**
 * 一个 CCC 的生命周期配置（`cccLifecycle[<CCC 名>]`；CCC 名 = `.serenity` 首行）。
 * 缺省不写 `rebuildThresholdK` ⇒ 回落全局面板值；`quietRebuild` 缺省关（实验性功能）。
 */
export interface CccLifecycleConfig {
  /** 该 CCC 的重建阈值覆盖（K token）；缺省回落全局 `rebuildThresholdK` */
  rebuildThresholdK?: number
  /** 该 CCC 的 quiet rebuild（空闲重建）配置 */
  quietRebuild?: { enabled?: boolean; thresholdK?: number }
}
/** 按 CCC 的生命周期配置 schema（TS2742：须显式标注） */
export const cccLifecycleSchema: SchemaOf<Record<string, CccLifecycleConfig>> = z.dict(z.object({
  rebuildThresholdK: z.number().min(50).max(4000),
  quietRebuild: z.object({
    enabled: z.boolean(),
    thresholdK: z.number().min(10).max(2000),
  }),
})).default({})

/** 会议记录的机器级配置（volatile 结构化段；面板「会议记录」组读写）。 */
export interface MeetingConfig {
  /** 'auto' 或引擎 id：os-native / local-gpu / sensevoice-local / deepseek-asr */
  engine: string
  /** 'zh' 或 'auto' */
  language: string
  /** 分片时长（秒） */
  chunkSeconds: number
  /** 注入间隔（分钟） */
  injectMinutes: number
  keepAudio: boolean
  localGpuEnginePath: string
  localGpuModelPath: string
}
export const meetingSchema: SchemaOf<MeetingConfig> = z.object({
  engine: z.string().default('auto'),
  language: z.string().default('zh'),
  chunkSeconds: z.number().min(30).max(110).default(60),
  injectMinutes: z.number().min(1).max(60).default(5),
  keepAudio: z.boolean().default(false),
  localGpuEnginePath: z.string().default(''),
  localGpuModelPath: z.string().default(''),
})

export const Config = z.object({
  serenityConfigPaths: z.array(z.string()).default([...DEFAULT_SERENITY_CONFIG_PATHS]),
  tools: z.boolean().default(true),
  guards: z.boolean().default(true),
  keeper: z.boolean().default(true),
  keeperThreshold: z.number().default(150),
  context: z.boolean().default(true),
  api: z.boolean().default(true),
  entrySkillMaxChars: z.number().default(30000),
  env: z.boolean().default(true),
  opencodeSkills: z.boolean().default(true),
  // v1.21 简单配置 entry 默认（schemastery：字段不 required 即可选）
  gateway: z.object({ enabled: z.boolean().default(false) }),
  // v1.49.0（owner 2026-09-26 裁决）：「超限重建总开关」`rebuild.enabled` **已砍掉** ——
  // 长期验证下超限重建已能很好地代替上下文压缩 ⇒ 不再需要"整体关掉"这个逃生门。
  // 同族先例 = `wakeSchedulerEnabled`（2026-09-21 砍掉，旧键静默忽略）。
  rebuild: z.object({ thresholdK: z.number().min(50).max(4000).default(400) }),
  // ⛔ 部署层的 `轨迹约束: { enabled, debugPort }` 段已删（轨迹约束调试面 3099 整条退役，2026-10-19）。
  //    两个字段都只喂那个面；旧文档（cordis.yml / profile）里残留该段 ⇒ 静默忽略。
  //    🔴 与 **`轨迹约束.roles` 不是一个东西**：那段更早（v1.71.0 重做）就已退役，
  //    而**轨迹约束面**现在住 `<轨迹目录>/trajectory-constraint.json`，与这里无关。
  opencodeProvider: z.object({ autoConfigure: z.boolean().default(true) }),
  visionPatch: z.object({ enabled: z.boolean().default(true) }),
  // ⚠️ 面 E（官方 ACP）的部署段 `acpFace` **已删除**（owner 2026-10-19 裁整面移除）。
  //    旧配置残留该键 ⇒ 静默忽略（schemastery 非 strict）。
  // ── human-channel（人机信道；**机器级**；2026-09-26 owner 定案 ⇒ 方案 §2.2）──────────
  // 🔴 **机器级**：一个 dsh 进程一份（插件 Config），**不是每 CCC 一份** —— 因为它的三张表
  //    （账号 ／ 订阅 ／ 主控）天然跨 CCC；CCC 侧原 `weixin.*` 随之退役（见方案 §2.4：
  //    **"家搬了"必须出声** ⇒ 启动警告，不静默；那一步在 P0-4，本版只立机器级 schema）。
  // 🔴 **不得标 `.volatile()`**：`volatile` 是**面板层布尔/数值开关**的约定（0.1.7 的
  //    `volatileForm` 硬要求），本键是**结构化表**；标了会让 `config-volatile.test.ts`
  //    的"volatile 字段集恰等于九个面板键"这条 pin 变红（那是**有意**的护栏，不是要绕过的）。
  // 🔴 **不得出现 `weixin` 兼容键**（硬切无别名，同 D61 先例）：旧 CCC 侧 `weixin.*` 既不上移
  //    也不做机器级别名 —— 回归钉见 `tests/human-channel-config.test.ts`。
  humanChannel: z.object({
    // 账号表：id 是订阅表引用它的键；channel = 渠道实现名；凭据落这里（owner Q3）
    accounts: z.array(humanChannelAccountSchema).default([]),
    // 订阅表：机器级**显式**表 (账号, 用户) → (CCC, 角色)；不得由"有没有 轨迹约束角色"推断
    subscriptions: z.array(humanChannelSubscriptionSchema).default([]),
    relay: z.object({ ccc: z.string() }),
    sending: z.object({ allow: z.array(z.string()).default(['*']) }),
  }),
  // ACC 全局邮箱桥（机器级；凭据在账号行；结构化表）
  // 🔴 `.volatile()` 是面板可读写的硬前提（宿主 settings.write 拒非 volatile 路径）——
  //    owner 2026-12-21 令「全局账号直接在 Serenity 面板配置」⇒ 必须标（同 cccLifecycle）。
  email: z.object({
    enabled: z.boolean().default(false),
    pollIntervalSec: z.number().min(15).default(60),
    accounts: z.array(emailAccountSchema).default([]),
    subscriptions: z.array(emailSubscriptionSchema).default([]),
  }).volatile(),
  // 🔴 宿主级按轨迹分配（owner 2026-12-18）—— **机器级**（插件 Config）；**不是**面板 volatile 键。
  hostToolAllocation: hostToolAllocationSchema,
  // 按 CCC 的生命周期配置（owner 2026-12-19，实验性）—— 机器级结构化表；面板写入。
  // 🔴 `.volatile()` 是面板可读写的硬前提（宿主 settings.write 拒非 volatile 路径）。
  cccLifecycle: cccLifecycleSchema.volatile(),
  // 会议记录的机器级配置（面板「会议记录」组读写；全局生效，新会议按此选引擎/时长/间隔）。
  meeting: meetingSchema.volatile(),
  // ── 设置面板层（v1.47 A 案；**v1.47.2 起补 `.volatile()`**）：旧 `settings.yaml` 的扁平键，**刻意无默认值** ──
  // 无默认 ⇒ "用户没设过"在**语义上**是 `undefined` ⇒ 部署层（嵌套段）才有机会生效。
  // 🔴 **必须标 `.volatile()`**（0.1.7 设置面硬约定）：宿主 `settings.describe()` 只收录
  //    `volatileForm(schema) !== undefined` 的条目，而 `volatileForm` **只认 `meta.volatile`**
  //    ⇒ 一个 volatile 字段都没有 ⇒ **本插件命名空间整个不进 describe** ⇒ 设置面板那一节消失
  //    （实证 = 0.1.7-rc.1 真机 `namespaces` 16 条里没有 `serenity-hooks`）。
  // ⚠️ **读取面必须配合**：运行期 volatile 字段是 `Volatile<T>` **恒真包装**（缺省时 `.get()`
  //    返回 `undefined`），**不是** `undefined` ⇒ 一律经 `surface/settings.ts` 的 `unwrapVolatile()`。
  // 约束（min/max）与旧 settings schema 逐字一致，保证面板输入仍被宿主校验。
  gatewayEnabled: z.boolean().volatile(),
  // 🔴 v1.49.0（owner 2026-09-26 裁决）：`rebuildEnabled` **已砍掉**（超限重建恒开、无闸）。
  // 旧配置里若残留该键 ⇒ **静默忽略**（同 `wakeSchedulerEnabled` 的处置）。
  rebuildThresholdK: z.number().min(50).max(4000).volatile(),
  // ⛔ `轨迹约束Enabled` / `轨迹约束DebugPort` 已删（轨迹约束调试面 3099 退役，2026-10-19）。
  //    旧配置残留 ⇒ 静默忽略；**不写迁移代码**（与 `rebuildEnabled` 同款处置）。
  croEnabled: z.boolean().volatile(),
  // 🔴 v1.63.3：`unattendedEnabled` **已砍掉**（无人值守功能整条退役；owner 判「已经证实没意义」）。
  // 旧配置残留该键 ⇒ 静默忽略（同 `rebuildEnabled` / `wakeSchedulerEnabled` 的处置）。
  // ⚠️ 面 E（官方 ACP）的两个面板键 `acpFaceEnabled` / `acpFacePort` **已删除**
  //    （owner 2026-10-19 裁整面移除）。旧配置残留 ⇒ 静默忽略。
})
