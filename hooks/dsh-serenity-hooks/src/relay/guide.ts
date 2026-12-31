/**
 * relay/guide.ts — ACC 内置 relay 指南（`serenity_bash relay guide` 的单一正文入口）。
 */
export const RELAY_GUIDE = `═══ Relay 数据收发通道指南 ═══

## 0 这是什么

ACC 插件内置的通用数据双向通道：外部 peer（设备/脚本）经 /relay/v1/* 与某条轨迹交换
任意二进制数据（item 面=持久至少一次；stream 面=WebSocket 瞬态实时流）。
以轨迹为中心：绑定 peer ↔ 轨迹目录；轨迹自己的 sidecar.ts 就是双向处理器（ACC 不代为处理）。

## 1 启用（插件全局配置 ~/.dsh/serenity-hooks.json）

  "relay": { "enabled": true, "host": "127.0.0.1", "port": 3083 }

默认关。公网/DNS/TLS/反代不属 ACC（由部署侧另行处理）。改配置需经配置 API 或重启 web。

## 2 凭据与绑定

  relay peer add <peer_id> --name <display>   # 生成 32B key → localstore credential RELAY_KEY_<PEER_ID>；回执不回显 key
  relay peer list / rotate <peer_id> / revoke <peer_id>
  relay bind <peer_id> --trajectory <轨迹目录名>   # 写轨迹 trajectory.yaml 的 relay.peers（双轨期同步 trajectory.json 镜像）
  relay unbind <peer_id> [--trajectory <dir>]

请求头：Authorization: Bearer <key>（key 不进 URL）。取 key：localstore get RELAY_KEY_<PEER_ID>。
同一 peer 被多条轨迹点名 ⇒ 冲突（fail-closed）。吊销/轮换立即失效（无需重启）。

## 3 存储布局（<CCC 根>/AGENT_SESSIONS/_relay/）

  peers/<peer_id>.json
  trajectories/<dir>/inbox/<peer_id>/<item>.{bin,json}
  trajectories/<dir>/outbox/<peer_id>/<seq>-<item>.{bin,json}
  trajectories/<dir>/state.json       # { peers: { <peer>: { next_seq, ack_up_to } } }
  unbound/<peer_id>/<item>.{bin,json}
  uploads/<peer_id>/<item>.{json,part}
  audit/relay-audit.jsonl             # 无 key、无 meta、无载荷

## 4 HTTP 协议（/relay/v1/*；Bearer key）

  POST /items?item_id=<id>[&meta=<base64url-json>]      一步提交原始字节（body）
  POST /upload/start  { item_id, bytes, sha256, ... }   → { status, offset }
  PUT  /upload/chunk?item_id=<id>&offset=<n>            原始字节分片（≤maxChunkBytes）
  POST /upload/end    { item_id }                       → { status:'stored', target, bytes, sha256 }
  GET  /items?cursor=<seq>&limit=<n>                    拉下行元数据（seq 升序）
  GET  /items/<item_id>/content?offset=&limit=          下载原始字节（Content-Type: application/octet-stream）
  POST /ack { up_to }                                   ack 水位（只前进不后退）
  GET  /health

字节透明：不做内容类型检查/转码；含 NUL 与非 UTF-8 字节逐字节保留。
错误：{ ok:false, error:{ code, message, detail? } }；状态 400/401/403/404/409/413/422/429/503。
限流：每 peer 默认 60 请求/分钟（流式帧不计入）。

## 5 与 sidecar 合并（轨迹自写的处理器）

sidecar.ts 内：
  channel.onRelay((item) => { /* item = { id, peer_id, bytes, sha256, path, root, ... }；读 join(root,path) 取字节 */ })
  await channel.relaySend({ to: item.peer_id, text: '小文本' })          // 或 file: '<CCC 根内路径>'
  channel.onStream((stream) => { stream.onData(c => ...); stream.send(buf); stream.sendControl(obj); stream.end() })

协议帧（NDJSON v1，单行 <64KiB，未知帧忽略）：
  ACC→child: relay / stream_open / stream_data(base64≤16KiB) / stream_control / stream_pause / stream_resume / stream_end / ack
  child→ACC: subscribe {events:['relay'|'stream'|'delta']} / relay_send / stream_send / stream_control / stream_end / inject / note

可选处理：没有 sidecar.ts、未调 channel.onRelay、或 handler 直接 return ⇒ ACC 不发帧、不报错、
不标记已处理，数据安静留在 inbox（relay inbox / relay status 可见）。订阅/重连会收到 inbox 全量快照
（at-least-once，按 item.id 幂等由 sidecar 负责）。ACC 不唤醒会话、不代为处理。

## 6 流式面（同端口 /relay/v1/stream，WebSocket）

  · 升级：GET /relay/v1/stream + Authorization: Bearer <key>；无头客户端可 101 后 3 秒内发首帧
    {"type":"auth","key":"..."}（成功回 {"type":"ready"}）。
  · 无在线且已订阅 stream 的 sidecar ⇒ 升级前 503 NO_STREAM_PROCESSOR（瞬态无处暂存）。
  · 二进制帧=任意字节（≤16KiB/帧）；文本帧 JSON 控制面（保留 auth/open/end/ready，其余双向透传）。
  · 瞬态：不落盘、不生成 item/seq/ack、不重放；持久数据走 item 面。
  · 限值：每 peer 并发 ≤4；空闲 120s / ping 30s（连续 2 次无 pong 关 4408）；
    出站缓冲 >128KiB 发 stream_pause、>512KiB 关 4413。
  · 关闭码：1000 正常；1001 停机；1009 帧超限；1011 内部错误；4401 鉴权失败/吊销；
    4403 peer 停用/绑定冲突；4404 处理器消失/未绑定；4408 空闲/心跳超时；4413 慢消费者；4429 并发超限。

## 7 轨迹侧命令（serenity_bash relay）

  relay status | peers | inbox [--peer <id>] | guide
  relay send --to <peer> (--file <root 内路径> | --text "<utf8>") [--meta '<json>'] [--content-type <t>] [--item-id <id>]
  relay peer add|revoke|rotate|list ...
  relay bind <peer_id> --trajectory <dir> | relay unbind <peer_id> [--trajectory <dir>]

## 8 失败面

  · 未绑定 peer 上行 ⇒ 落 unbound（不丢）；绑定出现后转入 inbox。
  · 坏 sha / 校验失败 ⇒ 422 CHECKSUM_MISMATCH，会话清理（可重新 start）。
  · 重复 item_id ⇒ duplicate:true，不重复写；下行 seq 单调、ack 只前进。
  · 设计全文：插件仓 docs/03-tools-and-commands.md（不在此重述）。
`
