/**
 * seams/session-md-full-read.ts — **读 SESSION.md 一次给全文**（owner 2026-11-20 令）
 *
 * ## owner 要的是什么（原话）
 *
 * > 「由于 SESSION.md 的本质，所以无论多大都需要一次全读，故节约的是调用次数」
 * > 「请你照顾你自己的习惯，习惯的东西不应当改变，只是机械层面我们让它直接出全文就好，
 * >  也就是说只要读的是 SESSION.md；无视参数；直接全文；这就照顾到了每一个轨迹的成本」
 *
 * 拆成三条可判定的约束：
 * | # | 约束 | 落地 |
 * |---|---|---|
 * | 1 | **只认 SESSION.md** | 文件名精确 `SESSION.md`（⛔ 不是"含 SESSION 的路径"） |
 * | 2 | **无视参数** | 传 `limit`/`offset` 一律不管，恒从第 1 行给到末行 |
 * | 3 | **模型看到的是全文** | 替换**模型读的那一面**（content），⛔ 不动结构化 value |
 *
 * ## 🔴 为什么不能"放大 limit"就完事（本模块存在的真正理由）
 *
 * 宿主 `read` 有三道上限，**行数不是卡住我们的那道**：
 * | 配置 | 默认 | 实测后果 |
 * |---|---|---|
 * | 一次最多行数 | 2000 | 我们这份 500 余行 ⇒ **没撞到它** |
 * | **一次最多字节数** | **51200 B** | **实测截断点就在这**：66,881 B 的文件停在第 360 行 |
 * | 单行最长 | 2000 字符 | 与本模块无关 |
 * ⇒ 传多大的 `limit` 都过不了字节这道闸；而且 `limit` 一旦超过上限，宿主**直接抛错**。
 * ⇒ 唯一可行的机械手段 = **在结果返回后重写模型看到的那一面**。
 *
 * ## 🔴 为什么不自己拼整份文本（本模块最容易写错的一处）
 *
 * 第一版我打算「读文件 → 自己编号 → 整份塞进去」。**那是复刻宿主的渲染语义**，
 * 而本仓已为这件事付过代价（自写探针复刻 `foldSurface`，复刻错就得到相反结论）。
 * ⇒ 改为**就地接续**：取宿主**真实产出**的前缀（含它自己的编号样式与信封），
 *   只把**剩余行**按同样样式接上，再接回宿主自己的结尾。格式的定义权仍归宿主。
 *
 * ## 🔴 失败一律原样放行
 *
 * 识别不出格式 / 读不到文件 / 拼接后不合法 ⇒ **一个字节都不改**，退回分次读。
 * **残缺的长文档比短的完整文档危险得多** —— 它不报错。
 *
 * ## ⚠️ 已知边界（如实登记）
 *
 * · 只在本进程能读到该文件时生效；读不到就放行。
 * · 只接管 `read` 这一个工具名，其余工具零干预（见测试的对照验证）。
 * · ⛔ **不设体量上限**：owner 明确「阈值 100 KB，实际最大就在这附近」⇒
 *   在 100 KB 量级设上限属于伪需求。但这条依赖「SESSION.md 有体积告示」这个既有机制，
 *   若那个机制被拆掉，本模块会让一次读取无界 ⇒ 登记为耦合项。
 */
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, isAbsolute } from 'node:path'

/** 只接管这**一个**文件名（精确匹配，⛔ 不是后缀/包含匹配） */
const SESSION_MD_BASENAME = 'SESSION.md'

/** 宿主 read 产出的信封形态（逐字对读过宿主 `formatReadOutput`） */
const ENVELOPE_RE = /^<path>([^\n]*)<\/path>\n<type>file<\/type>\n<content>\n([\s\S]*)\n<\/content>$/

/** 行号前缀 `NNN: ` —— 编号样式由宿主决定，这里只**识别**，不发明 */
const LINE_RE = /^(\d+): ([\s\S]*)$/

/** 宿主三种结尾（capped / 还有更多 / 读到末尾） */
const FOOTER_CAPPED_RE = /^\(Output capped\. Showing lines (\d+)-(\d+)\. Use offset=(\d+) to continue\.\)$/
const FOOTER_MORE_RE = /^\(Showing lines (\d+)-(\d+) of (\d+)\. Use offset=(\d+) to continue\.\)$/
const FOOTER_END_RE = /^\(End of file - total (\d+) lines\)$/

export interface FullReadOutcome {
  /** 改写后的 content；`null` = 不接管（调用方必须原样放行） */
  text: string | null
  /** 为什么没接管（诊断用；`null` = 已接管） */
  reason: string | null
}

/**
 * 判「这次 read 是不是在读 SESSION.md」。
 *
 * ⚠️ 用 `basename` 精确比，⛔ 不用 `includes('SESSION')`：
 * 后者会把 `SESSION-archive-2026-11-20.md`（几百 KB 的归档）也一起接管，
 * 那是**本模块最危险的一种误判** —— 归档本来就该分次读。
 */
export function isSessionMdRead(filePath: unknown): boolean {
  if (typeof filePath !== 'string' || filePath.length === 0) return false
  return basename(filePath) === SESSION_MD_BASENAME
}

/** 解析后的接续计划（信封/页脚/已给行都认得 ⇒ 只剩读盘与接缝核验） */
interface ExtendPlan {
  /** 信封里的 `<path>` 原文（写回时照抄） */
  envelopePath: string
  /** 宿主给的前缀正文（逐行 `N: text`） */
  bodyLinesText: string
  /** 宿主给的最后一个行号与正文（接缝核验的锚） */
  lastGiven: { number: number; text: string }
  /** 可尝试的绝对路径（先信封、后参数） */
  candidates: string[]
}

/** 信封/页脚/编号识别（纯逻辑；同步与异步入口共用，识别不出 ⇒ 直接给放行结果） */
function prepareExtend(content: string, hintPath?: string): { outcome: FullReadOutcome } | { plan: ExtendPlan } {
  const m = ENVELOPE_RE.exec(content)
  if (!m) return { outcome: { text: null, reason: 'envelope-unrecognized' } }

  const candidates = [m[1]!, hintPath ?? ''].filter((p) => p.length > 0 && isAbsolute(p))

  const body = m[2]!
  // 末尾空行 + footer：宿主在正文与 footer 之间恒有一个空行
  const split = body.lastIndexOf('\n\n')
  if (split < 0) return { outcome: { text: null, reason: 'no-footer-separator' } }
  const bodyLinesText = body.slice(0, split)
  const footer = body.slice(split + 2)

  const isCapped = FOOTER_CAPPED_RE.test(footer)
  const isMore = FOOTER_MORE_RE.test(footer)
  const isEnd = FOOTER_END_RE.test(footer)
  if (!isCapped && !isMore && !isEnd) return { outcome: { text: null, reason: 'footer-unrecognized' } }

  // 已经读到末尾 ⇒ 本来就是全文，不必动
  if (isEnd) return { outcome: { text: null, reason: 'already-complete' } }

  // 取宿主真实产出的行（保序、保编号样式）
  const given: { number: number; text: string }[] = []
  for (const line of bodyLinesText.split('\n')) {
    const lm = LINE_RE.exec(line)
    if (!lm) return { outcome: { text: null, reason: 'body-line-unrecognized' } }
    given.push({ number: Number(lm[1]), text: lm[2]! })
  }
  if (given.length === 0) return { outcome: { text: null, reason: 'body-empty' } }
  const lastGiven = given[given.length - 1]!

  return { plan: { envelopePath: m[1]!, bodyLinesText, lastGiven, candidates } }
}

/** 接缝核验（同步/异步共用）：磁盘同编号那行必须与宿主给的逐字相同 */
function checkSeam(lines: string[], lastGiven: { number: number; text: string }): 'ok' | 'short' | 'mismatch' {
  if (lines.length <= lastGiven.number) return 'short'
  if (lines[lastGiven.number - 1] !== lastGiven.text) return 'mismatch'
  return 'ok'
}

/** 拼出接续后的全文（共用；宿主原有前缀与结尾形态照抄） */
function assembleExtended(plan: ExtendPlan, all: string[]): FullReadOutcome {
  const rest = all.slice(plan.lastGiven.number).map((t, i) => `${plan.lastGiven.number + 1 + i}: ${t}`)
  const extendedBody = [...plan.bodyLinesText.split('\n'), ...rest].join('\n')
  const totalLines = all.length
  // 结尾用宿主的结尾形态（⛔ 不自造第 4 种）
  const newFooter = `(End of file - total ${totalLines} lines)`

  return {
    text: `<path>${plan.envelopePath}</path>\n<type>file</type>\n<content>\n${extendedBody}\n\n${newFooter}\n</content>`,
    reason: null,
  }
}

/**
 * 把宿主产出的「前 N 行」接续成全文。
 *
 * 🔴 **路径来源（真机踩过，v1.137.13 发布后当场发现）**：调用方传进来的 `file_path`
 * 往往是**相对路径**（如 `AGENT_SESSIONS/<轨迹>/SESSION.md`），而读盘按
 * **进程 cwd** 解析 —— 宿主进程的 cwd 不是 CCC 根 ⇒ 读到 ENOENT ⇒ 本模块静默放行，
 * **功能看起来"没生效"而实际是路径取错了**。
 * ⇒ 权威路径 = 宿主信封里的 `<path>`（`displayPath`，实测是绝对路径）。
 * ⚠️ 两者都试：**先信封、后参数**，并都要求绝对（相对路径无法可靠解析，⛔ 不猜）。
 * 安全性由**接缝核验**兜底：读错了文件 ⇒ 最后一行对不上 ⇒ 放行。
 *
 * 同步入口（同步契约的调用方/既有测试用；钩子走 `extendToWholeFileAsync`）。
 *
 * @param content 宿主给模型看的文本（单个 text 块的内容）
 * @param hintPath 调用参数里的路径（兜底用；通常是相对路径）
 * @returns `text=null` 表示不接管
 */
export function extendToWholeFile(content: string, hintPath?: string): FullReadOutcome {
  const prepared = prepareExtend(content, hintPath)
  if ('outcome' in prepared) return prepared.outcome
  const { plan } = prepared

  // 读全文（失败 ⇒ 放行；⛔ 不抛）。
  //
  // 🔴 **回退规则（写测试时才想清楚的一条，比"两个都试"更严）**：
  //    只在**信封路径读不到**（ENOENT 之类）时才回退到参数路径；
  //    ⛔ **接缝不符时不回退** —— 那说明"文件在这两次读之间被改过"或"路径本身错了"，
  //    此时换一个文件去"凑"一个对得上的接缝，会把一次真实的失配**伪装成成功**。
  //    （第一版就是"两个都试"，测试当场抓到：两份文件在同一行号上恰好同文时会拼错。）
  const readLines = (p: string): string[] | null => {
    try {
      const lines = readFileSync(p, 'utf-8').split('\n')
      if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
      return lines
    } catch {
      return null
    }
  }

  let all: string[] | null = null
  let seamMismatch = false
  for (const p of plan.candidates) {
    const lines = readLines(p)
    if (lines === null) continue // 读不到 ⇒ 允许回退
    if (checkSeam(lines, plan.lastGiven) !== 'ok') { seamMismatch = true; break }
    all = lines
    break
  }
  if (all === null) {
    if (seamMismatch) return { text: null, reason: 'seam-mismatch' }
    return { text: null, reason: plan.candidates.length === 0 ? 'no-absolute-path' : 'file-unreadable' }
  }

  return assembleExtended(plan, all)
}

/**
 * `extendToWholeFile` 的 async 变体（`tools/post-execute` 钩子走这条）：
 * 同一套识别/回退/接缝规则，只把整文件读取换成 `fs/promises`（整读，不分块）。
 */
export async function extendToWholeFileAsync(content: string, hintPath?: string): Promise<FullReadOutcome> {
  const prepared = prepareExtend(content, hintPath)
  if ('outcome' in prepared) return prepared.outcome
  const { plan } = prepared

  const readLines = async (p: string): Promise<string[] | null> => {
    try {
      const lines = (await readFile(p, 'utf-8')).split('\n')
      if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
      return lines
    } catch {
      return null
    }
  }

  let all: string[] | null = null
  let seamMismatch = false
  for (const p of plan.candidates) {
    const lines = await readLines(p)
    if (lines === null) continue
    if (checkSeam(lines, plan.lastGiven) !== 'ok') { seamMismatch = true; break }
    all = lines
    break
  }
  if (all === null) {
    if (seamMismatch) return { text: null, reason: 'seam-mismatch' }
    return { text: null, reason: plan.candidates.length === 0 ? 'no-absolute-path' : 'file-unreadable' }
  }

  return assembleExtended(plan, all)
}

/**
 * 从一次成功 read 的 content 里取**单个 text 块**的正文。
 * 非单块 / 非 text ⇒ `null`（放行）。
 */
export function singleTextOf(content: unknown): string | null {
  if (!Array.isArray(content) || content.length !== 1) return null
  const only = content[0] as { type?: unknown; text?: unknown } | undefined
  if (!only || only.type !== 'text' || typeof only.text !== 'string') return null
  return only.text
}

/**
 * 注册读全文接管（`index.ts` 的 apply 调用）。
 *
 * ## 🔴 三处必须守住的边界
 *
 * ① **只改 `content`，⛔ 绝不动 `value`** —— 宿主源码对此有硬断言：
 *    同时给两者会 `throw TypeError("cannot replace both value and content")`。
 *    落到实处：`surface/usage.ts` 读的是 `value`，动它就会**打断用量统计**。
 * ② **`isError` 一律放行** —— 失败的读取没有正文可接续。
 * ③ **本钩子永不抛** —— 它挂在每轮都跑的返回路径上；抛一次等于用一次优化打断会话。
 *    `try/catch` 兜底后返回 `next()`（下游其他人的决策照旧）。
 *
 * ## 与既有 `tools/post-execute` 消费者的关系
 *
 * 本仓另有一处同钩子（keeper 计分／提醒／体积告示）。两者在**不同文件里各注册一次**，
 * 宿主按 waterfall 串联 ⇒ 谁先谁后不影响正确性：本钩子只碰 `content`，
 * 那一处只碰 `additionalContexts`。**这里刻意不合并**，因为合并会让
 * 「一次读文件」和「每轮计分」产生编译期耦合。
 */
export function registerSessionMdFullRead(ctx: unknown): void {
  const on = (ctx as {
    on?: (name: string, fn: (...a: never[]) => unknown) => void
  }).on
  if (typeof on !== 'function') return

  on.call(ctx, 'tools/post-execute', async (
    exec: {
      name?: string
      arguments?: { file_path?: unknown }
    },
    result: {
      isError?: boolean
      content?: unknown
      additionalContexts?: unknown[]
    },
    next: () => Promise<unknown>,
  ): Promise<unknown> => {
    const downstream = await next()
    try {
      // ① 只认 `read`
      if (exec?.name !== 'read') return downstream
      // ② 只认 SESSION.md（精确文件名）
      const argPath = exec.arguments?.file_path
      if (!isSessionMdRead(argPath)) return downstream
      // ③ 失败结果放行
      if (result?.isError === true) return downstream
      // ④ 下游若已把结果改成 block，就没有 content 可改 —— 放行
      const ds = downstream as { kind?: string; content?: unknown }
      if (ds?.kind === 'block') return downstream

      const text = singleTextOf(result.content)
      if (text === null) return downstream

      // 若下游（别的监听器）已替换过 content，就在**它的**结果上接续
      const baseText = singleTextOf(ds.content) ?? text
      // ⚠️ 参数里的路径**通常是相对路径**（走不通），权威路径在信封里 —— 两者都传，
      //    由 `extendToWholeFile` 先信封后参数，并用接缝核验兜底（读错文件 ⇒ 对不上 ⇒ 放行）。
      const outcome = await extendToWholeFileAsync(baseText, typeof argPath === 'string' ? argPath : undefined)
      if (outcome.text === null) return downstream

      return { ...ds, content: [{ type: 'text', text: outcome.text }] }
    } catch {
      /* 绝不抛：本钩子挂在每轮返回路径上 */
      return downstream
    }
  })
}
