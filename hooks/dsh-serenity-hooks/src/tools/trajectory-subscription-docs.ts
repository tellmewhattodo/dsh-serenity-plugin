/**
 * tools/trajectory-subscription-docs.ts — 轨迹消息订阅（trajectorySubscriptions）使用指南正文
 *
 * 为什么补这一章（2026-12-27）：机制 2026-11-01 起就在（v1.107.0）且在工作
 * （`dashboard diag` ⑤ 有真实投递计数），但没有任何"怎么用"的说明面 ⇒ 查遍
 * help / trajectory 子命令 / 手册目录只能得出"没有这个机制"。
 *
 * 登记处：`tools/manuals.ts` 的 MANUALS（章 id `trajectory-subscription`）。
 * 机制真相源：`src/trajectory/subscriptions.ts` 与 `src/kernel/ccc.ts`
 * （`TrajectorySubscription` / `readTrajectorySubscriptions`）。
 * 本章只写"怎么用、读哪看、边界在哪"，不复制判据全文。
 */
export const TRAJECTORY_SUBSCRIPTION_GUIDE = `# 轨迹消息订阅（trajectorySubscriptions）使用指南

## 一、功能说明

**观察者（watcher）监视一组轨迹（members）；任一成员完成一轮工作，ACC 即向观察者发送一条通知。**

该通知仅用于告知，不构成控制：通知仅说明「某条轨迹已完成一轮工作（时刻）」，
**不包含其工作内容**，亦不赋予观察者任何指挥权；是否查阅以及后续如何处理，由观察者自行决定。

说明：本功能**没有专用命令**（无 \`trajectory subscribe\` 子命令，无 \`serenity_bash\` 命令，亦无 MSM）。
在 \`help\` 中检索不到属正常现象，不代表功能不存在。
**启用方式为在 CCC 配置文件中声明 \`trajectorySubscriptions\`**（见下节）；配置写入即生效。

与以下两项功能的区别：
- **CRO**（\`trajectory cro-guide\`）：轨迹自身决定何时唤起自身（\`cro-rule.ts\`，纯函数判据）。
- **send-later**（\`trajectory send-later\`）：预约「未来某一时刻 + 一条消息」（\`wake-registry.json\`）。
- **本功能**：其他轨迹完成一轮工作后，由事件触发通知。三者均经唤醒链路投递，但主体与判据不同；
  本功能**不写入** \`wake-registry.json\`。

## 二、配置方式

配置文件：\`<CCC 根>/.opencode/serenity.json\` 的 \`trajectorySubscriptions\`（数组，**CCC 级**）。

    {
      "trajectorySubscriptions": [
        {
          "watcher": "2026-10-23--butler--家庭容器治理管家",
          "members": [
            "2026-10-19--S219--dsh deepseek provider aggregator",
            "2026-11-19--netops--网络专员"
          ],
          "enabled": true,
          "note": "本订阅用于跟踪成员里程碑与阻塞项"
        }
      ]
    }

| 字段 | 必填 | 说明 |
|---|---|---|
| \`watcher\` | 是 | **接收通知的一方**（观察者）。填写 AGENT_SESSIONS **目录名**，或可解析为目录名的轨迹编码（\`S###\`）；匹配时统一解析为目录名。 |
| \`members\` | 是，非空数组 | **被观察的轨迹列表**（格式同 \`watcher\`）。 |
| \`enabled\` | 否，缺省 \`true\` | 设为 \`false\` 时，该条订阅不生效。 |
| \`note\` | 否 | 随通知发送的说明文字，用于让观察者区分是哪一条订阅触发的通知。 |

**注意字段方向**：\`watcher\` 为接收通知的观察者，\`members\` 为被观察的轨迹。方向写反后仍可运行，
但通知将发送给错误的对象，且无机械信号提示。

同一 \`watcher\` 可配置多条订阅（\`note\` 不同）；同一成员同时命中多条订阅时，各发送一条通知。

## 三、触发条件与通知内容

- **触发判据（唯一）**：宿主 \`agent/status\` 由 running 转为 idle，即「一轮工作结束」。
  \`agent/turn-stopping\` 为轮末暂停点，并非轮结束，**不计入**；
  无前置 running 的 idle（宿主刚载入载体）**亦不计入**。
- **触发频率不设上限**：一轮结束即通知（\`agent/status\` 仅在真实状态跃迁时发出，无需额外防抖）。
- **通知正文**（投递至观察者当前载体；发起方标记为 \`trajectory-subscription\`，可与真人消息区分）：

    〔轨迹订阅〕<成员目录名> 已完成一轮工作（<本地时刻>）。
    本消息仅为通知，不构成指令；是否查阅及后续处理，由观察者自行决定。
    订阅备注：<note，已配置时出现>
    订阅配置位于 .opencode/serenity.json 的 trajectorySubscriptions；本通知不包含该轨迹的工作内容。

## 四、适用范围与边界

- **仅限同一 CCC**：配置读取的是「完成该轮工作的会话」所属 CCC 的 \`.opencode/serenity.json\`；
  \`watcher\` 与 \`members\` 均须为该 CCC 根下 \`AGENT_SESSIONS/\` 中的轨迹（编码先解析为目录名再匹配）。
  **跨 CCC 的轨迹**（位于其他 CCC 根）不在本功能适用范围；如需跨容器通知，改用
  \`trajectory send-now\` / \`send-later\` 组合。
- **配置热生效**：每次事件均重新读取配置，修改 JSON 后**无需重启**；配置错误项在每次事件时均输出 warn 日志。
- **不代为处理**：不解析成员产出、不代替观察者回复、不记录「已处理」、不删除任何文件。

## 五、配置错误项与失败情形

- **配置错误项**（每次事件记录 warn 日志；合法项照常生效）：
  - \`watcher\` 缺失或为空；
  - \`members\` 不是数组，或其中没有有效的非空字符串；
  - \`members\` 包含 \`watcher\` 自身（将形成自激通知；该项会被剔除，若剔除后为空则该条订阅不生效）。
- **跳过**（计入计数，不告警）：会话未绑定轨迹；成员目录不属于任何订阅的 \`members\`。
  上述情形不视为错误（本 CCC 内多数会话未绑定轨迹）。
- **实际失败**（记录 warn 日志并计入失败计数）：观察者无法唤起（无载体或载体无法启动）；
  投递返回 \`ok:false\`。

## 六、运行情况查验

- **\`dashboard diag\` 的「⑤ 轨迹消息订阅」**：机制计数（接收 \`agent/status\` 次数、判定一轮结束次数、
  各类跳过次数）以及每条 \`watcher←member\` 的成功／失败次数与最后时刻；配置错误项亦列于该节。
  注意：该节仅列出发生过投递的配对；已配置但从未触发时不会显示。
- **HTTP \`GET /serenity/subscriptions\`**（只读；经 dsh web 调试通道，需登录状态）。
- **CCC 面板「订阅」标签页**（只读展示配置表与投递计数；配置仍通过修改 JSON 完成）。

## 七、最小验证步骤

1. 在 \`.opencode/serenity.json\` 中写入一条订阅：\`watcher\` 设为目标观察者，
   \`members\` 设为一条将会触发的轨迹。
2. **无需重启**。使该成员轨迹实际完成一轮工作（发起对话，或使用 \`trajectory send-now\` 注入一条消息使其回复）。
3. 查看 \`dashboard diag\` ⑤：应出现 \`<watcher>←<member> 成功 1\`，
   且观察者会话收到一条「〔轨迹订阅〕」通知。
4. 错误项验证（可选）：将 \`members\` 改为空数组，\`dashboard diag\` ⑤ 与宿主日志应出现错误项 warn 日志，
   且该条订阅不生效。

实现位置：\`src/trajectory/subscriptions.ts\`；配置类型与读取（含错误项校验）：
\`src/kernel/ccc.ts\`（\`TrajectorySubscription\` / \`readTrajectorySubscriptions\`）。
`
