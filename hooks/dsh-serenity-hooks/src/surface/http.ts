/**
 * surface/http.ts — HTTP 状态接口的注册入口（WebUI 停靠栏数据源/开关通道 + 文件落盘）
 *
 * 路由按域拆入 `surface/routes/*`；本文件只保留 `registerStatusApi` 的编排序
 * （顺序与拆分前一致）与对外符号的 re-export，保证既有 import 一字不改。
 */

import type { Context } from 'cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
// 类型引用：拉入 webserver 包的 cordis 声明增强（ctx.webServer）；运行时擦除
import type {} from '@deepseek-ai/dsh-host-webserver'
import { hostService, hostSessions } from '../host/access.js'
import { withRouteDisposal } from '../host/effect.js'
import { DEFAULT_SERENITY_CONFIG_PATHS } from '../kernel/ccc.js'
import { cccRootForCwd } from '../kernel/ccc-roots.js'
import { environmentRoute } from './session-worktrees/route.js'
import { pathOfWorkspaceId, requireWebUi } from './shared-read.js'
import { registerFileUploadRoute } from './routes/file-upload.js'
import { registerStatusRoute } from './routes/status.js'
import { registerConfigRoute } from './routes/config.js'
import { registerCccsRoute } from './routes/cccs.js'
import { registerTrajectoriesRoutes } from './routes/trajectories.js'
import { registerSubscriptionsRoute } from './routes/subscriptions.js'
import { registerWeixinRoute, registerWeixinLoginRoute } from './routes/weixin.js'
import { registerEmailRoute } from './routes/email.js'
import { registerSessionCleanupRoute } from './routes/session-cleanup.js'
import { registerMeetingRoute } from './routes/meeting.js'
import { createMeetingManager } from '../meeting/manager.js'

export { FILE_UPLOAD_DIR, saveFileToTmp, sanitizeFileName } from './routes/file-upload.js'
export {
  describeActiveTrajectories, describeActiveTrajectoriesAsync, pathOfWorkspaceId,
  resolveWorkspace, resolveWorkspaceCore, trajectoryLabel, type TrajectoryCatalogEntry,
} from './shared-read.js'

interface StatusApiRegistration {
  configPaths?: string[]
  /** 轨迹清单变了（写动作落盘后）时唤醒 `serenityTrajectory/catalog` 流立刻重算。 */
  notifyCatalog?: () => void
}

export function registerStatusApi(ctx: Context, opts: StatusApiRegistration = {}): void {
  const configPaths = opts.configPaths ?? DEFAULT_SERENITY_CONFIG_PATHS
  const notifyCatalog = opts.notifyCatalog ?? (() => {})

  // 🔴 2026-11-24 真机事故修复：本函数注册的 14 条路由此前**全部丢弃 disposer**
  //    ⇒ 插件卸下时无人摘除，同进程再装配即撞宿主那条 duplicate route throw（整份插件判失败）。
  //    修法 = 经 withRouteDisposal 转发，路由定义一字未改。见 host/effect.ts 的成因全文。
  const webServer = withRouteDisposal(ctx, 'serenity status api routes', ctx.webServer)

  // /serenity/session-worktrees：会话环境卡片（轨迹/容器/工作树/工单/时间线）的只读采集路由。
  webServer.register(environmentRoute({
    service: <T>(name: string) => hostService<T>(ctx, name),
    sessions: () => hostSessions(ctx),
    rootFor: (cwd: string) => cccRootForCwd(cwd),
    workspacePath: (workspaceId: string) => pathOfWorkspaceId(ctx, workspaceId),
    webUiAllowed: (req: IncomingMessage, res: ServerResponse) =>
      requireWebUi(req, res, '环境信息仅限 WebUI（client 专用）'),
  }, () => ({})))

  // 注册顺序与拆分前逐条一致（路由表按注册次序撤销，顺序是行为的一部分）。
  registerFileUploadRoute(webServer, ctx)
  registerStatusRoute(webServer, ctx, { configPaths, notifyCatalog })
  registerConfigRoute(webServer, ctx)
  registerCccsRoute(webServer, ctx, { configPaths })
  registerTrajectoriesRoutes(webServer, ctx, { configPaths, notifyCatalog })
  registerSubscriptionsRoute(webServer, ctx)
  registerWeixinRoute(webServer, ctx)
  registerEmailRoute(webServer)
  registerWeixinLoginRoute(webServer, ctx)
  registerSessionCleanupRoute(webServer, ctx)
  registerMeetingRoute(webServer, ctx, createMeetingManager(ctx))
}
