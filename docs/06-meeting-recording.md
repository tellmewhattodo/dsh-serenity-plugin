# 06 · 语音记录（录音 → ASR → 注入轨迹）

会话面板「环境」区里的「开始语音记录」：浏览器麦克风采集 16 kHz 单声道 16-bit PCM，
按片（默认 60 秒）上传到 ACC，ACC 走 ASR 引擎转写。
麦克风确认开始工作后向轨迹注入一次「语音记录开始」告知；之后按间隔（默认 5 分钟）只注入
「有内容更新」提示（片号范围与字数，正文不放进消息）。
**不足 1 分钟**的记录结束时把转写全文直接注入结束消息、不保留文件；**满 1 分钟**的记录把
转写写入轨迹目录里的 `transcript.md`，结束消息给路径，请轨迹写 `notes.md`。
采集、上传、转写、注入四条线解耦，任何一条慢或失败都不中断录音。

## 1 入口与存储

| 面 | 位置 |
|---|---|
| 面板按钮 | 会话面板「环境」区 →「语音记录」区块（宿主 `environment.row` 槽位的 `EnvironmentRows`） |
| 设置 | DSH 设置页 · Serenity 页 →「语音记录」组（识别方式 / 语言 / 分片时长 / 注入间隔 / 保留音频 / GPU 路径 / probe 读数） |
| 记录元数据 | `AGENT_SESSIONS/<轨迹目录>/MEETINGS/<记录 id>/meeting.json`（目录名 MEETINGS 沿用旧名，不进 git 之外的约定不变） |
| 记录原文（满 1 分钟） | 同目录 `transcript.md`（进 git） |
| 轨迹要点 | 同目录 `notes.md`（由轨迹按注入消息写入；ACC 不写） |
| 临时音频 | `<CCC 根>/_tmp/meetings/<记录 id>/chunk-NNNN.wav`（不进 git；默认转写成功后删除） |

记录 id 形如 `<YYYY-MM-DDTHHmm>-<4 位 hex>`。同一轨迹同时只允许一场进行中记录（重复
开始返回已有 id）。

录制态是轨迹的服务端持久状态（`meeting.json` 的 `status`），面板只显示当前会话绑定
轨迹（`dirName`）的录制态，切到别的轨迹不显示；停止按钮对本页采集走本地收尾，对其他
页面/上次会话留下的进行中记录走服务端 stop 兜底。

## 2 HTTP 接口（全部要求 `x-serenity-ui: 1`）

| 路由 | 方法 | 说明 |
|---|---|---|
| `/serenity/meeting/start` | POST | `{root, dirName, code?}` → `{meetingId, config, engine, existing}`；无可用 ASR 引擎时报 400 |
| `/serenity/meeting/active?root=` | GET | 该 CCC 下的进行中记录摘要（面板 2 秒轮询） |
| `/serenity/meeting/probe` | GET | 各引擎可用性与原因、自动链与当前选中引擎 |
| `/serenity/meeting/<id>/chunk?seq=N&ms=&dur=` | POST | 二进制 WAV（16 kHz mono 16-bit，≤110 秒，≤4 MB）；按 seq 幂等 |
| `/serenity/meeting/<id>/heartbeat` | POST | 心跳（面板采集端每 10 秒一次；首次心跳标记麦克风已开始工作并触发「语音记录开始」注入；服务端 60 秒无心跳判 `interrupted`） |
| `/serenity/meeting/<id>/stop` | POST | 停止：排空转写队列 → 最终注入 → 状态 `finished` |

## 3 ASR 引擎层

统一引擎 id 与自动链顺序（`engine: "auto"`）：

`os-native → local-gpu → sensevoice-local → deepseek-asr`

- `sensevoice-local` 与 `deepseek-asr` 复用宿主 `speechToText` seam 的 provider（凭据与模型
  管理由宿主负责，ACC 不另存 key）。
- `os-native`（macOS / Windows 系统语音识别）与 `local-gpu`（whisper.cpp 常驻 server）
  目前只报告不可用；配置了 `localGpuEnginePath` / `localGpuModelPath` 时提示「尚未实现（P2）」。
- probe 只读：不触发模型下载；SenseVoice 模型未准备时判不可用并提示原因。
- auto 模式下单引擎连续失败会重试 2 次后落到链上下一位；手动指定引擎时不换家。
  同一场记录内优先沿用已成功的引擎。
- 静音片（抽样均幅 < 80）跳过 ASR，直接记空文本。

## 4 注入与失败语义

- **时长阈值（1 分钟）**：记录时长 = 已收分片 `durationMs` 之和。
  - **不足 1 分钟（短记录）**：结束消息直接附带转写全文，不写 `transcript.md`；
    结束注入成功后删除整场记录目录（`meeting.json` 与临时文件不留）。
  - **满 1 分钟**：每次分片转写成功都把全文重写进
    `AGENT_SESSIONS/<轨迹>/MEETINGS/<id>/transcript.md`；注入消息指向该文件，不携带正文；
    结束后目录保留（`meeting.json` + `transcript.md`）。
- **开始告知**（一次）：客户端首次心跳 = 麦克风已开始工作且一切正常；服务端收到后
  注入 `[语音记录 开始 · 记录 <id>]`（引擎、开始时间、1 分钟阈值规则与文件路径）。
  同一场只成功发送一次；发送失败下个心跳重试。
- **周期提示**（默认 5 分钟）：有新 `done` 且未注入的片时，注入
  `[语音记录 内容更新 …]`，只给片号范围、时段、字数与文件路径，请轨迹自行读文件；
  无新内容时只推进窗口不发消息。经 `sendToCognitiveTrajectory` 送达（空闲 → `followup`，
  在跑 → `steer` 当场注入）。
- **结束提示**：停止或心跳超时（判 `interrupted`）时注入 `[语音记录 结束 …]`；
  不足 1 分钟附全文（请轨迹把要点记进 SESSION.md），满 1 分钟给片数/字数汇总 + 路径，要求
  轨迹整理要点写入 `notes.md` 并把结论记进 SESSION.md；
  **从未开始采集（无首次心跳且无分片）就结束的记录不注入任何消息、也不留文件**。
- 短记录的结束注入失败时**不删目录**，保留 `transcript.md` 兜底（正文不丢）。
- 注入失败记入 `injections` 台账（`kind` = start/update/final），片保持未注入状态，
  下个窗口带上累积内容重试。
- 插件重载 / 进程重启后，从 `meeting.json` 恢复进行中记录与未完成分片队列；
  客户端以 IndexedDB 为源按 seq 重传未确认分片（退避 2/5/15/30 秒）。

## 5 引擎配置（插件 Config `meeting`，volatile）

| 字段 | 默认 | 说明 |
|---|---|---|
| `engine` | `auto` | `auto` / `os-native` / `local-gpu` / `sensevoice-local` / `deepseek-asr` |
| `language` | `zh` | `zh` / `auto` |
| `chunkSeconds` | `60` | 30–110 秒 |
| `injectMinutes` | `5` | 1–60 分钟（内容更新提示间隔） |
| `keepAudio` | `false` | 开 = 转写成功后保留 `_tmp` 分片 |
| `localGpuEnginePath` / `localGpuModelPath` | 空 | P2 启用后使用 |

## 6 已知边界

- 浏览器麦克风依赖安全上下文（`localhost` 或 HTTPS）；非安全上下文会直接提示原因。
- P1 只实现宿主 seam 上的两个引擎；`os-native` 与 `local-gpu` 为 P2/P3。
- 注入回执只到「已注入 / 已起轮」，轨迹是否真写 `notes.md` 要看它自己的文件。
- 时长判定用分片 `durationMs` 之和（无分片 = 0，按短记录处理）；恰好 60 秒算满 1 分钟（写文件）。
