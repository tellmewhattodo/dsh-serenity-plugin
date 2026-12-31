/**
 * trajectory-constraint-admin.ts — 轨迹约束面逻辑层（公开入口 = `container_admin` 的 `role` 域）
 *
 * 三动作分工（用户拍板 2026-08-28，2026-10-19 重做后语义不变）：guide 定义教程 ／
 * validate 校验 ／ list 摘要 ／ apply 显式应用确认。
 *
 * ## 🔴 2026-10-19 重做后，本文件的**数据源变了**
 *
 * 旧：读 `.opencode/serenity.json` 的 `轨迹约束.roles`（容器级配置表）。
 * 新：读**轨迹目录里的 `trajectory-constraint.json`**（owner：「目录下拥有 `trajectory-constraint.json` 的认知轨迹自动是一个 轨迹约束」）。
 * ⇒ `constraintCount` 的语义 = **本 CCC 有几条 轨迹约束轨迹**；"角色名"这个概念没有了，只有**轨迹编码**。
 *
 * 归属（D23）不变：ACC 提供机制（教程 + 校验 + 列表），**约束内容归 CCC**（写进 `trajectory-constraint.json`）。
 */

import { readdirSync } from 'node:fs'
import type { JsonValue } from '../kernel/json.js'
import { loadSerenityConfig, resolveInside } from '../kernel/ccc.js'
import { parseTrajectoryCode, sessionsRoot } from '../trajectory/core.js'
import { constraintSystemPromptSource, resolveConstraintSystemPrompt, TRAJECTORY_CONSTRAINT_HINT } from '../trajectory/policy/rules.js'
import { listTrajectoryConstraints, TRAJECTORY_CONSTRAINT_FILENAME } from '../trajectory/policy/profile.js'
import { TRAJECTORY_FILENAME, TRAJECTORY_LEGACY_FILENAMES } from '../trajectory/policy/files.js'
import { validateTrajectoryDeclarations } from '../trajectory/declaration-ops.js'
import { hasTrajectoryPrompt, TRAJECTORY_PROMPT_FILENAME } from '../trajectory/prompt.js'
import { loadMsmEntries } from './msm/service.js'
import { checkCommandWhitelistEntry } from './serenity-bash/plan.js'

/**
 * 轨迹约束 定义教程：**只讲「限制面」**（约束面 / 双白名单 / 纪律参与项 / 路由）。
 *
 * 🔴 2026-10-20 拆分（owner 裁 Q2）：本章原先同时承载「描述自己」与「限制自己」。
 * 两者读者与前提不同 —— **描述自己是所有轨迹的常态，限制自己才是特例** ——
 * 故「章程 / 常驻 / 三个载体」已移入 `config docs trajectory-self`。
 * ⛔ **本文件不再重复那份内容**（一个内容一个正文入口，v1.75.0 指针纪律）。
 */
export const TRAJECTORY_CONSTRAINT_GUIDE = `═══ 轨迹约束 Guide（限制面；2026-10-20 split）═══

**A 轨迹约束 IS a cognitive trajectory — the one whose directory contains a declaration.** 
That is the whole rule. No role table, no name registry: put the file there and the trajectory
becomes a 轨迹约束; delete it and it goes back to being an ordinary trajectory (takes effect at once).

  🔴 **声明正本 = \`trajectory.yaml\`（双轨期 \`trajectory.json\` 是它的旧镜像，仍读）。**
  读优先级：\`trajectory.yaml\` → \`trajectory.json\` → \`trajectory-constraint.json\` → \`skiff.json\`
  （后三个是旧名族，向后兼容、仍读）。写（\`writeDeclaration\`，原子写）落 \`trajectory.yaml\`，
  并同步旧镜像：\`trajectory.json\`（yaml 去掉 \`name\`/\`im\`/\`email\` 后的内容，旧版 ACC 仍能读）、
  \`name.md\`（有 \`name\` 时）、\`im-account\` / \`email-account\`（有 \`im.account\` / \`email.account\` 时）、
  \`cro-host-binding\`（仅在该文件本就存在时刷新）。
  单值字段读优先级：yaml \`name\` ＞ \`name.md\`；\`im.account\` ＞ \`im-account\` 文件；
  \`email.account\` ＞ \`email-account\` 文件；\`cro.host\` ＞ \`cro-host-binding\` 文件。

⚠️ **本章只讲"限制自己"。** 想写章程（PROMPT.md）或声明常驻（resident）?
   → \`admin config docs trajectory-self\`（那是**所有轨迹**都用得上的自述手册）。

  AGENT_SESSIONS/<YYYY-MM-DD--<code>--<desc>>/
    ├─ SESSION.md      ← its persistent body (this IS the workspace — nothing is auto-created)
    ├─ PROMPT.md       ← its charter (see trajectory-self; NOT copied here)
    ├─ trajectory.yaml   ← its declaration (primary; this file is what makes it a 轨迹约束)
    ├─ trajectory.json   ← legacy mirror of the same declaration during the dual-track period (still READ)
    └─ cro-rule.ts       ← optional CRO rule (spawned as a pure function, never imported)

  The older names ${TRAJECTORY_LEGACY_FILENAMES.map((n) => `\`${n}\``).join(' / ')} and their
  predecessor \`${TRAJECTORY_FILENAME}\` are still READ (the family is checked in that order) —
  writing goes to \`trajectory.yaml\`, and the legacy files are refreshed as mirrors.

── trajectory.yaml schema（限制面部分）──
  tools: [read, grep, serenity_bash]        # optional; **不写 = 不收窄**。显式 [] = 全隐藏（除 skill）
  msms: [msm-a, msm-b]                      # optional; **不写 = 不收窄**。显式 [] 或非空 = register/deregister 拒
  writes: [AGENT_SESSIONS/<我的目录>/]      # optional; **不写 = 不收窄**。显式 [] = 一个写都落不下
  commands: [ls, tree, info]                # optional; serenity_bash 命令级白名单（v1.154.0）。不写 = 不收窄；显式 [] = 除 help 外全拒
  resident: { serves: "..." }               # optional; 对外用途自述（见 trajectory-self 章）
  cro: { host: "<machine name>" }           # optional: which machine may run this trajectory's CRO program
  prompt: { injection: replace, replaces: [metaphor, cce] }  # optional; 注入面（见下）
  name: "我的显示名"                          # optional; 取代 name.md 首行（旧 name.md 仍读）
  im: { account: "qq-1" }                   # optional; IM 路由账号（旧 im-account 文件仍读）
  email: { account: "qq-main" }             # optional; 邮件路由账号（旧 email-account 文件仍读）
  relay: { peers: [peer-1] }                # optional; relay peer 绑定（relay bind/unbind 写这里）
  systemPrompt: "..."                       # legacy; 兼容期仍读，推荐用 PROMPT.md
  systemPromptFile: "..."                   # legacy; 兼容期仍读，推荐用 PROMPT.md

  ⚠️ **未知键会报错**（validate / 读时告警）：上面没列的顶层键一律视为写错。

  ⚠️ 两个键**已退役（2026-12-31，owner 裁「无用的配置不保留」）**：\`model\` —— 不再支持指定轨迹模型，
     载体恒用宿主默认模型；\`cognitiveTrajectory\` —— 三项纪律恒参与，无区分力。写进文件也不读出。

── 声明管理：validate / migrate / sweep（2026-12-31 新增，trajectory 命令）──
  trajectory validate [<dir|code>]
      校验轨迹声明：yaml / 旧 json 的 schema 问题（未知键、类型、三态、writes 围栏、
      prompt 枚举、relay.peers 形状、name 长度）＋ yaml↔旧镜像 drift（trajectory.json /
      name.md / im-account / email-account / cro-host-binding 不一致）＋ 解析失败。
      省略目标 = 全部活跃轨迹；\`ok:false\` 表示有问题。
      \`admin config validate\` 也汇总这些声明问题（每条形如 \`declaration <dir>: ...\`）。
  trajectory migrate [<dir|code>] [--all] [--dry-run]
      把旧 JSON 声明迁成 \`trajectory.yaml\`（迁移即验证：normalize 前后约束面相等才落盘；
      幂等：已是 yaml 则 \`already-yaml\`；无声明文件 = \`no-declaration\` 跳过）。
      丢弃退役键：\`cognitiveTrajectory\`（全 true ≡ 缺省；含 false 则 blocked 待确认）、
      \`model\`（空串；非空 blocked 待确认）；\`uid\` 不在 schema（blocked）。
      吸收 \`name.md\` → \`name\`、\`im-account\` → \`im.account\`、\`email-account\` → \`email.account\`、
      \`cro-host-binding\` → \`cro.host\`。\`--all\` 与指定目标互斥。
  trajectory sweep [--dry-run]
      扫全部活跃轨迹目录，删已无读者无写者的遗留物：\`REBUILD-TODO.md\`（交接便签已改住
      \`LOG/LOG.md\`），以及没有 \`cro-rule.ts\` 时的 \`cro-state.json\` / \`cro-failure-notice.json\`；
      删除前把一行台账追加到 \`AGENT_SESSIONS/.legacy-sweep.jsonl\`（at/dir/file/size/sha256/ruleId）。
      \`TRAJECTORY-UID\` 只报告不删（有只读兼容读者）。有效轨迹一级文件精确名匹配、不递归、不跟软链；
      \`.bak-*\` / 归档区 / 其它文件永不自动删。\`--dry-run\` 只列将删、不落盘。
      同一规则也挂在唤醒调度器 60s tick 上（无命中零日志）。

  🔴 **\`prompt\` 是「替换面」，不属于上面的限制面**（2026-11-17 补写，此前只在代码里存在）：
     它决定**哪些 ACC 注入块被本轨迹自己的 PROMPT.md 取代**。
     · \`injection\`：\`"replace"\` = 用 PROMPT.md 整体取代 \`replaces\` 列出的那些块；
     · \`replaces\`：块名列表（例 \`["metaphor","cce"]\`）。
     🔴 **身份块（\`=== Serenity ACC ===\`）刻意不可替换** —— 那是容器的身份，换掉它就不再是同一个容器。
     判据与允许清单的唯一真相源 = \`trajectory/prompt-injection.ts\`（此处不重复抄）。

  🔴 **所有 key 都是可选的：不写 = 不设定 = 不影响默认行为**（owner 2026-10-20 裁决）。
     ⛔ **"没写" ≠ "写了空数组"**：\`"tools": []\` 是"我一个都不给"（除 \`skill\` 外全隐藏）；
        **不写 \`tools\`** 是"不收窄"。这两者在旧版被混成同一个意思，害人把自己锁死过。

  ⚠️ 提示词**不在这里**（新形态）：写 \`PROMPT.md\` 即可，**所有轨迹**都适用。
     旧字段 \`systemPromptFile\` / \`systemPrompt\` 属**兼容期**形态，仍在读、但不再推荐；
     两者同时存在时 \`PROMPT.md\` 让位规则见 \`trajectory/prompt.ts\`（此处不重复）。

  ⚠️ **只想声明常驻、不想限制自己**：只写 \`"resident"\` 字段，**tools/msms 一个都不要写**。
     ⇒ 不收窄任何工具面（见下方"两个默认"）。⛔ **不要**为了"空着"而写 \`"tools": []\` —— 那是全隐藏。

  🔴🔴 **register/deregister 按 \`msms\` 判，不按"文件在不在"判**（2026-11-19 修正，此前是实现与文档不符）：
     · **没写 \`msms\`** ⇒ 不收窄 ⇒ **\`admin msm register/deregister\` 放行**
       （此前它对**任何**带该文件的轨迹恒拒 —— 于是"只写 resident"这个本文件推荐的写法，
        静默附带了『注册权没了』这个代价，而文档一个字没提。butler 三次实测报出来的。）
     · **写了 \`msms\`（含显式 \`[]\`）** ⇒ 那条轨迹的 MSM 能力面已被声明收窄 ⇒ **拒**（原语义保留）。
     ⚠️ **反对面**：注册表是容器级共享结构，写坏会影响全体。但"恒拒"拦不住真正危险的写入
        （那条轨迹只要还有 \`write\` 就能直接改注册表文件），它只拦住了一个**正常且被文档推荐**的动作，
        且**没有任何读数**说出这件事。⇒ 判据：**收窄必须发生在被声明的维度上，⛔ 不能是"写了文件"的副作用。**

── Two whitelists: UNSET means unrestricted, EMPTY means nothing ──
  - **字段缺省（没写）** = **不收窄**（这条轨迹只放别的设定，比如只写 resident）
  - \`"tools": []\`（显式空数组）= **全隐藏**，除恒可用的 \`skill\`
  - \`tools\` + non-empty \`msms\` = pure-MSM trajectory (the usual knowledge-QA shape)
  - non-empty \`msms\` ⇒ \`serenity_bash\` is added automatically (its \`msm\` command is the only entry point for MSMs).
  - legacy tool names from before v1.158.0 (\`container_fs\`/\`cognitive_trajectory\`/\`container_git\`/\`container_admin\`/
    \`dashboard\`/\`msm\`/\`praxis\`/\`ontology\`/\`serenity-skill-creator\`/\`localstore\`) are mapped to \`serenity_bash\`
    when the whitelist is evaluated, because those 10 tools are no longer registered — the capability lives in
    \`serenity_bash\` and command-level narrowing belongs to \`commands\`.
  - anything outside a **declared** whitelist is invisible in the schema, not merely rejected at call time
  🔴 判据是**字段在不在**，不是**数组空不空**（D181）。旧版把两者混成"空 = 全拒"，
     于是「只想声明常驻」的人被静默锁死 —— 那是本仓实测踩过的坑（D179(b)）。

  🔴🔴 **管辖范围（2026-11-17 限定；2026-12-21 收敛为 1 个注册工具）**：
     \`tools\` 只管辖**本插件（ACC）贡献的工具**（当前注册面 = 常驻的唯一工具 \`serenity_bash\`；
     diagram／browser／im-bridge／email-bridge 等都是它的原生命令，命令粒度归 \`commands\`）。
     **宿主平台自带的工具恒可用、不受这份声明约束** —— 例：\`read\`/\`write\`/\`grep\`/\`glob\` 这类基础工具、
     \`todo_write\`、目标类（\`create_goal\`/\`get_goal\`/\`update_goal\`）、\`present\`、
     子代理类（\`subagent\`/\`subagent_fork\`/\`list_agents\`/\`interrupt_agent\`/\`send_message\`）、
     \`list_subagent_models\`。
     ⚠️ **不要把它读成"白名单外一切不可见"** —— 那句话只对 ACC 工具成立。
     ⇒ 要判"某个平台工具能不能给某条轨迹"，那是**宿主的能力面**，不是本文件的管辖面；
        真正的收紧办法是不给那条轨迹 \`subagent\` 之类的**宿主级配置**（属另一层裁决）。

── \`writes\`: the THIRD whitelist — the PATH dimension（owner 2026-10-20 令）──
  \`tools\` 管的是**工具名**，管不了"这个工具能写哪儿"：给了 \`write\` 之后，路径守卫只拦
  「逃出 CCC」与黑名单，**拦不住它去写别人的轨迹或 docs/**。\`writes\` 补的正是这一维。

  - **不写** ⇒ 不收窄（写权限 = 路径守卫那几条，与之前完全一致）
  - \`"writes": []\` ⇒ **一个写都落不下**（显式意图；只影响写，不影响读）
  - \`"writes": ["AGENT_SESSIONS/<我的目录>/", "_tmp/"]\` ⇒ 写类工具的**目标路径**必须落在这些前缀内
  - 条目可以是**相对 CCC 根**的路径，也可以是绝对路径；判定按"目标在这个目录之内（含自身）"
  - 只管**写类**工具（\`write\` / \`edit\` / \`serenity_bash\` 的写命令，如 \`touch\`/\`mkdir\`/\`rm\`/\`mv\`/\`cp\` 与 \`container_git commit\`/\`container_git push\`/\`trajectory create\`…），**读不受影响**
  - 越界拒绝时**会指名允许的前缀与当前目标**（D186：不许不出声；出声必须指对路）

  ⇒ 典型用法（两条 IM 轨迹）：给 \`write\`/\`edit\` 写自己的身体，同时把写面收窄到自己那一格：
     \`"tools": ["read","write","edit",...], "writes": ["AGENT_SESSIONS/<code 目录>/"]\`

── \`commands\`: the FOURTH whitelist — the COMMAND dimension（v1.154.0，owner Q2）──
  \`serenity_bash\` 合入更多能力后，\`tools\` 只剩"给不给这把壳"的粒度 ⇒ 能力粒度由 \`commands\` 承载。
  - **不写** ⇒ 不收窄（全部命令可用）
  - \`"commands": []\` ⇒ 除恒可用的 \`help\` 外全拒
  - \`"commands": ["ls","tree",...]\` ⇒ 只允许列出的 \`serenity_bash\` 命令；越权 ⇒ stderr \`COMMAND_DENIED\`（退出码 126）
  - 条目也可细到原生命令的子动作：\`"commands": ["browser shot", "browser list"]\` ⇒ 只放行那两个动作（写整条 \`"browser"\` = 放行全部动作；两者命中任一即可）
  - 只在给了 \`serenity_bash\` 工具的前提下有意义（没给工具本来就看不见它）
  - 合法命令名以 \`help\` 的同一张表为准（本处不抄第二份清单）

── toolAllocation: 按轨迹分配工具（CCC 级，⛔ 不写在这里）──
  \`tools\` 是「这条轨迹自己收窄」；**「某个工具只给某几条轨迹」**（分配/独占）是另一件事：
  写在 CCC 配置 \`.opencode/serenity.json\` 的 \`toolAllocation\`（键 = 轨迹编码或目录名，值 = 工具名数组）。
  表内工具只有列它的轨迹可见+可调；其它轨迹与未绑定会话隐藏+拒；表外工具照常。
  它适用于**任意工具名**——包括宿主／第三方插件注册的工具（如 \`computer_*\`），不限于本插件贡献的。
  ⛔ 不由轨迹自己写（那是容器的分配决定，机制在 ACC、内容在 CCC）。
  写法/校验/现值 → \`admin config docs config\` 的 toolAllocation 节 ＋ \`admin config validate\`
  （形状与轨迹存在性）/ \`admin config view\`。
  ⛔ 跨 CCC（别的 CCC 的会话／非 CCC 会话也要拦）⇒ 不是这里的事：插件配置（profile
  cordis.patch.yml）的 \`hostToolAllocation\`（机器级，键 \`<cccName>/<轨迹>\` 或裸 \`<轨迹>\`）。

── IM routing: user → trajectory code（微信 / QQ 同一张表；旧表）+ 新形态绑定字段 ──
  **新形态（推荐，2026-12-22，声明即配置）**：轨迹声明优先——\`trajectory.yaml\` 的 \`im.account\`
  （账号 id，如 \`qq-1\`）为 IM；\`email.account\` 同构为邮箱。旧文件 \`im-account\` / \`email-account\`
  仍读（yaml 字段优先）。账号与轨迹 1:1；绑定优先于旧表；多轨迹绑同一账号 ⇒ 冲突不投递。
  旧表（向前兼容）：\`im.routes\` = \`[{ "user": "<channel user id or *>", "trajectory": "<code>" }]\`（微信 / QQ 同一张表）；
  \`email.routes\` 同族。旧表里指向不存在轨迹码的 route is a hard error (the message is NOT delivered).
  A trajectory WITHOUT a declaration (\`trajectory.yaml\` or legacy \`trajectory.json\`) is still a legal target — it is just an ordinary trajectory.
  Full recipes ⇒ \`admin config docs im-bridge\` §四 / \`admin config docs email-bridge\` §五.

── Operating it ──
  Everything is read live: saving \`trajectory.yaml\` (or a legacy declaration file) takes effect on the next turn, no restart.
    (The prompt FILE hot-reloads by mtime; the declaration itself is re-read every turn.)
  After editing, run admin config apply for an explicit validation + confirmation pass.
  Skill loading is always available to 轨迹约束 sessions (skills are not whitelisted — they are read-only knowledge).

  写完之后怎么验 → admin config docs trajectory-self 的「写完之后怎么验」段（同一套判据，不复制）。`

/**
 * 校验 CCC 级按轨迹工具分配表（`toolAllocation`，owner 2026-12-17 令）。
 *
 * 校验目的与同文件其余条目一致：**静默不生效比报错更坏**——`readToolAllocation`
 * 对非法条目静默跳过，若无处点名，写错一个键就只表现为"分配没生效"。
 * 本函数只判**配置自洽**（形状＋键能否匹配到一条活跃轨迹），不判权限对错。
 */
export function validateToolAllocation(root: string): {
  ok: boolean
  issues: string[]
  allocation: Record<string, string[]>
} {
  const issues: string[] = []
  const allocation: Record<string, string[]> = {}
  const raw = (loadSerenityConfig(root) as { toolAllocation?: unknown }).toolAllocation
  if (raw === undefined) return { ok: true, issues, allocation }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    issues.push('toolAllocation must be an object mapping "<trajectory code or dir name>" -> [tool names]')
    return { ok: false, issues, allocation }
  }
  const active = activeTrajectoryIdentifiers(root)
  for (const [rawKey, value] of Object.entries(raw as Record<string, unknown>)) {
    const key = rawKey.trim()
    if (key === '') {
      issues.push('toolAllocation: an empty trajectory key is ignored')
      continue
    }
    if (!Array.isArray(value)) {
      issues.push(`toolAllocation["${key}"] must be an array of tool names — entry ignored`)
      continue
    }
    const tools: string[] = []
    for (const item of value) {
      if (typeof item !== 'string' || item.trim() === '') {
        issues.push(`toolAllocation["${key}"]: non-string or empty tool name ignored`)
        continue
      }
      tools.push(item.trim())
    }
    const deduped = [...new Set(tools)]
    allocation[key] = deduped
    if (deduped.length === 0) {
      issues.push(`toolAllocation["${key}"] is an empty list — no tool is allocated to it`)
    }
    if (!active.has(key)) {
      issues.push(
        `toolAllocation["${key}"] matches no active trajectory (code or dir name) — `
        + 'its allocated tools stay hidden from every session (fail-closed)',
      )
    }
  }
  return { ok: issues.length === 0, issues, allocation }
}

/** 活跃轨迹的两种标识（目录名 ＋ 编码）——`toolAllocation` 的 key 匹配面 */
function activeTrajectoryIdentifiers(root: string): Set<string> {
  const out = new Set<string>()
  try {
    for (const e of readdirSync(sessionsRoot(root), { withFileTypes: true })) {
      if (!e.isDirectory() || e.name.startsWith('_') || e.name.startsWith('.')) continue
      out.add(e.name)
      const code = parseTrajectoryCode(e.name)
      if (code !== null) out.add(code)
    }
  } catch {
    /* 没有 AGENT_SESSIONS/ ⇒ 无活跃轨迹（常态） */
  }
  return out
}

/** 校验当前 CCC 的 轨迹约束面：msms 均已注册 ／ 提示词非空 ／ toolAllocation 自洽 */
export function validateTrajectoryConstraint(root: string): JsonValue {
  const profiles = listTrajectoryConstraints(root)
  const issues: string[] = []
  const allocation = validateToolAllocation(root)
  issues.push(...allocation.issues)
  // 轨迹声明（trajectory.yaml / 旧 json）schema 与双轨 drift —— 全部活跃轨迹都查，不只约束轨迹
  for (const entry of validateTrajectoryDeclarations(root).issues) {
    for (const problem of entry.problems) issues.push(`declaration ${entry.dir}: ${problem}`)
  }
  if (profiles.length === 0) {
    return {
      ok: issues.length === 0,
      issues,
      constraintCount: 0,
      toolAllocation: allocation.allocation,
      note: `no 轨迹约束 trajectories in this CCC (no trajectory has ${TRAJECTORY_CONSTRAINT_FILENAME} — zero impact)`,
    }
  }
  const registered = new Set(loadMsmEntries(root).map((e) => e.name))
  for (const p of profiles) {
    // 提示词来源解析——**两条来源，任一非空即可**（v1.72.0 起）：
    //   ① 轨迹目录的 `PROMPT.md`（**新形态**：轨迹提示词，所有轨迹都适用）
    //   ② trajectory-constraint.json 的 `systemPromptFile` / `systemPrompt`（**兼容期**旧形态）
    //
    // 🔴 2026-10-19 修（T4）：旧判据只看② ⇒ 只写 `PROMPT.md` 的轨迹会被误报
    //    "system prompt is empty"。那是**读数器过时**，不是配置缺失。
    const hasTrajectoryPromptOrLegacy = hasTrajectoryPrompt(root, p.dirName) || (() => {
      try {
        return resolveConstraintSystemPrompt(root, p).trim() !== ''
      } catch (err) {
        issues.push(`trajectory "${p.code}": ${String((err as Error)?.message ?? err)}`)
        return true // 已在上面报过，不再叠一条"empty"
      }
    })()
    if (!hasTrajectoryPromptOrLegacy) {
      issues.push(`trajectory "${p.code}": no trajectory prompt (add ${TRAJECTORY_PROMPT_FILENAME} in the trajectory dir — recommended — or the legacy systemPromptFile/systemPrompt)`)
    }
    for (const m of p.msms ?? []) {
      if (!registered.has(m)) issues.push(`trajectory "${p.code}": msms "${m}" is not registered in mech-registry.json`)
    }
    // 写路径白名单：条目写成绝对路径且**逃出 CCC** ⇒ 那多半是抄了别人的机器路径（永远匹配不上），
    // 静默不生效比报错更坏 ⇒ 这里点名（不判对错：它是配置，不是攻击面 —— 逃逸的写本来就被路径守卫拦）。
    for (const w of p.writes ?? []) {
      try {
        resolveInside(root, w)
      } catch (err) {
        issues.push(
          `trajectory "${p.code}": writes "${w}" is outside the CCC root (${String((err as Error)?.message ?? err)})`
          + ' — a write prefix outside the container can never match; use a path relative to the CCC root',
        )
      }
    }
    // 命令级白名单（v1.154.0）：命令名拼错 ⇒ 那条配置永远匹配不上 ⇒ 点名（静默不生效比报错更坏）
    for (const c of p.commands ?? []) {
      const problem = checkCommandWhitelistEntry(c)
      if (problem !== null) issues.push(`trajectory "${p.code}": commands "${c}" ${problem}`)
    }
    // 轨迹级 `model` 声明已于 2026-12-31 退役 ⇒ 无「模型合法性」可校验（载体恒用宿主默认模型）。
  }
  return { ok: issues.length === 0, issues, constraintCount: profiles.length, toolAllocation: allocation.allocation }
}

/** 列出当前 CCC 的轨迹约束（编码 ／ msms ／ tools ／ writes ／ commands ／ 提示词来源） */
export function listTrajectoryConstraintSummary(root: string): JsonValue {
  const profiles = listTrajectoryConstraints(root)
  if (profiles.length === 0) {
    return { roles: [], note: `no 轨迹约束 trajectories in this CCC (no trajectory has ${TRAJECTORY_CONSTRAINT_FILENAME})` }
  }
  const items = profiles.map((p) => {
    /**
     * 🔴 读数必须**如实表达三态**（D179(c)＋D181，S196 就是被这里的旧读数误导的）。
     *
     * | 文件里 | 打印 | 为什么不能印别的 |
     * |---|---|---|
     * | 没写 `tools`/`msms` | `'(unrestricted)'` | 缺省 = **不收窄**（D181）。印 `[]` 会让人以为"我被全隐藏了" |
     * | 写了 `[]` | `'[]'` | 显式空数组 = **全隐藏**，与上一行**恰好相反**，必须能一眼分辨 |
     */
    const wl = (v: string[] | undefined, whenUnset: string): JsonValue => (v === undefined ? whenUnset : v)
    return {
      // ⚠️ 键名沿用 `name`（面板/工具回执形状不变），值 = **轨迹编码**（新模型里的身份）
      name: p.code,
      dirName: p.dirName,
      msms: wl(p.msms, '(unrestricted)'),
      tools: wl(p.tools, '(unrestricted)'),
      // 写路径白名单（owner 2026-10-20 令）：三态同上 —— 没写 = 不收窄、写了 [] = 一个都写不了
      writes: wl(p.writes, '(unrestricted)'),
      // 命令级白名单（v1.154.0，owner Q2）：三态同上
      commands: wl(p.commands, '(unrestricted)'),
      // 常驻自述（D173）：没写就不出现 —— 它是"我欢迎被找到"的声明，不是状态位
      ...(p.resident !== undefined ? { resident: p.resident.serves !== undefined ? p.resident.serves : '(no serves)' } : {}),
      // 🔴 两条来源都要报（v1.72.0 起 `PROMPT.md` 是新形态且优先）：只报旧形态会让
      //    "只写了 PROMPT.md 的轨迹"显示成 `none` —— 那是读数器过时，不是配置缺失。
      promptSource: constraintSystemPromptSource(p, hasTrajectoryPrompt(root, p.dirName)),
      ...(p.systemPromptFile ? { systemPromptFile: p.systemPromptFile } : {}),
    }
  })
  return { roles: items, count: items.length }
}

/**
 * 应用当前 轨迹约束 配置（S142 用户：改了 json 应该有个生效机制）。
 *
 * 语义：约束面是**每轮实时读取**的 ⇒ apply 不是"推送"，而是**显式校验 + 应用确认**：
 * ① 校验合法（复用 validate：msms 注册 / 提示词非空 / 路径不越界）
 * ② 非法 → 报告问题清单，不应用（提示修复后重跑 apply）
 * ③ 合法 → 应用确认：绑定 CCC + 轨迹清单 + 说明（下一轮即生效）
 */
export function applyTrajectoryConstraint(root: string): JsonValue {
  const validation = validateTrajectoryConstraint(root) as { ok: boolean; issues: string[]; constraintCount: number }
  const profiles = listTrajectoryConstraints(root)
  if (!validation.ok) {
    return {
      applied: false,
      cccRoot: root,
      constraintCount: profiles.length,
      issues: validation.issues,
      hint: 'fix the issues above, then run admin config apply again',
    }
  }
  return {
    applied: true,
    cccRoot: root,
    constraintCount: profiles.length,
    roles: profiles.map((p) => p.code),
    note: `constraints are read live from each trajectory's ${TRAJECTORY_CONSTRAINT_FILENAME} — they take effect on the next turn (no restart); ${TRAJECTORY_CONSTRAINT_HINT}`,
  }
}
