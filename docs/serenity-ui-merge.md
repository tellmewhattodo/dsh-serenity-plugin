# Serenity-UI 合并（v1.166.2-dev.5）

来源：`Serenity-UI`（MIT，2026-12-23 评估包）。原则：展示层进来，数据与动作仍归 dsp。

## 一期：状态面板与侧栏

- `SafeModePanel.tsx` 保留数据与写通道：`GET/POST /serenity/status`（`x-serenity-ui: 1`）、`GET /serenity/subscriptions`、航行 iframe（`workspace`/`theme`/`v` 参数与暗色跟随）、portal 定位；渲染层改为 `serenity-ui/SerenityPanel.tsx`。
- 面板轨迹条目直接取 `status.trajectories`（含 `carrierSessionId`），保持服务端近期靠前顺序；不按日期分组。点击条目展开并经 `uiWorkspace.openSession(carrierSessionId)` 跳转对应会话（轨迹与载体会话一对一）。
- 左侧列表不引入日期分组；`WorkspaceBrowser`/`Rows.tsx` 既有拖动、置顶、归档、重命名、分叉、右键、悬停卡、状态点、铭牌与档号章复制不变；铭牌档号章改用业务蓝。
- 颜色沿用 Serenity-UI 组件局部 `sui-*` 变量并随宿主 `body[data-ds-dark-theme]` 切深色；不引入全局主题覆盖。

## 二期：环境卡片与采集器

- 宿主 `conversation.session.panel.environment.row` 由 `@deepseek-ai/dsh-client-ui-session-panel` 声明；`dsh-timeline` 已装。`EnvironmentAdapter.tsx` 注册到该槽（order 10），不替换宿主目录行。
- 适配器从会话槽取 `sessionId`/`useProjection('workingDirectory')`/`useProjection('timeline')`/`useWorkspaces`/`useSessions`，状态仍走 `/serenity/status?sessionId=`；工作树数据走同源 `/serenity/session-worktrees`（WebUI 头 + owner + same-origin + scope 校验）。
- `src/surface/session-worktrees/` 由 Serenity-UI server 迁入，fs 读取改为异步 `node:fs/promises`；保留 no-follow/realpath、双向指针校验、2 仓并发、8s/15s 超时与取消。无 `.worktrees.json`/工单快照/网关配置时整块隐藏或返回 204，不造假数据。

## 被否方案

- 不整份替换 `WorkspaceBrowser` 为 `SessionList`（会丢拖动/菜单/归档/分叉/状态点）。
- 不引入日期分组（owner 2026-12-23 决定：保持近期靠前）。
- 不复制 `examples/` 预览壳与内嵌 React。
- 不把猪齿鱼网关凭据放入客户端或会话文件。

## 三、Desktop 0.16.0 `ui-workspace` 扩展点补齐（v1.166.9-dev.6）

DSH Desktop 0.16.0 的 `dsh-desktop-workbenches` 在 `apply` 里直接调用 `ctx.uiWorkspace.registerSessionReuseFilter` 与 `registerSessionOpener`（无 typeof 守卫），并带守卫调用 `registerSessionFilter` / `registerWorkspaceFilter` / `registerWorkspaceDeleteHandler` / `registerSessionStarter`。dsp `cordis.patch.yml` 禁用官方 `@deepseek-ai/dsh-client-ui-workspace` 后必须提供同名服务；旧 fork 缺这些方法，普通模式启动即 TypeError。

来源：`dataelement/dsh-desktop` v0.16.0 的 `patches/@deepseek-ai+dsh-client-ui-workspace+0.3.0-rc.2.patch`（2026-12-28 拉取）。按该补丁的 `UiWorkspaceService` 补齐十个扩展点：

- `registerSessionOpener` / `registerSessionReuseFilter` / `registerSessionFilter` / `isSessionVisible`
- `registerWorkspaceFilter` / `isWorkspaceVisible` / `registerWorkspaceDeleteHandler` / `deleteWorkspace`
- `deleteSession` / `registerSessionStarter`
- 配套语义：`openSession` 与 `openWorkspaceSession` 走 opener（workspace 来源带 `{ workspaceId, created }`）；空会话复用命中 `isSessionVisible` 与 reuse filter；`startSession` 命中 starter 即接管；`sessionVisibility` / `workspaceVisibility` 由 filter 订阅驱动失效计数
- 侧边栏：`WorkspaceBrowser` 按可见性过滤会话与工作区（搜索也用过滤后的 list），`deleteWorkspace` 经 service 调 handler，false 或无 handler 回落 `workspaces.delete`
- `deleteSession` 需要 Host Session delete 能力（由 Desktop 的 `dsh-api-session-controller` 补丁提供）；标准宿主没有该能力时抛出明确错误

未移植（不在本次启动崩溃路径，`dsh-desktop-workbenches` 不调用）：Desktop 补丁新增的两个槽 `sidebar.workspaces.title` / `sidebar.workspaces.collection` 与 `SearchResultItem` 的 `renderSlot` 参数。后续若有 Desktop 插件依赖，再按同一补丁补齐。

回归测试：`hooks/dsh-serenity-hooks/tests/workspace-extension-points.test.ts`（11 条；4 个变异靶已红并还原）。
