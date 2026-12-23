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
