# CRO 常驻 WebSocket 客户端（cro-service-ws）

- 发起：owner 2026-12-23 ——「CRO 脚本目前是轮询执行，如果这个 CRO 不停止，是不是就能充当 websocket 客户端来和绑定的轨迹互动（轨迹可以发消息给 CRO，CRO 可以注入消息到轨迹）」，并要求**向前兼容**。
- 状态：**已作废（未实现）**—— owner 2026-12-23 有疑虑，改为新机制 Sidecar（`sidecar-design.md`，明确定义为机械的）。本文只留作被否方案记录。
- 相关代码：`src/cro/{core,runner,rule-entry,rule-run,rule-contract}.ts` · `src/wake/scheduler.ts`（`runCroPhase` / `deliverCroWake`）· `src/kernel/injection.ts`（`deliver`）· `src/surface/http.ts`（路由注册）· `src/host/contract.ts`。
- 宿主依据：`@deepseek-ai/dsh-host-webserver/lib/types/index.d.ts`（`registerUpgrade(route: WebUpgradeRoute)` / `auth: WebAuthenticationRule`）· `@deepseek-ai/dsh-subagent` 无关。

## 1 现状（决定改法的事実）

- 节拍：调度钟 `TICK_MS = 60s`（`src/wake/clock.ts:78`）。每拍对每条有 `cro-rule.ts` 的轨迹各 **spawn 一次性子进程** `lib/cro-runner.js`（`src/cro/runner.ts`）：stdin 喂快照 JSON，stdout 收一行 `{wake,prompt,reason}`；硬超时 60s（`src/cro/core.ts:79`），同拍并发上限 4（`src/wake/scheduler.ts:1084`）。
- 判据形态：`export default ({ snap, state, lib }) => ({ wake, prompt, reason })` 纯函数；ACC 只 spawn 不 import（进程隔离是刻意设计）。
- 输入：每拍重新装配的 `CroSnapshot`（身份 / 时间 / SESSION.md 元数据 / 绑定 live running 会话 / 待唤醒摘要 / 调度器状态）。
- 输出与投递：判定 `wake:true` ⇒ `deliverCroWake` → `deliver(makeInjection({ origin:'acc', form:'notice', summary:`CRO 唤起（${dirName}）`, text: buildCroWakeText(...), delivery:'next-turn' }))` → 写 `cro-wake-log.log`（成功 / 失败 / not-ready 三态都留痕）。
- 门禁：`croEnabled` 总闸（`readSimpleSettings().croEnabled === false` 跳过 CRO 阶段）；`cro-host-binding` 机器绑定（只许指定机器运行，fail-closed）。
- 宿主能力：`ctx.webServer.registerUpgrade(route)` 支持精确路径 HTTP upgrade 路由（`path` / `handler` / `auth: 'anonymous'|'required'|'deny'|selector`）；ACC 目前只用 `register()` 注册 HTTP 路由，还没用过 upgrade。`ws` 已是 dsh 直接依赖（`browser/cdp.ts`、`headless-shot.ts` 已有客户端用法）。

## 2 向前兼容（owner 硬要求；写成六条硬约束）

1. **旧形态逐字不变**：只交 `cro-rule.ts` 的轨迹 = 与今天完全相同（60s tick、每拍一次性 spawn、60s 超时、快照输入、`{wake,prompt,reason}` 输出、并发上限 4）。不放宽、不改含义。
2. **新形态显式 opt-in**：轨迹目录多一个 `cro-service.ts` 才启动常驻进程；删掉该文件即回退到纯轮询。旧轨迹不需要改任何文件。
3. **同一套门禁**：`croEnabled` 总闸与 `cro-host-binding` 机器绑定对常驻进程同样生效（不在本机 ⇒ 不起进程）；WS 注入同样写 `cro-wake-log.log`（三态同现状）。
4. **同一决策形状**：CRO → 轨迹的注入消息沿用 `{ wake, prompt, reason }` 语义（`reason` 必须给：可重建）；不另造一套决策语言。
5. **能力缺失可降级**：宿主无 `registerUpgrade` / WS 绑定失败 / 子进程起不来 / 连接断开 ⇒ 记日志，**轮询路径逐字不受影响**；不阻断启动、不影响 `send-later`/`send-now`。
6. **只加不改**：轨迹 → CRO 的发送入口是**新增**原生命令（见 §6），不改变任何既有命令（`trajectory send-now` 等）的语义；`serenity_bash` 的核心工具块由注册表派生，新增命令自动进块。

## 3 传输：ACC 提供 upgrade 路由，CRO 作 WS 客户端

- 路由：`/serenity/cro-ws`（exact path），`registerUpgrade({ path, handler, auth })`；disposer 走现有 `withRouteDisposal`。
- `auth` = 本次 ACC 进程启动时随机生成的 per-run token 的选择器（校验 `Authorization: Bearer <token>` 或 `?token=`，不合 ⇒ `'deny'`）。token 只经子进程 env 递送，**不落任何文件**。
  - 为什么不是裸 `anonymous`：CRO 子进程没有浏览器 Peer（必须能过 auth），而 3080 若监听在非 loopback 地址，匿名 upgrade 等于对局域网开放。次选：只允许 loopback（视部署的 host 绑定）。
- 路由地址由 `webServer.getOrigin()` 派生（如 `ws://127.0.0.1:3080/serenity/cro-ws?dir=<dirName>`）。
- 通信后端的选择：WebSocket 是 owner 点名形态，也是「CRO 可独立重连、可跨机」的唯一选项。**被否（此轮不做）**：常驻子进程经 stdin/stdout NDJSON 通信（更省、无端口、无 token，但无法独立重连，也不符合 owner 的 WS 客户端要求）。

## 4 进程模型

- 新打包入口 `lib/cro-service-runner.js`（与 `cro-runner.js` 同族：读 env → 加载轨迹的 `cro-service.ts` 默认导出 → 注入 `lib` 与 `channel`）。
- 子进程 env：`CRO_SERVICE_WS_URL` / `CRO_SERVICE_TOKEN` / `CRO_SERVICE_DIR` / `CRO_LIB_PATH` / `CRO_SERVICE_RUNNER_PATH`。
- ACC 侧常驻管理（新模块 `src/cro/service.ts` + seam 注册）：
  - 启动：apply 后（及必要时的配置变化）扫描有 `cro-service.ts` 的轨迹（与 scheduler 扫描 `cro-rule.ts` 同源 `listCroCognitiveTrajectories`），过 `croEnabled` 与 `cro-host-binding` 门后 spawn；
  - 退出：指数退避重启（有上限；连续失败 N 次后停并在日志点名）；
  - 关闭：`ctx.effect` 销毁时 kill 子进程并清连接；
  - 单连接：每 `dirName` 至多一个连接；出现第二个连接 ⇒ 拒新（日志一行），避免双 CRO 重复注入。
- CRO 侧 runner：WS 重连（指数退避，封顶 30s）、心跳（ping/pong）、消息分发到 `cro-service.ts` 的回调；进程退出前不吞错。

## 5 契约（cro-service.ts 与协议）

```ts
// AGENT_SESSIONS/<轨迹目录>/cro-service.ts —— 可选；存在即启用常驻模式
export default ({ lib, channel }: { lib: ..., channel: ... }) => {
  channel.onMessage((msg) => {
    // 轨迹发来的一条 { id, text, receivedAt }
    if (msg.text.includes('...')) channel.inject({ wake: true, prompt: '...', reason: '...' })
  })
  channel.inject({ wake: true, prompt: '...', reason: '...' }) // 也可以主动注入
}
```

（`channel.inject` = CRO → 轨迹；`channel.onMessage` = 轨迹 → CRO。具体参数名与 `lib` 暴露面以实现稿定，形状同 runner 代劳的既有做法。）

JSON 帧协议（文本帧，`v: 1`；未知 `type` 一律忽略不抛——向前兼容的帧语义）：

| 方向 | 帧 | 说明 |
|---|---|---|
| ACC → CRO | `{ v:1, type:'hello', dirName, cccRoot, accVersion }` | 连接建立 |
| ACC → CRO | `{ v:1, type:'message', id, from:'trajectory', text, ts }` | 轨迹发来的消息 |
| ACC → CRO | `{ v:1, type:'ack', id, ok, how }` | 注入结果回执（`how`: steer/followup/none） |
| CRO → ACC | `{ v:1, type:'inject', id, wake:true, prompt, reason, delivery?: 'wake-now'|'next-turn' }` | 注入到绑定轨迹；`delivery` 缺省 `next-turn`（= 现状） |
| CRO → ACC | `{ v:1, type:'note', text }` | 可选日志行 |
| 双向 | `{ v:1, type:'ping' }` / `{ v:1, type:'pong' }` | 心跳 |

- 长度上限：单帧 payload ≤ 64 KiB，超限拒收并记日志（防坏程序撑爆内存）。
- 注入映射：ACC 侧把 `inject` 帧交给同一投递函数：`deliver(makeInjection({ origin:'acc', form:'notice', summary:`CRO 唤起（${dirName}）`, text: buildCroWakeText(dirName, mdPath, prompt, reason), delivery }))`（抽成 `deliverCroDecision`，与 tick 路径共用），并写 `cro-wake-log.log`（ok / fail / not-ready 三态）。`wake-now` ⇒ 在跑会话 steer 当场进当前轮（同 IM 入站语义）；`next-turn` ⇒ followup。
- `ack` 的 `ok:false` 不抛；CRO 自行决定重试（同 id 幂等：ACC 侧按 id 去重）。

## 6 轨迹 → CRO 的发送入口

- 新增 `serenity_bash` 原生命令 `cro status | cro send <text>`（名称待 owner 拍板；倾向独立 `cro` 命令，而不是扩 `trajectory` 子动作）：
  - `cro status`：本轨迹 CRO 是否连接（连接表只读）；
  - `cro send <text>`：按当前会话绑定的轨迹目录（与 `resolveSessionMdPath` 同源）查连接表；有连接 ⇒ 发 `message` 帧、回执 `delivered`；无连接 ⇒ 返回明确错误 `CRO_NOT_CONNECTED`（不排队、不假装成功）。
  - 可选：每目录有界 pending 队列（TTL 60s）——默认不做，等确有需要再加。
- 注册面：`src/tools/serenity-bash/registry.ts` 加一条命令（usage/summary，自动进 Core Tools 块）＋ `plan.ts` 参数面 ＋ 文档（msm catalog / README 中英）。

## 7 失败面与安全

- token 失效/缺失 ⇒ upgrade 被 `deny`（403），不进入 handler；不做「anonymous 只读」分支。
- 连接断开：ACC 清连接表；CRO runner 重连；期间 `cro send` 返回 `CRO_NOT_CONNECTED`，tick 判定照常。
- 无 live 会话 / 无绑定：注入走既有三态（not-ready 落日志），不抛。
- 重复注入：同 `id` 去重（ACC 内存表 + 短 TTL）；CRO 侧也不应重复发同 id。
- 进程泄漏：`ctx.effect` dispose 时 kill 全部由 ACC 起的常驻进程；重启 ACC ⇒ 重新扫描、重连。
- 资源：一只常驻进程每轨迹（本机当前 13 条活跃 `cro-rule.ts`；只有显式写 `cro-service.ts` 的轨迹才起，不是全部）。

## 8 被否方案

- 把 WS 能力塞进 `cro-rule.ts`（同文件双生命周期）：破坏「纯函数、一次性、决策一行」的现有契约，旧文件的形态判断变复杂；违背向前兼容的清晰性。
- 让 CRO 直接连 dsh 的 `/api`/session 接口注入：绕过 ACC 投递面、门禁与日志；且 CRO 没有合法 Peer 身份。
- 用匿名 upgrade 不加 token：局域网可连。
- 只做 stdin/stdout 常驻（此轮）：不是 owner 点名形态；留作断网/无端口场景的后备。
- 把 tick 间期从 60s 缩短以「更实时」：解决不了推送，只增加 spawn 成本。

## 9 待 owner 拍板（带默认）

1. 新文件名 `cro-service.ts`（默认）与旧 `cro-rule.ts` 并存——是否同意「两个文件两种生命周期」？
2. 轨迹 → CRO 的命令名：`cro send`（默认）还是挂 `trajectory` 子动作？
3. CRO 注入的默认投递：`next-turn`（默认，与现状一致）还是允许 `wake-now` 当场 steer？
4. 无连接时 `cro send`：直接报错（默认）还是排队等重连？

## 10 验收判据（草案）

- 协议：未知 type 忽略不抛；超长帧拒收；同 id 去重。
- 认证：错 token ⇒ 被拒（403 / 连接关闭）；对 token ⇒ 握手成功，绑定到正确 `dirName`；同目录第二连接被拒。
- 投递：`inject` 帧 ⇒ 走 `deliverCroDecision` ⇒ 目标轨迹收到（容器内测试用 fake agent）；`cro-wake-log.log` 三态落盘；`ok:false` 时 ack 为 false 且不抛。
- 旧路径回归：`cro-rule.ts` 的 tick / 超时 / 并发 / 决策序列测试**零改动全绿**；无 `cro-service.ts` 的轨迹不新增任何进程。
- 变异靶：关 token 校验 ⇒ 红；未知 type 抛错 ⇒ 红；连接表不清理 ⇒ 红；旧 tick 行为改变 ⇒ 红。
- 真机：给一条轨迹写 `cro-service.ts` → 进程常驻并连接 → `cro send` 收到 → CRO `inject` → 轨迹收到注入、`cro-wake-log.log` 有记录。
