/**
 * sidecar/guide.ts — Sidecar 机械边舱编写指南（ACC 内置，单一正文入口）
 *
 * 与 CRO 指南同款（owner 2026-09-19：「ACC 内置，整个机制属于 ACC，CCC 是用户」）：
 * `admin config docs` 的 `sidecar` 章只给指针，正文仅此一份（v1.75.0 一个内容一个正文入口）。
 * 样例用中性占位，不写任何真实机器路径或私有会话名（本文件随 npm 包发布）。
 */
export const SIDECAR_GUIDE = `═══ Sidecar 机械边舱编写指南 ═══

## 0 这是什么，什么时候该用

Sidecar = ACC 挂在一条轨迹旁的一件机械外挂：一个由 ACC 托管、常驻、经 stdin/stdout 与该轨迹双向通信的子进程。
机械的 = 零 LLM、零判定、确定性、旁路容忍、无身份（不是 agent、不占会话、不写 SESSION.md）、无网络面（无端口、无 token）。

和 CRO 比（两种生命周期，可并存）：
  · CRO（cro-rule.ts）    每 tick 一次性 spawn，判「现在该不该叫我、说什么」。
  · Sidecar（sidecar.ts） 常驻子进程，事件驱动，「随时有话说」：收发消息，不判。
程序内容（sidecar.ts）归你写；ACC 只负责发现、启停、协议校验、投递、日志、门禁。

## 1 启用（file-as-config）

  · 位置：<CCC 根>/AGENT_SESSIONS/<轨迹目录>/sidecar.ts
  · 文件在 = 启用；删掉 = 停（无注册表、无 enabled 字段）。
  · 文件内容变化（mtime / 哈希）= 重启该轨迹的常驻子进程。
  · 门禁：机器绑定沿用 CRO 的 resolveCroHostBinding（trajectory.yaml 的 cro.host，旧 trajectory.json 仍读，再回落 cro-host-binding 文件）；没绑 = 不跑。不沿用 croEnabled。
  · 启动/对账：ACC apply 后扫一次；每次唤醒调度 tick 对账（新增 ⇒ spawn，文件没了 ⇒ kill，变了 ⇒ 重启）。

## 2 写程序（CCC 侧）

sidecar.ts 只需 export default 一个函数，拿到 channel；不要碰 stdio（协议由 runner 代劳）：

  export default ({ channel }) => {
    // 轨迹 → Sidecar：轨迹侧 \`sidecar send "<text>"\` 会进这里
    channel.onMessage((msg) => {
      // msg = { id, text, ts }
      if (msg.text.includes('ping')) {
        channel.inject({ text: 'pong', reason: '收到 ping' }) // Sidecar → 轨迹（并等 ack）
      }
    })
    // 可选：模型回复的流式文本增量（调用即向 ACC 订阅；不调用就完全按旧行为，零新增帧）
    channel.onDelta((ev) => {
      // ev = { id, delta, done, finish? }；id 是一次模型 attempt 的流 id
      // 只有 text-delta 会进来；reasoning / tool-call 参数不会
      // done=true 时带 finish（stop / tool-calls / max-tokens / aborted / error）
      // 同一 id 的 delta 拼接 = attempt 结束后的终帧 message.text（逐字一致）
    })
    // 也可以开场主动发：channel.inject({ text: '我这边有话说', reason: '文件就位' })
  }

channel API：
  · channel.onMessage(handler) —— 注册轨迹 → Sidecar 消息处理函数（返回注销函数）。
      收两条来源：轨迹侧 \`sidecar send <text>\` 的整条 message 帧；订阅了 delta 的 Sidecar
      在每个有文本的模型 attempt 结束时还会收到一条终帧 message（id 与该流 id 相同，text 与 delta 累积逐字一致）。
  · channel.onDelta(handler) —— 订阅模型回复的流式文本增量（返回注销函数）。
      注册时 runner 自动向 ACC 发 subscribe 帧（只订阅 delta 的 Sidecar 会收到 delta；未订阅零新增帧）。
      ev = { id, delta, done, finish? }：顺序保证；done=true 只发一次，必带 finish
      （stop / tool-calls / max-tokens / aborted / error）；空文本 attempt 不发任何帧。
      流式帧不进 sidecar-log（只在起止各记一条摘要）；终帧 message 是全文兜底/一致性校验用，
      若已按 delta 播报，请避免二次播报（可用 id 对应关联）。
  · channel.inject({ text, reason?, delivery? }) → Promise<{ ok, how?, detail? }>
      text 非空必填；reason 可选（写进日志）；delivery 缺省 wake-now。
      wake-now = 轨迹在跑 ⇒ steer 插入当前轮；空闲 ⇒ followup 立即起轮（steer 失败退回 followup）。
      next-turn = 排队等下一轮。
      ack 默认 30 秒超时 ⇒ 返回 ok:false（不抛）。注入正文带 [Sidecar] 标记，轨迹能认出这不是真人发言。
  · channel.note(text) —— 写一行日志到 <轨迹目录>/sidecar-log.log（不进轨迹）。

## 3 轨迹侧命令（serenity_bash 原生命令 sidecar）

  sidecar status        本轨迹（当前会话绑定）是否有 sidecar.ts、进程是否在、pid / 启动时刻 / 重启数 / 最后错误
  sidecar send <text>   向本轨迹的 Sidecar 子进程写一帧 message；成功回执 delivered
  sidecar guide         本指南
无连接 / 无 sidecar ⇒ 明确错误 SIDECAR_NOT_CONNECTED（不排队、不假装成功）。
未绑定轨迹 ⇒ SIDECAR_NO_TRAJECTORY（先 \`trajectory use <code>\`）。

## 4 失败面（全部响亮，不静默）

  · 流式增量：模型没产出文本（空文本 attempt）⇒ 不发任何帧；中途 sidecar 重启/重新订阅 ⇒ 该流作废（不再补 done）。
  · sidecar.ts 语法错 / 无 default export / 程序抛错 ⇒ 子进程非零退出 ⇒ 退避重启（1s→2s→…封顶 30s）；
    连续 5 次在 10s 内早退 ⇒ 停止重启、日志点名、轨迹收到一条机械通知。
  · 帧非法 / 超长（单行 > 64 KiB）⇒ 丢弃该行 + 日志一行；进程继续跑。
  · 未知帧 type ⇒ 忽略（向前兼容）。
  · 注入时无 live 会话 / 无绑定 ⇒ ack ok:false，日志记 not-ready，不抛。
  · 重复 inject id（5 分钟内）⇒ 去重，回 ack，不重复投递。
  · ACC dispose ⇒ kill 全部子进程；ACC 重启后重新扫描、重新拉起。
  · 日志：<轨迹目录>/sidecar-log.log（tab 分隔：时间 / 结果 / 方式 / 理由 / 文本摘要；2 日窗）。

## 5 写完之后怎么自测（最小闭环）

  1. 写一个最小回显 sidecar.ts（第 2 节的例子）；
  2. 等一个调度 tick（或重启 ACC）让常驻进程拉起；\`sidecar status\` 应为 file=true、running=true；
  3. \`sidecar send "ping"\` ⇒ 你的 inject 到达轨迹（带 [Sidecar] 标记），sidecar-log.log 有 ok 行；
  4. 删掉 sidecar.ts ⇒ 下一个 tick 后 \`sidecar status\` 的 running=false / pid=null / file=false；
  5. 改了代码不见生效 ⇒ 看 \`sidecar status\` 的 restarts / lastError 与 sidecar-log.log。

## 6 不要这样做

  · 不在 sidecar.ts 里读/写 stdio（协议由 runner 接管）；不调 LLM（机械的）。
  · 不指望 \`sidecar send\` 排队：无连接就是 SIDECAR_NOT_CONNECTED。
  · 不把 Sidecar 当 agent（无会话、不写 SESSION.md）；要「判该不该、值不值」用 CRO。
  · 不靠网络面向一条轨迹发消息：Sidecar 没有端口、没有 token、没有 upgrade 路由。

## 7 边界与设计全文

  · 机制归 ACC，程序归 CCC（sidecar.ts 的内容是你的）。
  · 协议 v1：每行一个 JSON、未知 type / 未知字段忽略。
  · 设计全文（含被否方案与验收判据）：插件仓 docs/04-lifecycle.md。
`
