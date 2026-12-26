# Relay 数据收发通道设计（ACC 通用层）

> 状态：已实现（dev 轨起）。需求基线 v5 + 可执行方案 v4（S142 轨迹 references/proposals）。
> 本文件只记**实现事实与取舍**：模块、协议、存储、sidecar 合并、流式面、失败面、被否方案。

## 1 定位与边界

- ACC 插件内置的**通用数据双向通道**：外部 peer 通过 `/relay/v1/*`（HTTP item 面）与同端口
  `/relay/v1/stream`（WebSocket 流式面）与**指定轨迹**交换任意二进制数据。
- **以轨迹为中心**：`peer_id ↔ 轨迹目录`（绑定声明 = 轨迹 `trajectory.json` 的 `relay.peers`）；
  持久存储在 `<CCC 根>/AGENT_SESSIONS/_relay/trajectories/<dir>/{inbox,outbox}`。
- **ACC 不代为处理**：轨迹的 `sidecar.ts` 就是双向收发处理器（`channel.onRelay` / `channel.relaySend` /
  `channel.onStream`）。ACC 不注入会话消息、不调 `send-now`/`sendToCognitiveTrajectory`、不维护处理状态机。
- **可选处理**：无 `sidecar.ts` / 未订阅 / handler 忽略 ⇒ 不投帧、不报错、不标记已处理；数据静留 inbox。
- 公网/Tunnel/DNS/TLS/反代不属 ACC（只有可配置 `host:port` 监听面 + 应用层 key）。
- 凭据词汇统一为 **key**（不用 token/ticket）；`Authorization: Bearer <key>`，key 不进 URL / 日志 / 审计。

## 2 模块落点（`src/relay/`）

| 模块 | 职责 |
|---|---|
| `types.ts` | 共享类型与常量（`RELAY_ACTIONS`、错误码、默认限值、`RelayItemMeta`/`PeerRecord`/`RelayUploadSession`） |
| `paths.ts` | 根内布局路径派生；`peer_id` / `item_id` / 轨迹目录名校验；`keyRefForPeer` |
| `peers.ts` | peer 档案 CRUD；key 生成/读写 localstore/轮换/吊销；`relay.peers` 绑定读写与冲突扫描；`verifyKey`（timingSafeEqual） |
| `store.ts` | 上传会话（start/chunk/end）、一步提交、原子落盘、sha256 校验、inbox/unbound、outbox/seq/ack、审计、重启装载统计 |
| `handoff.ts` | 入站交接叶子回调（`setRelayInboundHandler` / `notifyRelayInbound`）——防 store→sidecar 循环依赖 |
| `http.ts` | `/relay/v1/*` 路由、Bearer key 鉴权、二进制读写、限流、错误映射（`createRelayHandler(deps)`） |
| `runtime.ts` | 进程内运行时表（根清单、监听状态、活动流计数、每 peer 滑动窗口限流） |
| `stream.ts` | WS 流式面：升级路由/鉴权/绑定与处理器门/全双工字节流/控制帧/限值/背压/关闭码/审计元数据 |
| `stream-handoff.ts` | stream ↔ sidecar manager 的叶子桥（处理器可用性、帧写入） |
| `server.ts` | `registerRelay(ctx)`：读全局配置 → `startFace({name:'relay'})` → 挂 `server.on('upgrade')` → 运行时表；`relayStatusOf(root)` |
| `guide.ts` | 内建指南 `RELAY_GUIDE`（`relay guide` 正文） |

装配：`src/index.ts` 调 `registerRelay(ctx)`（`registerGateway` 附近）。
命令面：`src/tools/relay.ts`（`RELAY_CAPABILITY`）+ `serenity-bash/{registry,plan,native}.ts`。
sidecar 合并：`src/sidecar/{protocol,runner-core,manager,guide}.ts`。

**依赖方向（防环）**：`src/relay/*` 不 import `sidecar/manager`、不 import `wake/scheduler`、不 import
`tools/serenity-bash/*`；半桥走叶子 `handoff.ts` / `stream-handoff.ts`；`manager.ts` 可 import
`relay/{store,peers,stream}`。

## 3 配置（`~/.dsh/serenity-hooks.json` 的 `relay` 段；默认关）

`enabled=false`、`host=127.0.0.1`、`port=3083`（来自 `kernel/ports.ts` 的 `FACE_PORTS.relay`）、
`maxItemBytes=256MiB`、`maxChunkBytes=4MiB`、`maxMetaBytes=16KiB`、`maxRequestsPerMinutePerPeer=60`、
`auditRetentionDays=30`、`streamMaxFrameBytes=16KiB`、`streamHighWaterBytes=128KiB`、
`streamMaxBufferBytes=512KiB`、`streamIdleTimeoutSec=120`、`streamPingIntervalSec=30`、`maxStreamsPerPeer=4`。

签名变化重建（`serenity/config-updated` 强制、`serenity/settings-changed`、`agent/created`）；
直接手改全局配置文件不触发事件 ⇒ 需重启或经配置 API。

## 4 存储布局与不变量

（见 `src/relay/paths.ts` 头注）以轨迹为中心：`trajectories/<dir>/{inbox,outbox}/<peer>/`，
未绑定/冲突区 `unbound/<peer>/`，上传会话 `uploads/<peer>/`，审计 `audit/relay-audit.jsonl`，`tmp/`。

- **只有字节落盘+校验通过才确认**；元数据存在 = 完成态；孤立 blob 在 `relayStats` 的 `orphanBlobs` 响亮登记。
- 幂等：上行 `(peer_id, item_id)` 完成态存在 ⇒ `duplicate:true`；下行 outbox 同 item_id 不重复入队/seq。
- seq 每 peer 单调；`ack_up_to` 只前进不后退；未 ack 不删（不自动清理 inbox/outbox）。
- 审计每行 `{ts, peer_id, action, item_id?, bytes?, result, error?, stream_id?, dir?, bytes_in?, bytes_out?, duration_ms?, reason?}`；
  无 key、无 meta、无载荷；按 `auditRetentionDays` 裁剪。

## 5 HTTP 协议（`/relay/v1/*`）

端点：`POST /items`（一步提交原始字节）、`POST /upload/start`、`PUT /upload/chunk`、`POST /upload/end`、
`GET /items`（pull，seq 升序 cursor）、`GET /items/<id>/content`（原字节下载，`X-Relay-Sha256`）、
`POST /ack`、`GET /health`。`/relay/v1/` 以外 404（不认证不路由）；错误形状
`{ok:false, error:{code, message, detail?}}`。限流默认 60 请求/分钟/peer（429 + Retry-After）。
字节透明：不做内容类型检查/转码。

## 6 与 sidecar 合并

- 入站 `relay` 帧（ACC→child）：`item{id,peer_id,bytes,sha256,path,root,content_type?,kind?,meta?,created_at}`，
  **不含载荷**（载荷在 inbox 文件，sidecar 读 `join(root, path)`）。
- 出站 `relay_send` 帧（child→ACC）：`{id,to,file?|text?,meta?,content_type?,kind?,item_id?}`；
  `file` 与 `text` 二选一（text 内联上限 16KiB）；回 `ack` 帧 `ok/how:'relay'/detail:JSON{item_id,seq,bytes,sha256}`。
- `subscribe {events:['relay']}` ⇒ manager 置 `relaySubscribed` 并写 inbox 全量快照（at-least-once）；
  入站经 `handoff.ts` 回调**只向在线且已订阅**的 slot 写 `relay` 帧；slot 重启/退出复位标记。
- channel API：`onRelay(handler)`、`relaySend(options)`、`onStream(handler)`（自动 subscribe）、`onDelta` 等既有不变。

## 7 流式面（`GET /relay/v1/stream` WebSocket，同端口 3083）

- 升级：`Authorization: Bearer <key>` 头为主；无头客户端可 101 后 3 秒内首帧 `{"type":"auth","key":"..."}`
  （成功回 `{"type":"ready"}`，失败/超时关 4401）。
- 绑定解析（冲突 fail-closed）→ 绑定轨迹 sidecar 必须在线、未 gaveUp 且 `streamSubscribed` ⇒ 否则**升级前**
  HTTP `503 NO_STREAM_PROCESSOR`（并发超限 429）。
- 瞬态：不落盘/不生成 item/seq/ack/不重放；二进制帧=任意字节（≤16KiB），文本帧 JSON 控制面
  （保留 `auth/open/end/ready`，其余原样双向透传）。
- sidecar 帧：ACC→child `stream_open/stream_data(base64)/stream_control/stream_end/stream_pause/stream_resume`；
  child→ACC `stream_send(base64)/stream_control/stream_end`。
- 背压：出站 `bufferedAmount > highWater` 发 `stream_pause`、低于 half 发 `stream_resume`、超 `maxBuffer`
  关 4413 + `stream_end(slow_consumer)`。心跳 ping 30s（连续 2 次无 pong 关 4408）＋ 空闲 120s 关 4408。
- 关闭码：1000/1001/1009/1011/4401/4403/4404/4408/4413/4429（并发超限）。
- sidecar 退出/重启/取消订阅 ⇒ 在途流 `end(processor_gone)` + close 4404；插件 dispose ⇒ 1001。
- 审计只记 `stream_open` / `stream_close`（bytes_in/out/duration/reason，无载荷无 key）；流式帧不计 HTTP 限流。

## 8 失败面与取舍（被否方案）

- **被否**：独立 `staging`+采纳目录（v3）⇒ 与 sidecar 合并后删除（sidecar 即处理器）。
- **被否**：入站注入 `[Relay]` 会话消息 / 复用 `send-now` ⇒ ACC 只做通用层，不代为处理/不唤醒会话。
- **被否**：SSE/长轮询/HTTP chunked/裸 TCP/WebTransport/MQTT 做流式 ⇒ 用标准 RFC 6455 WebSocket（已依赖 `ws`）。
- **被否**：key 写进 URL / 日志 / 回执 ⇒ 只存 localstore `RELAY_KEY_<PEER_ID>`，回执只给 key_ref。
- 无 sidecar / 未订阅 relay ⇒ 入站静留 inbox（`relay inbox`/`relay status` 可见），**不是故障**。
- 未绑定/冲突 peer 上行落 `unbound/`（不丢）；绑定出现后转入 inbox 并发快照。
- 设备侧 WS 客户端可靠性（ESP32 无 PSRAM TLS/长连/重连/心跳）不在 ACC 验收，归 esp32 实测。
