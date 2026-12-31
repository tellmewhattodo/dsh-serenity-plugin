/**
 * surface/settings.ts — 简单配置读取（dsh 原生设置面板；v1.21 分层，**v1.47 A 案移植到 0.1.7 表单模型**）
 *
 * 分层决策（S142）：**简单配置（开关/阈值）→ dsh 原生设置面板**；
 * **复杂配置（账号列表）→ 宁静号高级面板**（localstore + /serenity/config）。
 *
 * ## 🔴 v0.1.7 起（A 案）：**"安装 section"这件事整段退场**
 *
 * 宿主把 `SettingsProvider.installSection` 换成 `SettingsForms`：设置页不再由插件
 * "注册一个 namespace + schema + entry + hooks"，而是**由插件自己的 cordis `Config`
 * schema 投影成表单**（`packages/settings/settings` 的 `describe()` 遍历 profile 条目）。
 * ⇒ 命名空间**就是 profile 条目 id** —— 本插件 = `serenity-hooks`
 * （见 `cordis.patch.yml` 的 `- insert: - id: serenity-hooks`）。
 *
 * ## 为什么旧扁平键**原样保留**（这是本文件最容易被后人改错的地方）
 *
 * 旧模型把简单配置存成 `~/.dsh/settings.yaml` 的 `serenity-hooks:` 段，字段名是**扁平**的
 * （`gatewayEnabled` / `轨迹约束Enabled` / …）。新模型的命名空间**逐字相同**
 * （`serenity-hooks`），而宿主的 `SettingsForms.importLegacyDocument()` 会把该段
 * **按同名条目导入**；schemastery 的 object 解析在非 strict 模式下 `merge(result, data)`
 * ⇒ **未声明的键会被保留而非报错**。⇒ 只要这些扁平键**仍在本插件 Config 里声明**，
 * **旧值就自动随宿主导入搬过来，零迁移代码**（这正是宿主的迁移惯例：`LEGACY_SECTION_ENTRIES`
 * 只重映射**段名**，从不改写字段名）。
 *
 * ## 两层拼写（**有意保留，不是重复真相源**）
 *
 * | 层 | 拼写 | 谁写 | 语义 |
 * |---|---|---|---|
 * | **面板层**（用户层） | 扁平键 `gatewayEnabled` | 设置面板 / 宿主 legacy 导入 | 用户在界面上改的那个 |
 * | **部署层** | 嵌套段 `gateway.enabled` | `cordis.yml` / bundle patch | 部署时的缺省 |
 *
 * 读取优先级 = **面板层 > 部署层 > 内建缺省**（`simpleSettingsFromConfig`）。
 * 🔴 面板层的键**故意不带 schemastery 默认值** —— 有默认值就永远非 `undefined`，
 * 部署层会被无声压死（"未设置"必须可观测）。
 *
 * ## 🔵 2026-09-26（P0-1）：多一类成员 —— `humanChannel`（机器级结构化表）
 *
 * 它不是开关/阈值，但**读取语义归本文件**（"本文件唯一的读取语义"这条不破）：宿主 Loader
 * 解析出的 `Config.humanChannel` 经 `humanChannelSettingsFromConfig()` 归一后，随
 * `SerenitySimpleSettings.humanChannel` 一起出（⇒ 消费方仍只认 `readSimpleSettings()` 一个入口，
 * 且天然享受 `fiber.update()` 的**热生效**语义 —— 方案 Q8）。缺省 ／ 归一规则见该函数与
 * `defaultHumanChannelSettings`。设计全文 = 插件仓 `docs/04-lifecycle.md` §2。
 */

import type { Context, Volatile } from 'cordis'
import { hostSettings } from '../host/access.js'
import type {
  EmailAccountSettings,
  EmailAuth,
  EmailEndpoint,
  EmailSecurity,
  EmailSettings,
  EmailSubscriptionSettings,
} from '../email/types.js'
import type { MeetingSettings } from '../meeting/types.js'
// C4 块 B：端口默认值只从集中端口表取（不再散写）

/**
 * 面板层布尔键的**两种来法**（v1.47.2）：
 *  - 宿主 Loader 解析后的 Config ⇒ `Volatile<boolean | undefined>` **引用包装**（0.1.7 起面板字段必须 volatile）
 *  - 手写 Config / 部署 bundle / 单测 ⇒ 裸布尔
 * ⇒ 本层两种都收，**读取一律先 `unwrapVolatile()`**（否则包装对象恒真 ⇒ 开关被无意打开）。
 */
type PanelBoolean = boolean | Volatile<boolean | undefined>
/** 面板层数值键：同 `PanelBoolean`（两种来法） */
type PanelNumber = number | Volatile<number | undefined>

/** 插件 Config 的简单配置片段（index.ts 的 Config 子集；面板层 + 部署层两种拼写） */
interface SimpleConfigFragment {
  // ── 部署层（cordis.yml / bundle patch）──
  gateway?: { enabled?: boolean }
  // 🔴 v1.49.0：`rebuild.enabled` 与扁平键 `rebuildEnabled` 均已砍掉（owner 2026-09-26 裁决）
  rebuild?: { thresholdK?: number }
  /** F4 轨迹约束（实验性）：调试服务启停（人工） */
  轨迹约束?: { enabled?: boolean; debugPort?: number }
  /** human-channel（人机信道；**机器级**；2026-09-26 owner 定案）：账号 ／ 订阅表 ／ 主控 ／ 出站白名单 */
  humanChannel?: HumanChannelConfigFragment
  /** email（ACC 全局邮箱桥；机器级结构化表；凭据在账号行；面板可读写 ⇒ volatile 包装） */
  email?: EmailConfigFragment | Volatile<EmailConfigFragment>
  /** 按 CCC 的生命周期配置（机器级结构化表；CCC 名 = `.serenity` 首行；面板层 volatile 包装） */
  cccLifecycle?: Record<string, CccLifecycleConfigFragment> | Volatile<Record<string, CccLifecycleConfigFragment>>
  /** 会议记录（机器级结构化表；面板层 volatile 包装） */
  meeting?: MeetingConfigFragment | Volatile<MeetingConfigFragment>
  // ── 面板层（扁平键；无默认值 ⇒ "未设置"可观测；**0.1.7 起运行期是 `Volatile<T>` 包装**）──
  gatewayEnabled?: PanelBoolean
  // 🔴 v1.49.0：`rebuildEnabled` 面板键已砍掉（超限重建恒开、无总闸；owner 2026-09-26 裁决）
  rebuildThresholdK?: PanelNumber
  croEnabled?: PanelBoolean
}

/**
 * 设置面板命名空间 = **profile 条目 id**（v0.1.7 起；与旧 `settings.yaml` 段名逐字相同）。
 */
export const SERENITY_SETTINGS_NS = 'serenity-hooks'

/** 简单配置的扁平形态（运行时读取的统一形状；各功能门控只看它）。
 *  🔵 **2026-09-26（P0-1）起多一类成员**：`humanChannel` 是**机器级结构化表**（不是开关/阈值），
 *  搭这个结构的车只为**读取入口唯一**（`readSimpleSettings()`；方案 §5-2 ／ §11.4 P0-1）。 */
interface SerenitySimpleSettings {
  /** F1 双端口网关总开关 */
  gatewayEnabled: boolean
  // 🔴 v1.49.0（owner 2026-09-26 裁决）：原「F2 超限重建总开关」`rebuildEnabled` **已砍掉** ——
  // 长期验证下超限重建已能很好地代替上下文压缩 ⇒ 不再需要"整体关掉"的逃生门。
  // 触发阈值 `rebuildThresholdK` **仍在**（面板那个滑块不动）⇒ 要调敏感度改阈值即可。
  /** F2 触发阈值（需求① S142 用户拍板：百分比比例 → K 数值；projectedTokens ≥ thresholdK*1000 触发） */
  rebuildThresholdK: number
  /** **CRO（轨迹自编程唤起）总开关**（2026-09-21 所有者令新增；**缺省开**）。
   *
   *  CRO = 轨迹目录下放一个 `cro-rule.ts`（只写一个纯函数），由 ACC 的 5min tick spawn，
   *  由**判据**决定"要不要唤、何时唤、唤起的提示词是什么"。
   *  （旧名 `continuous-re-occurrence.ts` 自 2026-12-09 起不再执行，只作为"该改门了"的信号）
   *  缺省开的理由：① 已在生产稳定运行（S151 / S185）；② 默认存在感为零（没有程序文件的轨迹
   *  本来就不参与）；③ 缺省关会让"已上线的程序突然不跑"。
   *  **只关 CRO 阶段**：`send-later` / `send-now` / 唤醒表投递**照常**。
   *  ⚠️ 与它**同时废止**的键：`wakeSchedulerEnabled`（唤醒调度器现恒开、无闸；旧键静默忽略）。 */
  croEnabled: boolean
  /** **human-channel（人机信道）机器级配置**（2026-09-26 owner 定案；P0-1 立 schema ＋ 投影）。
   *  三张表（账号 ／ 订阅 ／ 主控）＋ 出站白名单；**跨 CCC** ⇒ 归机器级，CCC 侧 `weixin.*` 随之退役
   *  （退役动作在 P0-2~P0-4；本版**只立机器级面**，旧面照旧）。缺省与归一规则见
   *  `defaultHumanChannelSettings` ／ `humanChannelSettingsFromConfig`。 */
  humanChannel: HumanChannelSettings
  /** ACC 全局邮箱桥配置（accounts/subscriptions/allowCccs；凭据在账号行） */
  email: EmailSettings
  /** 按 CCC 的生命周期配置（已归一；缺键名 ⇒ 无覆盖 = 回落全局） */
  cccLifecycle: Record<string, CccLifecycleSettings>
  /** 会议记录配置（已归一，含默认值） */
  meeting: MeetingSettings
}

/** 会议记录 config 片段（Config 里的可选字段；归一在 meetingSettingsFromConfig） */
export interface MeetingConfigFragment {
  engine?: string
  language?: string
  chunkSeconds?: number
  injectMinutes?: number
  keepAudio?: boolean
  localGpuEnginePath?: string
  localGpuModelPath?: string
}

export const MEETING_ENGINE_CHOICES = ['auto', 'os-native', 'local-gpu', 'sensevoice-local', 'deepseek-asr'] as const

export function defaultMeetingSettings(): MeetingSettings {
  return {
    engine: 'auto',
    language: 'zh',
    chunkSeconds: 60,
    injectMinutes: 5,
    keepAudio: false,
    localGpuEnginePath: '',
    localGpuModelPath: '',
  }
}

export function meetingSettingsFromConfig(fragment: MeetingConfigFragment | undefined): MeetingSettings {
  const d = defaultMeetingSettings()
  if (fragment === undefined || fragment === null || typeof fragment !== 'object') return d
  const engine = typeof fragment.engine === 'string' && MEETING_ENGINE_CHOICES.includes(fragment.engine as never)
    ? fragment.engine
    : d.engine
  const language = typeof fragment.language === 'string' && fragment.language.trim() !== ''
    ? fragment.language.trim()
    : d.language
  const chunkSeconds = typeof fragment.chunkSeconds === 'number' && Number.isFinite(fragment.chunkSeconds)
    ? Math.min(110, Math.max(30, Math.round(fragment.chunkSeconds)))
    : d.chunkSeconds
  const injectMinutes = typeof fragment.injectMinutes === 'number' && Number.isFinite(fragment.injectMinutes)
    ? Math.min(60, Math.max(1, Math.round(fragment.injectMinutes)))
    : d.injectMinutes
  return {
    engine,
    language,
    chunkSeconds,
    injectMinutes,
    keepAudio: fragment.keepAudio === true,
    localGpuEnginePath: typeof fragment.localGpuEnginePath === 'string' ? fragment.localGpuEnginePath.trim() : '',
    localGpuModelPath: typeof fragment.localGpuModelPath === 'string' ? fragment.localGpuModelPath.trim() : '',
  }
}

/** 进程级默认（无 Config 可读时的兜底；与 Config 各字段的缺省一致） */
export function defaultSimpleSettings(): SerenitySimpleSettings {
  return {
    gatewayEnabled: false,
    rebuildThresholdK: 400,
    croEnabled: true,
    humanChannel: defaultHumanChannelSettings(),
    email: defaultEmailSettings(),
    cccLifecycle: {},
    meeting: defaultMeetingSettings(),
  }
}

/** volatile 引用的**可观察形状**（结构判定用；刻意不引 cosmokit —— 它是宿主内部包，不是我们的 peerDep） */
interface VolatileRef<T> {
  get(): T
}

/**
 * volatile 字段的**结构化解包**（v1.47.2；本文件读取语义的第一道）。
 *
 * ## 为什么必须有它（两个事实的合成，缺一即错）
 * ① **0.1.7 的面板层字段必须标 `.volatile()`** —— 否则本插件命名空间整个不进宿主的
 *    `settings.describe()`（`volatileForm()` 只认 `meta.volatile`）⇒ **设置面板那一节消失**。
 * ② **标了之后，运行期拿到的是引用包装，不是裸值** —— schemastery 的 `Schema.resolve()` 对
 *    `meta.volatile` **无条件**包 `createVolatile(value)`，且该分支排在"缺省值回退"那一段
 *    **之前** ⇒ **"用户没设过"的字段也是恒真对象**（`.get()` 返回 `undefined`），**不是 `undefined`**。
 *
 * ⇒ 若这里不解包，下面十行的 `??` 链会**短路在这层包装上** ⇒ 网关 / 轨迹约束 会被
 * **无意打开**（比"面板不显示"更坏：静默改变对外暴露面）。
 *
 * ## 为什么用结构判定
 * 可观察形状就是"有 `get()`"（cosmokit 的 `isVolatile` 也这么判）；本模块不引它的运行时依赖。
 *
 * @param value - volatile 引用 ｜ 裸值 ｜ undefined
 * @returns 解包后的裸值（引用 ⇒ `.get()`；裸值原样；缺省 ⇒ `undefined`）
 */
export function unwrapVolatile<T>(value: T | VolatileRef<T> | undefined): T | undefined
/** 宿主 Volatile<T> 的 get() 返回 DeepReadonly<T>（数组变 readonly）⇒ 该重载按结构判定、调用方按自己的 T 解读 */
export function unwrapVolatile<T>(value: T | VolatileRef<unknown> | undefined): T | undefined
export function unwrapVolatile<T>(value: T | VolatileRef<unknown> | undefined): T | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof (value as VolatileRef<unknown>).get === 'function') return (value as VolatileRef<unknown>).get() as T
  return value as T
}

// ── human-channel（人机信道）投影：机器级配置 → 运行时归一形态（P0-1）──────────────
// 归属（D23）：**机制**（键名 ／ 缺省 ／ 归一规则）归 ACC；**纪律**（怎么填表 ／ 谁来维护）归 CCC。
// 设计全文 = 插件仓 `docs/04-lifecycle.md`（§2 配置侧 ／ §11 定案 ／ §11.4 开工顺序 P0-1）。

/** 机器级 `humanChannel` 片段（**结构性**声明，刻意不从 `index.ts` 引类型：本模块保持零宿主依赖） */
export interface HumanChannelConfigFragment {
  accounts?: Array<{ id?: string; channel?: string; enabled?: boolean; token?: string; userId?: string }>
  subscriptions?: Array<{ account?: string; user?: string; ccc?: string; role?: string }>
  relay?: { ccc?: string }
  sending?: { allow?: string[] }
}

/** 账号行的运行时形态：`enabled` 归一为**定值布尔**（轮询者要一个确定答案，不要 `undefined`） */
export interface HumanChannelAccountSettings {
  id?: string
  channel?: string
  enabled: boolean
  token?: string
  userId?: string
}

/** 订阅行的运行时形态（透传；行内字段的**校验**归 P0-3，见下） */
export interface HumanChannelSubscriptionSettings {
  account?: string
  user?: string
  ccc?: string
  role?: string
}

/**
 * human-channel 的运行时归一形态（各功能只看它）。
 *
 * 🔴 **本投影刻意不做"清洗"**（不丢行 ／ 不判重 ／ 不校验目标存在）：那些都是**策略**，
 * 而策略的答案在 P0-3（目标不存在 ⇒ 响亮报错）与 P0-4（迁移警告）里。在这里静默丢行会
 * **掩盖配置错误** —— 而本方案的 §2.4 精神恰恰是"**不静默**"（"家搬了"必须出声）。
 */
export interface HumanChannelSettings {
  /** 账号表（`enabled` 已归一为定值布尔；缺 `id` ／ `channel` 的行**保留**，由下游响亮报错） */
  accounts: HumanChannelAccountSettings[]
  /** 订阅表：`(账号, 用户) → (CCC, 角色)` */
  subscriptions: HumanChannelSubscriptionSettings[]
  /** 主控 CCC 别名（`null` = 未指定 ／ 未配置 ／ 空白 —— 三者语义相同："没有主控"） */
  relayCcc: string | null
  /** 出站白名单（`*` = 全体）；缺省 `['*']` */
  sendingAllow: string[]
}

/** human-channel 的内建缺省（与 `Config` 的 schema 缺省**同源**：这里是读取面，那里是解析面） */
export function defaultHumanChannelSettings(): HumanChannelSettings {
  return {
    accounts: [],
    subscriptions: [],
    // 无主控是**合法的初始态**（"还没指定"），不是错误 ⇒ 用 null 而不是空串（空串会被当成员名）
    relayCcc: null,
    // owner Q7：**所有 CCC 都能发给人**（对上"给每个 CCC 都接上微信"）；`sending.allow` 可收窄
    sendingAllow: ['*'],
  }
}

/** 取"有内容的字符串"（首尾空白剥掉；空白串 ⇒ `undefined`）—— 面板空文本框会写 `''`，那是"没填"不是"填了个空名" */
function nonEmptyText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

// ── 按 CCC 的生命周期配置（owner 2026-12-19，实验性 quiet rebuild）──────────────────

/** 一个 CCC 的生命周期配置片段（Config `cccLifecycle[<CCC 名>]`） */
export interface CccLifecycleConfigFragment {
  /** 该 CCC 的重建阈值覆盖（K token）；缺省回落全局 `rebuildThresholdK` */
  rebuildThresholdK?: number
  /** quiet rebuild 配置；`enabled` 缺省 false，`thresholdK` 缺省 200 */
  quietRebuild?: { enabled?: boolean; thresholdK?: number }
}
/** 归一后的 CCC 生命周期配置 */
export interface CccLifecycleSettings {
  rebuildThresholdK?: number
  quietRebuild: { enabled: boolean; thresholdK: number }
}

/**
 * quiet rebuild 空闲窗口（分钟）：10（owner 2026-12-21 令由 27 下调）。
 * 实测（本机账本 2026-12-21 今日 opencode-go-2）：10-20m 命中比例 ~89%、20-30m ~86%、30-60m 掉到 ~26%
 * ⇒ 27m 贴着 30m 失效墙只留 3 分钟余量，提前到 10m 留足热窗内完成的余量。
 */
export const QUIET_REBUILD_IDLE_MINUTES = 10
/** quiet rebuild 上下文阈值缺省（K token） */
export const DEFAULT_QUIET_REBUILD_THRESHOLD_K = 200

/**
 * `cccLifecycle` 片段 → 运行时归一形态。坏条目跳过（非对象/非数字），不抛错。
 * @param fragment - Config `cccLifecycle`（可能整个不存在）
 * @returns CCC 名 → 归一配置（无条目 ⇒ 空对象）
 */
export function cccLifecycleSettingsFromConfig(
  fragment: Record<string, CccLifecycleConfigFragment> | undefined,
): Record<string, CccLifecycleSettings> {
  const out: Record<string, CccLifecycleSettings> = {}
  if (!fragment || typeof fragment !== 'object') return out
  for (const [name, raw] of Object.entries(fragment)) {
    if (!raw || typeof raw !== 'object') continue
    const rebuild = typeof raw.rebuildThresholdK === 'number' && Number.isFinite(raw.rebuildThresholdK)
      ? raw.rebuildThresholdK
      : undefined
    const q = raw.quietRebuild && typeof raw.quietRebuild === 'object' ? raw.quietRebuild : undefined
    const thresholdK = q && typeof q.thresholdK === 'number' && Number.isFinite(q.thresholdK)
      ? q.thresholdK
      : DEFAULT_QUIET_REBUILD_THRESHOLD_K
    out[name] = {
      ...(rebuild !== undefined ? { rebuildThresholdK: rebuild } : {}),
      quietRebuild: { enabled: q?.enabled === true, thresholdK },
    }
  }
  return out
}

/**
 * 读某 CCC 的生命周期配置（归一后；无该 CCC 条目 ⇒ undefined）。
 * @param cccName - CCC 名（`.serenity` 首行）；空 ⇒ undefined
 */
export function readCccLifecycle(cccName: string | null | undefined): CccLifecycleSettings | undefined {
  if (cccName === null || cccName === undefined || cccName === '') return undefined
  return readSimpleSettings().cccLifecycle?.[cccName]
}

/**
 * 该 CCC 的重建阈值（K token）：CCC 覆盖值 → 全局 `rebuildThresholdK` → 400。
 * @param cccName - CCC 名（`.serenity` 首行）；空 ⇒ 直接用全局值
 */
export function resolveRebuildThresholdK(cccName: string | null | undefined): number {
  const ccc = readCccLifecycle(cccName)
  if (ccc?.rebuildThresholdK !== undefined) return ccc.rebuildThresholdK
  return readSimpleSettings().rebuildThresholdK
}

/**
 * 该 CCC 的 quiet rebuild 配置：缺省 `{ enabled: false, thresholdK: 200 }`。
 * @param cccName - CCC 名（`.serenity` 首行）；空 ⇒ 缺省（关）
 */
export function resolveQuietRebuild(cccName: string | null | undefined): { enabled: boolean; thresholdK: number } {
  return readCccLifecycle(cccName)?.quietRebuild ?? { enabled: false, thresholdK: DEFAULT_QUIET_REBUILD_THRESHOLD_K }
}

/**
 * `humanChannel` 片段 → 运行时归一形态。**优先级：显式值 > 内建缺省**（与 `simpleSettingsFromConfig` 同族）。
 *
 * 🔴 三处"缺省 vs 显式"的语义差别，别写反：
 *  ① `sending.allow: []` ⇒ **`[]`**（"谁都不许"），**不是**回退到 `['*']` —— 故用 `??`
 *     （只对 `undefined`/`null` 回退）。⚠️ **别拿 `??`→`||` 当变异探针**：空数组在 JS 里是
 *     **真值** ⇒ 两种写法在这个输入上**恰好同效**，那是**非变异**（会得出"测试不承重"的假结论）。
 *  ② `relay.ccc` 空白 ⇒ `null`（"没填"与"没这一项"同义），**不是**把空白当 CCC 名；
 *  ③ 账号 `enabled` 缺省 **true**（老账号表里 `enabled` 不写就是开）。
 *
 * 🔴 **旧 CCC 侧 `weixin.*` 不在这里、也不该在这里**：机器级面**只**认 `humanChannel`
 *   （硬切无别名，同 D61 先例）⇒ 传进来的旧键**一律不进结构**（回归钉见
 *   `tests/human-channel-config.test.ts`；CCC 侧旧读取面的退役在 P0-2~P0-4）。
 * @param fragment - `Config.humanChannel`（可能整个不存在 —— 那是**合法**初始态）
 * @returns 归一形态（永不 `undefined`）
 */
export function humanChannelSettingsFromConfig(fragment: HumanChannelConfigFragment | undefined): HumanChannelSettings {
  const d = defaultHumanChannelSettings()
  if (!fragment) return d
  return {
    accounts: (fragment.accounts ?? []).map((a) => ({
      id: nonEmptyText(a?.id),
      channel: nonEmptyText(a?.channel),
      enabled: a?.enabled !== false,
      token: a?.token,
      userId: a?.userId,
    })),
    subscriptions: (fragment.subscriptions ?? []).map((s) => ({
      account: nonEmptyText(s?.account),
      user: nonEmptyText(s?.user),
      ccc: nonEmptyText(s?.ccc),
      role: nonEmptyText(s?.role),
    })),
    relayCcc: nonEmptyText(fragment.relay?.ccc) ?? d.relayCcc,
    sendingAllow: fragment.sending?.allow ?? d.sendingAllow,
  }
}

// ── email（ACC 全局邮箱桥；机器级配置 → 运行时归一形态）──────────────────────────

export type EmailConfigFragment = Partial<EmailSettings> & {
  accounts?: Array<Partial<EmailAccountSettings>>
  subscriptions?: Array<Partial<EmailSubscriptionSettings>>
}

export function defaultEmailSettings(): EmailSettings {
  return { enabled: false, pollIntervalSec: 60, accounts: [], subscriptions: [] }
}

function emailSecurity(value: unknown): EmailSecurity {
  return value === 'tls' || value === 'starttls' || value === 'none' ? value : 'tls'
}

function emailEndpoint(raw: unknown): EmailEndpoint | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as { host?: unknown; port?: unknown; security?: unknown }
  if (typeof o.host !== 'string' || o.host.trim() === '') return null
  const port = typeof o.port === 'number' && Number.isFinite(o.port) ? o.port : 0
  if (port <= 0) return null
  return { host: o.host.trim(), port, security: emailSecurity(o.security) }
}

function emailAuth(raw: unknown): EmailAuth | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  if (o.kind === 'password') {
    if (typeof o.username !== 'string' || typeof o.password !== 'string') return null
    return { kind: 'password', username: o.username, password: o.password }
  }
  if (o.kind === 'oauth2') {
    if (typeof o.username !== 'string' || typeof o.clientId !== 'string' || typeof o.refreshToken !== 'string') return null
    return {
      kind: 'oauth2',
      username: o.username,
      clientId: o.clientId,
      refreshToken: o.refreshToken,
      ...(typeof o.tokenEndpoint === 'string' && o.tokenEndpoint !== '' ? { tokenEndpoint: o.tokenEndpoint } : {}),
      ...(typeof o.scope === 'string' && o.scope !== '' ? { scope: o.scope } : {}),
    }
  }
  return null
}

/**
 * `email` 片段 → 运行时归一形态。坏账号行跳过（不把半张配置塞进协议层）；
 * 凭据值原样保留在账号行（status 只回 bound 布尔）。
 */
export function emailSettingsFromConfig(fragment: EmailConfigFragment | undefined): EmailSettings {
  const d = defaultEmailSettings()
  if (!fragment) return d
  const accounts: EmailAccountSettings[] = []
  for (const raw of fragment.accounts ?? []) {
    if (!raw || typeof raw !== 'object') continue
    const accountId = nonEmptyText(raw.accountId)
    const address = nonEmptyText(raw.address)
    const imap = emailEndpoint(raw.imap)
    const smtp = emailEndpoint(raw.smtp)
    const auth = emailAuth(raw.auth)
    if (!accountId || !address || !imap || !smtp || !auth) continue
    accounts.push({
      accountId,
      address,
      ...(nonEmptyText(raw.name) ? { name: nonEmptyText(raw.name)! } : {}),
      enabled: raw.enabled !== false,
      imap,
      smtp,
      auth,
      folders: Array.isArray(raw.folders) ? raw.folders.filter((f): f is string => typeof f === 'string' && f.trim() !== '').map((f) => f.trim()) : ['INBOX'],
      allowCccs: Array.isArray(raw.allowCccs) ? raw.allowCccs.filter((c): c is string => typeof c === 'string' && c.trim() !== '').map((c) => c.trim()) : ['*'],
      markRead: raw.markRead === true,
      ...(typeof raw.maxAttachmentMB === 'number' && Number.isFinite(raw.maxAttachmentMB) && raw.maxAttachmentMB > 0
        ? { maxAttachmentMB: raw.maxAttachmentMB }
        : {}),
    })
  }
  const subscriptions: EmailSubscriptionSettings[] = []
  for (const raw of fragment.subscriptions ?? []) {
    if (!raw || typeof raw !== 'object') continue
    const ccc = nonEmptyText(raw.ccc)
    const trajectory = nonEmptyText(raw.trajectory)
    if (!ccc || !trajectory) continue
    subscriptions.push({
      ccc,
      trajectory,
      ...(nonEmptyText(raw.account) ? { account: nonEmptyText(raw.account)! } : {}),
      ...(nonEmptyText(raw.from) ? { from: nonEmptyText(raw.from)! } : {}),
      ...(nonEmptyText(raw.to) ? { to: nonEmptyText(raw.to)! } : {}),
      ...(nonEmptyText(raw.subject) ? { subject: nonEmptyText(raw.subject)! } : {}),
    })
  }
  const poll = typeof fragment.pollIntervalSec === 'number' && Number.isFinite(fragment.pollIntervalSec)
    ? Math.max(15, Math.floor(fragment.pollIntervalSec))
    : d.pollIntervalSec
  return { enabled: fragment.enabled === true, pollIntervalSec: poll, accounts, subscriptions }
}

/**
 * Config（宿主 Loader 校验后的解析值）→ 扁平简单配置。**本文件唯一的读取语义**。
 *
 * 优先级：**面板层（扁平键）> 部署层（嵌套段）> 内建缺省**。
 * @param config - 插件 Config（`fiber.config` 或 apply 收到的 config）
 * @returns 扁平开关集合
 */
export function simpleSettingsFromConfig(config: SimpleConfigFragment): SerenitySimpleSettings {
  const d = defaultSimpleSettings()
  return {
    gatewayEnabled: unwrapVolatile(config.gatewayEnabled) ?? config.gateway?.enabled ?? d.gatewayEnabled,
    // 🔴 v1.49.0（owner 2026-09-26 裁决）：`rebuildEnabled` **已砍掉** —— 超限重建恒开、无总闸。
    // 旧配置残留该键 ⇒ 不进本结构、无人读（静默忽略）。
    rebuildThresholdK: unwrapVolatile(config.rebuildThresholdK) ?? config.rebuild?.thresholdK ?? d.rebuildThresholdK,
    croEnabled: unwrapVolatile(config.croEnabled) ?? d.croEnabled,
    // human-channel（机器级）：结构化表**不经 volatile**（volatile 是面板层开关的约定）
    humanChannel: humanChannelSettingsFromConfig(config.humanChannel),
    email: emailSettingsFromConfig(unwrapVolatile<EmailConfigFragment>(config.email)),
    // 面板层字段经 volatile 包装 ⇒ 读取必须先解包（同面板布尔/数值键）
    cccLifecycle: cccLifecycleSettingsFromConfig(
      unwrapVolatile<Record<string, CccLifecycleConfigFragment>>(config.cccLifecycle),
    ),
    meeting: meetingSettingsFromConfig(unwrapVolatile<MeetingConfigFragment>(config.meeting)),
  }
}

/** 运行时源（`registerSettingsSection` 装配：读本插件 fiber 的**当前** Config） */
let simpleSource: (() => SerenitySimpleSettings) | null = null

/**
 * 读取当前简单配置（各功能 gateway/rebuild/轨迹约束/… 的启动与运行时判断都经此）。
 *
 * 源 = 本插件 fiber 的 `config`（宿主在配置变更时走 `fiber.update()` ⇒ `config` 始终最新，
 * **不必**依赖 apply 重跑，也不必缓存）。
 * @returns 扁平开关集合
 */
export function readSimpleSettings(): SerenitySimpleSettings {
  return simpleSource ? simpleSource() : defaultSimpleSettings()
}

/**
 * 测试注入钩子（生产零调用）：替换/恢复运行时源，便于单测各功能门控。
 */
export function __setSimpleSourceForTest(source: (() => SerenitySimpleSettings) | null): void {
  simpleSource = source
}

/**
 * 装配简单配置读取面（v1.21 分层；**v0.1.7 起不再注册任何 section**）。
 *
 * 两件事：
 *  1. 把"本插件自己的 Config"接成简单配置源 —— 读 `ctx.fiber.config`（宿主 `fiber.update()`
 *     保证最新），拿不到 fiber 时退回 apply 收到的 `config`。
 *  2. 关掉宿主按 Config schema **自动生成**的通用页（`settings.configure({ auto: false })`）——
 *     门面是我们的自定义页 `client/SettingsSection.tsx`（同一个命名空间，同一份数据）。
 *
 * ⚠️ 两个失败都不阻断插件装载（面板是附属能力，绝不能成为启动单点）。
 * @param ctx - 插件上下文
 * @param config - apply 收到的 Config（fiber.config 不可用时的兜底）
 */
export function registerSettingsSection(ctx: Context, config: SimpleConfigFragment): void {
  const fiber = (ctx as unknown as { fiber?: { config?: unknown } }).fiber
  const readConfig = (): SimpleConfigFragment => (fiber?.config ?? config) as SimpleConfigFragment
  simpleSource = () => simpleSettingsFromConfig(readConfig())

  const settings = hostSettings(ctx) as { configure?: (presentation: { auto?: boolean }, owner?: unknown) => unknown } | undefined
  try {
    // 自动生成页 = 把整张 Config schema（含 serenityConfigPaths / 部署层各段）摊给用户看，
    // 与我们那张按功能分组、带中文说明的自定义页重复 ⇒ 只留自定义页。
    settings?.configure?.({ auto: false }, fiber)
  } catch {
    /* 面板策略设置失败不影响插件运行（最坏情况：多出一张通用页） */
  }
}
