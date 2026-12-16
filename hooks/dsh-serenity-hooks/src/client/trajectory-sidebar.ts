/**
 * client/trajectory-sidebar.ts — 侧边栏「有轨迹的会话」双层化（2026-12-13，owner 定档 A）
 *
 * ## owner 的要求（逐字）
 * 「A；状态放左侧我很喜欢，但 第二行就不需要重复了，右键应当可以查看轨迹的详细信息，要精美干练」
 * 「（双层要）标题副标题，轨迹的代号，存续时间，名称都在」
 *
 * ## 🔴 三条硬约束（每条都有实测依据，⛔ 不是设计偏好）
 *
 * ### ① 只对 **CCC 工作空间**生效（ACC 老规矩）
 * 判据 = **当前会话能否解析出 CCC 根**（`GET /serenity/status?sessionId=<id>` 的 `root`）。
 * `root === null` ⇒ 不在任何 CCC 里 ⇒ **一个字都不改**（不加标记、不加状态点、不贡献右键项）。
 * ⚠️ 为什么不在浏览器侧自己判路径：实测「会话行的 DOM 里没有任何工作区事实」
 * （只有 `data-row-key=session:<id>`），工作区归属只有宿主侧 `cccRootForCwd` 知道
 * ⇒ **闸门必须建在服务端的解析结果上**，⛔ 不能在浏览器侧猜。
 *
 * ### ② 行高必须在 CCC 内部才被打开，且**只在有轨迹的行上**
 * 宿主 `.sessionRow{height:32px}` 是**硬编码**（实测），必须外部覆盖。覆盖用
 * `[class*="sessionRow"]:has([data-serenity-nested])`：
 *  - `[class*="sessionRow"]` ⛔ 不用带哈希的精确类名（`YDXeBa_sessionRow` 会随构建变）；
 *  - `:has(标记)` ⇒ **只有我们真填充过的行**才变高，其余行（包括非 CCC 的）保持 32px。
 * 实测双向成立：打标记 44px ⇄ 移标记 32px。
 *
 * ### ③ 装订线：覆盖失败要**降级**，⛔ 不许两行挤在 32px 里压字
 * 填充后**回测行高**；若没到预期 ⇒ 撤回双层、回到单行（名称＋代号），并**留一条可读的降级标记**。
 *
 * ## 🔴🔴 v1.143.0：宿主已经在画的信号，⛔ 不复刻（owner 2026-12-13 20:5x）
 *
 * owner 原话：**「我感觉 小时计数和状态好像用 dsh 原生的比较好」**。
 *
 * 本模块此前在行里做了两件**纯复刻**的事，两件都已删（真机读数见
 * `docs/trajectory-sidebar-signal-design.md` §六）：
 *
 * | 删掉的 | 为什么它是复刻 |
 * |---|---|
 * | 状态标记 `▸/◦/？`（`.sr-mark`） | 宿主 `slot` 里本来就有状态指示器（`spinner[data-state=ongoing]` ／ `dot[data-state=done]`＋「未读」／ 无）；而我们那个 glyph **恒为真**（真机 5/5 全亮，实际只有 1 条在跑） |
 * | 时间副本（`.sr-time`） | 它的**文本就是从宿主 `rowResting` 读出来的** ⇒ 同一个值在屏幕上出现两次 |
 *
 * ⇒ **「升级」= 补上宿主没有的格子**（代号／存续／待唤醒），⛔ 不是把宿主的格子重画一遍。
 *
 * ## 状态三态的去处（⛔ 别以为被删了）
 * `carrierStateOf` / `CARRIER_LABEL` **仍在使用** —— 但**只在详情面板**（右键「查看轨迹详情」），
 * 那是宿主没有的面，写"载体在跑／空闲／未知"是**新信息**；列表行里不再画。
 * ⚠️ 三态语义不变：在跑 = `carrierAlive === true`／空闲 = `false`／**未知 = `null`（读不到）**，
 * 「未知」⛔ 不许并入「空闲」—— 合并会让一次 IO 抖动伪装成「这条轨迹没有载体」。
 */
import { TRAJECTORY_CHANGED_EVENT } from './workspace/trajectory-actions.js'

/** 一条轨迹在侧边栏需要的最小事实（来自 `/serenity/status` 的 `trajectories[]`） */
export interface SidebarTrajectory {
  /** 轨迹编码（`S142` / `butler` / 工单号）—— 这是「代号」 */
  code: string
  /** 轨迹名称（目录名里 `--` 之后的描述段） */
  name: string
  /** 轨迹目录名（右键详情要用） */
  dirName: string
  /** 载体宿主会话 id；行槽只给宿主 id ⇒ 靠它把「行」对到「轨迹」 */
  carrierSessionId: string
  /** 活 / 死 / **未知**（`null` = 探针读不到） */
  carrierAlive: boolean | null
  /** 存续天数 */
  ageDays: number
  /** 是否已有 SESSION.md */
  hasSessionMd: boolean
  /**
   * 🔴 **B 级信号：下一次唤醒的时刻**（ISO 字符串），v1.143.0。
   *
   * 「这条轨迹会自己动」是轨迹与普通会话最本质的差别，而宿主**没有**这个信号
   * ⇒ 属我方该补的那一格（与代号／存续同档）。
   *
   * 🔴 三值语义（⛔ 不许塌成"空 = 没有"）：
   *  · 有值 ⇒ 有在办唤醒，l2 显示它的相对时刻；
   *  · `null` ⇒ 服务端**确定**这条轨迹没有在办唤醒；
   *  · 字段缺席（`undefined`）⇒ 服务端没给这个维度（旧产物／读不到注册表）⇒ **什么都不说**。
   */
  nextWakeAt?: string | null
  /** 在办唤醒条数（0 或字段缺席都可能是"没有"，⛔ 别拿它当布尔用） */
  pendingWakes?: number
  /**
   * 🔴 **是否装配了 CRO**（owner 2026-12-13 21:0x：「对于装配了 cro 的轨迹，要显示已经有 cro」）。
   *
   * 与 `nextWakeAt` 是**两个机制**，⛔ 不合并：CRO = 主动定期重判（规则在 `cro-rule.ts`）；
   * 待唤醒 = 到点叫醒一次（条目在 `wake-registry.json`）。一条轨迹可以只有其中之一。
   * 字段缺席 ⇒ 服务端没给这一维（旧产物）⇒ **什么都不显示**，⛔ 不冒充成"没有 CRO"。
   */
  cro?: boolean
  /** 🔴 有自定提示词（`PROMPT.md`）—— owner「例如有自定提示词，也要显示」 */
  hasPrompt?: boolean
  /** 🔴 声明了常驻（`trajectory.json` 的 `resident.serves`）⇒ 别人找得到它 */
  resident?: boolean
  /** 🔴 指定了模型（`provider/model`）⇒ 行为与默认不同 */
  model?: string
}

/** 服务端 `/serenity/trajectories` 的线形 */
interface TrajectoriesWire {
  /** CCC 根；`null` ⇒ 不在任何 CCC 里 ⇒ 一条都不装饰 */
  root: string | null
  /**
   * 服务端**无法判定**（本次报上来的行跨了多个 CCC 根 ⇒ 服务端按「多候选不猜」拒绝）。
   * 与 `root:null` 是两件事：前者是"我没测出来"，后者是"测出来了，不是 CCC"。
   * ⇒ 客户端必须当**无操作**，⛔ 不许撤装饰（2026-12-13 真机）。
   */
  reason?: 'multi-root'
  /**
   * 🔴 **按 CCC 分组的逐行归属**（v1.142.8）。
   *
   * 有它之后 `root` 只在"恰好一个组"时才有值 —— 侧栏可以**同时展开多个 CCC**
   * （owner 真机：侧栏里多个 CCC 分组同时展开），
   * 旧实现遇到多根就整请求拒答 ⇒ 整屏失去装饰。⇒ 新客户端一律读 `groups`。
   */
  groups?: Array<{ root: string; sessions: TrajectoriesWire['sessions'] }>
  /**
   * 🔴 **报上来的行里，服务端读不到 cwd 的那些**（v1.142.9）。
   *
   * 它与 `root:null` 是**两件事**：`root:null` 是「这些行确实都不在 CCC」，
   * 而 `unresolved` 是「这些行我没读到事实」。
   *
   * 真机缺陷（2026-12-13 16:1x，owner「部分有部分没」）：服务端把两者压成同一个空结果，
   * 客户端只能当「不在 CCC」处理 ⇒ 那些行被撤装饰，且**没有任何信号说明是读不到**。
   * ⇒ 有它时客户端**保留那些行的上一轮状态**，⛔ 不撤装饰。
   */
  unresolved?: string[]
  /** 有 cwd 但确实不在任何 CCC 里的条数（诊断用） */
  outside?: number
  sessions: Array<{
    sessionId: string
    code: string
    name: string
    dirName: string
    carrierAlive: boolean | null
    ageDays: number
    hasSessionMd: boolean
    nextWakeAt?: string | null
    pendingWakes?: number
    cro?: boolean
    hasPrompt?: boolean
    resident?: boolean
    model?: string
  }>
}

/** 状态机的三态（UI 只认这三个，⛔ 不认 boolean） */
export type CarrierState = 'run' | 'idle' | 'unknown'

/** 从 `carrierAlive` 映射到三态 —— **唯一映射点**，⛔ 别在别处再写一遍 */
export function carrierStateOf(alive: boolean | null | undefined): CarrierState {
  if (alive === true) return 'run'
  if (alive === false) return 'idle'
  return 'unknown'
}

/** 三态标签（右键盘/详情面板共用） */
export const CARRIER_LABEL: Record<CarrierState, string> = { run: '在跑', idle: '空闲', unknown: '未知' }

const ENDPOINT = '/serenity/trajectories'

/** 我们填进行里的标记属性 —— `:has()` 靠它挑行，⛔ 不要改名而不改 CSS */
const MARK = 'data-serenity-nested'
/**
 * 行内容指纹（`rowSignature` 的落点）。
 * 🔴 存在的唯一目的 = 让 `decorate` 能**不写 DOM 就判"这行已经对了"**（自触发环的止血点）。
 * ⚠️ 它不是调试字段，⛔ 别当冗余属性删掉 —— 删了环就回来。
 */
const SIG = 'data-serenity-sig'
/** 降级标记（装订线触发时写，便于"降级要能被读出来"） */
const DEGRADED = 'data-serenity-degraded'
/**
 * **单行标记**（v1.143.0）：这一行没有第二行的信息 ⇒ 行高保持宿主的 32px。
 *
 * 🔴 与 `DEGRADED` 是**两件事**，⛔ 别合并：
 *  · `DEGRADED` = **我们想画两行但覆盖失败**（装订线，说明实现出了问题）；
 *  · `COMPACT`  = **本来就不该有两行**（设计如此，说明设计生效了）。
 * 合并它们会让"设计生效"看起来像"实现翻车"。
 */
const COMPACT = 'data-serenity-compact'

/** 行内容 DOM 结构用的类名（全是我们自己的，⛔ 不碰宿主类名） */
const CLS = {
  /** @deprecated D5 起不再往宿主槽里插状态点；保留名字只为老装机产物兼容（⛔ 新代码别用） */
  dot: 'sr-dot',
  /**
   * @deprecated v1.143.0 起**不再画**（宿主已有状态指示器，复刻 = 恒为真 ⇒ 熵为零）。
   * 保留名字只为 `undecorate` 能清掉**旧装机产物**留在行里的英文标记 ——
   * ⛔ 新代码别往行里写这个类。
   */
  mark: 'sr-mark',
  stack: 'sr-stack',
  l1: 'sr-l1',
  name: 'sr-name',
  code: 'sr-code',
  /** @deprecated v1.143.0 起**不再画**（它的文本来自宿主 `rowResting` ⇒ 屏幕同一值出现两次） */
  time: 'sr-time',
  l2: 'sr-l2',
  title: 'sr-title',
  age: 'sr-age',
} as const

/**
 * 注入样式。`sr-row-ccc` 是本模块自己加到 `body` 上的**CCC 在场标记** ——
 * 没有它，这批样式一行都不生效（这是「只对 CCC 生效」的第二道保险：
 * 第一道是"不填充行"，第二道是"填充了也不给样式"）。
 */
const STYLE_ID = 'serenity-trajectory-sidebar-style'
// 🔴 **MARK 写在行自身，所以行高规则用属性选择器，⛔ 不是 :has()**（2026-12-13 真机修）：
//    :has([MARK]) 找的是**后代**，而行上没有这样的后代（真机实测 descendantsWithAttr=0）
//    ⇒ 那条规则恒不匹配 ⇒ 5 行全部走装订线降级、行高一直是 32px。
//    判据见 tests/sidebar-trajectory.test.ts 的形态断言（本仓无 DOM，抓不到计算样式）。
const CSS = `
body.sr-row-ccc [class*="sessionRow"][${MARK}] { height: 44px !important; }
/* 🔴 v1.143.0：**行高是信息的函数** —— 没有第二行信息就保持宿主的 32px（⛔ 不留空行假装有）。 */
body.sr-row-ccc [class*="sessionRow"][${MARK}][${COMPACT}] { height: 32px !important; }
body.sr-row-ccc [class*="sessionRow"][${COMPACT}] .${CLS.stack} { gap: 0; }
body.sr-row-ccc [class*="sessionRow"] { position: relative; }

body.sr-row-ccc .${CLS.stack} {
  flex: 1 1 0%; min-width: 0; display: flex; flex-direction: column;
  justify-content: center; gap: 2px; margin: 0 8px; pointer-events: none;
}
/* 🔴 行盒高度由 line-height 决定、不由子元素 font-size 决定 ⇒ 两行都钉死 */
body.sr-row-ccc .${CLS.l1} {
  display: flex; align-items: center; gap: 6px; min-width: 0;
  height: 17px; line-height: 17px;
}
body.sr-row-ccc .${CLS.name} {
  font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-primary, #f9fafb);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  min-width: 0; flex: 0 1 auto; line-height: 17px;
}
body.sr-row-ccc .${CLS.code} {
  font-family: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
  font-size: 10px; font-weight: 600; line-height: 13px; flex: 0 0 auto;
  letter-spacing: -.02em; opacity: .9;
  color: var(--dsw-alias-brand-primary, #7fb2f0);
}
/* ⚠️ 此处原有时间副本样式 —— v1.143.0 删除。
   时间由宿主原位显示，我们不再复制一份（同文件头「不复刻」；节点仍隐藏，见下）。 */
body.sr-row-ccc .${CLS.l2} {
  display: flex; align-items: center; gap: 6px; min-width: 0;
  height: 13px; line-height: 13px; font-size: 10.5px;
  color: var(--dsw-alias-label-tertiary, #adb2b8);
  white-space: nowrap; overflow: hidden;
}
body.sr-row-ccc .${CLS.title} {
  overflow: hidden; text-overflow: ellipsis; min-width: 0; flex: 0 1 auto;
}
body.sr-row-ccc .${CLS.age} { flex: 0 0 auto; }

/* ⚠️ 此处原有形状语言（状态标记）样式 —— v1.143.0 删除（宿主已有状态指示器）。
   ⛔ 但**旧装机产物**可能在行里留着这些节点 ⇒ 必须继续隐藏，否则升级后会出现「第三只眼」。 */
body.sr-row-ccc .${CLS.mark} { display: none !important; }
body.sr-row-ccc .${CLS.time} { display: none !important; }
/* ⛔ 旧的宿主角落式状态点：装机产物里可能有残留行，一并停用其外观 */
body.sr-row-ccc .${CLS.dot} { display: none !important; }
/* 装订线：双层没生效时**不留空块**（退回单行的样子） */
body.sr-row-ccc [${DEGRADED}] .${CLS.l2} { display: none; }
`

/** 我们的运行态（单例；模块级 = 一个浏览器窗口一份） */
interface SidebarRuntime {
  /** CCC 根（null ⇒ 不在 CCC 里 ⇒ 全关） */
  root: string | null
  /** 宿主会话 id → 轨迹 */
  bySession: Map<string, SidebarTrajectory>
  /** MutationObserver */
  observer: MutationObserver | null
  /** 首屏等待容器出现的观察器（定位成功后立刻断开；仅 boot 期存在） */
  bootObserver: MutationObserver | null
  /** 当前 observer 实际挂在哪个容器上（`null` = 还没挂上） */
  observedRoot: Element | null
  /** 防抖句柄 */
  timer: ReturnType<typeof setTimeout> | null
  /** 每次扫描前是否已就绪 */
  started: boolean
  /** 订阅者（详情面板要数据） */
  listeners: Set<() => void>
  /** 🔴 正在写 DOM 的层数（>0 ⇒ observer 收到的是**我们自己的** mutation） */
  writing: number
  /** 已量过行高的行（⛔ 每行只强制 layout 一次；宿主重建行 ⇒ 新元素 ⇒ 自动重进） */
  verified: WeakSet<Element>
  /** 待量的行（攒到一帧里一起量 ⇒ n 次强制 layout 收成 1 次） */
  verifyPending: HTMLElement[]
  /** 已排的那一帧（null = 没有排） */
  verifyHandle: number | null
  /** 上一轮侧栏会话行 id 集合的签名（用于**事件驱动**刷新，D8 的替代物） */
  lastRowSig: string
}

const rt: SidebarRuntime = {
  root: null,
  bySession: new Map(),
  observer: null,
  bootObserver: null,
  observedRoot: null,
  timer: null,
  started: false,
  listeners: new Set(),
  writing: 0,
  verified: new WeakSet<Element>(),
  verifyPending: [],
  verifyHandle: null,
  lastRowSig: '',
}

/**
 * 把一段 DOM 写标记成「我们自己的」。
 *
 * 🔴🔴 **为什么必须有它**（2026-12-13 真机取证，⛔ 不是防御性编程）：
 * 我们在 `document.body / {childList:true, subtree:true}` 上装了 MutationObserver，
 * 而 `decorate()` 自己也在写这些行 ⇒ **我们的写入会再触发 observer ⇒ 自触发环**。
 * 真机读数：38 秒**静置**窗口里 4 680 条 mutation，其中 **4 688 / 6 696 ≈ 99.9%
 * 是我们自己写的**（宿主只占 8 条）。⇒ 这个环是**唯一**的触发源，60ms 防抖就是它的节拍器。
 *
 * 做法：写的时候 `writing++`，并在**同一个微任务队列里**排一个 `writing--`。
 * MutationObserver 的回调**也是微任务**，且在我们写的那一刻就已入队 ⇒ 它一定先于
 * 我们那个 `writing--` 跑，所以回调里看到的是 `writing > 0`。
 */
function withWrite<T>(fn: () => T): T {
  rt.writing++
  try {
    return fn()
  } finally {
    queueMicrotask(() => { rt.writing-- })
  }
}

/**
 * 这条 mutation 是不是**我们自己的**写入？
 *
 * 判据两条，任一成立即算我方：
 *  ① 我们在写（`rt.writing > 0`）**且**目标落在我们自己填的那棵子树里
 *     （`sr-stack` / `sr-l1` / `sr-l2`，或行自身被改属性 `data-serenity-*`）；
 *  ② 目标是 `body`（我们只在 `body` 上加/去 `sr-row-ccc` 那个类）。
 *
 * 🔴 「目标是不是宿主节点」这件事**同时**是第二道保险：即便 `rt.writing` 因为某种
 * 微任务时序错位读到了 0，宿主的行重建（`sessionRow` 子节点变化）也**不会**被误判成我方；
 * 反过来，就算宿主在我们的写入窗口里也动了，它动的是它自己的子树 ⇒ 判为「不是我方」⇒ 照常扫描。
 */
function isOurMutation(r: MutationRecord): boolean {
  if (rt.writing <= 0) return false
  const t = r.target
  if (!(t instanceof Element)) return false
  if (t === document.body) return true
  const cls = String((t as Element).className ?? '')
  if (cls.includes(CLS.stack) || cls.includes(CLS.l1) || cls.includes(CLS.l2)) return true
  // 行自身被我们改属性（MARK / SIG / DEGRADED）—— 行是宿主的节点，但**改动是我们发起的**
  return (t as Element).hasAttribute?.(MARK) === true || (t as Element).hasAttribute?.(SIG) === true
}

/**
 * 装饰落点（DOM 侧的唯一写点）。
 *
 * 🔴 **为什么做成可注入的**（2026-12-13）：本仓 **client 侧没有 DOM 测试环境**
 * （无 jsdom / react-dom —— `voyage-workspace-wiring.test.ts` / `client-popover-clip-guard.test.ts`
 * 都因此改走源码形态断言）。而 `refreshTrajectories` 这条**取数路径**必须被测到：
 * 真机缺陷正是「一条 fetch 都没发出去」，只测纯函数抓不住（判据 ⑮ 的形态）。
 * ⇒ 把「打标记 / 撤装饰」这两次 DOM 写抽成一个接口，生产实现照旧写 `document`，
 * 测试注入替身。⛔ 这不是为了测试方便而改语义：两个方法的生产体一字未变。
 */
export interface DecoratorSink {
  /** 打/撤 `body` 上的 CCC 在场标记 */
  setCcc(on: boolean): void
  /** 撤掉所有行上我们填进去的 DOM */
  clearAll(): void
}

let decoratorSink: DecoratorSink = {
  setCcc: (on: boolean): void => { document.body.classList.toggle('sr-row-ccc', on) },
  clearAll: (): void => { clearAllDecorations() },
}

/**
 * 换掉/复位装饰落点。⛔ 只给测试用 —— 传 `null` 复位到真 DOM。
 * 生产代码路径上**没有任何调用点**（否则等于自己把哨兵拆了）。
 */
export function setDecoratorSink(s: DecoratorSink | null): void {
  decoratorSink = s ?? {
    setCcc: (on: boolean): void => { document.body.classList.toggle('sr-row-ccc', on) },
    clearAll: (): void => { clearAllDecorations() },
  }
}

/** 读我们缓存的那条轨迹（右键详情用）。⛔ 没命中 ⇒ null（= 不是轨迹行，不贡献菜单项） */
export function trajectoryOfSession(sessionId: string | undefined | null): SidebarTrajectory | null {
  if (typeof sessionId !== 'string' || sessionId === '') return null
  return rt.bySession.get(sessionId) ?? null
}

/** 当前是否已在 CCC 内（详情面板据此决定要不要渲染） */
export function sidebarActive(): boolean {
  return rt.root !== null && rt.root !== ''
}

/** 订阅缓存变化（详情面板刷新用） */
export function subscribeSidebar(fn: () => void): () => void {
  rt.listeners.add(fn)
  return () => { rt.listeners.delete(fn) }
}

function notify(): void {
  for (const fn of rt.listeners) {
    try { fn() } catch { /* 单个订阅者坏了不该拖垮扫描 */ }
  }
}

/**
 * 把服务端的 `trajectories[]` 归一成我们要的形状。
 *
 * 🔴 **只有 `carrierSessionId` 非空的条目才进表**：没有载体的轨迹在侧边栏里
 * 「没有对应的会话行」，留着只会让右键菜单出现点了没反应的死项。
 */
export function toSidebarTrajectories(raw: TrajectoriesWire['sessions'] | undefined): SidebarTrajectory[] {
  const out: SidebarTrajectory[] = []
  for (const t of raw ?? []) {
    const sid = typeof t.sessionId === 'string' ? t.sessionId : ''
    if (sid === '') continue
    out.push({
      code: typeof t.code === 'string' && t.code !== '' ? t.code : t.dirName,
      name: typeof t.name === 'string' && t.name !== '' ? t.name : t.dirName,
      dirName: t.dirName,
      carrierSessionId: sid,
      carrierAlive: typeof t.carrierAlive === 'boolean' ? t.carrierAlive : null,
      ageDays: typeof t.ageDays === 'number' ? t.ageDays : 0,
      hasSessionMd: t.hasSessionMd === true,
      /**
       * 🔴 **字段缺席 ⇒ 保持缺席，⛔ 不补成 `null`**（v1.143.0）。
       * `null` 有语义（服务端确定"没有在办唤醒"），`undefined` 也有语义（"这个维度没给"）。
       * 把后者补成前者，就是又一次「读不到 ≠ 不存在」—— 本轨迹栽过三次的同一形态。
       */
      ...(t.nextWakeAt === undefined ? {} : { nextWakeAt: typeof t.nextWakeAt === 'string' ? t.nextWakeAt : null }),
      ...(typeof t.pendingWakes === 'number' ? { pendingWakes: t.pendingWakes } : {}),
      ...(typeof t.cro === 'boolean' ? { cro: t.cro } : {}),
      ...(typeof t.hasPrompt === 'boolean' ? { hasPrompt: t.hasPrompt } : {}),
      ...(typeof t.resident === 'boolean' ? { resident: t.resident } : {}),
      ...(typeof t.model === 'string' && t.model !== '' ? { model: t.model } : {}),
    })
  }
  return out
}

/**
 * 从目录名取「名称」。
 *
 * 目录名形态 = `YYYY-MM-DD--<code>[--<desc>]`（见 `trajectory/core.ts` 头注）。
 * 剥掉日期前缀与 code 段，剩下的 desc 就是人类可读的名称；**没有 desc ⇒ 退回 code**
 * （⛔ 不返回空串：空串在界面上是"这一行没名字"，比显示代号更糟）。
 */
export function trajectoryNameOf(dirName: string): string {
  const parts = dirName.split('--')
  if (parts.length >= 3) {
    const desc = parts.slice(2).join('--').trim()
    if (desc !== '') return desc
  }
  const code = parts.length >= 2 ? parts[1] : parts[0]
  return (code ?? dirName).trim()
}

/**
 * 取数结果 —— 🔴 **三态，⛔ 不是 `T | null`**。
 *
 * 真机缺陷（2026-12-13，owner 报「实现不稳定」的机制级成因）：
 * 原实现把「**读不到**」与「**服务端说不在 CCC**」都压成 `null`，
 * 于是一次瞬时网络失败就走「不在 CCC」分支 ⇒ `clearAll()` ⇒ 装饰**全撤**。
 * 实测复现：只让一次 fetch reject，`decorated` 在 15 秒内 8 → 0，且**一直不回来**
 * （下一次轮询还要 30 秒）⇒ 用户看到的就是"时有时无"。
 *
 * ⇒ 读失败必须**保留上一轮状态**（判据同族：「『读不到』⛔ 不等于『不存在』」）。
 */
export type TrajectoriesResult =
  | { kind: 'ok'; wire: TrajectoriesWire }
  | { kind: 'failed' }

/** 拉一次服务端归属解析。`query` 决定"哪个 workspace"。 */
async function fetchTrajectories(query: string): Promise<TrajectoriesResult> {
  try {
    const res = await fetch(`${ENDPOINT}${query}`, { headers: { accept: 'application/json' } })
    if (!res.ok) return { kind: 'failed' }
    return { kind: 'ok', wire: (await res.json()) as TrajectoriesWire }
  } catch {
    // 🔴 网络/解析失败 = **读不到**，⛔ 不是"不在 CCC" —— 见 `TrajectoriesResult` 头注
    return { kind: 'failed' }
  }
}

/**
 * 🔴🔴 **v1.142.6 架构重做：客户端不再有任何"当前工作区"的概念**（owner「客户端不应当只是个
 * 渲染层吗」「44px 双层是一定要的」）。
 *
 * 被删掉的是 `currentWorkspaceId()` / `rememberedWorkspaceId()` / `workspaceIdOfRow()` 一整套：
 * 它们从侧栏 DOM 的 `aria-expanded` 反推"用户此刻在哪个工作区"，再传给服务端。
 * 那条路把**判定**职责放进了浏览器，而归属本来只有服务端知道；更糟的是宿主每重渲染一次
 * 会话列表（时间戳「5 分钟」→「刚刚」）都会重写 `aria-expanded`，中间有 0/2 个展开的
 * 瞬时窗口 ⇒ 一次坏采样答出 `root:null` ⇒ **整屏装饰被撤**（owner 看到的「又消失」）。
 *
 * 现在客户端只做一件事：**把侧栏现存的会话行 id 报上去**，服务端逐条按
 * "该会话自己的 cwd 属于哪个 CCC" 回答"哪些是轨迹载体"。
 * ⇒ 归属与用户的展开/折叠状态**彻底无关**，客户端退回纯渲染层。
 */

/**
 * 刷新缓存。
 *
 * 🔴 **闸门在服务端，而且是「逐条按会话身份」的**：客户端只报"侧栏现存哪些会话行"，
 * 服务端用每条会话**自己的** `header.cwd` 上溯 CCC 根 ⇒ 只有真属于某个 CCC 的行才被回答。
 * 因此「只对 CCC 生效」与用户的展开/折叠状态**彻底无关**，浏览器不再承担判定。
 *
 * @param sessionIds 侧栏此刻存在的会话行 id（空 ⇒ 没行可装饰，不是"不在 CCC"）
 * @returns 🔴 **这次读数是否到达**（`false` = 读失败、**界面原样不动**）。
 *   调用方据此决定"要不要重试"，⛔ 不要拿它当"在不在 CCC"。
 */
export async function refreshTrajectories(sessionIds: readonly string[]): Promise<boolean> {
  const ids = sessionIds.filter((s) => s !== '')
  const got = await fetchTrajectories(
    ids.length === 0 ? '' : `?sessionIds=${encodeURIComponent(ids.join(','))}`,
  )

  // 🔴 **读失败 ⇒ 保留上一轮状态**（2026-12-13 真机：一次瞬时失败曾让装饰全撤并静置 15 秒以上）。
  //    ⛔ 这里**绝不** `clearAll()` —— 那正是"时有时无"的来源。
  if (got.kind === 'failed') return false

  const wire = got.wire
  const root = wire.root ?? null

  /**
   * 🔴🔴 **v1.142.8：按 `groups` 逐行判归属，⛔ 不再问「整个请求属于哪个 CCC」。**
   *
   * owner 真机原话：「别的 CCC 我不激活就没效果」—— 这是形状错，不是某个 CCC 的特例。
   * 旧实现在多 CCC 同时展开时整请求拒答（`root:null`）⇒ **一条都不装饰**。
   * 现在服务端按会话逐条判根并分组返回，客户端只把**各组里的会话**合起来查表 ——
   * 于是「多个 CCC 同时展开」每一家的行都能各自装饰，而**非 CCC 的行仍然一条都不碰**。
   */
  const groups = wire.groups ?? []
  const all = groups.length > 0 ? groups.flatMap((g) => g.sessions ?? []) : (wire.sessions ?? [])

  if (all.length === 0) {
    /**
     * 🔴🔴 **v1.142.9：`unresolved` 非空时，⛔ 不许把「读不到」当「不在 CCC」。**
     *
     * 真机（2026-12-13 16:1x）：服务端对「读不到 cwd 的行」与「确实不在 CCC 的行」
     * 曾返回**同一个空结果** ⇒ 客户端一律清空 ⇒ owner 看到的是「部分有部分没」，
     * 而且那是**一次读不到**被固定成了结论。
     *
     * ⇒ 分两种走法：
     *  · 全部 unresolved（一个确定答案都没拿到）⇒ **完全无操作**，保留上一轮状态；
     *  · 有确定答案（outside > 0）＋ 部分 unresolved ⇒ 只清确定的那些，
     *    ⛔ 不整表清空（整表清空会把「读不到」的行一起判死）。
     */
    const unresolved = wire.unresolved ?? []
    if (unresolved.length > 0) {
      /**
       * 🔴 **分母不能用 `ids.length`**：它包含「报上来的全部行」，其中有 cwd 但不在任何
       * CCC 里的那些（`outside`）也是**确定的否定**。用错分母会把「全部读不到」误判成
       * 「部分确定」⇒ 走进下面的分支把旧条目清掉 —— 那正是要防的事。
       * ⇒ 用服务端报的 `outside` 做正控：有确定否定的行才算"这一轮有确定答案"。
       */
      const hasDefiniteAnswer = typeof wire.outside === 'number' && wire.outside > 0
      if (!hasDefiniteAnswer) {
        // 一条确定答案都没有 ⇒ 这一轮等于没读到，界面原样不动
        return true
      }
      // 部分是读不到 ⇒ 只把**不在 unresolved 里**的旧条目撤掉，其余保留
      const keep = new Map<string, SidebarTrajectory>()
      const stillUnknown = new Set(unresolved)
      for (const [sid, t] of rt.bySession) {
        if (stillUnknown.has(sid)) keep.set(sid, t)
      }
      rt.bySession = keep
      if (keep.size === 0) {
        rt.root = null
        decoratorSink.setCcc(false)
        decoratorSink.clearAll()
        notify()
      }
      return true
    }
    // 服务端**明确**说这些行一条都不属于任何 CCC（且没有读不到的行）⇒ 清空并撤装饰
    rt.root = null
    rt.bySession = new Map()
    decoratorSink.setCcc(false)
    decoratorSink.clearAll()
    notify()
    return true
  }

  // 多个组时 root 记"多根"这件事本身：`sidebarActive()` 只关心"要不要装饰"，不关心是哪一个。
  rt.root = groups.length > 1 ? (groups[0]?.root ?? root) : (groups[0]?.root ?? root)
  const list = toSidebarTrajectories(all)
  const next = new Map(list.map(t => [t.carrierSessionId, t]))
  // 🔴 只在**内容真的变了**时才通知订阅者：`notify()` 会让详情面板重渲染，
  //    而 30 秒轮询拿到的绝大多数是同一份数据（真机读数：同样的 8 条轨迹）。
  const changed = next.size !== rt.bySession.size
    || [...next].some(([k, v]) => {
      const prev = rt.bySession.get(k)
      return prev === undefined
        || prev.carrierAlive !== v.carrierAlive
        || prev.ageDays !== v.ageDays
        || prev.name !== v.name
        || prev.code !== v.code
        // 🔴 B 级信号（待唤醒）是**会变**的 ⇒ 必须进变化判据，否则面板不刷新
        || prev.nextWakeAt !== v.nextWakeAt
        || prev.pendingWakes !== v.pendingWakes
    })
  rt.bySession = next
  decoratorSink.setCcc(true)
  if (changed) notify()
  return true
}

/** 装订线预期行高（px）——与 CSS 里的一致 */
const EXPECTED_ROW_H = 44
/** 降级后的行高（宿主的原始值） */
const FALLBACK_ROW_H = 32

/** 撤掉本模块加到某一行上的全部 DOM */
function undecorate(row: HTMLElement): void {
  withWrite(() => {
    row.querySelector(`[class*="sr-stack"]`)?.remove()
    // 🔴 D5 之前的版本把状态点插在宿主槽里 ⇒ 撤销时**必须**把它也清掉，
    //    否则旧产物会在宿主槽里永久残留一枚我们自己画的点（而那正是要修的缺陷）。
    row.querySelector(`.${CLS.dot}`)?.remove()
    row.removeAttribute(MARK)
    row.removeAttribute(SIG)
    row.removeAttribute(DEGRADED)
    row.removeAttribute(COMPACT)
    // 恢复宿主原本被我们隐藏的标题
    const hostTitle = row.querySelector<HTMLElement>('[class*="title"]')
    if (hostTitle) hostTitle.style.removeProperty('display')
  })
  rt.verified.delete(row)
}

function clearAllDecorations(): void {
  for (const row of document.querySelectorAll<HTMLElement>(`[${MARK}]`)) undecorate(row)
}

/** 从行上取宿主会话 id（`data-row-key="session:<id>"`） */
function sessionIdOfRow(row: HTMLElement): string | null {
  const key = row.getAttribute('data-row-key') ?? ''
  const m = /^session:(.+)$/.exec(key)
  return m?.[1] ?? null
}

function el(tag: string, cls: string, text?: string): HTMLElement {
  const e = document.createElement(tag)
  e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

/**
 * 一行渲染内容的**指纹**：只要它没变，就 ⛔ 不重写 DOM（见 `decorate` 头注）。
 *
 * 🔴 v1.143.0：入参去掉了 `timeText` —— 相对时间**不再是我们画的东西**（由宿主原位显示）。
 * ⚠️ **但它必须留在指纹的输入里**（经 `hostSignature`）：宿主那个时间戳会自己变
 * （「刚刚」→「2分钟」），而那一刻行的文本内容确实变了 —— 若指纹不跟着动，
 * 我们的 `data-serenity-sig` 就一直是对的、也就永远不会重写，这没错；
 * 但 **`lastRowSig` 驱动的刷新**仍要能认出"宿主改了这一行"。所以下面把宿主时间
 * 并进指纹，**代价是每 30 秒左右多一次无害的重建**（内容不变时 `decorate` 仍走指纹短路）。
 */
function rowSignature(t: SidebarTrajectory, sessionTitle: string, hostTime: string): string {
  return [t.code, t.name, String(t.ageDays), sessionTitle, hostTime, secondLineOf(t, sessionTitle) ?? ''].join('\u0001')
}

/** 宿主给尚未命名会话的占位标题 —— 不是信息，第二行不显示。 */
const PLACEHOLDER_TITLES = new Set(['未命名', '未命名会话', 'Untitled', 'Untitled chat', 'Unnamed', 'New chat', '新会话'])

/**
 * **第二行该显示什么** —— 唯一的判据点（⛔ 别在别处再推一遍）。
 *
 * @returns 要显示的文字；`null` ⇒ **这一行没有第二行信息**（整行退回单行高度）。
 *
 * 规则见 `decorate` 里那段 §l2 的三条（唤醒优先／标题真不同才显示／否则不画）。
 *
 * ⚠️ **导出是给判据用的，但它有生产调用点**（`decorate` 与 `rowSignature`）——
 *    与那两类「只被测试消费因而被 tree-shaking 摇掉」的 export **不同族**，⛔ 别混为一谈。
 */
export function secondLineOf(t: SidebarTrajectory, sessionTitle: string): string | null {
  // ① 待唤醒 —— 宿主没有的信号，优先级最高
  const wake = t.nextWakeAt
  if (typeof wake === 'string' && wake !== '') {
    const rel = relativeWakeOf(wake, Date.now())
    if (rel !== null) return `下一次唤醒 ${rel}`
  }
  // ② 宿主标题，但**只在它带来新信息时**
  const title = sessionTitle.trim()
  // 宿主给未命名会话的占位标题（「未命名」/「Untitled」…）不是信息，⛔ 不显示
  if (PLACEHOLDER_TITLES.has(title)) return null
  // 与 code 相同也属重复（name.md 起名后，旧宿主标题往往还停在编号上）
  if (title !== '' && title !== t.name && title !== t.dirName && title !== t.code) return title
  // ③ 没有第二行信息 ⇒ 不画
  return null
}

/** 第一行要显示哪些段（唯一判据点）：只画名称，⛔ 不再把编号挤在同一行（名字可能很长）。 */
export function l1SegmentsOf(t: SidebarTrajectory): Array<{ kind: 'name' | 'code'; text: string }> {
  return [{ kind: 'name', text: t.name }]
}

/** 第二行的编号段：name 与 code 相同时不重复画；否则编号放第二行。 */
export function codeOnSecondLine(t: SidebarTrajectory): string | null {
  return t.code !== t.name ? t.code : null
}

/**
 * 把一个 ISO 时刻转成「还有多久」的人读形态（`2 小时` / `15 分钟` / `已到点`）。
 *
 * 🔴 **刻意只做粗粒度**：唤醒是"会不会自己动"这个问题的答案，秒级精度毫无意义，
 * 而高频变化会把指纹打穿、让 `decorate` 每分钟重建一次 DOM（自触发环的老路）。
 * 分钟粒度已经把最坏情况限制在 1 次/分钟。
 *
 * @returns `null` = 这个时刻**解析不了**（⛔ 不冒充成"没有唤醒"）
 */
export function relativeWakeOf(iso: string, nowMs: number): string | null {
  const at = Date.parse(iso)
  if (!Number.isFinite(at)) return null
  const diffMin = Math.round((at - nowMs) / 60_000)
  if (diffMin <= 0) return '已到点'
  if (diffMin < 60) return `${diffMin} 分钟`
  const h = Math.round(diffMin / 60)
  if (h < 48) return `${h} 小时`
  return `${Math.round(h / 24)} 天`
}

/**
 * 装饰一行。
 *
 * 🔴🔴 **幂等必须是「DOM 级」的，⛔ 不能只是「节点在不在」**（2026-12-13 真机取证）：
 * 原实现每次都 `stack.replaceChildren(l1, l2)` 重建整棵子树 —— 哪怕内容一个字都没变。
 * 真机读数：38 秒静置窗口里 **4 688 条 mutation 是我们自己写的**，就是这行 `replaceChildren`，
 * 而 observer 又在 body 上 ⇒ 每次重建都把自己再叫醒一次（**自触发环**，60ms 一拍，15.4 次/秒）。
 *
 * ⇒ 用 `rowSignature` 与上一轮比对：内容没变就**一个字都不写**。
 *
 * @returns 是否成功进入双层（false ⇒ 不装饰；行高测量在 `scanSidebar` 里统一排）
 */
function decorate(row: HTMLElement, t: SidebarTrajectory): boolean {
  // 宿主原标题：取出文字后隐藏（我们要把它排到第二行去）
  const hostTitle = row.querySelector<HTMLElement>('[class*="title"]')
  const sessionTitle = (hostTitle?.textContent ?? '').trim()

  /**
   * 宿主右侧那个相对时间 —— 🔴 **只作指纹输入，⛔ 不上屏**（v1.143.0）。
   * owner 20:5x：「小时计数…用 dsh 原生的比较好」⇒ 它已经在那一格显示着了，我们复制一份
   * 等于同一个值出现两次（真机实测逐行相同，见 `docs/trajectory-sidebar-signal-design.md` §六）。
   */
  const hostTime = (row.querySelector<HTMLElement>('[class*="rowResting"]')?.textContent ?? '').trim()

  const sig = rowSignature(t, sessionTitle, hostTime)
  // 🔴 指纹命中 ⇒ **完全不动 DOM**（也不写 setAttribute）—— 这是自触发环的止血点
  if (row.getAttribute(MARK) === t.carrierSessionId && row.getAttribute(SIG) === sig) return true

  const slot = row.querySelector<HTMLElement>('span[class*="slot"]')
  if (!slot) return false // 宿主结构变了 ⇒ 不硬塞

  return withWrite(() => {
    // ⚠️ 这一段整体包在 `withWrite` 里：observer 收到这些 mutation 时能认出是我方
    if (hostTitle) hostTitle.style.setProperty('display', 'none')

    // 双层块
    let stack = row.querySelector<HTMLElement>(`[class*="sr-stack"]`)
    if (!stack) {
      stack = el('span', CLS.stack)
      // 插到 slot 之后（保持 slot 在最左）
      slot.insertAdjacentElement('afterend', stack)
    }

    /**
     * 🔴🔴 **v1.143.0：l1 里不再有状态标记、也不再有时间副本。**
     *
     * owner 20:5x 令：「小时计数和状态好像用 dsh 原生的比较好」。两项都是**复刻**：
     *  · 状态：宿主 `slot` 的指示器已经区分 ongoing／done＋未读／空闲，而我们那个 glyph
     *    真机读数 **5/5 全亮**（实际只有 1 条在跑）⇒ 恒为真 ⇒ 熵为零；
     *  · 时间：我们那个 `sr-time` 的文本就是从这里读出来的 ⇒ 屏幕上同一值出现两次。
     * ⇒ 行的左端回归宿主的槽，我们只从**名称**开始写。
     */
    const l1 = el('span', CLS.l1)
    for (const seg of l1SegmentsOf(t)) {
      l1.appendChild(el('span', seg.kind === 'name' ? CLS.name : CLS.code, seg.text))
    }

    /**
     * 🔴🔴 **l2 的规则（v1.143.0，"行高成为信息的函数"）**：
     *
     * 1. 有在办唤醒 ⇒ 显示 `下一次唤醒 <相对时刻>`（B 级信号，宿主没有）；
     * 2. 否则，若宿主标题与名称/目录名**不同** ⇒ 显示宿主标题（真有不同的信息）；
     * 3. 否则 ⇒ **⛔ 不画 l2，整行降回 32px**（⛔ 不留一条空行假装有第二行）。
     *
     * ⚠️ 第 2 条的判据是**内容比较**，⛔ 不是"标题非空"：真机实测 `l2` 曾显示
     * `2026-10-26--crypto-research--虚拟货币研究`，而 `l1.name` 正是从**同一个 `dirName`**
     * 解析出来的 desc 段 ⇒ 两行显示同一份数据，只是切成两段（同样零信息）。
     */
    const l2Text = secondLineOf(t, sessionTitle)
    const codeText = codeOnSecondLine(t)
    const l2 = l2Text === null && codeText === null ? null : el('span', CLS.l2)
    if (l2 !== null) {
      if (codeText !== null) l2.appendChild(el('span', CLS.code, codeText))
      if (l2Text !== null) l2.appendChild(el('span', CLS.title, l2Text))
    }

    stack.replaceChildren(...(l2 === null ? [l1] : [l1, l2]))
    /**
     * 🔴 行高是**信息的函数**：没有第二行 ⇒ 不打开 44px。
     * 用属性而不是"删掉 l2 就算" —— CSS 里 `height:44px` 挂在 `[MARK]` 上，
     * 必须有一个能从选择器上读到的开关，否则宿主仍是 44px 的两行盒子。
     */
    if (l2 === null) row.setAttribute(COMPACT, '')
    else row.removeAttribute(COMPACT)
    row.setAttribute(MARK, t.carrierSessionId)
    row.setAttribute(SIG, sig)
    return true
  })
}

/**
 * 装订线：回测行高。
 *
 * 🔴 判据 = **实测行高**，⛔ 不是"CSS 里写了就算"。宿主若把 `height:32px` 挪到
 * inline style 或更高特异性上，我们的覆盖会静默失效 —— 那时必须**降级成单行**，
 * 否则两行会被压进 32px、字叠在一起（比不做还糟）。
 */
function verifyAndMaybeDegrade(row: HTMLElement): void {
  const h = Math.round(row.getBoundingClientRect().height)
  /**
   * 🔴 v1.143.0：**单行行（`COMPACT`）的预期高度是 32px，⛔ 不是 44px。**
   *
   * 若不分开判，"设计生效"（本来就没有第二行 ⇒ 32px）会被装订线读成
   * "我们想画两行但覆盖失败" ⇒ 打上 `DEGRADED` ⇒ 界面上显示成**实现翻车**。
   * 这正是本轨迹反复栽的那一类：**两个不同的意思共用一个形状**。
   */
  const want = row.hasAttribute(COMPACT) ? FALLBACK_ROW_H : EXPECTED_ROW_H
  if (h >= want) {
    // ⚠️ 只在**有降级标记**时才写，否则每轮都会白写一次属性（也是 mutation）
    if (row.hasAttribute(DEGRADED)) withWrite(() => row.removeAttribute(DEGRADED))
    return
  }
  // 覆盖没生效 ⇒ 降级：隐藏第二行，只留名称＋代号（仍比原来多信息，且不压字）
  withWrite(() => row.setAttribute(DEGRADED, String(FALLBACK_ROW_H)))
}

/**
 * 把行高测量攒到**一帧里一起量**。
 *
 * 🔴 真机读数（2026-12-13）：20 秒窗口里 `getBoundingClientRect` 被调 **2 482 次**、
 * 总计 **1 314 ms = 整个主线程的 6.64%**，单次均值 **0.53 ms**。
 * 0.53 ms 是**强制同步布局**的签名（纯读一个值不会这么贵）—— 因为每一次都紧跟在
 * DOM 写入之后 ⇒ 每次写后读都把整篇布局重算一遍。
 *
 * ⇒ 两个止血点：
 *  ① **每行只量一次**（`rt.verified` 是 `WeakSet`：宿主重建行 ⇒ 是新元素 ⇒ 自动重新量一次，
 *     所以"量一次就再也不回头"不会漏掉真降级）；
 *  ② 同一轮里所有行**攒进同一个 rAF** 再量 ⇒ n 次强制 layout 收成 1 次。
 */
function scheduleVerify(row: HTMLElement): void {
  if (rt.verified.has(row)) return
  rt.verifyPending.push(row)
  if (rt.verifyHandle !== null) return
  const run = (): void => {
    rt.verifyHandle = null
    const pending = rt.verifyPending
    rt.verifyPending = []
    for (const r of pending) {
      rt.verified.add(r)
      verifyAndMaybeDegrade(r)
    }
  }
  rt.verifyHandle = typeof requestAnimationFrame === 'function'
    ? requestAnimationFrame(run)
    : (setTimeout(run, 16) as unknown as number)
}

/**
 * 扫一遍侧边栏，把有轨迹的行装饰起来；**没有轨迹的行原样不动**（等级差一眼可见）。
 *
 * 幂等：重复调用不会重复插入（靠 `stack` 存在性判断）。
 */
export function scanSidebar(): void {
  /**
   * 🔴🔴 **先问「行集合变了吗」，再问「在不在 CCC」**（v1.142.6 装机后真机抓到的死锁）。
   *
   * 旧顺序是 `if (!sidebarActive()) return` 在最前，而 `rt.root` 只有**刷新成功后**才有值
   * ⇒ 首次刷新还没回来时 `sidebarActive()` 为假 ⇒ 这一行直接 return ⇒ **永远走不到下面
   * 那段"行集合变了就重问"** ⇒ 刷新一次都不发 ⇒ root 永远是 null。**鸡生蛋死锁。**
   * 真机读数：`styleTag:true`（插件确实起来了）而 15 秒内 **0 次请求**、`decorated:0`。
   *
   * ⇒ 取数决策必须只依赖"DOM 里有没有行"，⛔ 不依赖"上一轮是否已在 CCC 里"。
   * 装饰决策仍受 `sidebarActive()` 约束（下面单独判）。
   */
  const ids = collectRowSessionIds()
  const sig = ids.join(',')
  if (sig !== rt.lastRowSig) {
    rt.lastRowSig = sig
    void refreshTrajectories(ids).then(() => scheduleScan())
  }
  /**
   * 🔴 **v1.142.9：观察域可能在两种情况下失效，这里补挂**（观察域收窄后的必要配套）：
   *  ① 首屏时侧栏还没渲染 ⇒ 装的是等待器，容器一出现就要改挂；
   *  ② 宿主重建列表容器（切工作区 / 重挂载）⇒ 旧容器已脱离文档，observer 静默失效。
   * 判据用「当前容器是否还包住现有行」，⛔ 不猜类名。
   */
  if (ids.length > 0 && rt.observer !== null) {
    const want = sidebarObservationRoot()
    if (want !== null && rt.observedRoot !== want) {
      rt.observer.disconnect()
      rt.bootObserver?.disconnect()
      rt.bootObserver = null
      rt.observer.observe(want, { childList: true, subtree: true })
      rt.observedRoot = want
    }
  }
  if (!sidebarActive()) return
  /**
   * 🔴🔴 **v1.142.9：一轮只做一次全场查询。**
   *
   * 旧实现这条路每轮跑**两次**全场 `querySelectorAll`（一次找行、一次找已标记行），
   * 而「已标记行必然也是会话行」—— 第二次是纯重复。改成同一次遍历里按标记分流。
   * ⚠️ 判决语义不变：**在 `bySession` 里 ⇒ 装饰；不在 ⇒ 撤**（含"已标记但轨迹已消失"）。
   */
  const rows = document.querySelectorAll<HTMLElement>('[data-row-key^="session:"]')
  for (const row of rows) {
    const sid = sessionIdOfRow(row)
    if (sid === null) continue
    const t = rt.bySession.get(sid)
    if (t === undefined) {
      // 不属于任何轨迹 ⇒ 若之前装饰过（例如换了 CCC），撤掉
      if (row.hasAttribute(MARK)) undecorate(row)
      continue
    }
    if (!decorate(row, t)) continue
    // 🔴 不再在这里直接量 —— 攒到一帧里统一量（见 `scheduleVerify` 头注）
    scheduleVerify(row)
  }
  // 注：「行集合变了就重问」这在上面已经做过（且必须在 `sidebarActive()` 判据**之前**，
  //    否则首轮永远发不出请求 —— 见函数头注）。
}

/** 侧栏此刻存在的会话行 id（顺序稳定：按 DOM 顺序，⛔ 不排序 —— 排序会让签名丢失"顺序变了"这件事实） */
function collectRowSessionIds(): string[] {
  const out: string[] = []
  for (const row of document.querySelectorAll<HTMLElement>('[data-row-key^="session:"]')) {
    const sid = sessionIdOfRow(row)
    if (sid !== null && sid !== '') out.push(sid)
  }
  return out
}

/** 防抖扫描（宿主每次渲染会话树都会产生大量 mutation） */
function scheduleScan(): void {
  if (rt.timer !== null) clearTimeout(rt.timer)
  rt.timer = setTimeout(() => { rt.timer = null; scanSidebar() }, 60)
}

/**
 * 找出**包住全部会话行**的最小容器 —— observer 的观察域就该是它。
 *
 * 🔴🔴 **为什么必须收窄**（2026-12-13 owner 原话「你的实现方式 很奇怪啊」）：
 * 旧实现观察 `document.body` ＋ `subtree` ⇒ **整个应用**每一次 DOM 变化都叫醒我们，
 * 而我们只关心侧栏那几行。单条成本很小（实测 0.45 µs），但
 * **观察域的宽度是独立于单次成本的一维** —— 挂 body 上就是按全应用 mutation 次数计费。
 *
 * ⚠️ **不能按类名找容器**：宿主类名带哈希（`bhn1Oq_list`），随构建变。
 * ⇒ 判据只用**结构**：从第一行向上爬，取「仍然包含全部行」的最高祖先。
 * 这样得到的是宿主自己那棵列表子树，与类名无关（换构建、换皮肤都不影响）。
 *
 * @returns 容器；**尚无任何会话行** ⇒ `null`（无从定位，调用方须稍后重试）
 */
function sidebarObservationRoot(): Element | null {
  const rows = document.querySelectorAll<HTMLElement>('[data-row-key^="session:"]')
  if (rows.length === 0) return null
  let el: Element | null = rows[0]!.parentElement
  let best: Element | null = null
  while (el !== null && el !== document.body && el !== document.documentElement) {
    let holdsAll = true
    for (const r of rows) {
      if (!el.contains(r)) { holdsAll = false; break }
    }
    if (!holdsAll) break
    best = el
    el = el.parentElement
  }
  return best
}

/**
 * 注册右键菜单贡献：「查看轨迹详情」。
 *
 * ## 🔴 这是**宿主内建能力**，⛔ 不是我们自绘浮层
 * `ContextMenuTargetMap` 里已有 `session` 族（`{ sessionId, displayTitle }`），
 * 源码注释逐字：*External plugins extend this map with their own target families*。
 * 渲染由宿主的 `shell.overlay` 负责（`ui-context-menu` 的 `menu` 条目）。
 *
 * ## 🔴 判据：**只有真是轨迹的会话才贡献**
 * `resolve` 里查我们缓存；不命中 ⇒ 返回 `[]`。
 * ⛔ 否则菜单里会出现**点了没反应的死项** —— 那是「退役功能残留引用」同族的坏味道。
 *
 * @param contextMenus 宿主的 `ctx.contextMenus`
 * @param onOpen 选中后要做什么（打开详情面板）
 * @returns 拆除函数
 */
export function registerTrajectoryMenu(
  contextMenus: { register: (c: never) => () => void },
  onOpen: (t: SidebarTrajectory) => void,
): () => void {
  const register = contextMenus.register as unknown as (c: {
    id: string
    target: 'trajectory'
    order: number
    resolve: (target: { carrierSessionId: string }) => Array<{
      id: string
      label: string
      run: () => void
    }>
  }) => () => void

  return register({
    id: 'serenity-trajectory-detail',
    target: 'trajectory',
    // 负数 order ⇒ 排在内建项（置顶/重命名/归档…）**之前**，因为它是本需求的主动作
    order: -100,
    resolve: (target) => {
      const t = trajectoryOfSession(target.carrierSessionId)
      if (t === null) return [] // ⛔ 不是轨迹 ⇒ 不贡献（不做死项）
      return [
        {
          id: 'serenity-trajectory-detail',
          label: `查看轨迹详情 · ${t.code}`,
          run: () => onOpen(t),
        },
      ]
    },
  })
}

/**
 * 轨迹详情面板（**纯 DOM**，不走 React）。
 *
 * 🔴 为什么是纯 DOM：本模块挂的位置（会话行内部 + 右键菜单回调）宿主没有提供 React 槽。
 * 自建 React root 会与宿主 renderer 的生命周期打架（卸载时机不可控，热重载时会出现两个 root）。
 * 纯 DOM 的拆除点是明确的 `remove()`。
 *
 * ## 三条实测过的实现细节
 * 1. **两行都必须钉死 `line-height` 与 `height`** —— 行盒高度由 `line-height` 决定，
 *    不由子元素 `font-size` 决定（原型阶段实测：子 span 12.5px 而父行盒 19px ⇒ 两行重叠）。
 * 2. **状态三态各有形色**，`unknown` ⛔ 不与 `idle` 同形。
 * 3. 关闭路径三条：✕ / 点面板外 / Escape —— 少一条就留一个关不掉的浮层。
 */
export interface PanelHandle {
  /** 打开并显示某条轨迹 */
  show(t: SidebarTrajectory): void
  /** 卸载（插件拆除时调用） */
  dispose(): void
}

const PANEL_CLS = 'sr-panel'
const PANEL_STYLE_ID = 'serenity-trajectory-panel-style'
/** 窄屏断点（px）—— 与 `PANEL_CSS` 里的 `@media (max-width: 560px)` **必须同值** */
const PANEL_NARROW_PX = 560
const PANEL_CSS = `
.sr-panel{position:fixed;z-index:1200;width:430px;max-width:calc(100vw - 24px);
  background:var(--dsw-alias-bg-base,#1e1f22);border:1px solid var(--dsw-alias-border-l2,#ffffff1f);
  border-radius:14px;box-shadow:0 18px 48px rgba(0,0,0,.5),0 3px 10px rgba(0,0,0,.35);
  overflow:hidden;font-size:12.5px;color:var(--dsw-alias-label-secondary,#cfd3d6)}
.sr-panel .sr-ph{padding:15px 17px 13px;border-bottom:1px solid var(--dsw-alias-border-l1,#ffffff0f);position:relative}
.sr-panel .sr-ph .sr-ttl{display:flex;align-items:center;gap:9px;margin-bottom:3px}
.sr-panel .sr-ph .sr-c{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:15px;font-weight:600;
  color:var(--dsw-alias-brand-primary,#7fb2f0)}
.sr-panel .sr-ph .sr-n{font-size:13px}
/* ⚠️ v1.143.1 删除了原来的口号行样式：它的节点已不存在（见 show() 里的注释） */
.sr-panel .sr-x{position:absolute;right:12px;top:13px;width:22px;height:22px;border-radius:6px;
  display:flex;align-items:center;justify-content:center;cursor:pointer;
  color:var(--dsw-alias-label-tertiary,#adb2b8)}
.sr-panel .sr-x:hover{background:#ffffff14}
.sr-panel .sr-kv{display:flex;gap:10px;line-height:1.55;padding:4px 0}
.sr-panel .sr-kv .k{flex:0 0 66px;color:var(--dsw-alias-label-tertiary,#adb2b8)}
.sr-panel .sr-kv .v{min-width:0;word-break:break-all}
.sr-panel .sr-kv .v.mono{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:11px}
.sr-panel .sr-body{padding:13px 17px 16px;max-height:330px;overflow-y:auto}
.sr-panel .sr-pill{display:inline-flex;align-items:center;gap:5px;height:18px;padding:0 8px;
  border-radius:999px;font-size:10.5px;border:1px solid var(--dsw-alias-border-l2,#ffffff1f)}
.sr-panel .sr-pill .d{width:5px;height:5px;border-radius:50%;background:currentColor}
.sr-panel .sr-pill[data-st=run]{color:#4ade80;border-color:rgba(74,222,128,.25);background:rgba(74,222,128,.08)}
.sr-panel .sr-pill[data-st=idle]{color:#8b8f96}
.sr-panel .sr-pill[data-st=unknown]{color:#f5b942;border-color:rgba(245,185,66,.25);background:rgba(245,185,66,.08)}
/* D6 窄屏：面板定位原为"贴桌面侧栏右侧"，靠以 296 为上限的夹位常量 —— 那是按桌面侧栏宽度推的。
   移动端 430px 宽的面板会盖满整屏，看起来像一张没关掉的遮罩。
   窄屏改成底部弹层：贴底、满宽、去掉上沿以外的桌面假设。 */
@media (max-width: 560px) {
  .sr-panel {
    width: 100vw !important; max-width: 100vw !important;
    left: 0 !important; right: 0 !important; bottom: 0 !important;
    top: auto !important; border-radius: 14px 14px 0 0;
    max-height: 70vh;
  }
  .sr-panel .sr-body { max-height: 52vh; }
  .sr-panel .sr-kv .k { flex: 0 0 56px; }
}
`

/** 建一个详情面板实例 */
export function createTrajectoryPanel(): PanelHandle {
  if (!document.getElementById(PANEL_STYLE_ID)) {
    const s = document.createElement('style')
    s.id = PANEL_STYLE_ID
    s.textContent = PANEL_CSS
    document.head.appendChild(s)
  }

  const panel = document.createElement('div')
  panel.className = PANEL_CLS
  panel.style.display = 'none'
  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-label', '轨迹详情')

  const close = (): void => { panel.style.display = 'none' }
  const onDocPointer = (e: PointerEvent): void => {
    if (panel.style.display === 'none') return
    if (!panel.contains(e.target as Node)) close()
  }
  const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') close() }
  document.addEventListener('pointerdown', onDocPointer)
  window.addEventListener('keydown', onKey, true)

  const show = (t: SidebarTrajectory): void => {
    const state = carrierStateOf(t.carrierAlive)
    panel.replaceChildren()

    const ph = el('div', 'sr-ph')
    const ttl = el('div', 'sr-ttl')
    ttl.appendChild(el('span', 'sr-c', t.code))
    ttl.appendChild(el('span', 'sr-n', t.name))
    ph.appendChild(ttl)
    /**
     * 🔴 v1.143.1：**面板只留宿主没有的事实，删掉两层废话**（owner「轨迹详情少点废话」）。
     *
     * ① 此处原有一行口号「认知轨迹 · 无生命周期 · 只换存放位置」—— 零信息：
     *    打开的每一行都叫这个，它不区分任何两条轨迹（与行内那个恒亮的 `▸` 同一形态）。
     * ② 「目录」那一行与标题**重复**：标题已是 `S142 dsh-serenity-plugin 长期维护`，
     *    而目录名 `2026-08-24--S142--dsh-serenity-plugin 长期维护` 是同一份数据的另一种拼写；
     *    它唯一多出来的信息是创建日，而那已被「存续 111 天」表达。
     *
     * ⚠️ 判据不是"少即是好"：**留下的每一行都要回答一个别处答不了的问题**。
     *    状态／载体 id／存续天数 ⇒ 答得出；口号与目录 ⇒ 答不出。
     */
    const x = el('div', 'sr-x', '✕')
    x.addEventListener('click', close)
    ph.appendChild(x)
    panel.appendChild(ph)

    const body = el('div', 'sr-body')
    const kv = (k: string, v: string, mono = false): void => {
      const row = el('div', 'sr-kv')
      row.appendChild(el('span', 'k', k))
      row.appendChild(el('span', mono ? 'v mono' : 'v', v))
      body.appendChild(row)
    }

    // 状态：三态各有形色（这里是详情页，用文字 pill；行内用点）
    const rowSt = el('div', 'sr-kv')
    rowSt.appendChild(el('span', 'k', '状态'))
    const pill = el('span', 'sr-pill')
    pill.setAttribute('data-st', state)
    pill.appendChild(el('span', 'd'))
    pill.appendChild(document.createTextNode(CARRIER_LABEL[state]))
    const cell = el('span', 'v')
    cell.appendChild(pill)
    rowSt.appendChild(cell)
    body.appendChild(rowSt)

    // 存续天数：真正的信息；`SESSION.md` 有无改成一个**能看出"是/否"**的短词，⛔ 不再是长后缀
    kv('存续', `${t.ageDays} 天`)
    // 载体 id：面板独有（列表里读不出来），且排查时必须能复制 ⇒ 保留等宽
    kv('载体', t.carrierSessionId, true)
    kv('SESSION.md', t.hasSessionMd ? '有' : '无')

    /**
     * 🔴 **「装了什么设定」—— 这一节回答"这条轨迹为什么与那一条不同"**
     * （owner 2026-12-13 21:0x：「装配了 cro 的轨迹要显示已经有 cro」＋「有自定提示词也要显示」
     * ＋「让用户容易理解观察轨迹的状态」）。
     *
     * 🔴 **用词判据**：写出**它意味着什么**，⛔ 不只写内部名词。
     *  · `CRO` 对人是零信息的缩写 ⇒ 写「会自动复核」（它每 tick 重判一次、可能自己叫醒自己）；
     *  · `PROMPT.md` 是文件名 ⇒ 写「有自定章程」；
     *  · `resident` 是字段名 ⇒ 写「声明常驻」（别的轨迹找得到它）。
     * ⇒ 机械问法：**「一个不知道这些名词的人，读到这行能不能判断这条轨迹会不会自己动？」**
     *
     * ⚠️ 全部**缺席就不画**：没有的设定不留一行"无"，否则每条普通轨迹都会长出一片"无无无"。
     */
    const settings: string[] = []
    if (t.cro === true) settings.push('CRO 会自动复核')
    if (t.hasPrompt === true) settings.push('有自定章程')
    if (t.resident === true) settings.push('声明常驻，别的轨迹找得到它')
    if (typeof t.model === 'string' && t.model !== '') settings.push(`指定模型 ${t.model}`)
    if (settings.length > 0) kv('装配', settings.join(' · '))
    if (state === 'unknown') {
      // 🔴「未知不许并入空闲」在界面上的落点：说清它**不是**什么
      const row = el('div', 'sr-kv')
      row.appendChild(el('span', 'k', ''))
      const warn = el('span', 'v', '探针读不到 —— 不等于没有载体')
      warn.style.color = '#f5b942'
      row.appendChild(warn)
      body.appendChild(row)
    }
    panel.appendChild(body)

    // 位置：贴侧栏右侧，夹在视口内（⛔ 不许超出）
    panel.style.display = 'block'
    if (window.innerWidth <= PANEL_NARROW_PX) {
      // 🔴 D6：窄屏走 CSS 的底部弹层。⛔ 不能沿用下面那对内联 left/top ——
      //    内联样式会**压过** `@media` 里的 `!important`? 不会；但这里显式清空更稳，
      //    免得从宽屏缩到窄屏后残留上一次的 left/top 把弹层顶歪。
      panel.style.removeProperty('left')
      panel.style.removeProperty('top')
    } else {
      const w = panel.offsetWidth || 430
      const h = panel.offsetHeight || 260
      panel.style.left = `${Math.max(8, Math.min(296, window.innerWidth - w - 12))}px`
      panel.style.top = `${Math.max(56, Math.min(120, window.innerHeight - h - 12))}px`
    }
  }

  document.body.appendChild(panel)

  return {
    show,
    dispose: (): void => {
      document.removeEventListener('pointerdown', onDocPointer)
      window.removeEventListener('keydown', onKey, true)
      panel.remove()
      document.getElementById(PANEL_STYLE_ID)?.remove()
    },
  }
}

/**
 * 启动侧边栏增强。
 *
 * 🔴 **v1.142.6：本函数不再有任何"工作区"输入**。v1.142.0~.5 曾让客户端从侧栏 DOM 的
 * `aria-expanded` 反推"当前工作区"再传上来，那条路把**判定**职责放进了浏览器，
 * 且会被宿主重渲染时的瞬时窗口打坏（详见文件内 §v1.142.6 架构重做）。
 * 现在唯一的输入是**侧栏现存哪些会话行**，归属由服务端按每条会话自己的 cwd 判。
 *
 * @returns 拆除函数（插件卸载时调用；⛔ 不摘会留 observer 与注入的 `<style>`）
 */
export function startTrajectorySidebar(): () => void {
  if (rt.started) return () => { /* 幂等：第二次启动不重复装 */ }
  rt.started = true

  if (!document.getElementById(STYLE_ID)) {
    const style = document.createElement('style')
    style.id = STYLE_ID
    style.textContent = CSS
    document.head.appendChild(style)
  }

  const refresh = (): void => {
    // 只报"侧栏现存哪些会话行"，⛔ 不报任何工作区信息 —— 归属归服务端判。
    void refreshTrajectories(collectRowSessionIds()).then(() => scheduleScan())
  }

  // 首次
  refresh()
  // CCC 根与轨迹清单会变（切换工作区 / 新建轨迹 / 载体换代）⇒ 定期刷新。
  // 30s 是**折中**：太密会打服务端，太疏则换工作区后装饰要等很久才撤。
  const poll = setInterval(refresh, 30_000)
  // 轨迹级动作（改名/归档…）完成后立即重取名与载体集合，不等 30s 轮询
  const onChanged = (): void => { refresh() }
  window.addEventListener(TRAJECTORY_CHANGED_EVENT, onChanged)

  // DOM 变化时重扫（会话列表重渲染、展开分组、滚动加载）
  //
  // 🔴🔴 **必须滤掉我们自己的写入**（2026-12-13 真机取证，本版主要缺陷）：
  //  `decorate` / `undecorate` 写的正是被观察的那棵树 ⇒ 不过滤就是**自触发环**。
  //  真机 38 秒静置窗口：4 680 条 mutation，**4 688/6 696 ≈ 99.9% 出自我方**；
 //  环的节拍 = `scheduleScan` 的 60ms 防抖 ⇒ **15.4 次扫描/秒**，永久不停。
  //
  //  🔴 **过滤必须逐条判归属，⛔ 不能只凭 `rt.writing > 0` 一票否决**：
  //  mutation 回调是**批**的，我方写入与宿主写入可能落在同一批里；一刀切会把
  //  「宿主真的变了」一起吞掉，那一格就要等到下一次宿主变化或 30 秒轮询才补上。
  //  ⇒ 判据 = 这一批**是否全部出自我方**（见 `isOurMutation`）：全是 ⇒ 不叫醒自己；
  //     只要有一条不是 ⇒ 照常扫描（宿主的账不能赖掉）。
  const observer = new MutationObserver((records) => {
    if (records.length > 0 && records.every(isOurMutation)) return // 全是我方 ⇒ ⛔ 不自己叫醒自己
    scheduleScan()
  })
  /**
   * 🔴🔴 **v1.142.9：观察域从 `document.body` 收窄到侧栏列表容器。**
   *
   * 旧做法挂 body ⇒ 一个**行级**关切收**全应用**的 mutation（owner 点名的「实现方式很奇怪」）。
   *
   * ⚠️ **时序陷阱**：插件 `apply` 时侧栏列表**常常还没渲染**（首屏异步挂载）
   * ⇒ 那一刻找不到容器。⛔ 不能因此不装 observer（那样就再也不会有 DOM 驱动了）。
   * ⇒ 双段式：先在 `document.documentElement` 上装一个**只等容器出现**的等待器
   *   （`childList`＋`subtree`，但回调里一旦定位到容器就**立刻断开**并改装到容器上）；
   *   定位成功后，长期观察域就只有侧栏那棵子树。
   */
  let attaching = false
  const attachToSidebar = (): boolean => {
    if (attaching) return false
    const root = sidebarObservationRoot()
    if (root === null) return false
    observer.disconnect()
    observer.observe(root, { childList: true, subtree: true })
    rt.observedRoot = root
    return true
  }
  if (!attachToSidebar()) {
    // 等侧栏列表出现：这个等待器**只在容器定位成功前存在**，之后立刻断开
    const boot = new MutationObserver(() => {
      attaching = true
      try {
        if (attachToSidebar()) boot.disconnect()
        else scheduleScan()
      } finally {
        attaching = false
      }
    })
    boot.observe(document.documentElement, { childList: true, subtree: true })
    rt.bootObserver = boot
    scheduleScan()
  }
  rt.observer = observer
  scheduleScan()

  return () => {
    clearInterval(poll)
    window.removeEventListener(TRAJECTORY_CHANGED_EVENT, onChanged)
    if (rt.timer !== null) { clearTimeout(rt.timer); rt.timer = null }
    if (rt.verifyHandle !== null) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rt.verifyHandle)
      rt.verifyHandle = null
    }
    rt.verifyPending = []
    rt.verified = new WeakSet<Element>()
    observer.disconnect()
    rt.observer = null
    rt.bootObserver?.disconnect()
    rt.bootObserver = null
    rt.observedRoot = null
    decoratorSink.clearAll()
    decoratorSink.setCcc(false)
    rt.started = false
    rt.root = null
    rt.bySession = new Map()
    rt.lastRowSig = ''
    document.getElementById(STYLE_ID)?.remove()
    notify()
  }
}
