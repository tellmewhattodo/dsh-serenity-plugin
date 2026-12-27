/**
 * tools/trajectory-subscription-docs.ts — 轨迹消息订阅（trajectorySubscriptions）使用指南正文
 *
 * 为什么补这一章（2026-12-27）：机制 2026-11-01 起就在（v1.107.0）且在工作
 * （`dashboard diag` ⑤ 有真实投递计数），但没有任何"怎么用"的说明面：
 * `admin config docs` 目录无此章、`config` 章 12 段里没有 `trajectorySubscriptions`、
 * README 不提、也没有专用命令 ⇒ 一个 agent 想知道"能不能订阅别的轨迹"时，查遍
 * help / trajectory 子命令 / 手册目录都只能得出"没有这个机制"。
 *
 * 登记处：`tools/manuals.ts` 的 MANUALS（章 id `trajectory-subscription`）。
 * 机制真相源：`src/trajectory/subscriptions.ts` 与 `src/kernel/ccc.ts`
 * （`TrajectorySubscription` / `readTrajectorySubscriptions`）。
 * 本章只写"怎么用、读哪看、边界在哪"，不复制判据全文。
 */
export const TRAJECTORY_SUBSCRIPTION_GUIDE = `# 轨迹消息订阅（trajectorySubscriptions）—— 怎么配、怎么查、边界在哪

## 一、它是什么

**观察者（watcher）盯一组轨迹（members）；任一成员「一轮结束」，ACC 就给观察者发一条通知。**

它是**通知，不是控制**：通知只说「某某刚完成一轮工作（时刻）」，**不带它做了什么**，
也不赋予观察者任何指挥权 —— 要不要看、看了做什么，全由观察者自己决定。

⚠️ **没有专用命令**：没有 \`trajectory subscribe\` 子命令，没有 \`serenity_bash\` 命令，也没有 MSM。
（\`help\` 里找不到它是正常的，不代表机制不存在。）
**开启方式 = 在 CCC 配置文件里写 \`trajectorySubscriptions\`**（下一节）—— 配置即开启。

⛔ 不要与这两者混：
- **CRO**（\`trajectory cro-guide\`）：**自己**决定什么时候叫自己（\`cro-rule.ts\`，纯函数判据）。
- **send-later**（\`trajectory send-later\`）：预约「未来某一刻 + 一条消息」（\`wake-registry.json\`）。
- **本机制**：**别人**干完活了，事件触发通知我（互观察）。三者都走唤醒链路，但主语与判据不同；
  本机制**不写** \`wake-registry.json\`。

## 二、配置放哪、怎么写

文件：\`<CCC 根>/.opencode/serenity.json\` 的 \`trajectorySubscriptions\`（数组，**CCC 级**）。

    {
      "trajectorySubscriptions": [
        {
          "watcher": "2026-10-23--butler--家庭容器治理管家",
          "members": [
            "2026-10-19--S219--dsh deepseek provider aggregator",
            "2026-11-19--netops--网络专员"
          ],
          "enabled": true,
          "note": "这条通知只说有人干完一轮，不带它做了什么"
        }
      ]
    }

| 字段 | 必填 | 含义 |
|---|---|---|
| \`watcher\` | 是 | **收通知的那一方**（观察者）。写 AGENT_SESSIONS **目录名**，或能解析到目录名的轨迹编码（\`S###\`）；匹配统一到目录名。 |
| \`members\` | 是，非空数组 | **被观察的那组轨迹**（写法同 \`watcher\`）。 |
| \`enabled\` | 否，缺省 \`true\` | 写 \`false\` ⇒ 整条不生效。 |
| \`note\` | 否 | 随通知一起发的一句话，让观察者分辨是哪条订阅触发的。 |

**方向别写反**：\`watcher\` 是收通知的，\`members\` 是被盯的。写反了照样能跑、只是通知发给了错的人
—— 没有机械信号，所以字段名取「谁看 / 看谁」（D150 同族：字面要能自证方向）。

同一个 \`watcher\` 可以写多条订阅（\`note\` 不同）；同一个成员同时命中多条 ⇒ 每条各发一条通知。

## 三、什么时候触发、通知长什么样

- **判据（唯一）= 宿主 \`agent/status\` 由 running 转 idle** —— 即「一轮工作结束」。
  \`agent/turn-stopping\` 是轮末**暂停点**不是轮结束，**不算**；
  没有前置 running 的 idle（进程刚载入载体）**不算**。
- **频率不设上限**：结束了就通知（\`agent/status\` 只在真实状态跃迁时发，不需要额外防抖）。
- **通知正文**（投递到观察者的当前载体；发起者标记为 \`trajectory-subscription\`，与真人消息可分辨）：

    〔轨迹订阅〕<成员目录名> 刚完成一轮工作（<本地时刻>）。
    这只是通知，不是给你的指令；要不要看、看了之后做什么，都由你自己决定。
    订阅备注：<note 配了才出现>
    订阅配置写在 .opencode/serenity.json 的 trajectorySubscriptions 里；这条通知不会说它做了什么。

## 四、边界（先看清再配）

- **只覆盖同一 CCC**：配置读的是「刚结束那轮会话」所属 CCC 的 \`.opencode/serenity.json\`；
  \`watcher\` 与 \`members\` 都必须是该 CCC 根下 \`AGENT_SESSIONS/\` 里的轨迹（编码先解析成目录名再比）。
  **跨 CCC 的轨迹**（另一个 CCC 根里的）不在本机制覆盖范围 ⇒ 改用 \`trajectory send-now\` / \`send-later\` 组合。
- **热生效**：每次事件现读配置，改 JSON 后**不需要重启**；坏项在每次事件时都打 warn。
- **不代做任何事**：不解析成员产出、不替观察者回复、不记「已处理」、不删任何东西。

## 五、坏项与失败面（不会静默）

- **配置坏项**（每条事件 warn；合法项照常生效）：
  - \`watcher\` 缺失或为空；
  - \`members\` 不是数组，或没有有效的非空字符串；
  - \`members\` 含 \`watcher\` 自己（自激：自己会被剔除；剔完为空则整条不生效）。
- **跳过（计数，不告警）**：会话没绑轨迹；成员的目录不在任何订阅的 \`members\` 里
  —— 这不是错误（绝大多数会话没绑轨迹）。
- **真失败（响亮 warn + 计入失败）**：观察者唤不醒（无载体／载体起不来）；投递返回 \`ok:false\`。

## 六、怎么查它有没有在跑

- **\`dashboard diag\` 的「⑤ 轨迹消息订阅」**：机制计数（收到多少 \`agent/status\`、判成一轮结束多少次、
  各跳过原因次数）＋ 每条 \`watcher←member\` 的成功／失败次数与最后时刻；配置坏项也在这一节。
  ⚠️ 它只列「发生过投递」的配对；配了但从未触发过 ⇒ 这一节看不到它。
- **HTTP \`GET /serenity/subscriptions\`**（只读；走 dsh web 调试通道，需要登录态）。
- **CCC 面板的「订阅」标签页**（只读展示配置表与投递数；写配置仍然改 JSON）。

## 七、最小自测

1. 在 \`.opencode/serenity.json\` 写一条：\`watcher\` = 目标观察者，\`members\` = [一条你会触发的轨迹]。
2. **不重启**。让那条成员轨迹真的完成一轮（对话，或 \`trajectory send-now\` 注入一句让它回答）。
3. 看 \`dashboard diag\` ⑤：应出现 \`<watcher>←<member> 成功 1\`，且观察者会话收到一条「〔轨迹订阅〕」通知。
4. 坏项演练（可选）：把 \`members\` 改成空数组 —— diag ⑤ 与宿主日志应出现坏项 warn，且该条不生效。

机制实现在 \`src/trajectory/subscriptions.ts\`；配置类型与读取（含坏项校验）在 \`src/kernel/ccc.ts\`
（\`TrajectorySubscription\` / \`readTrajectorySubscriptions\`）。
`
