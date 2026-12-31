/**
 * tools/email-docs.ts — 「email-bridge 怎么用、怎么配路由」手册正文。
 *
 * 只描述已实现的能力；指针从读者真正打开的入口（email-bridge / admin config docs）发出。
 */

import { EMAIL_MANUAL_OUTPUT_MARKER } from '../email/marker.js'

export const EMAIL_BRIDGE_GUIDE = `# 邮件桥（email-bridge）—— 怎么用、怎么配、怎么查

## 一、它是什么

ACC 持有标准邮箱协议（IMAP/SMTP）与全局账号；各 CCC 的轨迹只通过 \`serenity_bash\` 命令
\`email-bridge\` 收发邮件。账号与凭据只在 **ACC 全局配置**（plugin Config 的 \`email\` 段），
CCC 不配账号、不碰凭据。设置面板「全局设置 → 邮箱桥（ACC 全局）」直接配置全局账号与凭据；
「按 CCC 设置 → 邮箱桥（本 CCC）」显示账号状态、可测试连接，并编辑本 CCC 的开关与 hook。
收件路由不在面板配置：**轨迹声明 \`trajectory.yaml\` 的 \`email.account\`**（账号 id）就是路由
（旧形态仍读：轨迹目录里的 \`email-account\` 绑定文件，yaml 字段优先）。

- 收件：ACC 按账号轮询 IMAP（默认 60s，只读 \`BODY.PEEK\`），解析后按路由投递到指定 CCC 的指定轨迹
- 发件：轨迹主动运行 \`email-bridge send\`（桥**不会**替你自动回复）
- 记录：CCC 可配 \`email.hook\` 脚本，incoming/outgoing 事件 JSON 经 stdin 传入

## 二、七个动作

| 动作 | 用途 | 关键参数 |
|---|---|---|
| \`send\` | 发一封邮件 | \`--to\`（必填，可多次/逗号）＋\`--body\`（必填）＋可选 \`--cc\` \`--bcc\` \`--subject\` \`--attach\` \`--in-reply-to\` \`--references\` \`--account\` |
| \`list\` | 列邮件摘要（只读） | \`--folder\` \`--limit\` \`--since\` \`--from\` \`--subject\` \`--unread\` \`--json\` \`--account\` |
| \`read\` | 读一封邮件（纯文本正文＋附件清单） | \`<uid>\` \`--folder\` \`--full\` \`--save-attachments <relDir>\` \`--json\` \`--account\` |
| \`search\` | 服务端 IMAP SEARCH | \`"<query>"\` \`--folder\` \`--account\` |
| \`folders\` | 列文件夹 | \`--account\` |
| \`status\` | 账号健康＋本 CCC 可用账号＋绑定/路由（含 \`targetExists\`）＋游标＋\`lastError\` | \`--json\` |
| \`contacts\` | 与本 CCC 有过邮件往来的地址（含 \`unrouted\` / \`orphanRoutes\` / \`sources\`） | \`--account\` |

返回形状：成功 \`{ ok: true, action, detail }\`；失败 \`{ ok: false, code, error, remediation? }\`。
稳定错误码：\`EMAIL_NOT_CONFIGURED\` / \`ACCOUNT_UNKNOWN\` / \`ACCOUNT_NOT_BOUND\` / \`ACCOUNT_FORBIDDEN\` /
\`ACTION_UNKNOWN\` / \`RECIPIENT_REQUIRED\` / \`TEXT_REQUIRED\` / \`FILE_ESCAPE\` / \`FILE_NOT_FOUND\` /
\`FILE_TOO_LARGE\` / \`UID_NOT_FOUND\` / \`SEND_FAILED\` / \`IMAP_FAILED\`。

## 三、账号与凭据（在 Serenity 面板配置）

ACC 全局 plugin Config 的 \`email\` 段（设置面板「全局设置 → 邮箱桥（ACC 全局）」可编辑：
总开关、轮询间隔、账号增删改；下例为等价 YAML 形态）：

    serenity-hooks:
      email:
        enabled: true
        pollIntervalSec: 60
        accounts:
          - accountId: qq-main
            address: 604516675@qq.com
            name: 宁静号
            enabled: true
            imap: { host: imap.qq.com, port: 993, security: tls }
            smtp: { host: smtp.qq.com, port: 465, security: tls }
            auth: { kind: password, username: 604516675@qq.com, password: "<16位授权码>" }
            folders: [INBOX]
            allowCccs: ["*"]
            markRead: false

- \`auth.kind=password\`：QQ 用 16 位授权码（不是登录密码）；也可用 OAuth2（\`kind: oauth2\`，需 \`clientId\`/\`refreshToken\`/\`tokenEndpoint\`）。
- \`allowCccs\`：账号级授权名单（CCC 名或绝对路径；缺省 \`["*"]\`）。不在名单内的 CCC 不能发、其路由也不命中该账号。
- \`status\` 只回 \`bound\` 布尔，不回凭据值；凭据不进日志与错误文案。

## 四、收件路由：\`trajectory.yaml\` 的 \`email.account\`（旧 \`email-account\` 绑定文件仍读，账号 1:1）

**新形态（推荐，声明即配置）**：在轨迹目录的 \`trajectory.yaml\` 里写 \`email.account\` 为**邮箱账号 id**（如 \`qq-main\`）：

    email:
      account: qq-main

**旧形态仍读（向前兼容）**：轨迹目录放 \`email-account\`，第一行有效内容写邮箱账号 id；yaml 字段优先于旧文件。

- 文件形态的解析：空行与 \`#\` 开头的行跳过；第一条有效行 = 账号 id；多余的写行会被告警（只认第一条）。
- 1:1：一个账号至多绑一条轨迹；多轨迹绑同一账号 ⇒ **冲突**：不投递、响亮日志、不推进游标。
- 生效前提：本 CCC \`.opencode/serenity.json\` 的 \`email.enabled: true\` 且该账号 \`allowCccs\` 允许本 CCC。
- 命中 \`email.account\`（或旧绑定文件）即由绑定决定目标（优先于机器级 \`email.subscriptions\` 与旧 CCC 级 \`email.routes\`）。

**旧形态（向前兼容）**：\`.opencode/serenity.json\` 的 \`email\` 段（\`routes\` 与 \`hook\`）在没有 \`email.account\` / 旧绑定文件时仍然生效：

    {
      "email": {
        "enabled": true,
        "routes": [
          { "account": "qq-main", "from": "boss@example.com", "trajectory": "S142" },
          { "from": "*@example.com", "to": "604516675@qq.com", "trajectory": "mail-triage" },
          { "from": "*", "trajectory": "mail-triage" }
        ],
        "hook": "scripts/email-hook.ts"
      }
    }

- \`enabled\`：本 CCC 是否启用邮件桥（缺省 false）；为 false 时 \`email-bridge\` 不可调。
- \`routes[]\`：每行必须有 \`trajectory\`，且至少一个匹配条件（\`account\`/\`from\`/\`to\`/\`subject\`）；
  所有指定条件为 AND。\`from\` 支持精确地址、\`*@domain\`、\`*\`。
- 路由优先级：**机器级 \`email.subscriptions\` 优先**（配置顺序第一条命中即生效）→ CCC 级 routes
  按特异度打分（\`from\` 精确 4 / \`*@domain\` 2 / \`*\` 1；\`account\`/\`to\`/\`subject\` 每个 +1）。
  最高分多行且目标不同 ⇒ **冲突**：不投递、响亮日志、\`status\` 可见、不推进游标。
- \`status\` 的 \`bindings[]\` 列出 \`email.account\` / 旧绑定文件解析出的绑定（\`accountExists\` / \`targetExists\`），\`routes[]\` 列出旧路由表。
- \`hook\`：相对 CCC 根的脚本路径；入站投递成功 / 出站发送成功后 spawn，事件 JSON 单行经 stdin 传入。

## 五、给本容器新建一条「邮件桥集成」轨迹（完整配方）

### 第 0 步：先看账号与总开关（账号/凭据是人做的）

- ACC 全局 \`email.enabled: true\`，且至少一个账号 \`enabled\` 且 \`bound\`（凭据齐）且 \`allowCccs\` 允许本 CCC。
- 本 CCC \`.opencode/serenity.json\` 的 \`email.enabled: true\`。
- 不知道有没有：运行 \`email-bridge status\`（在被点名的轨迹里）或看设置面板「邮箱桥」。

### 第 1 步：新建轨迹

    trajectory create --id <code> --desc <desc> [--name <显示名>] [--goal <一句话目标>]

### 第 2 步：给它写章程 \`PROMPT.md\`（必须写明「回复走 email-bridge」）

在该轨迹目录下写 \`PROMPT.md\`，最小模板：

    # 轨迹提示词 · <code>（邮件桥接线）

    ## 一、我是谁
    我承接邮件桥路由到本轨迹的邮件，代表本容器与发件人通信。

    ## 二、每轮工作方式
    1. 读邮件（入站消息已带 From/To/Subject/正文/附件路径）。
    2. 回复必须用 \`serenity_bash\` 运行 \`email-bridge send\`：
       每轮入站消息末尾的 ${EMAIL_MANUAL_OUTPUT_MARKER} 标记已填好 account/to/subject/in-reply-to，
       把 --body 换成回复内容即可。
    3. 桥不会替你转发最终文本：不发 = 对方收不到。

### 第 3 步：把账号写进轨迹声明 \`trajectory.yaml\` 的 \`email.account\`

在 \`AGENT_SESSIONS/<轨迹目录>/trajectory.yaml\` 写（同时本 CCC \`email.enabled: true\`）：

    email:
      account: qq-main

旧形态仍读：在轨迹目录新建 \`email-account\` 文件，一行写邮箱账号 id（yaml 字段优先）。

- 账号 id = ACC 全局 \`email.accounts[].accountId\`（\`email-bridge status\` 的 \`accounts[].accountId\` 同源）。
- 1:1：一个邮箱账号只绑一条轨迹；多条轨迹绑同一账号 ⇒ 冲突（不投递、不推进游标）。

旧做法（向前兼容，仍可用）：在 \`email.routes\` 里加一行：

    { "email": {
        "enabled": true,
        "routes": [ { "from": "*", "trajectory": "<code>" } ]
      } }

- \`trajectory\` 必须写**已存在的轨迹编码**；写错/指向不存在 ⇒ 不投递、响亮报错、不推进游标（修好后自动补投）。
- 改完无需重启（每轮/每轮询重读配置）。

### 第 4 步：验证（三步）

1. 让这条新轨迹进入一轮（\`trajectory use <code>\` 或 \`trajectory send-now --target <code> --message "自检"\`）。
2. 在它里面运行 \`email-bridge status\`：\`bindings[]\`（或旧 \`routes[]\`）里你那行 \`targetExists: true\`、\`accountExists: true\`，\`enabled: true\`，账号 \`bound: true\`。
3. 出站测试：\`email-bridge send --to "<地址>" --subject "测试" --body "在线测试"\` 成功返回 = 出站通；
   让对方发一封 = 入站通；新轨迹按章程回一条 = 闭环。

## 六、入站消息与回复标记

入站投递到轨迹的文本形如：

    [serenity:email-inbound]
    From: Boss <boss@example.com>
    To: 604516675@qq.com
    Subject: 发票
    Date: …
    Message-ID: <abc@mail.example>
    Account: qq-main

    <正文纯文本（超 32KB 截断）>

    附件：a.pdf (1.2 MB) → _tmp/email-inbound/<hash>/a.pdf

    ${EMAIL_MANUAL_OUTPUT_MARKER}
    email-bridge send --account qq-main --to "boss@example.com" --subject "Re: 发票" --body "<reply>" --in-reply-to "<abc@mail.example>"

- 首版**不做**「未发送则打回」的闸门；是否回复由轨迹判断（通知类邮件可以不回）。
- 附件落在**目标 CCC** 的 \`_tmp/email-inbound/<hash>/\`；单文件 20MB、单封合计 50MB，超限在正文注明。

## 七、出错时

| 码 | 意思 | 怎么改 |
|---|---|---|
| \`EMAIL_NOT_CONFIGURED\` | ACC 全局 email 未启用/无账号，或本 CCC 未启用 | 看设置面板「邮箱桥」与本 CCC \`email.enabled\` |
| \`ACCOUNT_UNKNOWN\` | \`--account\` 写错 | 看 \`status\` 的 \`accounts[]\` |
| \`ACCOUNT_FORBIDDEN\` | 账号 \`allowCccs\` 不含本 CCC，或账号被停用 | 在账号的 \`allowCccs\` 加本 CCC |
| \`ACCOUNT_NOT_BOUND\` | 账号没有凭据 | 在 ACC plugin Config 的 \`email.accounts[].auth\` 填凭据 |
| \`IMAP_FAILED\` / \`SEND_FAILED\` | 连接/认证/发送失败 | 看 \`status\` 的 \`lastError\`；确认授权码/网络/端口 |
| \`FILE_ESCAPE\` | 附件或保存目录跑出 CCC 根 | 用容器内相对路径 |
| \`UID_NOT_FOUND\` | 该 UID 在文件夹里不存在 | 先 \`list\` 拿 UID |

排「收到但没投递」：看 \`status\` 的 \`bindings[]\`/\`routes[]\` 的 \`targetExists\`、\`email.routes\` 条件、\`allowCccs\`、
ACC 日志里的 \`unrouted\`/\`conflict\`/\`target-missing\`；\`contacts\` 可看往来地址与 \`unrouted\`。

## 八、边界（明确不做）

- ⛔ 跨 CCC 发送（只作用于本容器）
- ⛔ Web 邮箱/通用邮件客户端 UI（面板只做账号、开关与 hook 配置；路由走 \`trajectory.yaml\` 的 \`email.account\`，旧 \`email-account\` 绑定文件仍读）
- ⛔ 自动回复/兜底转发（出站只来自轨迹主动调用）
- ⛔ 标记已读/删除/移动/归档（默认只读 \`BODY.PEEK\`；\`markRead\` 是账号级可选开关）
- ⛔ PGP/S/MIME、Exchange/EWS、CalDAV、HTML 渲染（HTML 一律转纯文本）
- ⛔ IMAP IDLE 长连接（首版轮询；留作后续优化）
`
