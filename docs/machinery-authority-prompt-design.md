# 系统提示词授权轨迹自建／改进 MSM 与 skill — 设计稿

- 日期：2026-12-16
- 状态：**已与 butler 两轮讨论收敛（终稿无异议），本版落地（dev 轨 1.160.0-dev.1）**
- 需求来源：owner 2026-12-16 23:28 令；讨论对手 = butler（`2026-10-23--butler--家庭容器治理管家`）

---

## 0. 需求来源（owner 原话）

> 「下个版本 我希望你和管家充分讨论，在系统提示词中 赋予轨迹充分的自行创造 改进 msm与skill的授权与能力与经验」

三个词各有一项落点：**授权**（可以自己建、自己改，不必每次问人）、**能力**（入口命令是什么）、**经验**（去哪读判据，不在提示词里抄步骤）。

---

## 1. 结论（一句话）

在 ACC 系统提示词的 **Principles 块** 里、`Machinery before improvisation` 段正下方，加一段「machinery is ours to build」——把「轨迹可自行创建／改进本域 MSM 与 skill」的授权、四条入口命令、两条判据指针用七行写死；它跟随既有的 `omitMsmPrinciples` 开关，并加 `!subagent` 门（子代理没有建 skill 权限）。

---

## 2. 位置与门控（三条，含被否项）

| 决定 | 取值 | 为什么不取另一支 |
|---|---|---|
| 块 | 留在 **Principles 块**内、`Machinery before improvisation` 段正下方，**不新起 block** | 新 block = 多一个标题、多一份每请求注入的固定成本，且这条判据本身就是那条 MSM 原则的延伸——紧贴它读才成立（butler 同意） |
| 开关 | 跟着 **`!omitMsmPrinciples`** | persona 覆盖模式下 MSM 原则段本就被剥离（指令遵循约束被 persona 承接）；授权句若单独留，就成了无原则的授权 |
| 身份门 | **`&& !subagent`** | `subagentSystemPrompt()` 共用同一个 `principlesBlock(root, false, {subagent:true})` ⇒ 不加门，一次性任务代理会以为自己也有建 skill／注册 MSM 的权限。它没有轨迹身份，也写不了 SESSION（butler ⑦ 指出，已采纳） |

---

## 3. 授权边界（提示词不写表，只写一句总纲；边界表留在此处给维护者）

提示词那句是：**`Authority is exercised through the gates, not around them — write the file, clear the check or the admin register, then record what was seen.`**
它把边界压成一条判据（走门、不是绕门），具体分格（butler ④ 回信）：

| 情形 | 谁定 |
|---|---|
| 本域 MSM ／ skill 的新建、改进 | 轨迹自决（不问用户） |
| 跨域共用文件（他人 skill 的目录、共用台账） | 先对账归属，再动；不改对方文件 |
| 机械注册表（`mech-registry.json` 等） | 只走 `admin msm register`／`skill check` 这类机械入口，⛔ 不手改 |
| 退役／删除既有 MSM、skill | 默认留（只新增、不收旧） |
| ACC 本体（dsp 代码、发布链） | 归 S142 维护轨迹，⛔ 其他轨迹不碰 |
| 花钱、不可逆、对外 | 问 owner |

---

## 4. 能力入口（写进提示词的四条，⛔ 不抄步骤）

- `skill create` → write → `skill check`（新 skill）
- write → `skill check`（已有 skill）
- write the script → `admin msm register` → run `msm <name>` once（MSM：注册后必须真跑一次）
- 指针：`skill guide`（skill 怎么做）；容器入口 skill 指到 MSM 判据的落点（`references/msm-writing-standards.md` 等，⛔ 本文件不写死路径）

## 5. 经验落点

经验不在提示词里展开——提示词只给**指针**（`skill guide` ＋ 容器入口 skill 的 MSM 判据点名）。理由：判据正文已经住在 `.opencode/skills/` 与 `references/`，提示词再抄一份＝第二真相源（会漂），且每请求白付成本（承 D23 的 ACC/CCC 分工：ACC 管协议，CCC 管领域判据）。butler ⑥ 反对把指针塞进 home-serenity root：那是 CCC 领域知识层，不是 ACC 协议层——已采纳，不落 root。

---

## 6. 终稿（逐字，进 `principlesBlock`）

但不能出现人设自称的 you/your/I/me：
`tests/system-prompt.test.ts` 的「人称归一」用例扫**装配结果**，故用 ours / its / them / was seen。

```
The machinery is ours to build: a trajectory may create or improve the MSMs and
skills of its own domain without asking the user each time. Authority is exercised
through the gates, not around them — write the file, clear the check or the admin
register, then record what was seen. New skill: `skill create` → write → `skill check`;
existing skill: write → `skill check`; MSM: write the script → `admin msm register` →
run `msm <name>` once. The craft is not restated here: `skill guide` for skills;
the container's entry skill names where the MSM criteria live.
```

（butler 原骨架用 yours/you ⇒ 我方按人称归一口径改为 ours/was seen；butler 两点收口已采纳：`pass`→`clear the check`、第二句去掉 `run once` 重复。）

---

## 7. 被否项一览

1. **新起一个 `=== Serenity Machinery ===` block** — 重复标题＋多一份注入；判据是原则的延伸，紧贴读更好。
2. **把步骤抄进提示词**（为什么这样编／怎么写测试）— 第二真相源，且每请求注入成本线性增长。
3. **把指针／判据落进 `.opencode/skills/home-serenity` root** — 错层（CCC 领域层 ≠ ACC 协议层）。
4. **不加 `!subagent` 门** — 子代理会以为有建 skill 权限（`subagentSystemPrompt` 共用 principlesBlock）。
5. **给授权句单独一个开关**（独立于 `omitMsmPrinciples`）— 与 persona 覆盖语义打架，且新增一个配置面。

---

## 8. 验收判据（写进 `tests/system-prompt.test.ts`，两条 ＋ 一个变异靶）

1. `principlesBlock(dir)`（默认）含 `The machinery is ours to build`、`admin msm register`、`skill create`；`principlesBlock(dir, true)` **不含**该句（与既有的 `omitMsmPrinciples` 断言同族）；主装配 `serenitySystemPrompt(dir)` 含该句。
2. `subagentSystemPrompt(dir)` **不含** `The machinery is ours to build`（butler 要求的主/子对照）。
3. 变异靶：把 `&& !subagent` 门去掉 ⇒ 用例 2 精确变红 1（已还原）。

---

## 9. 未做面

- release 轨（定稿版本号、CHANGELOG、tag、双推、npm publish、npm-install、docker）待 owner 指示。
- 其余轨迹的 `.opencode/skills/` 活文档未改——本次只改 ACC 系统提示词，领域文档中「授权自建 MSM/skill」的措辞由各轨迹 own。
