/**
 * tools/im-docs.ts — 「IM 桥怎么用、怎么配路由」的**手册正文**（2026-10-22）
 *
 * ## 为什么需要这一章（owner 原话）
 *
 * 「我在测试第二渠道，发现 ACC 没提供 IM 桥使用说明和账户查询方法，**导致 CCC 没办法自己配路由**，
 *  这个要完善下」＋「配路由需要的是**账户到轨迹**，轨迹 CCC 知道，**账户 CCC 不知道**，
 *  需要有个能力让 CCC 查询用户配好的账户」。
 *
 * ⇒ 两件事被同时指出来：**没有说明面**（只能猜配置形状）＋ **没有查询面**（拿不到对方 id）。
 * 后者已由 `im-bridge action=contacts` 兑现；本章补前者。
 *
 * ## 🔴 写这一章时守的两条纪律
 *
 * 1. **只描述已经建成的东西**（D179）：本章出现的每个字段、每个动作，都必须在实现里存在。
 *    写"打算做"的功能进手册 = 教用户按图施工然后把自己锁死。
 * 2. **指针从读者真正打开的那个工具发出**（D178）：读这一章的人是 **CCC 的 agent**，
 *    它手边常用的入口是 `im-bridge`（工具描述已指向本章）。⛔ 不能只藏在 container_admin 里。
 */

import { IM_MANUAL_OUTPUT_MARKER } from '../im/marker.js'

export const IM_BRIDGE_GUIDE = `# IM 桥（im-bridge）—— 怎么用、怎么配、怎么查

## 一、它是什么

一个 CCC 通过 IM 渠道（微信 / QQ / 飞书）跟家人收发消息的能力（\`serenity_bash\` 原生命令 \`im-bridge\`）。
**只作用于本容器**——没有"目标容器"参数（跨 CCC 发送不在能力面）。

命令在 \`serenity_bash\` 里**恒可见**（列在 \`help\` 与系统提示词的 Core Tools 块中）；
只有接线轨迹（\`trajectory.yaml\` 的 \`im.account\` 指向存在且启用的账号，或旧 \`im-account\` 绑定文件 / 旧 \`im.routes\` 点名）可运行它，
否则预检返回 \`COMMAND_DENIED\`（126）。

## 二、六个动作

| 动作 | 用途 | 关键参数 |
|---|---|---|
| \`send\` | 发一条文本 | \`user\`（对方）＋ \`text\` |
| \`send-file\` | 发本容器内的一个文件 | \`user\` ＋ \`file\`（**CCC 根相对路径**）＋ 可选 \`caption\` |
| \`users\` | 已配的**别名**表 | — |
| \`status\` | 渠道健康 ＋ **账号** ＋ **当前路由**（含每条路由的目标是否存在） | — |
| \`contacts\` | **跟本容器有过往来的人**（含对方 id）＋ 未配路由的 ／ 配了却没往来的 | — |
| \`recent\` | **QQ 群最近消息**（看群上下文） | \`user\`（\`group:<group_openid>\`）＋ 可选 \`limit\`（默认 20，1~100） |

⚠️ 渠道不一定支持全部动作（未实现的动作会如实返回 \`ACTION_UNSUPPORTED\`）。
**如实返回"不支持"比假装支持好**——后者会得到一条"发出去但对方收不到"的静默故障。

## 三、🔴 配路由：在 \`trajectory.yaml\` 写 \`im.account\`（旧 \`im-account\` 文件仍读，账号 1:1）

**新形态（推荐，声明即配置）**：在轨迹目录的 \`trajectory.yaml\` 声明里写 \`im.account\` 为**账号 id**
（如 \`wechat-1\` / \`qq-1\`——\`status\` 的 \`accounts[].accountId\`）：

    im:
      account: wechat-1

**旧形态仍读（向前兼容）**：轨迹目录里的 \`im-account\` 文件，第一行有效内容写账号 id；
yaml 字段优先于旧文件。

- 文件形态的解析：空行与 \`#\` 开头的行跳过；第一条有效行 = 账号 id；多写有效行会被告警（只认第一条）。
- 一个账号至多绑一条轨迹（1:1）；多条轨迹写同一账号 ⇒ 冲突：响亮报错、**不投递**。
- 生效后：该账号收到的消息投给这条轨迹；这条轨迹也能运行 \`im-bridge\`（不再需要写任何路由表）。有 \`im.account\`（或旧绑定文件）时不再看旧 \`routes\`（避免两套判据打架）；没有绑定才回退旧表。
- 改完无需重启（每轮重读）。

**旧形态（向前兼容）**：\`.opencode/serenity.json\` 的 \`im.routes\`（user → trajectory）在没有 \`im.account\` / 旧账号绑定文件时仍然生效：

\`\`\`json
{
  "im": {
    "enabled": true,
    "accounts": [
      { "accountId": "wechat-1", "channel": "weixin", "enabled": true },
      { "accountId": "qq-1", "channel": "qq", "enabled": true }
    ],
    "routes": [
      { "user": "o9cq…@im.wechat", "trajectory": "zhaocai-xingzai" },
      { "user": "c2c:E65A0000000000000000000000000000", "trajectory": "llm-intel" }
    ]
  }
}
\`\`\`

- \`user\` = **对方在该渠道内的 id**（不是我们的账号，也不是别名）
  · 微信：形如 \`xxx@im.wechat\`
  · QQ：\`c2c:<openid>\`（单聊）或 \`group:<group_openid>\`（群聊）
- \`trajectory\` = **认知轨迹编码**（目录名里那一段，如 \`S142\` / \`llm-intel\`）
- \`*\` 可作为 \`user\` 的**通配兜底**（exact 优先）

### 那个 \`user\` id 从哪里来 —— 这是本节存在的原因

**你不知道对方 id，而它也不在任何配置文件里。** 它只出现在聊天记录中。
（用 \`trajectory.yaml\` 的 \`im.account\` 或旧 \`im-account\` 绑定文件时不需要它；只有走旧 \`im.routes\` 时才会用到。）
⇒ 在 \`serenity_bash\` 里运行 \`im-bridge <渠道> contacts\`（微信 \`weixin\` ／ QQ \`qq\` ／ 飞书 \`feishu\`），它会给出：

\`\`\`json
{
  "contacts": [
    { "channel": "weixin", "userId": "o9cq…@im.wechat", "accountIds": ["wechat-1"],
      "route": null, "firstSeen": "2026-09-04T…", "lastSeen": "2026-10-22T…", "messages": 1284 }
  ],
  "unrouted":     ["o9cq…@im.wechat"],
  "orphanRoutes": ["c2c:DEADBEEF000000000000000000000000"],
  "sources":      ["AGENT_SESSIONS/_im-logs/weixin/2026-10-22.jsonl", "…"]
}
\`\`\`

三行输出**各有用途，缺一行这个动作就只剩"列名字"**：

| 字段 | 含义 | 你要做什么 |
|---|---|---|
| \`contacts[].userId\` | 对方 id | **复制它**填进 \`routes[].user\` |
| \`unrouted\` | ⚠️ 有往来、但**没配路由** | 这些人的消息现在**无处可去** ⇒ 这就是该配的 |
| \`orphanRoutes\` | ❓ 配了路由、但记录里**从没出现过** | 大概率 **id 写错**（或从未有人发过） |
| \`sources\` | 实际读过的文件 | **否定性结论的可信度上限** = 这个列表；它空着就别下"没人"的结论 |

### 写完怎么自检

\`im-bridge weixin status\` 的 \`bindings[]\`（声明 \`im.account\` 或旧绑定文件解析出的绑定）与 \`routes[]\`（旧路由表）每条都带 **\`targetExists\`**，
绑定行还带 \`accountExists\`：

- \`targetExists: true\` ⇒ 该轨迹目录真实存在，路由**有机会**生效
- \`targetExists: false\` ⇒ **轨迹编码写错了**（或那条轨迹已被归档/删除）
- \`accountExists: false\` ⇒ 绑定的账号 id 在当前账号表里不存在（拼错或账号已被移除）

🔴 这一格是"配了不生效"的**唯一机械信号**：写错一个编码**不会有任何报错**，
消息进来找不到目标就静默不投递，你只会看到"没回音"。

## 三·补、QQ 渠道（官方 QQ 机器人）

- 发送时渠道填 \`qq\`：\`im-bridge qq send --user "c2c:<openid>" --text "…"\`；长文本或多行 Markdown 用 \`--text-file <容器内路径>\`（与 \`--text\` 二选一，避免 shell 引号与换行转义）；\`--plain\` 强制按纯文本发送。\`send-file\` 同样支持（官方 SDK \`sendFile\`）：\`im-bridge qq send-file --user "c2c:<openid>" --file "docs/a.txt"\`。
- **出站 Markdown**：QQ 单聊/群聊支持原生 Markdown（\`msg_type=2\`，官方 2026-04 起对所有机器人开放，无需申请模板）——\`text\` 直接按 Markdown 发送（标题 / 加粗 / 斜体 / 删除线 / 链接 / 图片 / 有序无序列表 / 引用 / 分割线都能渲染；列表前是普通文本时要有空行，嵌套列表缩进 4 个空格——工具发送前会自动补齐这两处；图片只支持公网 URL 或 \`qqbot-media://\`，本地图片走 \`send-file\`；官方支持清单不含表格/代码块/原始 HTML）。平台以「无效 Markdown」拒绝时不再静默回落：工具报 \`INVALID_MARKDOWN\`，要求改写为合法 QQ Markdown 重试，或加 \`--plain\` 发纯文本；权限/能力类拒绝仍自动回落纯文本（日志一行 \`[serenity-hooks] qq markdown 被平台拒绝\`）。
- **两种渠道的文本形态不同（按轨迹绑定的渠道）**：微信不渲染 Markdown 也不渲染换行——出站把 Markdown 转成纯文本并把换行压成空格，回复必须写**单行纯文本**；QQ 支持原生 Markdown 与换行（标题/列表/加粗/链接等，见上场）。每轮入站消息末尾的机制标记会按该轨迹绑定的渠道附一行 \`Reply form (...)\` 形态要求，照它写即可；\`im-bridge\` 执行时若微信端仍有换行会自动压平。
- \`user\` 的形状：
  · 单聊 \`c2c:<openid>\`
  · 群聊 \`group:<group_openid>\`
  openid 是 QQ 开放平台给机器人的标识，**不是 QQ 号**。裸十六进制 openid 会被当成单聊 \`c2c:\`；微信 id（\`…@im.wechat\`）或飞书式 id 会被判 \`ALIAS_UNKNOWN\`。
- **对方 id 从哪来**：\`im-bridge qq contacts\` 的 \`userId\` 就是上面形状；记录在 \`AGENT_SESSIONS/_im-logs/qq/\`（需配 \`im.hook\`；未配时 contacts 无来源）。
- **出站是主动消息**：agent 主动运行 \`im-bridge\` 命令不在入站上下文里。用户在 QQ 客户端须允许「主动发送」；群里须群主允许「机器人主动在群聊内发言」，否则服务端拒绝（命令返 \`SEND_FAILED\`）。单聊 60 分钟窗口内的被动回复由系统处理，不需要 agent 操心。
- **账号怎么配**（人做，agent 不改凭据）：设置面板「IM 桥 → 添加账号 → QQ」填 AppID + AppSecret（存 localstore \`QQ_<ID>_APPID|SECRET\`）。个人主体还要在开放平台把对方 QQ 号加为「开发体验用户」；群里要群主把机器人拉进群。
- **入站范围**：单聊消息、群里 @机器人消息（\`c2c\` / \`group\`）；按 message id 去重；频道（guild）本期不接。
- **群发言人归属**：群消息正文首行会带 \`（QQ 群成员：<群昵称> · member_openid=<id> · <群内角色>）\`；昵称缺失时只给 member_openid。机器人的消息一律丢弃（全量模式下不自激）。
- **入站附件**：图片/文件/视频会下载落盘成媒体项；语音用 QQ 服务端 ASR 转写（\`asr_refer_text\`）并进正文，无转写时走降级提示。
- **群全量消息**：官方另有 \`GROUP_MESSAGE_CREATE\`（与 @ 事件同一个 intent，已订阅）——群主在手机 QQ 机器人资料页开启「接收所有消息」后，群里**每条**消息都会进来并各自触发一轮，噪音与成本会显著上升；不开则只有 @机器人 的消息进来。
- **查看最近群消息（\`recent\`）**：\`im-bridge qq recent --user "group:<group_openid>" [--limit N]\`（默认 20 条，1~100）。数据源 = 官方网关事件流（\`GROUP_AT_MESSAGE_CREATE\` 与全量模式 \`GROUP_MESSAGE_CREATE\`），按账号＋群记在 \`_tmp/qq-group-recent/\`（重启不丢）。⚠️ 官方平台**没有**历史消息查询接口——只有机器人连接期间收到的消息；群里未开启「接收所有消息」时只会出现 @机器人 的消息。单聊不支持（报 \`RECENT_FAILED\`，不返回空数组假装没有消息）。
- **群上下文提示**：来自 QQ 群的每条入站消息末尾会附一行 \`im-bridge qq recent …\` 命令提示（\`serenity_bash commands: [...]\`），让轨迹先看本群最近消息再决定怎么回。
- **群成员列表**：官方 \`GET /v2/groups/{group_openid}/members\` 当前标注「内邀接入中」，未对普通机器人开放；机器人只能从消息里看到发言人的 member_openid/群昵称，拿不到完整名单，也没有 QQ 号。

## 三·补二、飞书渠道（官方飞书机器人）

- 发送时渠道填 \`feishu\`：\`im-bridge feishu send --user "ou_<open_id>" --text "…"\`（单聊）或 \`--user "group:<chat_id>"\`（群聊）；长文本/多行用 \`--text-file <容器内路径>\`。\`send-file\` 本期**不支持**（如实返回 \`ACTION_UNSUPPORTED\`）。
- **文本形态**：飞书 \`text\` 消息支持换行、不渲染 Markdown；出站会把 Markdown 转成纯文本并保留换行（不是压成单行）。每轮回复形态提示会按渠道给 \`Reply form (Feishu)\`。
- \`user\` 的形状：单聊 \`ou_<open_id>\`（飞书 open_id 原生前缀，与旧配置/别名兼容）；群聊 \`group:<chat_id>\`（通常 \`oc_\` 开头，出站按 \`receive_id_type=chat_id\`）。别名表里值形状不符（例如微信 id）会让该别名在飞书通道解析失败（\`ALIAS_UNKNOWN\`）。
- **群消息**：群聊事件的 \`userId\` 是 \`group:<chat_id>\`（路由指向"这个群"），正文首行带 \`（飞书群成员：open_id=<发送者>\）\`；机器人/应用自己发出的事件丢弃；按 \`message_id\` 去重（超时重推只处理一次）。
- **入站范围**：单聊消息、群里 @ 机器人消息（\`im.message.receive_v1\` 事件，长连接模式）。只解析 \`text\` 类型消息；图片/富文本/文件等非文本消息本期不解析（当作"有消息无文本"忽略；要发图/文件暂请用 QQ）。
- **账号怎么配**（人做，agent 不改凭据）：设置面板「IM 桥 → 添加账号 → 飞书」填 App ID + App Secret（存 localstore \`FEISHU_<ID>_APPID|SECRET\`），填好即可用。添加时**自动检查必要权限**并当场提示；每个飞书账号行有「检查权限」按钮，补权限/发布版本后可重查。
- **必要权限（应用身份权限，缺一即提示）**：
  · \`im:message.p2p_msg:readonly\`（读取用户发给机器人的单聊消息）
  · \`im:message.group_at_msg:readonly\`（接收群聊中 @ 机器人消息事件）
  · \`im:message:send_as_bot\`（以应用的身份发消息；\`im:message\` 或 \`im:message:send\` 任一亦可）
  另需在开放平台「事件与回调」订阅 \`im.message.receive_v1\` 并选「使用长连接接收事件」，且**权限/事件变更后要创建并发布应用版本**才生效；「已申请但未获租户授权」的还需企业管理员授权。检查用的是官方 \`GET /open-apis/application/v6/scopes\`（无需额外权限）。
- **对方 id 从哪来**：\`im-bridge feishu contacts\` 的 \`userId\` 就是上面形状；记录在 \`AGENT_SESSIONS/_im-logs/feishu/\`（需配 \`im.hook\`；未配时 contacts 无来源）。也可以先用 \`*\` 通配兜底，收到第一条后按记录补精确 id。

## 四、🆕 给本容器新建一条「IM 桥集成」轨迹（完整配方）

想让某个 CCC 从 IM（微信 / QQ / 飞书）收消息、由一条**专线轨迹**负责回复时，照这个顺序做。

### 第 0 步：先看账号与总开关（账号/凭据是**人**做的）

读 \`.opencode/serenity.json\` 的 \`im\` 段（没有 \`im\` 段就看旧的 \`weixin\` 段）：

- \`enabled: true\`（总开关；不是 true 则入站不会投递、出站也会报桥未启用 / \`NO_ACCOUNT\`）
- \`accounts[]\` 里至少有一条 \`enabled !== false\`、\`channel\` 是 \`"weixin"\` / \`"qq"\` / \`"feishu"\` 的账号
- 凭据是否已绑（微信 \`WEIXIN_<ID>_TOKEN\`；QQ \`QQ_<ID>_APPID|SECRET\`；飞书 \`FEISHU_<ID>_APPID|SECRET\`，只在 localstore）

账号与凭据只能由人在设置面板「IM 桥」添加（微信扫码 / QQ 填 AppID+AppSecret / 飞书填 AppID+AppSecret）——agent 不改凭据。
本 CCC 还没有账号 ⇒ 先告诉 owner 要加哪个渠道的账号，等账号就绪再做后面的路由。

### 第 1 步：新建轨迹

在 \`serenity_bash\` 里运行（create 是用户意图驱动的：owner/人明确要建才建）：

    trajectory create --id <code> --desc <desc> [--name <显示名>] [--goal <一句话目标>]

- \`--id\` 就是**轨迹编码**，旧路由表 \`im.routes[].trajectory\` 写的就是它（绑定按轨迹目录定位，不用写编码）：\`[A-Za-z0-9._-]\`、≤64、不以中文/\`--\` 开头、不能与活跃轨迹重码。
- 例：\`trajectory create --id im-wired --desc im-bridge --name "IM 桥接线" --goal "承接 IM 消息并用 im-bridge 回复"\`
- 生成目录 \`AGENT_SESSIONS/<YYYY-MM-DD>--<code>--<desc>/\`，内含 \`SESSION.md\`。
- 当前会话**没有绑定任何轨迹**时，create 会自动激活这条新轨迹；当前已绑定别的轨迹时只建不抢——用 \`trajectory use <code>\` 切过去，或 \`trajectory send-now --target <code> --message "<话>"\` 先让它跑一轮。

### 第 2 步：给它写章程 \`PROMPT.md\`（必须写明「回复走 im-bridge」）

在该轨迹目录下写 \`PROMPT.md\`（保存即生效，只对绑定它的会话可见）。没有它轨迹不会报错，但也不会知道必须调 \`im-bridge\` —— 用户会收不到回复。最小可用模板：

    # 轨迹提示词 · <code>（IM 桥接线）

    ## 一、我是谁
    我承接 IM 桥路由到本轨迹的消息（渠道：<weixin|qq|feishu>），代表本容器与对方对话。

    ## 二、每轮工作方式
    1. 读消息，必要时使用容器工具处理。
    2. 回复必须用 \`serenity_bash\` 运行 \`im-bridge <渠道> send\`（或 \`send-file\`）：
    每轮用户消息末尾的 ${IM_MANUAL_OUTPUT_MARKER} 标记已填好 channel/account/user，
       把 --text 换成回复内容即可。
    3. 本轮结束前确认最后一次调用是成功的 im-bridge：不发 = 用户一个字都收不到；
       桥不会替你转发最终文本（未发送会被打回，最多 2 次，之后用户收不到任何消息）。

普通轨迹不需要 \`trajectory.yaml\`；若这条轨迹要做成「轨迹约束」（有 \`trajectory.yaml\`，旧 \`trajectory.json\` 仍读），其 \`tools\` 白名单里**必须包含 \`serenity_bash\`**，且 \`commands\` 白名单（若收窄）必须包含 \`im-bridge\`（或具体动作）；否则路由点名了它也会被拒（见 \`admin config docs trajectory-constraint\` / \`trajectory-self\`）。

### 第 3 步：把账号写进轨迹声明 \`trajectory.yaml\` 的 \`im.account\`

在 \`AGENT_SESSIONS/<轨迹目录>/trajectory.yaml\` 写：

    im:
      account: qq-1

旧形态仍读：在轨迹目录新建 \`im-account\` 文件，一行写账号 id（yaml 字段优先）。

- 账号 id = \`.opencode/serenity.json\` 的 \`im.accounts[].accountId\`（\`im-bridge <渠道> status\` 的 \`accounts[].accountId\` 同源）。
- 1:1：一个账号只绑一条轨迹；多条轨迹绑同一账号 ⇒ 冲突、不投递。
- 账户本身怎么加（凭据/开关）仍由人做（第 0 步）。

旧做法（向前兼容，仍可用）：用文件编辑工具**读→改→写** \`.opencode/serenity.json\`（保留同段其它键），在 \`im.routes\` 里加一行：

    { "im": {
        "enabled": true,
        "accounts": [ { "accountId": "qq-1", "channel": "qq", "enabled": true } ],
        "routes": [
          { "user": "c2c:<openid>", "trajectory": "<code>" },
          { "user": "*", "trajectory": "<code>" }
        ] } }

- \`user\` = **对方在该渠道内的 id**（不是账号 id，也不是别名）：
  · 微信：形如 \`xxx@im.wechat\`
  · QQ：\`c2c:<openid>\`（单聊）或 \`group:<group_openid>\`（群聊）
- 还不知道对方 id ⇒ 先用 \`"*"\` 兜底（任何未精确命中的对端都进这条轨迹）；第一条消息落地后，用 \`im-bridge <渠道> contacts\`（或看 \`_im-logs/<channel>/\`）拿到真实 id，再补精确行。
- \`trajectory\` 必须写**已存在的轨迹编码**；写错/指向不存在 ⇒ 消息不投递（有留痕但不送达），也不会报错。
- 匹配规则：精确匹配优先，其次 \`*\`；同一 \`user\` 多条时**第一条生效**。
- 改完无需重启（每轮重读配置）。总开关 \`im.enabled\` 必须是 \`true\`，不然桥根本不起。

### 第 4 步：验证（三步）

1. 让**这条新轨迹**进入一轮（\`trajectory use <code>\`，或 \`trajectory send-now --target <code> --message "自检"\`，或等第一条入站消息——入站会自动为它建载体并投递）。
2. 在它里面运行 \`im-bridge <weixin|qq|feishu> status\`：
   - \`bindings[]\`（或旧 \`routes[]\`）里你那行 \`targetExists: true\`（\`false\` = 轨迹编码写错）；\`accountExists: true\`
   - \`enabled: true\`，\`accounts[]\` 里有启用且已绑定的账号
3. 出站测试：\`im-bridge <渠道> send --user "<id|别名>" --text "在线测试"\` 成功返回 = 出站通；让对方发一条消息 = 入站通；新轨迹按章程回一条 = 闭环。

⚠️ \`im-bridge\` 命令是**轨迹级受限**的：只有声明了 \`trajectory.yaml\` 的 \`im.account\`（或旧 \`im-account\` 绑定文件 / 旧 \`im.routes[].trajectory\` 点名）的轨迹才能运行它（否则 \`COMMAND_DENIED\`）。当前轨迹没被点名不是故障；写绑定，或切到已接线的轨迹里自检。

排"收到了但没人回"：看目标轨迹的 PROMPT.md 是否要求调 \`im-bridge\`；看 \`status\` 的 \`accounts[].lastError\`；看 \`AGENT_SESSIONS/_im-logs/<channel>/\`（需配 \`im.hook\`）。

### 第 5 步：常见坑

- 只建了轨迹没写 \`im.account\`（或旧绑定文件）/路由 ⇒ 入站未命中不投递，轨迹也跑不了 \`im-bridge\`。
- 路由 \`user\` 写的是 QQ 号 / 微信号 / 别名 ⇒ 不会命中（必须是渠道对端 id，或 \`*\`）。
- \`im.enabled\` 忘开 / 账号没绑凭据 ⇒ 桥不起，消息收不到。
- 轨迹约束的 \`tools\` 白名单漏了 \`serenity_bash\`／\`commands\` 白名单漏了 \`im-bridge\` ⇒ 即使路由点名了也无法运行。
- 一个 CCC 通常**只留一条接线轨迹**（owner 的约定：只有接线轨迹对 owner 说话，其余轨迹找它）；共用一条 \`*\` 兜底，不要每条轨迹都自称接线人。

## 五、多账号 / 多渠道

一个 CCC 绑多个账号是常态（owner 2026-10-22：「一个 CCC 绑定多个账户很常见」）。

- **账号**在 \`im.accounts[]\`，每条自带 \`channel\`（缺省 \`weixin\`）
- **路由是通道无关的**（\`user → trajectory\`）；同一轨迹可以被多个渠道的对端指向
- \`contacts\` 的每条带 \`accountIds\`（该对端被哪些账号收过）——**多账号靠它区分**
- 发消息时可用 \`account\` 参数指定用哪个账号（缺省：第一个启用且已绑定的）

## 六、聊天记录落在哪

\`\`\`
AGENT_SESSIONS/_im-logs/<channel>/<YYYY-MM-DD>.jsonl
\`\`\`

- 按**渠道**分目录（\`weixin\` / \`qq\` / \`feishu\`），按**本地自然天**分文件，逐行 JSON 追加
- 老路径 \`AGENT_SESSIONS/_weixin-logs/\` 是**同一族的前代**（2026-10-22 之前的微信记录）；
  读侧**两个都认**，⛔ 但**只往新路径写**
- 每条事件带 \`channel\` 字段 ⇒ 各渠道事件不会混进别的渠道目录（目录名不说谎）
- 媒体的持久副本在 \`_im-logs/<channel>/media/<日期>/\`

⚠️ **记录归 CCC**（\`im.hook\` 指向本容器的脚本），ACC 不认识存储格式 —— 这层分离是有意的。

## 七、出错时

工具返回**稳定错误码 + 可行动提示**，常见的：

| 码 | 意思 | 怎么改 |
|---|---|---|
| \`CHANNEL_NOT_CONFIGURED\` | 本 CCC 没启用该渠道 | 看提示里的**那一半**（总开关 vs 缺账号，两者改法不同） |
| \`ALIAS_UNKNOWN\` | \`user\` 既不是已配别名、也不是合法的裸 id | 先 \`action=users\` 看别名，或用 \`contacts\` 拿裸 id |
| \`ACTION_UNSUPPORTED\` | 该渠道没实现这个动作 | 换动作；⛔ 不要重试 |
| \`RECENT_FAILED\` | \`recent\` 失败（不是 QQ 群 / 账号解析失败） | 用 \`group:<group_openid>\`；单聊没有历史接口 |
| \`FILE_ESCAPE\` | \`file\` 跑出了 CCC 根 | 用容器内相对路径 |

## 八、边界（明确不做）

- ⛔ 跨 CCC 发送（只作用于本容器）
- ⛔ 修改配置（\`contacts\` 只读；加路由 = \`trajectory.yaml\` 的 \`im.account\`（旧 \`im-account\` 绑定文件仍读），或旧 \`im.routes\`；账号与凭据由人在面板配）
- ⛔ 判断"对方读没读"——记录只证明**已发出**
`
