# 05 · 运维、开发与交付

> 本卷只回答「**怎么动它**」：开发怎么跑、门禁怎么过、版本怎么发、装机怎么铺、
> 出了事从哪几个读数看。**架构与不变量归 `docs/01-architecture.md`**；本卷不重复它，
> 只在需要落点时点名它的一节。

## 1. 开发入口：`msm dsp-develop`

仓在 CCC 里是一棵普通目录：`AI_LAB/dsh-serenity-plugin/`。开发侧的一切动作走一个**注册的 MSM**
（`.opencode/skills/home-serenity/references/mech-registry.json` 里的 `dsp-develop` 条目）：

```
msm dsp-develop <子命令> [参数...]
```

它为什么存在：**安全模式下 bash 被禁**（见 §6），而类型检查、测试、构建、git、发布仍必须能跑。
它是**固定操作集**，不接受任意命令（`scripts/dsp-develop.ts` 头注：只执行白名单动作，
"不接受任意命令执行"）。纯确定性、无 LLM 决策点。**原子命令的用法以 `dsp-develop --help` 为准**
（`--list` 同）——本卷只补「什么时候用哪一条、坑在哪」。

### 1.1 子命令速查

| 组 | 子命令 | 做什么 |
|---|---|---|
| 类型 | `typecheck` | `tsc --noEmit`，hooks 的 node ＋ client 两面。**不接受参数**——传 `--host` 会显式拒绝并指路 |
| | `typecheck-scripts [--no-strict]` | `tsc --noEmit` 覆盖 `scripts/*.ts`（`dsp-develop.ts` 不在任何 tsconfig 的 include 里，故单列） |
| | `typecheck-host <ver>` | 用**仓库内解包**的宿主对类型面做对账；前置是 `host-fetch <ver>`（产物落 `_tmp/host-<ver>/`） |
| | `typecheck-cli` | **已退役**（恒 exit 2）。对象（仓库根 `src/`）随安装器族于 2026-09-28 删除 |
| 测试 | `test [--filter <p>]` | 根 vitest（含 hooks tests ＋ `scripts/` tests）；`--filter` 直传为文件名过滤器 |
| | `coverage` | 从 hooks 目录跑 `vitest run --coverage`，阈值门禁见 §3.1 |
| | `run-trajectory-test <轨迹目录名> [文件]` | 跑某条轨迹自带的 `*.dev.test.ts`（只读；bun 缺省 `~/.bun/bin/bun`，`SERENITY_BUN` 可覆盖） |
| 构建 | `build` | tsdown 双 bundle ＋ `tsc --emitDeclarationOnly`（默认自带 typecheck；发布链用内部 `skipTypecheck` 去重） |
| | `pack-check` | `npm pack --dry-run` 核对 tarball 完整性（必需资产清单 + `lib/` 全部 `.js`） |
| 门禁 | `gate [--dry-run] [--skip-host] [hostVer]` | release 轨一条命令（§2.2） |
| 版本 | `version` | 三处版本一致性：`package.json` / `dsh.plugin.json` / `CHANGELOG.md` 首个 `^## v` 段 |
| | `bump <x.y.z[-dev.N]>` | 同步 `package.json` ＋ `dsh.plugin.json`；`-dev.N` 不写 CHANGELOG，正式版需手补条目 |
| | `lockfile` | 重生成 hooks `pnpm-lock.yaml`（`--lockfile-only`）并用 `--frozen-lockfile` 自检（CI 同款判定） |
| git | `status` / `commit <msg>` / `amend <msg>` / `log [n]` / `show <rev>` | 插件仓目录内；`commit` = `git add -A` |
| | `push` / `github-push [--force]` / `github-push-repo <dir>` / `github-ls [remote]` | 双远端：`github`（主仓）＋ `omdsh`（组织镜像，失败仅 warn 不阻断） |
| | `tag <x.y.z> [msg]` / `push-tag <x.y.z> [remote]` / `ls-remote [remote] [ref]` | annotated tag；`push-tag` 缺省双推并逐远端核对 object 一致 |
| | `squash-history [msg]` | orphan 重建为单初始 commit（**不可逆**，公开前清敏感历史用） |
| 宿主 | `host-fetch <ver> [pkg[@ver]] [--list]` | 把某版本宿主解包进 `_tmp/host-<ver>/`（按 `.d.ts` 传递依赖补齐） |
| | `typecheck-host <ver>` | 见上 |
| | `host-diff <verA> <verB> [out]` / `host-probe [--registry]` / `host-upgrade <ver\|tag> [--dry-run]` | 快照差异 / 版本与 dist-tags 读数 / 全局升级宿主 CLI |
| 源码阅读 | `read-dsh <path> [start] [end]` / `inspect-dsh <pattern>` / `dump-config [pattern]` | 读解包宿主源码片段 / 搜 / `dsh --dump-config` 过滤 |
| 本机 | `deploy [--list-copy-set]` | 本机构建直写 profile（§4.1） |
| | `npm-install [profile] [version] [registry]` | 官方 `dsh plugin add` 路径装 **npm 上那一个**（§2.4） |
| | `npm-install-dev <pkg...>` / `lockfile` | hooks 的 devDependencies 安装 / 锁文件 |
| | `restart-web` | kill ＋ setsid 重启 `dsh web` ＋ 有界健康轮询（§4.2） |
| 发布 | `readme-sync` / `publish [--skip-gates]` / `publish-landed [ver]` | 见 §8 / §2.3 |
| 后台 | `job [<id> \| --prune]` | 看后台续验 job；无参列最近 10 份；`--prune` 清 7 天前 |
| 诊断 | `diag`（**已退役**，恒 exit 2） / `api-status [path]` / `ports [pattern]` / `http-get <url> [--max-time]` | 运行态读数 |
| 会话 | `session-doctor [...]` / `session-repair [...]` | 会话日志体检 / 治疗（`--apply` 才写） |
| 重构 | `refactor-move --map <json>` / `rename-symbols --map <json>` / `rename-mentions --map <json>` | 批量改名工具（缺省 dry-run） |

内部子命令 `__job-run` 只由后台 job 进程调用，不列进 `--help`，不要手跑。
`typecheck-cli` 与 `diag` 的对象已不存在——**它们恒 exit 2 并打印指路**，留给"人还记着旧名字"时用。

### 1.2 三条开发期纪律（来自脚本里的实测教训）

1. **`.ts` 脚本被两种解释器跑**（`bun scripts/dsp-develop.ts` 手跑 / `node --experimental-strip-types`
   跑后台 job）。`scripts/` 内的 import **必须写 `.ts` 后缀**：node 的 strip-types 不做 `.js→.ts` 映射，
   写成 `.js` 的 job 进程会静默崩在 `ERR_MODULE_NOT_FOUND`，而父进程照样回执"已起后台 job"。
2. **`pnpm` 解析成绝对路径**（`SERENITY_PNPM` 可覆盖）并垫进子进程 `PATH`；profile 的 store 从
   `~/.dsh/profiles/<p>/node_modules/.modules.yaml` 读回，经 `pnpm_config_store_dir` 传下去
   （`npm_config_` 前缀 pnpm 不认）。写死"查不到就用默认"会撞 `ERR_PNPM_UNEXPECTED_STORE`。
3. **同步耗时都有上界**：`publish` 的落地核对、`npm-install` 的传播重试、`restart-web` 的健康探测
   一律"有界同步 ＋ 超时即起后台 job"，回执给句柄，结论只在 job 文件里。

## 2. 发布轨（release）

### 2.1 版本纪律

- 两档版本：开发版 `x.y.z-dev.N`（只用于本地构建/装机，**不写 CHANGELOG**），正式版 `x.y.z`。
- `bump` 只改 `package.json` ＋ `dsh.plugin.json`；**CHANGELOG 定稿是人的动作**：正文在
  `CHANGELOG.md` 顶部加一节 `## v<x.y.z> — <日期>（<一句话>）`，并在 `## 二、跨版本索引` 表加一行。
- `version` 命令就是那三处的一致性读数；`gate` 的第一步跑它，不一致立刻停。

### 2.2 `gate` 十步（`--dry-run` 只印步骤，遇红即停）

顺序按"便宜先跑"：`version` → `lockfile` → `readme-sync` → `typecheck` →
`typecheck-scripts` → `test` → `coverage` → `build` → `pack-check` → `typecheck-host <hostVer>`。

- `hostVer` 缺省取 hooks `package.json` 的 `devDependencies["@deepseek-ai/dsh-agent"]`；
  推不出就要求显式传，**不猜版本**。`--skip-host` 只给 dev 轨调试，release 轨不得用。
- `build` 在这一步里以 `skipTypecheck` 调用：typecheck 已跑过一次，重复跑实测 ≈163 s 什么都不多验。
- 失败处置：看停在第几步；只重跑那一条，绿了再跑整条 `gate`。`gate` 全绿之后用
  `publish --skip-gates`，否则 publish 会把前置门禁再跑一遍（`--skip-gates` 跳的是**重复执行**，
  不是跳过验证——用它的人必须说得出门禁是哪一次跑的）。

### 2.3 提交 → 标签 → 推送 → 发布

```
msm dsp-develop gate
msm dsp-develop commit "…"
msm dsp-develop tag x.y.z "…"            # annotated，已存在则拒绝
msm dsp-develop push-tag x.y.z           # 缺省 github + omdsh 双远端，并逐远端核对 object
msm dsp-develop publish --skip-gates     # npm publish；尾部自动推远端，推送失败不阻断
```

- `publish` 显式 `--registry https://registry.npmjs.org/`（`~/.npmrc` 的默认源可能指向只读镜像）；
  npm cache 指向 `~/.cache/npm-publish`。
- `publish` 内部的落地核对只在**同步窗口内成立**时给绿；未成立 ⇒ 起后台 job，回执给 job id。
  之后用 `job <id>` 或 `publish-landed [ver]` 复核。
- **三个读数任一为真 = 上架成立**（版本记录 200 / tarball 200 / packument 含该版本）。三读数全假
  只能说"**未确认**"，不是"没有"：三读数可滞后十几分钟。**不要重跑 publish**（同版本 409），
  隔 2~5 分钟复测。

### 2.4 落地与生效（本机）

```
msm dsp-develop job <id>                       # 或 publish-landed
msm dsp-develop npm-install                    # 缺省 profile=web，缺省版本=本仓 package.json 的版本
msm dsp-develop restart-web
msm dsp-develop verify-installed web --must '<字面量>' --must-not '<字面量>'
```

- `npm-install` 的缺省目标**不是 registry 的 `latest`**，而是本仓声明的版本：`latest` 是传播读数，
  会在发布后几分钟仍指上一版，照它装会静默把新版覆盖回旧版。`latest` 只在显式传时走。
- registry 上取不到本仓版本 ⇒ 响亮失败，**不回落 `latest`**。
- 装完回读装机副本核对版本（`~/.dsh/profiles/<profile>/node_modules/@shgroup/dsh-serenity-hooks`）；
  读不到时如实说"无法确认"，不当成失败也不当成成功。

### 2.5 镜像台（docker bench）的已知基线

宿主适配的**运行态**证据不在本机拿（本机升级宿主会打断正在跑的容器），走 `bench/` 的容器测试台，
由 CCC 侧注册的 `bench-docker` MSM 驱动（子命令以 `msm --help bench-docker` 为准；完整流程见
`bench/README.md`）。两条纪律：

- **`verify.sh` 不是零 FAIL 才算过**：2026-12-29 两轮的已知读数是 `PASS=33 / FAIL=12`（同批已知 12），
  判据是「与上一轮同批对照」而不是「FAIL 为零」。每版真实读数记在 `CHANGELOG.md` 对应条目。
- **凭据纪律是三条读数**（凭据在场 ∧ 未进镜像层 ∧ 未落盘），缺一条就判不过；测试台里由
  `bench/README.md` 写明的 secretcheck 那一步给数。

## 3. 门禁与测试纪律

### 3.1 测试面两条配置（扫描域不同，读数天然不等）

| 入口 | 配置 | 扫什么 |
|---|---|---|
| `dsp-develop test` | 仓根 `vitest.config.ts` | `hooks/**/tests/**/*.test.ts` ＋ `scripts/**/*.test.ts` |
| `dsp-develop coverage` | `hooks/dsh-serenity-hooks/vitest.config.ts` | 只扫 `tests/**`；`scripts/` 的测试**不进 coverage** |

两者都钉死 `cacheDir: 'node_modules/.vite'`（默认按 cwd 的上级链解析，曾把缓存落到 CCC 的
skill 目录、被本体公理当成缺 `SKILL.md` 的 skill ⇒ 合规用例红）。

覆盖率阈值**分档**（`hooks/.../vitest.config.ts` `coverage.thresholds`）：

| 档 | statements | branches | functions | lines |
|---|---|---|---|---|
| 全局（含多数 `src/**`） | 90 | 80 | 85 | 90 |
| `src/browser/**` | 60 | 65 | 45 | 60 |
| `src/tools/browser-slot/**` | 30 | 35 | 15 | 30 |
| `src/cro/rule-entry.ts` | 0 | 0 | 0 | 0 |

最后一行是**子进程入口**（`process.exit` ＋ 读 stdin），单测里 import 即执行，覆盖率结构性测不到；
它的判据在 `tests/cro.test.ts` 的真 spawn 里。排除项还有 `src/index.ts`、`src/kernel/invariant.ts`、
`src/kernel/constants.ts`、`src/kernel/json.ts`、`src/client/**`、`**/*.d.ts`。

### 3.2 关键门禁（各一句判据；都在 `hooks/dsh-serenity-hooks/tests/`）

| 测试 | 它守住什么 |
|---|---|
| `invariant.test.ts` | `REGISTERED_TOOLS` 与 `dsh.plugin.json` 的 `contributes.tools` 同集合；常驻工具只剩 `serenity_bash` |
| `host-call-sites.test.ts` | `src/**` 里用到的宿主服务必须在 `host/contract.ts` 的 `HOST_SERVICES` 登记；用了没登记、登记了没用、登记了不存在的路径，三种都红 |
| `host-contract.test.ts` | 宿主契约的形状与版本区间（`REQUIRED_HOST_RANGE` / `REQUIRED_CORDIS_RANGE`）自洽 |
| `host-manifest.test.ts` | 宿主真正消费的 manifest 字段（`dsh.bundle.patch`、`exports["./client"]`、`files[]` 覆盖） |
| `coverage-gate.test.ts` | 每个 `src` 业务模块必须**被测试走到**：同名镜像测试 / 被某测试 import / 沿 src import 链可达，三选一 |
| `architecture-boundaries.test.ts` | `docs/01-architecture.md` §3 的四条（基座互不越界、轨迹域 L1、文件级无环、装配根唯一） |
| `docs-ref-gate.test.ts` | `src/`、`tests/` 递归全集与包内 `README.md` 里点名的 `docs/<x>.md` 必须真存在（只判存在性） |
| `privacy-scan.test.ts` | 公开面（npm tarball ＋ GitHub 仓：`docs/` `bench/` `scripts/` `tests/` `CHANGELOG.md`）对 FORBIDDEN 模式零命中。**唯一豁免面 = 该测试自身**（它必须写出要找的形态） |
| `route-disposal.test.ts` | 路由注册经 `withRouteDisposal`，资源经 `registerDisposer`；替身复刻宿主"同路径第二次注册即 throw"的语义 |
| `compliance.test.ts` | DSH 插件开发标准的关键项（`dsh.bundle.patch`、`cordis.patch.yml` 的 insert 行、`prepare` 存在、peer 含 cordis/dsh-tools、`files` 含 `lib/`） |
| `identifier-ascii.test.ts` | `src/` 的**标识符位**不得出现非 ASCII（注释、字符串、模板除外） |
| `test-hygiene.test.ts` | 新增测试文件不得再手写 `mkdtempSync` 造世界（用 `tests/helpers/`）；基线 `test-hygiene-baseline.json` 只减不增 |
| `panel-copy-eap.test.ts` | 设置面板文案一事实一处：无 `?` 帮助浮层、`desc` ≤ 48 字、无多行要点块（剥注释后判） |

### 3.3 变异检验（新增判据的默认动作）

新增或修改一条判据，必须**故意弄坏实现**、看它落红、再还原——否则"它红了"与"它看见了你
想让它看的东西"之间没有任何证据。`CHANGELOG.md` 每版验收行里的「变异 N 靶全红并还原」就是这条的记录。
同族纪律：**空判据不许跑绿**（`verify-installed` 不给 `--must`/`--must-not` 直接 exit 1）。

### 3.4 新增测试

放 `hooks/dsh-serenity-hooks/tests/<镜像名>.test.ts`（对应 `src/<路径>.ts` 的镜像命名最省事），
或 `tests/<域>/` 子目录（`relay/` `sidecar/` `tools/` 等）。**只要被 vitest 收进、能 import 到
目标模块**，`coverage-gate.test.ts` 就认它"覆盖到了"，不需要登记表。需要共享夹具时用 `tests/helpers/`。

## 4. 部署与运行面

### 4.1 `deploy`：把本机构建铺进 profile

四步：1/4 `build` → 2/4 复制 → 3/4 依赖 shim → 4/4 profile 挂载 ＋ 预检（导入 `lib/index.js`）。

- **复制集合 = 发布物清单**：`publishFileList()` 取自 `npm pack --dry-run --json --ignore-scripts`，
  与 `publish` 的 `files[]` 白名单**同一份定义**；复制后回读整棵副本树，与清单逐条比
  （多一个或少一个都失败并点名）。`--ignore-scripts` 是硬约束：不带它会触发 `prepare`，
  把双 bundle 清成只有 node 半。
- **四个副本**：staging 双锚（`~/.dsh/source/current` 下的 `node_modules` 与 `apps/cli/node_modules`）
  ＋ profile 双目标（`~/.dsh/profiles/node_modules/...` 与 `~/.dsh/profiles/web/node_modules/...`）。
  后者是 CLI 实际加载路径，历史残留的符号链接会被替换成真实目录。
- **两套 shim 不许合并**：peer 表（cordis / schemastery / `@deepseek-ai/dsh-*`，指向 staging 的
  vendor/包）与运行时依赖表（`@resvg/resvg-wasm`、`ws`，指向 hooks 的 `node_modules`）。
- **挂载二选一**：profile 的 `package.json` 已有 `dsh.profile.bundles`（npm 安装路径写下的）⇒
  跳过 `cordis.patch.yml` 的 insert 并幂等移除历史冗余，否则会撞 `duplicate loader entry id`。
- `~/.dsh/profiles/<profile>/node_modules/@shgroup/dsh-serenity-hooks` 就是"装机副本"，
  `verify-installed` 扫的就是它。

### 4.2 `restart-web`

kill 旧 `dsh web` 进程 → 轮询等 3080 **与** 3081 释放（最多 15 s，超时则强杀端口占用者）→
`setsid nohup node --max-old-space-size=<推导值> <bin> web` 重启（`spawn` ＋ `detached` ＋
`stdio:'ignore'`，**不等子进程**；同步等会因后台进程继承管道而挂死）→ 有界健康轮询（≤15 s，
每 500 ms 探端口与 `/serenity/status`，拿到即走，读不到如实报"未确认"）。

- 堆上限按 `/proc/meminfo` 的 `MemTotal × 0.6`，夹在 `[4 GB, 16 GB]`；读不到 meminfo 回退 8192 MB。
- 进程日志：`/tmp/dsh-web-restart-v<版本>.log`；带 `--report-on-signal` 的 V8 诊断报告，
  `kill -USR2 <pid>` 写到 `~/.dsh/logs/heap-reports/`。

### 4.3 装机态读数

- `dashboard health`（`serenity_bash` 原生命令，`tools/kit/service.ts`）：`ccc` / `root` /
  `version`（= `accVersion`）/ `accVersion` / `dshVersion` / `status`（`healthy|degraded`）/
  `principles.{P1_rooted,P2_git_managed,P3_binary_permissions}` / `registry` / `config`；
  传了宿主上下文时带 `hostContract` 对象，`hostContract.ok === false` 会把 `status` 压成 `degraded`。
  `hostContract` 的形状 = `{ ok, checked, hostVersion, versionOk, issues[] }`，`ok` 的判据是
  `issues` 里没有 `required: true` 的项（`host/contract.ts`）。
- `verify-installed` 是**内容真验**：递归扫装机副本整个 `lib/`（含带哈希 chunk），只回答
  "这段代码在不在装机产物里"；**不回答**"它在真机上跑得对不对"——那要一次真调用。它还顺手做
  引用完整性检查（相对 js import 的目标必须都在盘上），专防「同版本号、不同批次产物」混杂。
- 部署/发布前后判断"是否同一批产物"：`deploy` 与 `npm-install` 是**两次独立构建**，
  tsdown 的 chunk 名带内容哈希，混用会在按需 import 时炸 `Cannot find module`。
- `_tmp/` 不入库（`.gitignore`）：宿主解包快照、`jobs/*.json`、临时产物都在这里。

## 5. 端口与对外面

### 5.1 端口表（`src/kernel/ports.ts FACE_PORTS`，唯一真相源）

| 面 | 端口 | 监听 | 默认 | 语义 |
|---|---|---|---|---|
| `main` | 3080 | 宿主监听（插件不监听，只挂 `/serenity/*`） | 开 | 宿主 DSH 主 WebUI |
| `gateway` | 3081 | `0.0.0.0` | **关** | 双端口网关：登录 ＋ 全量反代主面（含 WS upgrade） |
| `weixinSend` | 3082 | `127.0.0.1` | 开 | 微信主动发送面（`POST /send`），与 3080 显式解耦、不经网关 |
| `relay` | 3083 | `127.0.0.1` | **关** | 数据收发通道 `/relay/v1/*`＋同端口 WS `/relay/v1/stream` |

默认值、面板默认、机制词表都由这张表派生（`tests/ports.test.ts` 守着）。

### 5.2 `/serenity/*` 路由（`surface/http.ts` 编排，`surface/routes/*` 实现）

`session-worktrees`（会话环境卡片）· `file-upload`（文件落 `_tmp/files_from_user/`）· `status`
（状态读数 ＋ 安全模式开关）· `config`（插件全局配置读写）· `cccs`（候选容器枚举）·
`trajectories` · `trajectory-catalog` · `trajectory-detail` · `trajectory-action`（轨迹级写动作）·
`subscriptions` · `weixin` 与 `weixin/login`（扫码轮询）· `email` · `session-cleanup`；
另有 `voyage`（`surface/voyage/page.ts`，发 `assets/serenity-voyage.html`，`?card=1` 为卡片模式，
词表按请求所属 CCC 运行时注入）。写动作必须带 WebUI 头（`x-serenity-ui`，`requireWebUi`）。
注册顺序是行为的一部分（撤销按逆序走），改顺序要按改行为对待。

`surface/observation.ts` 是"取数唯一出口"：`dashboard health`、诊断、面板读的是同一批宿主事实，
它只给事实与形状，不给句子；轻链模块不得静态 import 它（它有 `@deepseek-ai` 值依赖）。

### 5.3 网关（3081）

TOTP 单因素（口令登录整条退役，`passHash` 只留读入兼容；`tests/gateway-totp-only.test.ts` 守住
server.ts 里没有口令参与判定）；会话双 TTL（滑动 24 h ＋ 绝对 30 天）、主动登出、账号维度失败锁定
（5 次 → 15 分钟）、登录 POST 与配置写做 Origin 校验 ＋ 双提交 CSRF cookie、`cookieSecure` 可配、
失败审计日志。反代把 Host 改写成 `127.0.0.1:<主端口>` 过宿主的信任栅栏，并带白名单工作区过滤。
**身份侧**的关键一步是把网关注册成宿主认得的凭据（`connection.authentication.register`）——
它是 **lazy 服务**，常在插件 `apply` 之后才装配，故"先试一次，失败挂到 `agent/created` 再试，
成功即停"；始终注册不上则 3081 退化为匿名反代（受保护 API 401），日志里有一行 warn。
`/serenity/config` 的 PUT 与该服务的可用性都被面板与 `dashboard health` 读。

### 5.4 relay 与设置面板

- `relay` 原生命令与 3083 监听都**默认关**：未开时报 `RELAY_DISABLED` 并指路到
  `~/.dsh/serenity-hooks.json` 的 `relay.enabled`。peer key 只在 localstore（`relay status` 只给
  `key_ref`，绝不输出 key 值）；绑定在 `trajectory.yaml` 的 `relay.peers`（`relay bind/unbind` 写 yaml 并同步旧 `trajectory.json` 镜像）。
- 设置面板（宿主原生表单）由插件 `Config` schema 投影，命名空间 = profile 条目 id `serenity-hooks`。
  面板层是**扁平键**（`gatewayEnabled` 等），部署层是嵌套段（`gateway.enabled`）；
  读取优先级 = 面板层 > 部署层 > 内建缺省，由 `simpleSettingsFromConfig` 实现，
  面板层键必须是 `Volatile<…>` 包装且**故意不带默认值**（有默认值就永远非 undefined，部署层会被压死）。
  复杂配置（账号表）走 `/serenity/config` ＋ localstore，不进面板。

## 6. 安全与边界

- **安全模式**：`.serenity-safe-on` 存在即开（`kernel/ccc.ts` 的 `SAFE_MODE_MARKER`）。面板写标记，
  守卫实时读，写即生效。**开关对象只有一个：shell**（平台相关的那个真名 `bash` 或 `pwsh`）——
  开了就把它从模型工具表隐藏（`SAFE_MODE_DENY_TOOLS`）且守卫再拒一次（`SAFE_MODE_SHELL_TOOL_NAMES`
  全集兜底）。write/edit **刻意保留**：它受路径围墙与黑名单两道门约束，与本开关无关。
- **路径围墙与写保护**（与安全模式开关无关，`seams/guards.ts` 的 `decideGuard`）：所有入参路径先过
  CCC 根校验（`pathInside`，前缀 ＋ 分隔符边界 ＋ 跨盘安全）；写类工具另查**黑名单**
  （`serenity.json` 的 `safeMode.blacklist`，前缀或 `regex:`，对象条目可带自定义 `message`）与
  CCC 治理文件（`.serenity`、`.serenity-safe-on` 及以其为前缀的路径）——治理文件**任何写都拒**，
  agent 不能自行开/关。存在路径再 `realpath`，符号链接指向根外即拒。
  凭据文件有硬名单：`localstore.json` 任何工具都读不到（读操作不查黑名单——只读参考源会被误伤）。
- **work register**：提示词层规则（`seams/work-register.ts`），只管"哪些是我们的、哪些要先问"：
  本轨迹自己的目录可随意处置；凭据与密钥、别人的载体、家人的数据先问。它刻意不含"取消判断"的措辞
  （`tests/work-register.test.ts` 有反例清单）。
- **凭据**：值只存 CCC 的 `localstore.json`（该文件进 CCC git）；不进源码、不进面板回执、不进日志。
  面板/回执只给 `has*` 或 `key_ref`。
- **privacy-scan 的 FORBIDDEN 模式**（`tests/privacy-scan.test.ts` `FORBIDDEN`）：
  本机绝对家目录路径、macOS 用户目录绝对路径、IDE 工程路径、RFC1918 里在用的那一个实段、家人真名、
  其他私有 CCC 实例名（带词边界与裸形两条）、家人侧角色称呼、微信会话伪名（以固定前缀拼 12 位以上
  十六进制，唯一豁免是合成夹具 `0123456789abcdef`）。示例一律用占位或 RFC 5737 地址。
- **零改宿主**：不 patch、不 fork DSH（`docs/01-architecture.md` I1）。宿主接触分级、只经声明过的
  公开入口——校验靠 `host-call-sites.test.ts`，而不是靠记忆。

## 7. 诊断与排障

### 7.1 读数入口

- `dashboard health`：容器身份、三原则（rooted / git managed / binary permissions）、MSM 注册表
  结构检查、CCC 配置、`accVersion` / `dshVersion`、`hostContract`（§4.3）。
- `dashboard time`：`now_iso` / `now_local` / `epoch_ms`。
- `dashboard diag`（`tools/diag/service.ts`，原 `acc-diag` 并入）：live 运行态（进程 cwd / CCC /
  live 会话清单）、唤醒时钟快照（armed / CRO 闸 / tick 次数 / 上次 skip 原因）、CRO 已启用清单、
  唤醒注册表（在办项，未来与已过期分开列）。它需要插件上下文，拿不到会响亮失败而不是返回空报告。
- `api-status [path]` 直接 GET `127.0.0.1:3080` 的 `/serenity/status`；`ports [pattern]` 是 `ss -ltnp`。
- 日志：容器进程 stdout（`restart-web` 起的进程写到 `/tmp/dsh-web-restart-v<版本>.log`）、
  `~/.dsh/logs/heap-reports/`（`kill -USR2` 触发）、后台 job 的日志在 `_tmp/jobs/` 对应记录里；
  `_tmp/acc-usage.json` 是用量统计（观测面，不参与任何决策）。

### 7.2 常见故障对照

| 现象 | 先看什么 | 处置 |
|---|---|---|
| 插件整份加载失败、工具面全消失 | 宿主日志里 `duplicate route` / `plugin(s) failed to load` | 路由注册走了 `withRouteDisposal` 吗（`route-disposal.test.ts`）；同进程再装配一次看是否撞 duplicate |
| `inject` 缺服务导致装载失败 | `src/index.ts` 的 `inject` 列表 vs `HOST_SERVICES` | 服务用不到就从 `inject` 删（声明比宿主能力多一步就多一个被宿主删掉的单点） |
| `dashboard health` 里 `hostContract.ok=false` | `issues[]` 的 `required` 项 | 宿主升级后先 `host-fetch <ver>` → `typecheck-host <ver>`；再按 issue 的 `detail` 改接触面 |
| 宿主升级后一堆类型错 | `typecheck-host` 而不是 `typecheck` | 用解包宿主的派生 tsconfig 对账；`host-diff <old> <new>` 看差异 |
| 3081 起来了但受保护 API 401 | 日志里 `connection.authentication 暂不可用` | lazy 服务未装配；等一次 `agent/created` 重试，仍不上就是真的缺该服务 |
| 3081/3082/3083 起不来 | `ports` 子命令看端口占用；`EADDRINUSE` | `restart-web` 已等 3080＋3081 释放并强杀；relay 未开时 `RELAY_DISABLED` 是预期 |
| 网关开不了/登录不了 | `serenity-hooks.json` 的 gateway 段 ＋ TOTP 绑定 | 口令登录已退役；确认账号已绑 TOTP、账号维度锁定是否生效中 |
| 装完还是旧版 | `verify-installed` 的版本行 ＋ 装机副本版本 | 缺省 `npm-install` 装的是本仓声明的版本；混批次产物用 `deploy` 重铺单一批次，别拷旧 chunk |
| 空 JSON / 坏配置无报错 | 读盘函数应返回 null/默认（I9），配置损坏有响亮告警 | 检查 `serenity.json` / `~/.dsh/serenity-hooks.json` 是否被截断；`dump-config` 看合成后的 profile |
| 唤醒没跑 | `dashboard diag` 的时钟段（armed / tick / 上次 skip 原因） | 看 `wake-registry.json` 是否过期未清、目标是否可解析 |

## 8. 仓库布局与发布物

- 仓根 `AI_LAB/dsh-serenity-plugin/`：`hooks/dsh-serenity-hooks/`（**真产物**，npm 包
  `@shgroup/dsh-serenity-hooks`）· `scripts/`（开发工具 ＋ 其测试）· `bench/`（容器测试台）·
  `docs/`（本套五卷）· 仓根 `README.md` / `CHANGELOG.md` / `vitest.config.ts`；
  `assets` 在包内（航行动画 HTML、praxis 论文正文、diagram 的三套字体与许可证）。
- `package.json` 的 `files[]` 是发布物白名单，`pack-check`、`deploy`、privacy-scan 的 A 面都按它算；
  新增运行时必需文件必须同时进白名单和一个 `required` 清单，否则装机才炸。
- `.gitignore` 要点：`lib/`、`coverage/`、`*.tsbuildinfo`、`*.tgz`、`_tmp/`、
  `tsconfig.host-*.local.json`、`/.dsh/`、`/scripts/`（锚定到仓根，别写成无锚点的 `scripts/`，
  那会匹配任意层级的同名目录）、`SESSION.md`、`node_modules/`、`.pnpm-store/`。
  `/.dsh/` 与 `/scripts/` 两条是"被 `git add -A` 一次吸进去"的实测事故逼出来的。
- `lib/` 与 `coverage/` 是可重建本地产物，不进库（本卷 §2 的 build/coverage 各有一次产出）。
- `readme-sync`：包内 `README.md` ← 仓根 `README.md`，并把仓库相对链接改写成 GitHub 绝对 URL
  （tarball 里没有 `docs/`、`CHANGELOG.md`、`LICENSE`，相对链接在 npm 页会 404）。
  `gate` 的第三步就是它；包内 README 是**生成物**，不要手改。
- CCC 侧文档与 dsp 仓的分工：dsp 仓的 `docs/` 讲**机制本身**（本卷就是运维面）；CCC 侧
  `.opencode/skills/` 的 skill 与其 `references/` 讲**这台机器上怎么用它**。
  两者不互相抄：机制口径以本仓为准，本机的路径/账号/主机名以 CCC 侧为准。

## 9. 交付清单（一条 release 走完应有的读数）

1. `gate` 10/10 绿（`version` 一致、`lockfile` 一致、`readme-sync` 已同步、typecheck 两面、
   scripts 类型、全量测试与覆盖率阈值、build 双产物 ＋ `.d.ts`、pack-check、`typecheck-host`）。
2. 新增判据做过变异检验（弄坏实现 → 红 → 还原）。
3. `publish` 回执 ＋ 落地核对成立（job 或 `publish-landed` 三个读数任一）。
4. `npm-install` 装机副本版本 = 本仓版本。
5. `restart-web` 端口 LISTENING ＋ `/serenity/status` 有响应。
6. `dashboard health` 的 `accVersion` / `dshVersion` 与预期一致、`hostContract.ok` 为真。
7. `verify-installed` 至少一条 `--must` 命中。
8. `CHANGELOG.md` 有该版本一节与索引行（正式版）。
