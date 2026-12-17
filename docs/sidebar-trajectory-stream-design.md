# 侧边栏轨迹视图设计：行＝会话 ＋ 可选轨迹字段（typert remote stream）

- 日期：2026-12-17
- 状态：**待 owner 审核**（第 7 节两问未裁；未做任何正式实现）
- 前置：探针已通过（1.160.1-dev.1，读数见 §2.2）
- 范围：`dsh-serenity-hooks` 插件本体（服务端 + client 半 + 侧边栏 vendored ui-workspace）；宿主零改动

## 0. 一页结论

1. **行＝会话**：侧边栏每一行仍然是宿主会话；CCC 工作区的「只显示轨迹载体」过滤**删掉**，轨迹未创建的会话按普通会话正常渲染。
2. **轨迹＝行上的可选字段**：有轨迹的会话行挂 `SessionNode.trajectory`（已存在的数据结构）；无轨迹的会话该字段缺省。
3. **轨迹数据改推送**：`serenityTrajectory/catalog` 这一条 typert remote stream 推**基线与更新帧**，取代今天的 30 秒轮询（`setInterval(30_000)`）与 `serenity-trajectory-changed` 事件重取。
4. **就绪门**：宿主会话基线 与 轨迹清单基线都到齐才出列表，未到齐出骨架；不出「先会话、后轨迹」的换脸。
5. **C 层 DOM 装饰退场**：`trajectory-sidebar.ts` 的 `MutationObserver` ＋ `/serenity/trajectories?sessionIds=` 第二套轮询删除；两行文字由行渲染直接画。
6. **轨迹由会话创建并绑定**：普通会话右键新增「创建并绑定轨迹」动作；服务端建 `AGENT_SESSIONS/<日期>--<代码>--<描述>/` 并写 `current.dsh_session_bind`；随后一条更新帧到家，同一行当场变轨迹行。

## 1. 背景与 owner 定的方向

来源：本轨迹 `LOG/LOG.md`（2026-12-17 08:4x 交接段）。owner 两轮意见的落点：

- 第一轮：保留从 sessions 取数据，但 sessions 中要有轨迹的数据，单一接口；同时**轨迹未创建的会话也能正常渲染**（轨迹由会话创建并绑定，生命周期合理）。
- 第二轮（问「dsh 的 stream 不能扩展吗」）：传输层用 **typert remote stream**；并明确「仍不是把字段塞进 `session.control` 的 `SessionListState`」—— 那是第二条 stream（同连接、同协议、同 stream 语义）。
- 本轨迹令：先验证可行性（探针）→ 通了按该方案出设计稿给 owner 审核。

## 2. 事实底数（已核，带坐标）

### 2.1 宿主 session 行不能合法挂轨迹字段（被否路线）

- 侧边栏会话行的唯一扩展口是 **session projection**：`sessionProjections` 提供的是「**该会话自身事件日志的纯同步 fold**」（`src/surface/http.ts` 一代的投影读法同规）。
- 轨迹事实（名称、置顶、唤醒、载体绑定）在**磁盘**（`AGENT_SESSIONS/` 目录、`.trajectory-pins.json`、`current.dsh_session_bind`），**不是会话事件** ⇒ 折不进投影。
- 往会话日志写自定义事件需 `ignorable` 标记才能过宿主持久化读门，而 `Session.append` 没有 `ignorable` 槽位 ⇒ 强行写会让会话日志不可解读。
- ⇒ 「让宿主 session 行自己带轨迹字段」这条路**不存在**；只能另开一条我们能控制的流，再在体验层合成单一模型。

### 2.2 typert remote stream 可行（探针实测，1.160.1-dev.1）

探针做法（两半，均为临时代码，出稿后已删）：

- **服务端**：新 `class SerenityTrajectoryProbe extends TypertRemoteService`，`super(ctx, 'serenityTrajectory', { namespace: 'serenityTrajectory' })`；方法 `async *catalog(request, signal)` 标为 stream（`@Remote({ mode: 'stream' })` 的等价写法，见下）；`ctx.plugin(SerenityTrajectoryProbe)` 装配。
- **客户端**：手写 `TypertRemoteContribution`（`descriptors:[{ id, service:'serenityTrajectory', namespace:'serenityTrajectory', method:'catalog', mode:'stream', invocation:{kind:'direct'}, parameters:[{name:'request', wire:'request', source:'json', codec: strict 形状}], cancellation:{parameter:'signal'}, result: strict 形状 }]`），`await ctx.remote.$mount(contribution)` 后 `for await` 收帧。
- 观测面：每收到一帧把 `{ item, receivedAt }` 写进 `document.documentElement.dataset.serenityProbe`；用 `browser_slot` 在 3080 页面读回。

**实测读数**（3080 真机页面，一次完整流）：

| 帧 | 服务端 `at` | 客户端 `receivedAt` | 间隔 |
|---|---|---|---|
| baseline seq 0 | 1797468867840 | 1797468867856 | — |
| delta seq 1 | 1797468868090 | 1797468868091 | 与基线 250 ms |
| delta seq 2 | 1797468868357 | 1797468868357 | 267 ms |
| delta seq 3 | 1797468868607 | 1797468868607 | 250 ms |

客户端整段 `elapsed = 821 ms`，`status = complete`。⇒ **帧是逐条增量到达的**（服务端 yield 与客户端收到差 0~16 ms；若载体攒到流结束才倒出，四条 `receivedAt` 会挤在同一毫秒）。设计依赖「流常开、状态一变就推一帧」，这一条必须实测，不能只凭「有 frames 数组」。

**探针另押出三处实测约束**（正式实现必须照做）：

1. **tsdown（rolldown/oxc）不降级 TS5 标准装饰器**：`@Remote({ mode: 'stream' })` 会**原样**留在 `lib/index.js` 里成为 JS 装饰器语法（Node 22 解析失败）。⇒ 服务端**手工调用**协议自己的 `Remote` 装饰器：以 `{private:false, static:false, name:'catalog', addInitializer(fn){ fn.call(Object.create(prototype)) }}` 当 context 立即执行；写入的原型标记与语法版完全相同（`@deepseek-ai/dsh-typert-protocol/remote-methods` 字符串属性，另一份协议副本也读得到）。
2. **`methodParameterNames` 从 `Function.prototype.toString` 解析参数名** ⇒ 服务端方法参数必须是**纯标识符**（禁解构/默认值/rest）；构建后不得被改名。实测 `async *catalog(request, signal)` 经 tsdown 后参数名保留。
3. **客户端 `ctx.remote.<namespace>` 属性访问要求本 fiber 声明注入 `<namespace>` 服务**（`reflect.locate` 检查 `name in fiber.inject`）：探针首跑报 `cannot get property "remote.serenityTrajectory" without inject`。两条可行路：① 挂载后用不查注入的 `ctx.get('remote.serenityTrajectory')`；② `ctx.inject(['remote.serenityTrajectory'], …)` 等它就位（官方消费者如 workspace 对 `remote.directoryPicker` 就是写进 `inject` 数组）。**正式实现取 ②**（注入声明是显式的，②的失效形态是插件不激活而非静默抛错）。

运行期解析面：`@deepseek-ai/dsh-typert-protocol` 目前只在 devDependencies；实测它的运行时值可解析（`~/.dsh/profiles/node_modules/@deepseek-ai/dsh-typert-protocol` 存在，与 `dsh-tools` 同一层）。正式实现把它加进 `peerDependencies`（`^0.3.0-rc.2`）并走 `typecheck-host` 校验，**不**让它被 tsdown 内联（内联会带进一份 `Remote`/`mark` 副本；标记是字符串键所以能工作，但没必要多这一份）。

### 2.3 现状代码坐标（都在 `hooks/dsh-serenity-hooks/`）

| 面 | 文件 | 现状 |
|---|---|---|
| 轨迹清单（服务端单构造点） | `src/surface/http.ts:362` `describeActiveTrajectories(root, ctx)` | `/serenity/trajectories` 与 `/serenity/trajectory-catalog` 共用；**新流直接调它**，不另写一套 |
| 只读端点 | `src/surface/http.ts:800` `/serenity/trajectory-catalog?workspace=` | 按工作区路径解析 CCC 根（`cccRootForCwd`）；非 CCC 返回 `{root:null}` |
| 写端点 | `src/surface/http.ts:831` `/serenity/trajectory-action` | `pin`/`unpin`/`rename`/`archive`；闸门＝WebUI 头 + CCC 根 + 活跃目录名 |
| 客户端取数 | `src/client/workspace/trajectory-catalog.ts:131` `useTrajectoryCatalogs` | 30s `setInterval` 轮询 + `serenity-trajectory-changed` 重取 |
| CCC 过滤 | `src/client/workspace/tree.ts:371` | `if (carriers !== undefined && !carriers.has(id) && !summary.blank) continue` |
| flat 过滤 | `src/client/workspace/rows/WorkspaceBrowser.tsx:1036-1051` | `trajectoryCarriers` 把非载体会话从 flat 列表里剔除 |
| C 层 DOM 装饰 | `src/client/trajectory-sidebar.ts:514,1266,1280,1307` | `MutationObserver` + `/serenity/trajectories?sessionIds=` 轮询 + 行内画第二行文字 |
| 行结构与菜单 | `src/client/workspace/rows/Rows.tsx:553-565,672,687,701` | `node.trajectory` 已存在：切 `trajectory` 族右键菜单、置顶指示、双击改名让位 |
| 轨迹级置顶排序 | `src/client/workspace/tree.ts:482-483,552-566` | CCC 工作区置顶以 `trajectory.pinned` 为准 |

## 3. 方案

### 3.1 行模型：行＝会话

- `tree.ts:371` 那行过滤**删除**；`WorkspaceBrowser.tsx` 的 `trajectoryCarriers` flat 过滤**删除**。
- 所有会话（含无轨迹的、非 CCC 工作区的）按宿主原样出现；有轨迹的会话行多挂一个 `SessionNode.trajectory` 字段（`TrajectoryRowView`，已存在）。
- 排序不变：轨迹级置顶仍只在 CCC 工作区的**有轨迹行**上生效（`tree.ts:482` 的取法不变——`trajectory.pinned` 优先，未被任何轨迹钉住的会话 motions 按宿主 pin）。
- 非轨迹会话的行为：菜单是宿主 `session` 族（现状不变），多出一个「创建并绑定轨迹」项（见 §3.6）。

### 3.2 传输：一条常开的 `serenityTrajectory/catalog` 流

**服务端**（新增模块，建议 `src/trajectory/catalog-stream.ts`；`surface/http.ts` 只保留触发点）：

- 类 `SerenityTrajectoryCatalog extends TypertRemoteService`，`namespace = 'serenityTrajectory'`，唯一方法 `catalog(request, signal)`，`mode: 'stream'`。
- `request` 形状：`{ workspaces: Array<{ workspaceId: string; path: string }> }` — 客户端把当前侧边栏知道的全部工作区一次传进来（就是 `useTrajectoryCatalogs(workspaces)` 已经持有的那份）。
  - 为什么不传单个工作区：今天就是一个 hook 拉全部工作区；一工作区一条流会让 N 条流的生命周期各自漂。为什么不由服务端自己枚举：客户端行的键是 **workspaceId**，服务端只知道路径/根，`workspaceId↔path` 映射在宿主 workspace registry 里而客户端已经拿着它（`WorkspaceView`）。
  - 工作区列表变了（新增/删除）⇒ 客户端**重开**这条流（`useTrajectoryCatalogs` 的 `signature` 依赖现成）。重开成本 = 一次 mount 已在（namespace 不重挂），只是新开一条 stream。
- **帧模型**（三类，全部纯 JSON）：

| 帧 | 形状 | 何时发 |
|---|---|---|
| baseline | `{ kind: 'baseline', workspaceId, root: string \| null, trajectories: TrajectoryCatalogEntry[] }` | 打开流后，对 `request.workspaces` 里每个工作区各一条（非 CCC ⇒ `root:null, trajectories:[]`） |
| update | `{ kind: 'update', workspaceId, root, trajectories: TrajectoryCatalogEntry[] }` | 该工作区清单的**整份最新值**与上次发出的不同时 |
| ready | `{ kind: 'ready' }` | baseline 全部发完之后一条，标记「轨迹侧基线到齐」 |

  - 帧载荷直接复用服务端单构造点 `describeActiveTrajectories(root, ctx)` 的输出（`TrajectoryCatalogEntry` 原样，含 `dirName/code/name/carrierSessionId/carrierAlive/pinned/nextWakeAt/pendingWakes/...`），客户端投影出 `TrajectoryRowView`（`carrierSessionId` 非空的条目）。
  - **update 发整份而非 diff**：一行清单最大几十条、单条 ~200 B，整份 ≲ 数 KB；diff 要维护服务端影子状态并处理乱序/丢帧，收益不抵风险。客户端「整份替换该工作区的清单」是幂等的。
  - **判定「变了」**：服务端为该流保留上一次发出的 JSON 串，重算后序列化比较，相等就不发。这把「30 秒必喊一次」变成「变了才喊」。
- **重算触发点**（全部汇到同一个 `emit(workspaceId)`）：
  1. `/serenity/trajectory-action` 的 4 个写动作完成后（pin/unpin/rename/archive）→ 立刻重算该工作区；
  2. 新增的「创建并绑定轨迹」动作完成后（§3.6）→ 立刻重算；
  3. 周期巡检：每 30 秒重算一次（与今天客户端轮询同频）—— 名称以外的事实（唤醒、年龄、载体存活、别的轨迹新开的目录）都不经过我们的端点；
  4. 流被取消（客户端断开/关闭标签页）时 `signal` 中止 ⇒ 立刻清定时器与影子状态。

  ⚠️ 3 是现在设计里唯一「还在定时」的地方：它不产生网络往返，只在本地读盘比较；若以后要降到事件驱动，是**替换触发源**，客户端与协议不用改。

### 3.3 就绪门（`catalogReady`）

- 客户端持有两项基线：宿主会话列表（`sessions.list` 已有快照）与该流的所有 baseline。`ready` 帧（或请求里 0 个 workspace）之后 `catalogReady = true`。
- 侧边栏在 `catalogReady === false` 时渲染**骨架行**（与宿主现有 loading 态同形），**不**渲染只带会话的列表；就绪后一次性出「会话＋轨迹」的行 —— 消除换脸。
- 非 CCC 工作区不受影响：服务端对它们本就返回 `root: null`。但门是全局的一把（一条流覆盖所有工作区）：代价是首帧要等所有工作区基线；按今天实测规模（单 CCC ~20 条轨迹、读一次盘 ≲几十 ms）可接受；若将来工作区多到基线慢，再拆成「CCC 工作区才开门」的局部 key。

### 3.4 客户端装配

- `trajectory-catalog.ts`：`useTrajectoryCatalogs` 改为「订阅 `serenityTrajectory/catalog` 流 + 维护 `Map<workspaceId, TrajectoryCatalog>` + `ready` 标志」；数据形状（`TrajectoryCatalog`/`TrajectoryCatalogEntry`）**不变** ⇒ `trajectoryRowsByWorkspace` 以下的投影全部不动。
- 流的所有权：放在 workspace 插件 apply 的某个 effect 里（dispose ⇒ 调 `RemoteStreamHandle.dispose()` / `$mount` 的 disposer）；重开时旧流先 dispose。
- `SessionNode.trajectory` 仍由 `trajectoryRowsBySession(...).get(sessionId)` 挂（现状路径）。
- 删除：`useEffect` 里的 `setInterval(30_000)`；`window.addEventListener(TRAJECTORY_CHANGED_EVENT, …)` 及其 `dispatch`（`trajectory-actions.ts`）—— 写动作的反馈改由流推回来，不再靠客户端自己造事件。

### 3.5 C 层 DOM 装饰退场

- `startTrajectorySidebar()`（`trajectory-sidebar.ts`）整体删除：`MutationObserver`、`/serenity/trajectories?sessionIds=` 轮询、`data-*` 标记、注入 `<style>`。
- 两行文字（L1 = `name`，L2 = `code`／唤醒／与宿主标题不同时的宿主标题）由 `SessionNodeItem` 直接用行字段画：把 `secondLineOf`／`relativeWakeOf` 的判据搬进 `rows/Rows.tsx`（或同目录小模块）。
- 行高 44 px 只在有第二行时生效（与今天装饰一致）；回测降级（窄视口单行）随之简化，能删就删。
- 已有的右键「查看轨迹详情」菜单与轨迹动作菜单（`registerTrajectoryMenu` / `trajectory-menus.ts`）**保留**——它们本来就只依赖行上的 `trajectory`。

### 3.6 「创建并绑定轨迹」

- 触发：普通会话行右键菜单（`session` 族）加一项「创建并绑定轨迹」（`rows/session-actions` + `context-menus.tsx`）。
- 弹层：一个输入框（轨迹短名/描述，可空；空则由服务端用会话标题）＋确定/取消。
- 服务端：`/serenity/trajectory-action` 增加**第二种请求体**：
  - `{ action: 'createAndBind', root: string, sessionId: string, desc?: string }`
  - 闸门：WebUI 头；`root` 必须是 CCC 根（`cccRootForCwd(root) === root`）；`sessionId` 必须是该 CCC 下的真实会话且**当前未绑定**；`desc` 做与目录名同款的净化（禁路径分隔与 `_`/`.` 前缀）。
  - 动作：建 `AGENT_SESSIONS/<YYYY-MM-DD>--<S###?>--<desc>/`？——编号规则待实现时对接现有起名工具（`trajectory` 模块已有目录名生成规则，**不另写一份**）；写 `current.dsh_session_bind`（沿用 `trajectory/bind-file.ts` 的唯一写入口）；随后触发该工作区重算 ⇒ 推 update 帧。
  - 返回 `{ ok: true, dirName }`。
- 客户端收到 update 帧后：该会话行的 `trajectory` 从缺省变有值 ⇒ 菜单族切换、第二行出现、排序按轨迹级置顶 —— 全部是行渲染的机械后果，不需要额外的「刷新」代码。

### 3.7 写动作（pin / rename / archive）沿用 `/serenity/trajectory-action`

- 动作、闸门、落盘全不改；只把「写完之后客户端自己重取」换成「服务端写完推 update 帧」。
- 归档后该会话行的 `trajectory` 字段在下一帧里消失（`describeActiveTrajectories` 不再列出它）⇒ 行回落成普通会话行。

### 3.8 服务端实现形态（落地清单）

- 新模块 `src/trajectory/catalog-stream.ts`：`SerenityTrajectoryCatalog extends TypertRemoteService`，手工调用 `Remote` 装饰器（§2.2 约束 1）；`describeActiveTrajectories` 调用点，定时/动作触发重算，`signal` 清理。
- `src/index.ts` apply：`ctx.plugin(SerenityTrajectoryCatalog)`（与探针同一装配点）。
- `src/surface/http.ts`：动作写完调 `catalogStream.notify(root)`（注入而非 import 单例：`registerStatusApi` 拿得到那个服务实例，或另设轻量事件）。
- `package.json`：`peerDependencies` 加 `@deepseek-ai/dsh-typert-protocol: ^0.3.0-rc.2`（同步 `devDependencies` 精确版，走 `typecheck-host`）。
- `tests/`：服务端流用例（重算/去重/取消）；客户端 hook 用例（baseline→ready→update 序列、门关闭时的渲染）；DOM 装饰删除后对应测试删/改。

## 4. 接口契约（一表读完）

| 项 | 值 |
|---|---|
| namespace / service | `serenityTrajectory`（Cordis service key 与 namespace 同名） |
| method | `catalog`，`mode:'stream'`，direct |
| 参数 | `request: { workspaces: { workspaceId: string; path: string }[] }`（必须是纯标识符参数名） |
| 取消 | 末参 `signal: AbortSignal`（gateway 注入，不进 wire） |
| 帧 | `baseline` ／ `update` ／ `ready`（§3.2 表） |
| 幂等 | baseline/update 的 `trajectories` 是**整份**；客户端整份替换 |
| 非 CCC 工作区 | `root: null, trajectories: []`（不报错、不缺席） |
| 客户端挂载 | `ctx.remote.$mount(手写 contribution)`；方法取用 `ctx.inject(['remote.serenityTrajectory'], …)` |
| 失效语义 | 流断 ⇒ 客户端保留上一轮数据并重开（`RemoteStreamHandle` 断代重连由 gateway 负责；重开前不当成「清空」） |

## 5. 失效面与退路

- **gateway/SRC 不可用（未来宿主版本拿掉源模式发现）**：退路 = 同语义的 HTTP SSE 端点（`/serenity/trajectory-catalog-stream?workspaces=…`），帧形状与三种 kind 完全同构，客户端只需换传输函数。**不**退回到 30s 轮询。
- **`$mount` 的 strict codec 校验失败**：挂载即抛，开发期立刻可见（探针已实测 `validateContribution` 通过）。
- **流在半途断掉**：gateway 的 stream mux 断代会以 carrier 错误结束迭代；客户端收到后重开（保留旧数据）。
- **服务端重算读盘失败**：`describeActiveTrajectories` 内部各维是降级取数（读不到 ⇒ omit 字段，⛔ 不冒充「没有」）；整次重算抛错时**不发帧**（保留上一份），下拍再试 —— 「读不到 ≠ 不存在」。

## 6. 不变量与验收判据

不变量（实现时每条都要有测试钉住）：

| # | 不变量 |
|---|---|
| I1 | 行 = 会话：CCC 工作区的非轨迹会话也出现在列表里（`tree.ts` 过滤已删；变异：把过滤加回去 ⇒ 对应用例红） |
| I2 | 非 CCC 工作区行为与今天逐项一致 |
| I3 | 未就绪不出列表（就绪门）：`ready` 前渲染骨架；变异：ready 门恒 true ⇒ 骨架用例红 |
| I4 | 每个工作区的 `trajectories` 整份替换（不得出现半份） |
| I5 | 服务端只在清单变化时发 update（同值重算不刷帧；变异：去掉比较 ⇒ 刷帧用例红） |
| I6 | 流被取消后不再重算（`signal` 中止 ⇒ 定时器已清） |
| I7 | C 层装饰零残留：页面无 `MutationObserver` 驱动的第二行、无 `/serenity/trajectories?sessionIds=` 请求 |
| I8 | 创建并绑定后，同一行在下一帧即成为轨迹行（菜单族、第二行、置顶） |

验收（release 轨）：

- 门禁六项 + `typecheck-scripts`；`typecheck-host 0.3.0-rc.2`（新增 peer 依赖后必须跑）。
- 真机（3080 + `browser_slot`）：① 页面加载后 Network 只剩一条 `/api` stream，无 `/serenity/trajectory-catalog` 轮询、无 `/serenity/trajectories?sessionIds=`；② 未选中任何会话时列表正常；③ 普通会话右键「创建并绑定轨迹」→ 行出现第二行；④ 改名/置顶/归档后 ≤1 帧（非 30 秒）内 UI 变；⑤ 断网重连后列表恢复。
- dev 轨真机验收过 → release 轨。

## 7. 待 owner 裁的两点（各带默认）

1. **轨迹创建触发**：默认 = 普通会话右键「创建并绑定轨迹」；备选 = CCC 会话首条消息自动建。**默认取前者**（显式、可撤销，不替 owner 产生轨迹目录）。
2. **无载体的孤儿轨迹**（`carrierSessionId === null`）：在「行＝会话」模型下**不显示**（今天也只出现在 catalog 数据里、侧边栏没有它的行）。默认 = 隐藏并照旧挂账；若要显示，需另辟一个「孤儿轨迹」分组（不在本设计内）。

## 8. 被否项与代价（为什么不是那几条）

| 被否 | 理由 |
|---|---|
| 把轨迹字段塞进宿主 `session.control` 的 `SessionListState` | 宿主投影是会话事件的纯同步 fold；轨迹事实在盘上、无事件可折；自定义事件过不了持久化读门（§2.1） |
| 维护 `ui-workspace` fork 之外的替换 | 等于把「追踪上游」从一处变成两处；且 `SessionNode` 是我们 fork 的，字段扩展在 fork 内成本最低 |
| 保留 C 层 DOM 装饰，只把轮询换成流 | 装饰层要等 React 渲染完再改 DOM，是换脸的根源；且靠 `MutationObserver` 猜行身份，稳定性不如行自带字段 |
| 退回 HTTP SSE | 可行（§5 退路），但要新开一条与 gateway 并行的连接语义、鉴权与重连另写；typert stream 与宿主其他流共用连接与取消语义，且已实测可通 |
| 保留 30 秒轮询 | 「没变也喊」产生的是一致性噪声与无谓读盘；而且首帧就绪门在轮询模型下无法定义 |

## 9. 实现拆分（待 owner 批后照此开做）

对应 timeline 树 `tree-d55ef4ecc9d81889`（`decide` 已 done，`probe` 已 done）：

1. `design`：本设计稿定稿（owner 审完两问）。
2. `impl-server`：`catalog-stream.ts` + 触发点 + `peerDependencies` + 服务端测试 + 变异。
3. `impl-client`：hook 改订阅 + 就绪门 + 删 `tree.ts`/`WorkspaceBrowser` 过滤 + 行内两行 + 删 DOM 装饰。
4. `impl-create-bind`：右键动作 + 服务端 `createAndBind` + 测试。
5. `impl-release`：门禁全绿（含 `typecheck-host`）→ dev 轨真机验收 → release 轨。

（探针代码 `src/probes/typert-stream-probe.ts`、`src/client/typert-stream-probe.ts` 及 1.160.1-dev.1 的版本号属实验资产，本稿落盘后**移除**，不进任何发布。）
