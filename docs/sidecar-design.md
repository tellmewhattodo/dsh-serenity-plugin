# Sidecar（机械边舱）— 轨迹常驻双向信道

- 发起：owner 2026-12-23 原令「CRO 脚本目前是轮询执行，如果这个 CRO 不停止，是不是就能充当 websocket 客户端来和绑定的轨迹互动（轨迹可以发消息给 CRO，CRO 可以注入消息到轨迹），要求向前兼容」；`cro-service-ws-design.md` 方案 owner 有疑虑 ⇒ 另立新机制。
- 裁决：owner 2026-12-23 定名 **Sidecar**，并「明确定义为机械的」；同日确认 §8 默认（第 3 条改为缺省 wake-now：在跑 steer 插入、空闲立即起轮）。
- 状态：**已实现**（dev 1.166.2-dev.3，commit `d443550`；使用指南见 ACC 内建 `sidecar guide`，手册目录 `admin config docs sidecar`）。取代 `cro-service-ws-design.md`（该稿作废，未实现，不留任何 WS 面）。
- 相关代码：`src/cro/{core,runner,lib,log,turns}.ts`（对照面，逐字不变）· `src/wake/scheduler.ts`（投递面）· `src/kernel/injection.ts`（`deliver` / `makeInjection`）· `src/tools/serenity-bash/{registry,native,plan}.ts`（命令面）· `src/index.ts`（装配）· `tsdown.config.ts`（runner 产物）。

## 0 定义（先定本体，再谈实现）

**Sidecar = ACC 挂在一条轨迹旁的一件机械外挂**：一个由 ACC 托管、常驻、经 stdin/stdout 与该轨迹双向通信的子进程。

「机械的」是本机制的定义条款，不是形容词：

| 条款 | 含义 | 可审判据 |
|---|---|---|
| 零 LLM | ACC 的 Sidecar 模块不调任何模型，不生成、不改写内容 | `src/sidecar/*` 无模型/LLM 依赖 |
| 零判定 | 不回答「该不该」「值不值」；只按协议搬运 | ACC 侧无任何条件下发/不下发消息的逻辑 |
| 确定性 | 同样的输入帧 ⇒ 同样的动作（解析、校验、投递、回执、写日志） | 协议与生命周期均是纯函数 + 显式副作用 |
| 旁路容忍 | Sidecar 任何失败都不影响既有链路（同 CRO 铁律） | 每个入口 try/catch，失败只记日志 |
| 无身份 | 不是 agent、不占会话、不写 SESSION.md、无人设/角色 | 不出现 session/agent 字段 |

**不是**：不是 CRO 的替代品；不是另一个 Agent；不是 IM 渠道；不是网络服务（无端口、无 token、无 upgrade 路由）。

**与 CRO 的分工（两种生命周期，可并存）**：

| 机制 | 文件 | 触发 | 谁想 | 干什么 |
|---|---|---|---|---|
| CRO | `<轨迹目录>/cro-rule.ts` | 每 tick 一次性 spawn，60s 超时 | 判据（纯函数） | 决定「现在该不该叫我、说什么」 |
| Sidecar | `<轨迹目录>/sidecar.ts` | 常驻子进程，事件驱动 | CCC 程序 | 「随时有话说」：收发消息，不判 |

旧 `cro-rule.ts` 路径（tick / 超时 / 并发 / 输出形状 / `cro-wake-log.log`）**逐字不变**。

**机制 / 程序仍按既有边界分**：ACC 拥有机制（发现、启停、协议校验、投递、日志、门禁、隔离）；CCC 拥有 `sidecar.ts` 的内容。ACC 对它只做机械装载：`lib/sidecar-runner.js <sidecar.ts>`，与 CRO 同款（只 spawn 不 import）。

## 1 文件与启用（file-as-config）

- 位置：`<CCC 根>/AGENT_SESSIONS/<轨迹目录>/sidecar.ts`。
- **文件在 = 启用，不在 = 停用**（无注册表、无 enabled 字段，同 `cro-rule.ts` 约定）。
- 文件内容更新（mtime 或内容哈希变化）= 重启该轨迹的常驻子进程。
- CCC 侧只写程序，不碰 stdio 帧（协议由 runner 代劳，同 CRO 2026-12-09 收口）：

```ts
// AGENT_SESSIONS/<轨迹目录>/sidecar.ts
export default ({ channel }: { channel: SidecarChannel }) => {
  channel.onMessage((msg) => {
    // msg = { id, text, ts } —— 轨迹发来的一句话
    if (msg.text.includes('...')) channel.inject({ text: '...', reason: '...' })
  })
  channel.inject({ text: '我这边有话说', reason: '文件就位' }) // 也可以主动注入
}
```

- `channel.inject({ text, reason?, delivery? })` = Sidecar → 轨迹；`channel.onMessage(handler)` = 轨迹 → Sidecar。
- `channel.onDelta(handler)` = 订阅模型回复的流式文本增量（见 §3.1）；不订阅的 Sidecar 完全不受影响。
- `delivery` 缺省 **`wake-now`**（owner 2026-12-23：在跑 ⇒ steer 插入当前轮；空闲 ⇒ followup 立即起轮；steer 失败退回 followup）；可选 `next-turn`（排队）。

## 2 进程模型（ACC 侧 `src/sidecar/`）

- 扫描：`listSidecarTrajectories(root)` —— `AGENT_SESSIONS/` 下带 `sidecar.ts` 的目录（跳过 `_` / `.` 前缀；与 `listCroCognitiveTrajectories` 同形）。
- 注册表：`SidecarRegistry`，`dirName → { child, startedAt, restarts }`，**每目录至多一个常驻进程**。
- 启动时机：插件 apply 后扫一次；每次唤醒调度 tick 对账一次（新增 ⇒ spawn，文件没了 ⇒ kill，mtime/哈希变了 ⇒ 重启）——复用既有 tick，不另起时钟。
- spawn：`lib/sidecar-runner.js <sidecar.ts>`，运行时 `bun` → `process.execPath`（同 CRO runner 兜底）；env 递 `SIDECAR_DIR` / `SIDECAR_CCC_ROOT` / `SIDECAR_LIB_PATH` / `SIDECAR_RUNNER_PATH`（路径只从 ACC 自己那份产物定位，⛔ 不猜 npm 根）。
- 退出/崩溃：指数退避重启（1s → 2s → 4s … 封顶 30s）；**连续 5 次在 10s 内退出** ⇒ 停止重启，写日志点名，并向轨迹注入一条固定模板的机械通知（同 CRO 2026-12-09「判据坏了要让它自己看见」）。
- 关闭：`ctx.effect` dispose 时 kill 全部子进程并清表；ACC 重启后重新扫描、重新拉起。
- 门禁：**机器绑定沿用** `resolveCroHostBinding`（`trajectory.json` 的 `cro.host` 优先 → 回落 `cro-host-binding`；fail-closed，没绑=不跑）。**不沿用 `croEnabled`**（那是 CRO 阶段专用总闸；关 CRO 不该顺手关 Sidecar）——Sidecar 的启停只由「文件在不在 + 机器绑定」决定。

## 3 传输与协议（stdin/stdout NDJSON，v1）

- 无网络面：没有端口、没有 token、没有 `registerUpgrade`。ACC 本来就是子进程父进程，管道就是最短路径。
- 每行一个 JSON 对象（UTF-8）；**单行上限 64 KiB**；超限 / 非法 JSON / 非对象 ⇒ 丢弃该行并记一行日志（不崩、不抛）。
- **未知 `type` 一律忽略**（向前兼容的帧语义）；未知字段忽略。
- `v: 1` 显式版本字段。

| 方向 | 帧 | 说明 |
|---|---|---|
| ACC → Sidecar | `{ v:1, type:'hello', dirName, cccRoot, accVersion }` | 子进程起来后第一帧 |
| ACC → Sidecar | `{ v:1, type:'message', id, text, ts }` | 轨迹发来的一条消息（来自 `sidecar send`） |
| ACC → Sidecar | `{ v:1, type:'ack', id, ok, how?, detail? }` | 注入结果回执（`how`: steer / followup / none） |
| Sidecar → ACC | `{ v:1, type:'inject', id, text, reason?, delivery? }` | 注入到绑定轨迹；`delivery` 缺省 `wake-now`（在跑 steer / 空闲起轮），可选 `next-turn` |
| Sidecar → ACC | `{ v:1, type:'note', text }` | 一行日志 |
| ACC → Sidecar | `{ v:1, type:'delta', id, delta, done, finish? }` | 模型回复的 assistant 文本增量（仅订阅者，见 §3.1） |
| Sidecar → ACC | `{ v:1, type:'subscribe', events:['delta'] }` | 订阅流式事件（`channel.onDelta` 注册时自动发） |

- **注入映射**：`inject` → `deliverSidecarInjection` → `makeInjection({ origin:'acc', form:'notice', summary:`Sidecar 消息（${dirName}）`, text: buildSidecarInjectText(...), delivery })`；正文带 `[Sidecar]` 标记（与真人发言/到点唤醒/CRO 唤起可辨）。`text` 非空必填；`wake:true` 语汇不借用（Sidecar 不是判据，只送消息）。`ok:false` 只回 `ack`，不抛。
- **去重**：以 `id` 为键，ACC 内存表 + 短 TTL（5 分钟、有界）。重复 id ⇒ 直接回 ack，不重复投递。
- **日志**：`<轨迹目录>/sidecar-log.log`，纯文本 tab 分隔（时间 / 结果 ok|fail|not-ready / 方式 / 理由 / 文本摘要），2 日窗、写入时裁剪、原子写（照 `cro/log.ts` 形态）；写日志失败绝不影响投递。

### 3.1 流式文本增量（delta，2026-12-26 esp32 请求 / 方案 A）

- **源**：进程内监听宿主事件 `agent/assistant-stream`（按 agent 作用域；start / chunk / end，每 attempt 唯一 end；chunk 为 `StreamChunk`）。ACC 按 `agent.session` → `readLastBound` 反查绑定轨迹；不触碰/不等待宿主 HTTP。
- **只转 `text-delta`**：不转 `reasoning-delta` / `tool-call-delta`；不修改、不拼接非文本块。
- **帧**：`{ v:1, type:'delta', id, delta, done, finish? }`。`id` = 宿主 attemptId；每个非空文本 attempt 结束发一次 `done:true`（`delta:''`）并**必带** `finish`（`stop | tool-calls | max-tokens | aborted | error`，由 finish chunk 的 reason 或 end.outcome 推出）。
- **终帧 message**：attempt 结束且文本非空时，再发同 `id` 的标准 `message` 帧（`text` 与 delta 累积逐字一致），供一致性校验/兜底；空文本 attempt 不发任何帧。已按 delta 播报的 Sidecar 应做去重、不二次播报。
- **订阅闸**：`channel.onDelta` 注册时 runner 自动写 `subscribe` 帧；ACC 只在订阅且进程在跑时转发（slot 记 `deltaSubscribed` + `deltaEpoch`，子进程重启/换订阅代次换代次；流中途换代次 ⇒ 丢弃当前流、不补 done）。未订阅 Sidecar 零新增帧（旧 ACC 对未知 child 帧 ignore，旧 Sidecar 对未知 ACC 帧 ignore）。
- **切轮/中断**：宿主每个 attempt 必有 end（committed 或 abandoned）；新 start 遇到未收 end 的旧流 ⇒ 防御性补 `done(finish:'aborted')` + 终帧 message。
- **日志**：delta 不逐帧进 sidecar-log；只在流起/止各记一条摘要（`stream-start` / `stream-end id=… chars=… finish=…`）。

## 4 轨迹 → Sidecar 的命令

- 新增 `serenity_bash` 原生命令 **`sidecar`**（只加不改；既有命令语义不变）：
  - `sidecar status`：本轨迹（当前会话绑定，与 `resolveSessionMdPath` 同源）是否有 `sidecar.ts`、进程是否在、pid / 启动时刻 / 重启数。
  - `sidecar send <text>`：向本轨迹的 Sidecar 子进程 stdin 写一帧 `message`；成功回执 `delivered`。
  - 无连接 / 无 sidecar ⇒ 明确错误 **`SIDECAR_NOT_CONNECTED`**（不排队、不假装成功、不静默丢弃）。
- 注册面：`src/tools/serenity-bash/registry.ts` 加一条命令（usage / summary，自动进 Core Tools 块）＋ `plan.ts` 参数面 ＋ `native.ts` 能力表 ＋ `docs`（README 中英 / `msm` 手册相关处）。

## 5 失败面（全部响亮，不静默）

| 情形 | 行为 |
|---|---|
| `sidecar.ts` 语法错 / 无 default export | 子进程非零退出 ⇒ 退避重启 ⇒ 连续 5 次早退后停止 + 日志点名 + 轨迹收到机械通知 |
| 帧非法 / 超长 | 丢弃该行 + 日志一行；进程继续跑 |
| 未知 frame type | 忽略（不抛、不回） |
| 注入时无 live 会话 / 无绑定 | 走既有三态（not-ready 落日志），ack `ok:false`，不抛 |
| 写日志失败 | 只记 tick 日志，不影响投递 |
| 重复注入 id | 内存去重，回 ack，不再投递 |
| ACC dispose | kill 全部 sidecar 子进程，清表 |
| 第二个进程 / 双连接 | 每目录至多一个；出现必是缺陷，拒并记日志 |

## 6 向前兼容（六条硬约束）

1. **旧形态逐字不变**：只交 `cro-rule.ts` 的轨迹 = 与今天完全相同。
2. **新形态显式 opt-in**：轨迹目录多一个 `sidecar.ts` 才起常驻进程；删掉即停；旧轨迹不需改任何文件。
3. **只加不改**：新增 `sidecar` 命令；`trajectory send-now` / `send-later` / CRO 均不改语义。
4. **无网络面**：不注册 upgrade 路由、不开端口、不设 token（相对 `cro-service-ws-design.md` 的断点）。
5. **能力缺失可降级**：无 bun 用 node；runner 缺失 ⇒ 记日志、不阻断启动、不影响既有投递链路。
6. **未知帧忽略**：协议向前兼容，新增帧类型不得让旧端抛错。

## 7 被否方案

- **CRO 常驻 WS 客户端**（`cro-service-ws-design.md`）：把「判据」与「客户端」两种生命周期混在一个文件；给 ACC 开网络面（upgrade 路由 + per-run token + 端口暴露）；owner 有疑虑 ⇒ 否，作废。
- **把常驻分支塞进 `cro-rule.ts`**：破坏「纯函数、一次性、决策一行」的既有契约；旧文件形态判断变复杂 ⇒ 否。
- **匿名 / token WebSocket**：新增网络面即新增安全面；stdio 无端口、天然局部 ⇒ 否。
- **让 CRO 直接调宿主 /api/session 接口注入**：绕过 ACC 投递面、门禁与日志；CRO 没有合法 Peer 身份 ⇒ 否。
- **文件信箱（inbox/outbox 目录轮询）**：延迟、竞态、清理都要另造；常驻进程 + 管道更直接 ⇒ 否（留作无子进程场景的备选）。

## 8 owner 已确认（2026-12-23）

1. 文件名 `sidecar.ts`；CCC 程序形态 = `export default ({ channel }) => …`。（同意）
2. 命令名 `sidecar status | sidecar send <text>`。（同意）
3. `inject` 缺省 **`wake-now`** —— 在跑 steer 插入当前轮，空闲就立即起轮（followup）；可选 `next-turn`（排队）。（owner 改：原建议缺省 next-turn）
4. 无连接时 `sidecar send` 直接报错 `SIDECAR_NOT_CONNECTED`，不排队。（同意）
5. 机器绑定沿用 `resolveCroHostBinding`（`cro.host` / `cro-host-binding`）；**不沿用 `croEnabled`**。（同意）

## 9 验收判据（草案）

- **协议**：未知 type 忽略不抛；超长帧拒收；坏行不崩；缺 `text` 的 inject 回 `ack ok:false` 且不投递；同 id 去重。
- **生命周期**：文件在 ⇒ 起；删文件 ⇒ 停；mtime/哈希变 ⇒ 重启；dispose ⇒ 全 kill；早退退避并封顶。
- **投递**：`inject` 帧 ⇒ 走 `deliver`（测试用 fake agent）⇒ 目标轨迹收到；`sidecar-log.log` 三态落盘；`ack` 与投递结果一致。
- **命令**：`sidecar status` / `sidecar send` 正常与 `SIDECAR_NOT_CONNECTED` 路径。
- **旧路径回归**：CRO tick / 超时 / 并发 / 决策序列测试**零改动全绿**；无 `sidecar.ts` 的轨迹不新增任何进程。
- **变异靶**：关 token 去重 ⇒ 红；未知 type 抛错 ⇒ 红；连接表不清理 ⇒ 红；删文件不停进程 ⇒ 红。
- **真机**：给一条轨迹写 `sidecar.ts` → 常驻进程并连上 → `sidecar send` 收到 → Sidecar `inject` → 轨迹收到注入、日志有记录。
