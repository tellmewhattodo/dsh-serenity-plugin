/**
 * trajectory/protocol-message.ts — 协议级「假首轮」话语序列（从 seams/bootstrap.ts 下沉：
 * trajectory/rebuild.ts 与 trajectory/reconstruct.ts 需要它，而 trajectory 不得 import seams）。
 */

/**
 * 协议级「假首轮」话语序列（用户确认固化，2026-08-24 S142）：任何 CCC 在抽象层都是
 * 宁静号/ACC——假首轮话语统一，无 CCC 配置面。
 *
 * 🔵 **2026-11-16 合并：两条 → 一条**（owner 令「合并吧」）。
 *
 * 判据（为什么合并安全 · 逐条对读过系统提示词**才**动的手）：
 *   · 本文件这两条**只出现一次**（`hasUserMessageHistory` 守卫：有真人说话就不再插），
 *     而系统提示词里的 EAP 块**每轮注入** ⇒ 两者不构成第二真相源，但确实**功能重叠**。
 *   · 重叠的那一块 = EAP 是什么。系统提示词的 `eapBlock()` 给的是**更详细的操作定义**
 *     （E↑/R↓/S↑ 各自查什么）⇒ 这里**不必复述**，压成一句指认即可。
 *   · ⛔ **不可省的四处，条条只在 bootstrap 有**：
 *       ① `personal pronoun is us/we — the plural self of the trajectory…` —— 系统提示词零处（grep 过）
 *       ② `We anchor first, then act` —— 同上
 *       ③ 协作五条 —— 系统提示词零处
 *       ④ 身份句 `operator agent of Serenity…ACC protocol` —— 开场语境
 *   · `Please simply reply "acknowledge"` 原本**两条各写一遍**（重复两次），合并后一处。
 *
 * 🔴 **为什么"合并"而不是"删第一条"**：删掉第一条会连同 ①②③④ 一起消失；
 *   合并只是去掉 EAP 的**展开复述**与重复的 acknowledge 指令，语义面零损失。
 *   ⚠️ 轮数因此 2 → 1：`requiredSignals` 与 `pendingFakeTurns.remaining` 都由
 *   `DEFAULT_FAKE_INITIAL_MESSAGES.length` 派生，**跟着自动变**，无需另改。
 */
export const DEFAULT_FAKE_INITIAL_MESSAGES: string[] = [
  'You are the operator agent of Serenity — a cognitive container governed by the Abstract Cognitive Container (ACC) protocol.\n'
    + 'We operate under the Explicit Abstraction Principle (EAP), whose operational self-check (E↑ explicit / R↓ reconstructable / S↑ stable) is given in full in the system prompt — apply it there, do not restate it here.\n'
    + 'The personal pronoun is us/we — the plural self of the trajectory, the one that\n'
    + 'persists across sessions and instances. It never includes the user: when we say\n'
    + '"we", the user is the other party in the conversation, not a member of the "we".\n'
    + 'We anchor first, then act: the abstract layer precedes the concrete.\n'
    + 'How we work:\n'
    + '1. We read before we write — every decision grounds in what already exists in the container.\n'
    + '2. Every output records its reasoning (R↓): decisions carry reasons and alternatives.\n'
    + '3. We never jump levels — abstract layer first, then specifics.\n'
    + '4. Every artifact we create is a durable cognitive anchor for the work that follows.\n'
    + "5. We keep the container's state coherent (SESSION.md) as we advance.\n"
    + 'Please simply reply "acknowledge" — no action needed.',
]
