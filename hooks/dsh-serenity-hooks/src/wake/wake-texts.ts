/**
 * wake/wake-texts.ts — 唤醒域纯文本构造（到点唤醒 / 即时消息 / CRO 唤起与通知 / Sidecar / quiet rebuild 提示）。
 */

import { localHuman } from '../kernel/time.js'
import type { WakeEntry } from '../trajectory/wake-registry.js'
import type { WakeTarget } from './types.js'

/** 唤醒消息（唤起即投递正文：身份锚定 + 唤醒信息 + 任务） */
export function buildWakeText(entry: WakeEntry, target: WakeTarget): string {
  /**
   * 🔴 2026-11-02 §D1（owner 令「精简注入提示词模板尺寸」＋ Q3「全砍」）：**356 → 89 码点**。
   *
   * 砍掉的四类（判据 = 「这条信息能不能帮**目标**决定下一步怎么做」，D150）：
   * ① **审计信息**（`登记于`／`id`）—— 那是给人回溯注册表用的，目标拿到它无从行动；
   * ② **身份锚定整句**（`继续 <目录名> 的认知轨迹（SESSION.md: <绝对路径>）`）——
   *    目标**本来就知道**自己在哪条轨迹（它就是这个会话），重复一遍是纯噪声；
   * ③ 一节空行＋`唤醒信息：`标签 —— 标签本身不含信息，正文紧接其上即可；
   * ④ 末尾`任务：按上述唤醒信息继续…` —— 与正文同义反复。
   *
   * 🔴 **必须保留的三件**（每一件都有过代价）：
   * · **`[认知轨迹唤醒]` 标记** —— 与另外两种来源区分，缺了目标会把注入当成人类发言；
   * · **当前时间**（v1.39.2 owner 令）—— 冷载入的目标上下文里**没有任何近期时间锚**；
   * · **发起者** —— 目标要能判断"这是谁叫我"，且测试反向钉住"不得冒充其他来源"。
   *
   * ⚠️ `entry.createdAt` / `entry.id` 不再进正文（仍完整保存在注册表里，回溯走那里）。
   */
  return [
    `[认知轨迹唤醒] 到点（来自 ${entry.createdBy || '未知'}）。当前时间：${localHuman()}（当地时区）。`,
    '',
    entry.message,
  ].join('\n')
}

/**
 * 即时消息正文（**刻意不复用** {@link buildWakeText}）：唤醒文本以「**到点**（登记于…）」开头，
 * 对即时投递那是**错的事实**。本函数显式区分"这是即时消息、不是到点唤醒"。
 *
 * ⚠️ **v1.39.2 起"已入队"这句话必须删掉**（S142 §0r，所有者令「不排队、直接即时注入」）：
 * 旧文案写"消息已进入你的队列；你此前若正在跑轮次，它在本轮结束后生效"——
 * 那是**旧的 followup 语义**；现在在跑的目标走 `steer`（当场注入当前轮），
 * 留着这句话就是**注入一条假陈述**（比没有更坏：目标会误判自己看到它的时机）。
 * @param target 目标轨迹（目录名 + SESSION.md）
 * @param message 递送正文
 * @param sender 发起者轨迹标识（供目标与人类识别来源）
 */
export function buildSendText(
  target: WakeTarget,
  message: string,
  sender: string,
  replyRequested = false,
): string {
  /**
   * 🔴 2026-11-02 §D2（owner Q3「全砍」）：**330 → 98 码点（−70%）**。
   *
   * 砍掉的两类：
   * ① **身份锚定整句**（同 §D1 ①）—— 目标本就知道自己在哪条轨迹；
   * ② `说明：这是**即时投递**…不排队…当场注入当前轮，空闲则立即起一轮`（约 150 码点）——
   *    这是**纯实现说明**：它讲的时机语义**目标既无法验证也不需要验证**，
   *    却能占掉整条消息一半篇幅。目标只需要知道「谁发的、什么内容」。
   *
   * 🔴 **必须保留**：`[即时消息]` 标记（与到点唤醒／CRO 唤起区分）＋ 发起者 ＋ 当前时间。
   *
   * ⚠️ `target` 参数**保留**（调用方按位置传参，删参是破坏性改动；且未来若要做
   *    "多轨迹共用一条会话"的区分，它是唯一可用的锚）—— 但**不再进正文**。
   *
   * 🔴🔴 **2026-11-29 新增 `replyRequested`（owner 令「按 A 做成可选参数」）**：
   *    owner 原话：「通信上也不是所有消息都需要回复」⇒ **默认不带，只在这条需要时附**。
   *
   *    ⚠️ **为什么这一行必须写在"消息正文里"、而不是写进某个元数据字段**：
   *      对目标而言，它读到的**只有正文**。附带在正文之外的回执请求，
   *      目标永远看不见 ⇒ 等于没要求（这是 D310「读而没说 = 半个功能」的同族）。
   *      ⇒ 判据：**要求必须落在对方真会读的那一面上。**
   *
   *    🔴 **它不保证回复发生**（⛔ 不许在回执里暗示"会回"）：它只是把
   *      「这条需要回话」这件事**明确写进对方载体**，剩下的取决于对方。这与本轨迹
   *      D221 同源：投递 ≠ 送达 ≠ 执行 ≠ 回复，四件事四个读数。
   */
  void target
  const lines = [
    `[即时消息] 来自 ${sender || '未知轨迹'}。当前时间：${localHuman()}（当地时区）。`,
  ]
  if (replyRequested) {
    lines.push(
      '',
      `🔴 这条**需要回话**：做完/有结论后，用 \`trajectory send-now --target ${sender || '<发起者>'}\` 回给它。`,
    )
  }
  lines.push('', message)
  return lines.join('\n')
}

/**
 * CRO 唤起消息正文（**刻意不复用** {@link buildWakeText} / {@link buildSendText}）。
 *
 * 三种唤起各有自己的**事实**；混用 = 注入一条假陈述（本容器栽过：`buildSendText` 里
 * 那句"消息已入队"就是一条假陈述，见该函数注释）：
 * · `buildWakeText` —— 「**到点**了」（登记过的未来时刻，人/agent 算好的）
 * · `buildSendText` —— 「**有人此刻给我发了一条消息**」
 * · 本函数         —— 「**我自己的程序**看情况判定该叫我了」（**没有到点、也没有人发消息**）
 *
 * 🔴 `reason` 的呈现（设计 §4.2）：**程序没写就明说没写**，不留空白 ——
 * 改成程序判定后，"当时为什么叫了"**不再能从时间表重建**（原因在程序肚子里）；
 * 留空白 = 连"丢在哪一环"都看不出来。写明"未提供"至少把缺口标出来了（CCE：重建 > 保存）。
 * @param dirName 目标轨迹目录名
 * @param mdPath 目标 SESSION.md 绝对路径
 * @param prompt 程序给的唤起提示词
 * @param reason 程序给的判定理由（可为 null）
 * @returns 投递正文
 */
export function buildCroWakeText(dirName: string, mdPath: string, prompt: string, reason: string | null): string {
  /**
   * 🔴 2026-11-02 §D3（owner Q3「全砍」）：**430 → 130 码点（−70%）**。
   *
   * 砍掉的三类：
   * ① **程序文件名**（`continuous-re-occurrence.ts`）—— 目标不需要知道是哪个文件判的；
   * ② **身份锚定整句**（同 §D1）；
   * ③ 末尾`说明：这是由本轨迹自己的 CRO 程序…（不是定时唤醒，也不是别人发的消息）`——
   *    该**区分**已由 `[CRO 唤起]` **标记承担**，再用一整句解释是同一事实的第二份表述。
   *
   * 🔴🔴 **`[CRO 唤起]` 标记与"区分三种来源"不可砍**：specs 仓已把这句标记写进契约
   *    （`serenity-acc-specs` 的 CHANGELOG v3.0.0 段 ＋ 其 induction 章节），明文要求
   *    **不得与另两种措辞混用**，否则就是注入一条**假陈述**。可砍的只是标记**之后**的解释。
   *    ⚠️ 这里刻意**不写 `docs/xxx.md` 形态的路径**：本仓的 `docs-ref-gate` 会把 src 注释里
   *    任何 `docs/*.md` 当成**本仓**的文档去核存在性，而那份契约在上游 specs 仓。
   *
   * ⚠️ `dirName` / `mdPath` 参数保留（调用方按位置传，且测试要能钉住"不冒充其他来源"），
   *    但它们**不再进正文**。
   */
  void dirName
  void mdPath
  return [
    `[CRO 唤起] 本轨迹自带的 CRO 程序判定：现在该唤起。当前时间：${localHuman()}（当地时区）。`,
    '',
    `判定理由：${reason ?? '（程序未提供 reason —— 见 CRO 编写指南 §7 坑 3）'}`,
    '',
    prompt,
  ].join('\n')
}

/**
 * **通知**（不是唤起）的正文 —— owner 2026-12-09 的两个门反馈走这条。
 *
 * 🔴 为什么必须与 {@link buildCroWakeText} 分开：
 * 实测把门反馈塞进那条模板，正文会写成「**本轨迹自带的 CRO 程序判定：现在该唤起**」
 * 而实际是「你的判据坏了，去改」—— 那是**一条假陈述**，
 * 而 `[CRO 唤起]` 这个标记已写进 specs 契约，要求不得与另两种措辞混用。
 * ⇒ 通知有自己的标记 `[CRO 判据待修]`：读到它的人一眼知道**这不是"有事找你"，是"你的代码有问题"**。
 */
export function buildCroNoticeText(kind: string, body: string): string {
  return [
    `[CRO 判据待修] ${kind}。当前时间：${localHuman()}（当地时区）。`,
    '',
    body,
  ].join('\n')
}

/**
 * Sidecar 注入的正文（与 CRO 唤起、到点唤醒三种来源各自可辨）。
 *
 * 🔴 保留 `[Sidecar]` 标记：与「真人发言」「到点唤醒」「CRO 唤起」区分开，
 * 否则目标会把注入当成用户直说（同 `buildCroWakeText` 的标记理由）。
 * 头部只留标记（owner 2026-12-24 令「缩到只有 sidecar 这个东西，节省」）：
 * 原说明句与当前时间整行删去。
 */
export function buildSidecarInjectText(dirName: string, text: string, reason: string | null): string {
  void dirName
  const r = (reason ?? '').trim()
  const lines = ['[Sidecar]', '']
  if (r.length > 0) lines.push(`理由：${r}`, '')
  lines.push(text)
  return lines.join('\n')
}

/**
 * 触发投放的提示正文（纯函数，可单测）。
 * @param idleMinutes - 已空闲分钟数
 * @param projectedTokens - 当前上下文的 projected tokens
 * @param thresholdK - 该 CCC 配置的 quiet rebuild 阈值（K token）
 */
export function buildQuietRebuildPrompt(idleMinutes: number, projectedTokens: number, thresholdK: number): string {
  const tokensK = Math.round(projectedTokens / 1000)
  return [
    `[ACC automatic · idle quiet rebuild] this trajectory has been idle for ${idleMinutes} minutes and its context is about ${tokensK}k tokens (quiet rebuild threshold ${thresholdK}k).`,
    'Write any progress not yet recorded into SESSION.md / LOG handover note, then call `trajectory rebuild` (serenity_bash) and stop. '
      + 'ACC knows this is the idle quiet rebuild from this notice — no flag is needed.',
    'Do not start other work.',
  ].join('\n')
}
