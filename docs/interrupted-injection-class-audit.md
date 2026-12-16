# 中断续跑误注入「同类 bug」静态审计（2026-12-16）

> owner 令（2026-12-16 20:39）：「修好就行，此类的 bug 进行一次全面地静态检查，确保不再出现。
> 我说怎么动不动系统提示词涨一点，原来在这」。
> 本件 = 这一类 bug 的**静态审计清单与判定**，配套修复见 §四。

---

## 一、这一类是什么（两条子类，同一症状：**不该来的注入反复来，上下文被同一条消息一路堆高**）

| 子类 | 形状 | 失效方向 |
|---|---|---|
| **A 类：一次性置位 ＋ 绝对时间过期** | 某张表/某个判据只由**一次性事件**置位（`agent/status=running` 只在跃迁时发），另挂一个 TTL 到点即删。任务持续得比 TTL 长 ⇒ 表里没有它 ⇒ 「在不在跑」被读成**不在跑** | 误判 ⇒ 重复注入／重复唤起 |
| **B 类：周期注入缺幂等** | 周期（每拍/每次工具调用）都会命中的路径，没有「同一事实/同一轮只来一次」的闸 ⇒ 每拍各注入一条 | 同一条消息反复进上下文 |

判据（写在这里给后人）：**凡"某个状态只被一次性事件置位"，读它做决定的地方都必须再并上"不会被时间作废"的权威（宿主 `agent.status`）**；**凡"周期会重复命中"的注入，都必须在成功注入后留下去重窗**。

---

## 二、静态扫描面（怎么扫的，可复算）

1. 绝对时间过期式的判据：`grep -n "(now|Date.now\(\)|t) - .*(at|At|queuedAt|startedAt|lastActiveAt|mtimeMs) [<>]=? [A-Z0-9_]"`（`src/` 命中 11 处）；
   `grep -n "TTL|_MS =|Date.now\(\) - "`（96 处，逐条分诊）。
2. 一次性置位型状态表：逐个模块级 `new Map/Set`（52 处）核对「谁置位、谁清位、有没有 TTL」。
3. 注入通道：`grep -n "makeInjection\(|deliver\(|\.steer\(|\.followup\("`（57 处）逐处核对幂等/去重。

---

## 三、A 类清单：所有「过期即翻转」的判据 → 过期后翻向哪边

| 位置 | 过期后会怎样 | 判定 |
|---|---|---|
| `cro/turns.ts` `runningBySession`（`TURN_TTL_MS` 30 分钟） | **本轮修的**：长轮（>30 分钟）后表里没有它 ⇒ 中断兜底把它读成「开了没收」⇒ 每拍注入 continue | ✅ **已修**：所有消费者并上宿主 `agent.status`（见 §四） |
| `wake/scheduler.ts` `runCroPhase` 的 `running`（同一个表） | 同一张表、同一过期 ⇒ CRO 快照的 `binding.runningSessionIds` 变空 ⇒ CRO 判「没人干活」⇒ 可能多排一次唤起 | ✅ **已修**：改走 `runningSessionIdsWithHostStatus` |
| `trajectory/rebuild.ts` `pendingRebuilds`（`PENDING_TTL_MS` 10 分钟，`turn-stopping` 时判） | 一轮跑超过 10 分钟 ⇒ 到 `turn-stopping` 时**丢弃**已排队的重建（`ttl-dropped`，有诊断行） | ⚠️ **保留**（方向相反：**漏做**一次重建，不制造注入）；意图是「防陈旧队列误清空后来的轮」。代价：长轮后要再发一次 `trajectory rebuild`。若将来要改：把判据换成「载体换过没有」而不是时间 |
| `trajectory/reconstruct.ts` `pendingReconstructs`（`PENDING_TTL_MS` 10 分钟） | 同 rebuild | ⚠️ **保留**（同上） |
| `gateway/auth.ts` `SESSION_TTL_MS` ／ `SESSION_ABSOLUTE_TTL_MS` | 会话过期 | 认证语义（滑动＋绝对双 TTL），与注入无关 |
| `surface/http.ts` `WEIXIN_LOGIN_TTL_MS` | 二维码登录态过期 | 登录态，与注入无关 |
| `browser/ledger.ts` `LOCK_STALE_MS` ／ `browser/domain-skill.ts` 10 s | 锁超时被清 | 锁的语义（进程死后的兜底），与注入无关 |
| `seams/cognitive-trajectory-lifecycle.ts` `MD_CACHE_TTL_MS` ／ `browser/platform-win.ts` `SNAPSHOT_TTL_MS` | 缓存过期后**重读** | 纯缓存，方向安全（过期只是多读一次） |
| `wake/registry.ts` `WAKE_CATCH_UP_MS` 2h | 到点未投递 ⇒ `missed` 并删 | 唤醒的预期语义（超窗即放弃，留痕） |

**留在本类之外的**（无 TTL、最长寿的进程级表）：`cro/turns.ts` 的清理靠 `agent/status=idle` ＋
`agent/disposed` ＋ `session/disposed`（D243/D244 已定）；`seams/system-prompt.ts`、`seams/context.ts`
的「按会话记住注入过」走**会话历史**（D233 那次的修法），不是进程内 TTL ⇒ 不会因时间翻转。

---

## 四、B 类清单：注入通道的幂等（57 处，逐面结论）

| 通道 | 幂等依据 | 判定 |
|---|---|---|
| `seams/context.ts` ACC 横幅 | 读会话历史 `hasAccBanner`（不靠进程内 Set，进程内 Set 只当快路径） | ✅ 已清理（2026-10-22 修过） |
| `wake/scheduler.ts` 定时唤醒投递 | 投递成功即 `finalizeWake` 删条目 | ✅ |
| `wake/scheduler.ts` **中断兜底**（本轮） | 修前：只有 live 排除 ⇒ 一旦误判就每拍一条 | ✅ **已加去重窗**：同一 `(会话, 轮号)` 注入成功后 10 分钟内不再注入（`SAFETY_NET_DEDUPE_MS`），过窗仍命中则重试 |
| `trajectory/rebuild.ts` auto-continue | 每次 rebuild 一次（`pendingRebuilds.delete` 先行） | ✅ |
| `trajectory/reconstruct.ts` 自继续 | 同上（`pendingReconstructs`） | ✅ |
| `trajectory/session.ts` send-now | 一次性调用 | ✅ |
| `cro/core.ts` CRO 唤起 | 判据归各轨迹的 `cro-rule.ts`；ACC 只把 `runningSessionIds`（现已并宿主状态）交给它 | ✅（ACC 侧不重复投递） |
| `seams/trajectory-name-hint.ts`（`additionalContexts`，每次工具后） | **刻意不去重**：持续到 `name.md` 出现为止（与 lifecycle 提醒同形），有界自停 | ✅ 设计如此（低频且自停） |
| `seams/msm-skill-notice.ts` | **刻意不去重**（skill 低频；去重会把「再看一眼」变沉默） | ✅ 设计如此（文件头有判据） |
| `im/guard.ts` 回执守卫 | 按轮判「这一发是不是我这一轮发的」（`sentTurn`）＋ `rebukeCounts` | ✅ |
| `im/feishu-account.ts`／`trajectory/user-quotes.ts` | 按 `message_id` 去重＋有界 LRU | ✅ |
| `seams/cognitive-trajectory-lifecycle.ts` keeper 提醒 | 按上限持续提醒，压到限内即停（`compactionStates`） | ✅ 设计如此 |

---

## 五、本轮修了什么（1.158.1）

1. **中断兜底 live 判定**（`src/wake/scheduler.ts` `runInterruptedSafetyNet`）：`liveIds` 并上
   `hostSessions(ctx).list()` 里 `agents.get(id).status === 'running'` 的会话。
2. **CRO 快照的 running 判定**（`src/cro/turns.ts` 新 `runningSessionIdsWithHostStatus`；`wake/scheduler.ts` `runCroPhase` 改调它）：
   同一张表的同一个过期问题，一并修掉。
3. **兜底去重窗**（`src/wake/scheduler.ts` `SAFETY_NET_DEDUPE_MS` ＋ `safetyNetLastInject`）：
   同一 `(会话, 轮号)` 注入成功后 10 分钟内不再重复注入；失败不记（允许下拍重试）。

测试与变异（每条反向钉都验过「弄坏实现 ⇒ 精确变红」）：

| 钉 | 文件 | 变异靶 | 结果 |
|---|---|---|---|
| 宿主 `agent.status=running` 即使不在「在跑」表里也不注入 | `tests/wake-registry.test.ts` | `liveIds.add(id)` → `void id` | 红 1（sent=1，live+steer） |
| 同一会话同一轮注入成功后，去重窗内不再重复注入 | `tests/wake-registry.test.ts` | 去重条件加 `false` | 红 1（sent=2） |
| 表里没有（TTL 过期）但宿主说 running ⇒ 仍算在跑 | `tests/cro-turns.test.ts` | `out.add(id)` → `void id` | 红 1 |

---

## 六、已知边界（如实登记）

- 真机「长轮 >30 分钟不再误注入」需要一轮真跑满 30 分钟才触发该判据 ⇒ 本轮没有人工复现，证据止于单测＋变异＋装机字面量。
- `rebuild` / `reconstruct` 的 10 分钟 TTL 仍可能吞掉一次排队（方向是漏做，不是注入）；未改，理由见 §三表。
- 去重窗只覆盖**中断兜底**；其余通道若有同类需求，按 §四逐条判定后各自加。
