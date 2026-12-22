# email-bridge — ACC 级标准邮箱客户端与 CCC 邮件桥（设计稿 v0.1）

- 日期：2026-12-21
- 状态：已实现（v1.166.1-dev.4：P0 配置/协议层、P1 email-bridge 命令、P2 入站链路、P3 面板与本 CCC 路由编辑；v1.166.1-dev.6：设置面板「全局设置 → 邮箱桥（ACC 全局）」直接配置全局账号与凭据 —— `email` 段 schema 标 `.volatile()`，经 host `configForms.set('email', …)` 写回 plugin Config；v1.166.1-dev.7：收件路由改为轨迹目录 `email-account` 绑定文件优先，旧 `email.routes` 向前兼容，面板去路由表）
- 需求来源：owner 2026-12-21 19:41 ——「ACC 级邮箱客户端，使用标准邮箱协议，ACC 全局配置好邮箱收发即可；各个 CCC 通过我们自定的协议和外部通信，通过类似 im-bridge 的 email-bridge 进行收发，邮箱收件要有 hook 能 hook 到指定轨迹」
- 先例锚点：`docs/human-channel-plan.md`（机器级账号/订阅/主控）、`docs/im-bridge-redesign.md` 与 `src/im/`（im-bridge 动作协议、`im.hook`、`im-bridge status/contacts`、出站标记）、`docs/weixin-message-hook-design.md`（hook 事件 stdin JSON）、CCC 侧 `.opencode/skills/home-mail/`（标准协议实测坑：QQ 登录前 `ID`、`BODY.PEEK`、MIME 边界折行等）

## 一、一句话

ACC 持有标准邮箱协议（IMAP/SMTP）与全局账号；CCC 的轨迹只通过 `serenity_bash` 命令 `email-bridge`（我们的动作协议）收发邮件；收件由 ACC 轮询解析后按路由规则投递到指定 CCC 的指定轨迹（可另挂 CCC 级事件 hook 脚本落盘）。

## 二、需求分解与边界

### 2.1 必须做到

1. **ACC 全局配置邮箱收发**：邮箱账号（地址、IMAP/SMTP 端点、认证）在 ACC 全局配置一份，CCC 不配账号、不碰凭据。
2. **标准邮箱协议**：收走 IMAP4rev1（TLS/STARTTLS，`BODY.PEEK` 只读，UID 增量），发走 SMTP（TLS/STARTTLS，MIME 组装、附件、`In-Reply-To`/`References` 线程头）；认证支持密码/授权码与 OAuth2（XOAUTH2）。
3. **CCC 通过自定义协议通信**：轨迹只认 `email-bridge` 命令的动作词汇（send / list / read / search / folders / status / contacts）与事件 JSON 形状，不接触 IMAP/SMTP 细节。
4. **收件 hook 到指定轨迹**：ACC 轮询到的新邮件，按 CCC 级路由规则（以及可选的机器级订阅表）匹配后，作为一轮消息投递到指定轨迹的当前载体；投递消息带回复标记与预填好的 `email-bridge send` 回复命令。CCC 还可挂 `email.hook` 脚本把事件 JSON 落盘（同 `im.hook` 形态）。
5. **不丢消息**：UIDVALIDITY+UID 游标持久化；去重标记只在投递成功后写入；投递失败不推进游标、下一轮重试。
6. **可观测**：`status` 显示账号健康、本 CCC 可用账号、路由（含 `targetExists`）、冲突、游标与 `lastError`；跳过/失败都有日志与 journal 记录。

### 2.2 刻意不做

- 不做 Web 邮箱/通用邮件客户端 UI；面板只做账号与路由配置。
- 不做跨 CCC 发送：`email-bridge` 只作用于当前 CCC（跨轨迹经 `send-now`）。
- 不做自动回复/兜底转发：桥不替轨迹说最后一句（同 IM 桥 D238，出站只来自轨迹主动调用）。
- 不做邮件写操作（标记已读/删除/移动/归档）；收件默认只读，`markRead` 仅作账号级可选开关。
- 不做 PGP/S/MIME、Exchange/EWS、CalDAV；不做 HTML 渲染，正文 HTML 一律转纯文本。
- 不做群发/模板/营销；不替代 CCC 侧 `home-mail` MSM（存量共存，后续再议迁移）。
- 不实现 IMAP IDLE 长连接（首版轮询；留作 P4 优化）。

## 三、总体架构

```
┌──────────────────────── ACC（dsh-serenity-hooks，一个 dsh 宿主一份）────────────────────────────┐
│ 全局配置（plugin Config 的 email 段，面板可编辑）                                                 │
│   enabled / pollIntervalSec / accounts[] / subscriptions[]                                       │
│                                                                                                  │
│ src/email/                                                                                       │
│  accounts.ts   全局账号读取 + 凭据解析 + allowCccs 判定                                            │
│  imap.ts       IMAP4rev1 客户端（CAPABILITY/ID/LOGIN/XOAUTH2/SELECT/UID SEARCH/UID FETCH/LIST）     │
│  smtp.ts       SMTP 客户端（TLS/STARTTLS、AUTH、MIME 组装、In-Reply-To/References）                │
│  mime.ts       RFC 5322/2045/2047 编解码（multipart、base64/QP、header 解码、HTML→text、附件）      │
│  oauth2.ts     OAuth2 设备码/refresh（auth.kind=oauth2；可选）                                     │
│  state.ts      游标/去重/journal 持久化（~/.dsh/serenity-email-state.json）                       │
│  poller.ts     每账号一个收件轮询循环（UIDVALIDITY+UID 游标、去重、退避重试）                        │
│  route.ts      CCC 级 email.routes 读取 + 匹配（特异度打分、冲突检测）                              │
│  hook.ts       CCC hook 脚本事件（incoming/outgoing JSON 经 stdin，旁路容忍）                      │
│  inbound.ts    入站主流程：解析 → 自回环过滤 → 路由 → 投递轨迹 → hook 事件 → 推进游标               │
│  bridge.ts     email-bridge 动作实现（send/list/read/search/folders/status/contacts）              │
│  marker.ts     [serenity:email-manual-output] + 预填回复命令提示                                   │
│                                                                                                  │
│ 工具面 src/tools/email-bridge.ts（serenity_bash 原生命令）                                          │
│ 手册   src/tools/email-docs.ts（admin config docs email-bridge）                                  │
└──────────────────────────────────────────────────────────────────────────────────────────────────┘
        ▲ 人配全局账号                 ▲ 收件：IMAP 轮询                      ▼ 投递：轨迹消息 / hook 事件
        │                              │                                         │
┌───────┴──────────── CCC（每个容器）─────────────────────────────────────────────────────────────────┐
│ .opencode/serenity.json 的 email 段：enabled / routes[] / hook                                    │
│ 轨迹：收到入站消息 → 用 serenity_bash 的 email-bridge 查询/回复；CCC 自有 email.hook 脚本落盘        │
└──────────────────────────────────────────────────────────────────────────────────────────────────┘
```

### 与 im-bridge 的对照

| 维度 | im-bridge | email-bridge |
|---|---|---|
| 账号配置 | CCC 级 `im.accounts`（凭据在 CCC localstore）；可选机器级 `humanChannel` | **ACC 全局** `email.accounts`（凭据在账号行）；CCC 不配账号 |
| 渠道/账号 | `channel` 第一位置参数 + `--account` | 单渠道（email）；`--account` 选全局账号（缺省 = 第一个允许且启用的账号） |
| 入站 | 长连接（iLink 轮询 / QQ SDK） | IMAP 轮询（缺省 60s；IDLE 留作后续） |
| 路由 | CCC `im.routes`（user → trajectory）+ 机器级 `humanChannel.subscriptions` | CCC `email.routes`（account/from/to/subject → trajectory）+ 可选机器级 `email.subscriptions` |
| 出站 | `im-bridge <channel> send/send-file`，轨迹主动调用 | `email-bridge send`，轨迹主动调用（无自动回复） |
| 记录 hook | CCC `im.hook` 脚本（incoming/outgoing JSON stdin） | CCC `email.hook` 脚本（同形态，字段按邮件） |
| 附件 | 落盘 `_tmp/weixin-inbound/...` | 落盘 `_tmp/email-inbound/<hash>/<file>` |
| 去重/游标 | message id 去重（QQ 先标 seen 的历史坑） | UIDVALIDITY+UID 游标持久化，投递成功后才推进 |

## 四、配置模型

### 4.1 ACC 全局（plugin Config 的 `email` 段）

落点：与 `humanChannel` 同处——插件 Config（宿主 `serenity-hooks` 命名空间，一个 dsh 进程一份）。读侧在 `surface/settings.ts` 增加 `email` 成员，经唯一入口 `readSimpleSettings().email`（归一规则同 `humanChannelSettingsFromConfig`）。凭据放账号行（同 `humanChannel.accounts[].token` 先例；见 §13 未决 1）。

```ts
export interface EmailSettings {
  enabled: boolean                 // 总开关，缺省 false（未开零资源占用）
  pollIntervalSec: number          // 轮询间隔，缺省 60，最小 15
  accounts: EmailAccountSettings[]
  subscriptions: EmailSubscriptionSettings[]   // 可选，机器级路由（优先于 CCC 级 routes）
}

export interface EmailAccountSettings {
  accountId: string                // 全局唯一键，如 qq-main / outlook
  address: string                  // 发件人/收件地址；From 恒等于它
  name?: string                    // 显示名（可选）
  enabled: boolean                 // 缺省 true
  imap: { host: string; port: number; security: 'tls' | 'starttls' | 'none' }
  smtp: { host: string; port: number; security: 'tls' | 'starttls' | 'none' }
  auth:
    | { kind: 'password'; username: string; password: string }          // QQ 用 16 位授权码，不是登录密码
    | { kind: 'oauth2'; username: string; clientId: string; refreshToken: string; tokenEndpoint?: string; scope?: string }
  folders: string[]                // 收件文件夹，缺省 ['INBOX']
  allowCccs: string[]              // 允许使用此账号的 CCC 名（`.serenity` 首行）或绝对路径；缺省 ['*']
  markRead: boolean                // 缺省 false（只读 BODY.PEEK）
  maxAttachmentMB?: number         // 单封附件上限，缺省 20
}

export interface EmailSubscriptionSettings {
  account?: string                 // 账号 id；缺省任意
  from?: string                    // 精确地址 / *@domain / *
  to?: string                      // 匹配 To/Cc/Delivered-To 中任一地址（精确）
  subject?: string                 // 子串（不区分大小写）
  ccc: string                      // 目标 CCC 别名或绝对路径
  trajectory: string               // 目标轨迹编码
}
```

示例（`~/.dsh/settings.yaml` 的 `serenity-hooks:` 段或部署 cordis.yml）：

```yaml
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
```

### 4.2 CCC 级（`.opencode/serenity.json` 的 `email` 段）

```json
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
```

- `enabled`：本 CCC 是否启用邮件桥（缺省 false）。为 false 时：不收件、不投递、`email-bridge` 不可见/不可调。
- `routes[]`：收件路由（= hook 到轨迹的规则）。每行必须有 `trajectory`，且至少有一个匹配条件字段（`account`/`from`/`to`/`subject`）；`from: "*"` 即通配兜底。所有指定的条件字段为 AND 关系。
- `hook`：可选，相对 CCC 根的脚本路径；ACC 在入站投递成功 / 出站发送成功后 spawn，事件 JSON 单行经 stdin 传入（执行器同 `im/hook.ts`：bun 优先/node 兜底、15s 超时、失败仅日志、不阻断主流程）。
- **CCC 不配账号与凭据**：全局 `email.accounts` 是唯一账号真相源；CCC 只声明自己接收/回复的路由与 hook。

### 4.3 收件路由规则（hook 到指定轨迹）

解析顺序（确定性）：

1. **机器级 `email.subscriptions`**（若配置）：按配置顺序，第一条所有指定字段都命中的行生效 → 直接得到 `(ccc, trajectory)`。显式中央表优先，命中即终止。
2. **CCC 级 `email.routes`**（未命中订阅时）：扫描所有 `email.enabled === true` 的 CCC，检查每行；对每个命中行计算特异度：
   - `from` 精确地址 = 4；`from` 为 `*@domain` = 2；`from` 为 `*` = 1；
   - `account` / `to` / `subject` 每个被指定且命中 +1。
   取最高分；最高分唯一 → 投递到该行目标；最高分多行且目标不同 → **冲突**：不投递 + 响亮日志 + `status` 列出冲突；同目标多行 → 正常投递。无命中 → 不投递，journal 记 `unrouted`（静默档：留痕）。
3. 目标不存在（CCC 找不到 / 该 CCC 内无此轨迹编码）→ 响亮报错，不投递；不推进游标（配置修好后下一轮自动补投），错误日志限频（每小时一条）。

匹配细则：地址比较不区分大小写；`to` 对 To/Cc/Delivered-To 中任一地址做精确匹配；`subject` 做不区分大小写子串匹配；`account` 为全局 `accountId`。

### 4.4 凭据与权限

- 凭据只在 ACC 全局配置账号行；不进日志、不进错误文案、不进工具回显（`status` 只回 `bound: true/false`）。
- `allowCccs`：账号级授权名单（缺省 `['*']`）；不在名单内的 CCC 不能发、其路由也不能命中该账号。
- 发送 From 恒等于账号 `address`；不提供 `--from` 参数（伪装地址会被 SPF/DMARC 拒信或降级）。
- 附件路径只允许 CCC 根内相对路径（同 im-bridge 的 `readCccFile` 守卫）。
- 收件默认只读（`BODY.PEEK`，不改 flag）；不删除、不移动。

## 五、email-bridge 协议（CCC ↔ ACC 的自定义协议）

`email-bridge` 是 `serenity_bash` 原生命令（与 im-bridge 同面；不是独立工具）。调用形态：

```
email-bridge <action> [--account <id>] [flags...]
```

### 5.1 动作表（v1）

| 动作 | 用途 | 关键参数 |
|---|---|---|
| `send` | 发一封邮件 | `--to <addr>`（必填，可多次或逗号分隔）、`--cc`、`--bcc`（可多次）、`--subject <s>`、`--body <text>`（必填）、`--attach <relpath>`（可多次，CCC 根内）、`--in-reply-to <messageId>`、`--references <id,id>`、`--account <id>` |
| `list` | 列邮件摘要（只读） | `--folder INBOX`、`--limit 20`、`--since <ISO>`、`--from <addr>`、`--subject <text>`、`--unread`、`--json`、`--account <id>` |
| `read` | 读一封邮件（纯文本正文 + 附件清单） | `<uid>`、`--folder INBOX`、`--full`、`--save-attachments <relDir>`、`--json`、`--account <id>` |
| `search` | 服务端 IMAP SEARCH | `"<query>"`（一个整查询串）、`--folder INBOX`、`--account <id>` |
| `folders` | 列文件夹 | `--account <id>` |
| `status` | 账号健康 + 本 CCC 可用账号 + 路由（含 `targetExists`）+ 冲突 + 游标 + `lastError` | `--json` |
| `contacts` | 与本 CCC 有过邮件往来的地址（含 `unrouted` / `orphanRoutes` / `sources`） | `--account <id>` |

返回形状（与 im-bridge 同款）：

```
成功: { ok: true, action, detail: <JSON> }
失败: { ok: false, code, error, remediation? }
```

稳定错误码：`EMAIL_NOT_CONFIGURED`、`ACCOUNT_UNKNOWN`、`ACCOUNT_NOT_BOUND`、`ACCOUNT_FORBIDDEN`、`ACTION_UNKNOWN`、`ACTION_UNSUPPORTED`、`RECIPIENT_REQUIRED`、`TEXT_REQUIRED`、`FILE_ESCAPE`、`FILE_NOT_FOUND`、`FILE_TOO_LARGE`、`UID_NOT_FOUND`、`SEND_FAILED`、`IMAP_FAILED`。每个都带可行动 remediation（例如 `ACCOUNT_FORBIDDEN` 提示该账号的 `allowCccs`）。

### 5.2 事件 JSON（CCC `email.hook` 的 stdin 载荷）

incoming（收件投递成功后触发）：

```json
{
  "event": "incoming",
  "ts": 1797840000000,
  "cccRoot": "<ccc-root>",
  "channel": "email",
  "accountId": "qq-main",
  "address": "604516675@qq.com",
  "userId": "boss@example.com",
  "sessionId": "session-…",
  "trajectory": "S142",
  "message": {
    "messageId": "<abc@mail.example>",
    "inReplyTo": "<prev@mail.example>",
    "references": ["<prev@mail.example>"],
    "subject": "发票",
    "from": "boss@example.com",
    "to": ["604516675@qq.com"],
    "cc": [],
    "date": "2026-12-21T19:00:00+08:00",
    "text": "正文纯文本（截断至 32KB）",
    "attachments": [
      { "name": "a.pdf", "size": 1234, "relPath": "_tmp/email-inbound/<hash>/a.pdf" }
    ]
  }
}
```

outgoing（SMTP 接受后触发）：

```json
{
  "event": "outgoing",
  "ts": 1797840000000,
  "cccRoot": "<ccc-root>",
  "channel": "email",
  "accountId": "qq-main",
  "address": "604516675@qq.com",
  "userId": "boss@example.com",
  "sessionId": "session-…",
  "trajectory": "S142",
  "message": {
    "messageId": "<uuid@qq.com>",
    "subject": "Re: 发票",
    "to": ["boss@example.com"],
    "cc": [],
    "bcc": [],
    "inReplyTo": "<abc@mail.example>",
    "text": "…",
    "attachments": [{ "name": "b.pdf", "size": 2345 }]
  }
}
```

约定：`userId` 对 incoming = 发件人地址，对 outgoing = 主收件人（第一个 To）；全部收件人见 `message.to/cc`；事件不含任何凭据；`sessionId` = 本次投递/发送所用载体 id（无载体时为派生值 `skiff-email-<轨迹编码>`）。

### 5.3 入站投递消息（注入轨迹的一轮内容）与回复标记

```
[serenity:email-inbound]
From: Boss <boss@example.com>
To: 604516675@qq.com
Subject: 发票
Date: 2026-12-21T19:00:00+08:00
Message-ID: <abc@mail.example>
Account: qq-main

<正文纯文本（截断至 32KB，超出注明）>

附件：a.pdf (1.2 MB) → _tmp/email-inbound/<hash>/a.pdf

[serenity:email-manual-output]
email-bridge send --account qq-main --to boss@example.com --subject "Re: 发票" --body "<reply>" --in-reply-to <abc@mail.example>
```

- 标记 `[serenity:email-manual-output]` 与 IM 的 `[serenity:im-manual-output]` 同义：桥不自动回复，回复必须由轨迹主动调用 `email-bridge send`；预填命令把 account/to/subject/in-reply-to 都填好，轨迹只需替换 `--body`。
- 首版**不做**「未发送则打回」的闸门（email 有不少只是通知/查询，不必每条都回）；是否加闸门留给真机观察后决定。

### 5.4 出站 MIME 与线程头

- `From: <账号 name> <address>`；`To`/`Cc`/`Bcc`；`Subject`（非 ASCII 按 RFC 2047 编码）；`Date`；`Message-ID: <uuid@地址域名>`（本地生成，便于记录与线程）。
- `--in-reply-to` → `In-Reply-To` 头；`--references`（缺省由 `inReplyTo` 补齐）→ `References` 头。
- `X-Serenity-Origin: ccc=<ccc 名>;trajectory=<轨迹编码>;account=<accountId>`（用于入站自回环识别与溯源）。
- 正文 `text/plain; charset=utf-8`；附件 `multipart/mixed` base64；单封附件上限缺省 20 MB（SMTP 常见 25 MB 限制下留余量）。

## 六、收件链路（poller → 指定轨迹）

1. **装配**：插件 apply 时按全局 `email.accounts` 启动每账号一个 poller（`syncEmailPollers(ctx)`；配置变化/会话事件重扫热生效；账号停用即停循环；同账号单实例，防止重复轮询）。
2. **连接**：IMAP4rev1；TLS 993 或 STARTTLS 143；认证 `LOGIN`（密码/授权码）或 `AUTHENTICATE XOAUTH2`（oauth2，token 过期自动 refresh）。**QQ/163 登录前先发 `ID`**（不发会静默挂起超时，home-mail 实测）；`ID` 失败不阻断登录。
3. **选文件夹**：对 `folders`（缺省 `['INBOX']`）逐个 `EXAMINE`（只读）或 `SELECT`（仅 `markRead: true` 时）。检查 `UIDVALIDITY`：变化 ⇒ 响亮日志 + 游标重置为当前最大 UID（不重放整箱）+ journal 记 `uidvalidity-reset`。
4. **取新件**：`UID SEARCH UID <lastUid+1>:*`（不 `FETCH 1:*`，避免大邮箱超时），逐封 `UID FETCH ... (UID INTERNALDATE RFC822.SIZE BODY.PEEK[HEADER.FIELDS (...)] BODY.PEEK[])`；不改变已读/删除/移动。
5. **解析**（`mime.ts`）：header 解码（RFC 2047）、multipart 树（边界折行）、base64/QP、正文取 text/plain（无则 HTML→text）、附件抽取；解析失败 → journal 记 `unparsed` 并推进游标（避免毒件循环），响亮日志。
6. **去重**：`sha256(Message-ID)` 在 `processed` 集合中 → 跳过并推进游标；无 Message-ID 时用 `uidValidity:uid` 作键。
7. **自回环过滤**：From 属于任一全局账号地址，或带 `X-Serenity-Origin` 且属本系统 → journal 记 `self-skip`，推进游标。
8. **路由**：按 §4.3 解析目标 `(ccc, trajectory)`。未命中 → journal `unrouted` + 推进游标 + 日志；冲突或目标缺失 → journal 记对应 `outcome` + 不投递 + 响亮日志 + **不推进游标**（属配置错误：限频重试，配置修好后自动补投，见 §九）。
9. **投递**：
   - 载体：沿绑定真相源取该轨迹当前载体（同 IM 的 `carrierSessionIdForIm` 逻辑）；无载体时用派生值 `skiff-email-<轨迹编码>` 并触发首次创建；同一会话投递段加锁（只锁投递，不等整轮，同 IM「不排队」语义）。
   - 附件落盘 `_tmp/email-inbound/<sha256(messageId) 前 16 位>/<净化文件名>`；单文件上限 20 MB、单封合计 50 MB；超限 → 降级说明（不静默丢弃）。
   - 组装 §5.3 文本，`deliverToTrajectory(agent, text)`：在跑 ⇒ `steer`；空闲 ⇒ `followup`。`how === 'none'` 视为投递失败（记录、不推进游标、下轮重试）——**不学 IM 只打一行日志**。
   - 投递成功后：触发 CCC `email.hook`（incoming 事件，旁路 fire-and-forget）；推进游标 `lastUid = max(processed uid)`；写 state。
10. **轮询间隔**：正常 `pollIntervalSec`（缺省 60s）；连接/认证错误指数退避（上限 10 分钟），`status` 显示 `lastError`，恢复后自动续跑。

## 七、发件链路（email-bridge send）

1. **预检**（`serenity_bash` service 层）：命令只对邮件接线轨迹可见/可调——本 CCC `email.enabled === true` 且本会话所属轨迹编码出现在 `email.routes[].trajectory` 中（`isEmailWiredTrajectory`，同 im-bridge 的 fail-closed 判据）；不满足 → `EMAIL_NOT_CONFIGURED` / 命令不可见。
2. **账号解析**：`--account` 指定，缺省 = 第一个 `enabled` 且 `allowCccs` 允许本 CCC 的全局账号；不允许/不存在/未绑凭据 → 对应错误码。
3. **参数校验**：`--to` 必填；`--body` 必填；`--subject` 缺省 `(无主题)`；附件必须在 CCC 根内且单封合计 ≤ 20 MB。
4. **组装 MIME**（§5.4）→ **SMTP 发送**（465 隐式 TLS / 587 STARTTLS；AUTH LOGIN/PLAIN 或 XOAUTH2）。
5. **成功后**：journal 记 `outgoing`；触发 CCC `email.hook` outgoing 事件（旁路）；返回 `{ ok: true, detail: { accountId, messageId, to, subject } }`。
6. **失败**：返回稳定错误码 + remediation；不触发 hook；不写成功记录。

## 八、状态与持久化

`~/.dsh/serenity-email-state.json`（ACC 机器级；原子写 temp+rename；权限 0600）：

```json
{
  "accounts": {
    "qq-main": {
      "folders": {
        "INBOX": { "uidValidity": "1234567890", "lastUid": 14981, "lastPollAt": 1797840000000 }
      },
      "lastError": null,
      "lastErrorAt": null
    }
  },
  "processed": ["sha256:<…>"],
  "journal": [
    { "ts": 1797840000000, "direction": "incoming", "outcome": "delivered",
      "accountId": "qq-main", "ccc": "home-serenity", "trajectory": "S142",
      "peer": "boss@example.com", "subject": "发票", "messageId": "<abc@mail.example>", "uid": 14981 }
  ]
}
```

- `processed`：最近 5000 条去重键（FIFO 淘汰）。
- `journal`：最近 2000 条元数据（不存正文）；`outcome` 枚举：`delivered` / `unrouted` / `conflict` / `target-missing` / `self-skip` / `unparsed` / `uidvalidity-reset` / `send-ok` / `send-failed`。
- `contacts` 动作从 journal 按本 CCC 过滤（peer 地址、最近时间、条数），并与当前 routes 对账输出 `contacts` / `unrouted` / `orphanRoutes` / `sources`（同 im-bridge `contacts` 的三行语义）。
- 正文不落 ACC 状态；CCC 若要持久化邮件原文，由自己的 `email.hook` 脚本写入（建议 `AGENT_SESSIONS/_email-logs/<account>/<YYYY-MM-DD>.jsonl`，同 `_im-logs` 约定；ACC 不绑定存储）。

## 九、失败形态与可观测性（吸取 IM 教训）

| 形态 | 处置 |
|---|---|
| 未命中路由 | 不投递；journal `unrouted` + 日志（留痕）；推进游标 |
| 路由冲突（同特异度多目标） | 不投递；响亮日志 + `status` 冲突列表；不推进游标（配置修正后补投，日志限频） |
| 目标 CCC/轨迹不存在 | 不投递；响亮报错；不推进游标（修好后补投，日志限频） |
| 投递 `how === 'none'` / 异常 | 记失败；不推进游标；下轮重试（IM 只打日志的坑不再重演） |
| 去重 | 只在投递成功后写入 `processed`（不学 QQ 的 seen 先于投递） |
| 连接/认证失败 | `status.lastError` + 指数退避；不丢游标 |
| 解析失败（毒件） | journal `unparsed` + 日志；推进游标（不循环） |
| 自回环 | 出站 `X-Serenity-Origin` + 自身地址过滤；journal `self-skip` |
| 凭据泄露面 | 错误/日志/status 不打印 password/token；status 只回 `bound` 布尔 |
| 凭据缺失 | `ACCOUNT_NOT_BOUND` + remediation（面板填凭据） |

## 十、与 home-mail 的关系

- `home-mail`（CCC 侧 MSM：`mail-imap`/`mail-smtp`/`mail-oauth2`）继续可用：CCC 直连 IMAP/SMTP，凭据在 CCC localstore。
- `email-bridge`（ACC 侧）：全局账号、CCC 不碰凭据、收件自动 hook 到轨迹。两者并存，不互改。
- 迁移路线（后续决定）：把 home-mail 的账号值一次性填入 ACC 全局 `email.accounts`（QQ：`QQ_MAIL_USER`/`QQ_MAIL_AUTH_CODE`；Outlook：OAuth2 token）；之后 CCC 侧收发可改调 `email-bridge`，home-mail 的 `mail-imap`/`mail-smtp` 再议退役。首版不读 CCC localstore，不自动迁移。

## 十一、面板、说明与系统提示词

- **设置面板「邮箱桥」区块**（机器级，同 IM 桥编辑器形态）：总开关、轮询间隔、账号列表（地址、IMAP/SMTP 主机端口与安全方式、认证方式与凭据（写保护，只回 bound）、启用、allowCccs）；「测试连接」只做 IMAP 登录/NOOP 与 SMTP 握手，不发信。
- **CCC 级**：`.opencode/serenity.json` 的 `email.routes` / `hook` 由 CCC 自己写（同 `im.routes` 配方）；`email-bridge status` 显示每条路由 `targetExists` 与冲突。
- **手册**：`admin config docs email-bridge`（`src/tools/email-docs.ts`）：怎么配全局账号、怎么建接线轨迹、怎么写 `PROMPT.md`（回复必须调 `email-bridge send`）、怎么查对方地址（`contacts`）、排障（未投递/冲突/lastError）。
- **系统提示词**：`email-bridge` 作为 registry 新条目自动进入 `=== Serenity Core Tools ===` 块（usage + summary），不手改块内容。
- **配置文档**：`admin config docs config` 的段表加 `email` 段说明。

## 十二、实施阶段

- **P0 配置与协议层**：`index.ts` Config 增 `email` schema；`surface/settings.ts` 增 `emailSettingsFromConfig` / `readSimpleSettings().email`；`src/email/{accounts,imap,smtp,mime,oauth2}.ts`；单测用本地 fake IMAP/SMTP（node:net）或注入 transport；变异检验。
- **P1 email-bridge 命令**：`src/email/bridge.ts`（send/list/read/search/folders/status/contacts）+ `src/tools/email-bridge.ts` 能力壳 + `serenity-bash` registry 条目 + `service.ts` 预检 `isEmailWiredTrajectory` + `src/tools/email-docs.ts` 手册；测试。
- **P2 入站链路**：`state.ts` + `poller.ts` + `route.ts` + `hook.ts` + `marker.ts` + `inbound.ts`；复用 `deliverToTrajectory` 与载体解析；测试：游标推进/不推进、去重、失败重试、路由特异度与冲突、自回环、hook 事件。
- **P3 面板与真机验收**：账号/路由编辑器、测试连接；QQ 邮箱真机闭环（发一封 → 收件 → hook 到指定轨迹 → 轨迹用 `email-bridge send` 回复 → 对方收到）；文档、CHANGELOG、deploy/health/verify-installed。
- **P4（可选）**：IMAP IDLE 长连接；OAuth2 设备码面板流程；附件下载动作；未回复打回闸门。

## 十三、未决项与已取默认（请 owner 过目）

1. **凭据落点**：默认放 plugin Config 的 `email.accounts[].auth`（同 `humanChannel.accounts[].token` 先例，面板可写、status 只回布尔）。备选：放 `~/.dsh/serenity-hooks.json`（0600）用 `credentialKey` 引用。
2. **路由优先级**：默认「机器级 `subscriptions` 优先 → CCC 级 `routes` 按特异度打分；最高分多目标冲突 → 不投递并响亮报错」。备选：按 CCC 列表顺序先到先得。
3. **发送确认**：默认与 im-bridge 一致，轨迹主动调用即发送，不设 `--confirm` 硬闸。备选：加 `--confirm` 硬闸。
4. **收件只读**：默认 `BODY.PEEK` 不改已读/不删；账号级 `markRead` 可选（默认关）。
5. **轮询 vs IDLE**：默认 60s 轮询（简单、重启自愈）；IDLE 留作 P4 优化。

## 十四、改版记录（2026-12-22 · owner 令「路由走轨迹目录绑定文件」）

owner 令：路由表太复杂；实践上 IM/邮箱账号与轨迹是 1:1，把账号写进轨迹目录的文件即可；旧配置向前兼容；面板不再配路由表；「文件即配置」是好的设计哲学。

- **绑定文件**：`AGENT_SESSIONS/<轨迹目录>/im-account`（一行账号 id，如 `wechat-1`）与
  `AGENT_SESSIONS/<轨迹目录>/email-account`（一行邮箱账号 id，如 `qq-main`）；空行与 `#` 注释跳过，
  首条有效行为账号 id，多余有效行告警。核心模块 `src/trajectory/account-binding.ts`。
- **优先级**：绑定文件 > 旧配置。邮箱：绑定文件 → 机器级 `email.subscriptions` → CCC 级 `email.routes`
  按特异度打分（§4.3 打分规则仍在，只作旧形态回退）。IM：绑定文件 → 旧 `im.routes`（user → trajectory）。
- **冲突**：多轨迹绑同一账号（或跨 CCC 多绑定）⇒ `conflict`：响亮日志、不投递、邮箱不推进游标。
- **落地范围**：`isImWiredTrajectory`/`isEmailWiredTrajectory` 加绑定判据（绑定账号须存在且启用）；
  `status`/`contacts` 增 `bindings[]` 与绑定优先的 `route`；面板去掉路由表编辑器（只读列出绑定，
  保留旧 routes 回显）；`save-ccc` 未提供 `routes` 时保留存量旧 routes（不抹）。
- **迁移**：新版本部署后再给轨迹写绑定文件；旧 `routes` 可保留（新绑定优先），确认后由 CCC 自行删除。
