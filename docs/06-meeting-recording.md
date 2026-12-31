# 06 · 会议记录（录音 → ASR → 注入轨迹）

会话面板「环境」区里的「开始会议记录」：浏览器麦克风采集 16 kHz 单声道 16-bit PCM，
按片（默认 60 秒）上传到 ACC，ACC 走 ASR 引擎转写，按间隔（默认 5 分钟）把新增
转写文本注入该轨迹并请它写纪要。采集、上传、转写、注入四条线解耦，任何一条慢或
失败都不中断录音。

## 1 入口与存储

| 面 | 位置 |
|---|---|
| 面板按钮 | 会话面板「环境」区 →「会议记录」区块（宿主 `environment.row` 槽位的 `EnvironmentRows`） |
| 设置 | DSH 设置页 · Serenity 页 →「会议记录」组（识别方式 / 语言 / 分片时长 / 注入间隔 / 保留音频 / GPU 路径 / probe 读数） |
| 会议元数据与原文 | `AGENT_SESSIONS/<轨迹目录>/MEETINGS/<会议 id>/meeting.json` 与 `transcript.md`（进 git） |
| 轨迹纪要 | 同目录 `notes.md`（由轨迹按注入消息写入；ACC 不写） |
| 临时音频 | `<CCC 根>/_tmp/meetings/<会议 id>/chunk-NNNN.wav`（不进 git；默认转写成功后删除） |

会议 id 形如 `<YYYY-MM-DDTHHmm>-<4 位 hex>`。同一轨迹同时只允许一场进行中会议（重复
开始返回已有 id）。

## 2 HTTP 接口（全部要求 `x-serenity-ui: 1`）

| 路由 | 方法 | 说明 |
|---|---|---|
| `/serenity/meeting/start` | POST | `{root, dirName, code?}` → `{meetingId, config, engine, existing}`；无可用 ASR 引擎时报 400 |
| `/serenity/meeting/active?root=` | GET | 该 CCC 下的进行中会议摘要（面板 2 秒轮询） |
| `/serenity/meeting/probe` | GET | 各引擎可用性与原因、自动链与当前选中引擎 |
| `/serenity/meeting/<id>/chunk?seq=N&ms=&dur=` | POST | 二进制 WAV（16 kHz mono 16-bit，≤110 秒，≤4 MB）；按 seq 幂等 |
| `/serenity/meeting/<id>/heartbeat` | POST | 心跳（面板采集端每 10 秒一次；服务端 60 秒无心跳判 `interrupted`） |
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
  同一场会议内优先沿用已成功的引擎。
- 静音片（抽样均幅 < 80）跳过 ASR，直接记空文本。

## 4 注入与失败语义

- 周期注入（默认 5 分钟）：收集上次注入之后 `done` 且未注入的片，组成
  `[会议记录 第 N 段 …]` 消息，经 `sendToCognitiveTrajectory` 送达该轨迹（空闲 →
  `followup`，在跑 → `steer` 当场注入）。
- 消息正文超过 8000 字符时截断并指向 `transcript.md`（全文仍在文件里）。
- 注入失败记入 `injections` 台账，片保持未注入状态，下个窗口带上累积内容重试。
- 停止或心跳超时（判 `interrupted`）都会发一条 `[会议记录 结束 …]` 收尾注入，要求
  轨迹整理纪要写入 `notes.md`。
- 插件重载 / 进程重启后，从 `meeting.json` 恢复进行中会议与未完成分片队列；
  客户端以 IndexedDB 为源按 seq 重传未确认分片（退避 2/5/15/30 秒）。

## 5 引擎配置（插件 Config `meeting`，volatile）

| 字段 | 默认 | 说明 |
|---|---|---|
| `engine` | `auto` | `auto` / `os-native` / `local-gpu` / `sensevoice-local` / `deepseek-asr` |
| `language` | `zh` | `zh` / `auto` |
| `chunkSeconds` | `60` | 30–110 秒 |
| `injectMinutes` | `5` | 1–60 分钟 |
| `keepAudio` | `false` | 开 = 转写成功后保留 `_tmp` 分片 |
| `localGpuEnginePath` / `localGpuModelPath` | 空 | P2 启用后使用 |

## 6 已知边界

- 浏览器麦克风依赖安全上下文（`localhost` 或 HTTPS）；非安全上下文会直接提示原因。
- P1 只实现宿主 seam 上的两个引擎；`os-native` 与 `local-gpu` 为 P2/P3。
- 注入回执只到「已注入 / 已起轮」，轨迹是否真写 `notes.md` 要看它自己的文件。
