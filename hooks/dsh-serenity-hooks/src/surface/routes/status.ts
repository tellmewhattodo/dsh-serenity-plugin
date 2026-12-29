/**
 * surface/routes/status.ts — `/serenity/status`：状态读数与安全模式开关。
 */

import type { Context } from 'cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { getStatus, setSafeMode } from '../status.js'
import { hostAliveProbe } from '../../trajectory/alive.js'
import { cccRootForCwd } from '../../kernel/ccc-roots.js'
import { sendJson } from '../http-io.js'
import { readBody, requireWebUi, resolveWorkspace, type RouteTable, type StatusApiOptions } from '../shared-read.js'

const ROUTE_PATH = '/serenity/status' // 非 /api：/api 前缀由 connection 路由拥有

export function registerStatusRoute(webServer: RouteTable, ctx: Context, opts: StatusApiOptions): void {
  const { configPaths } = opts
  webServer.register({
    kind: 'exact',
    path: ROUTE_PATH,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      try {
        if (req.method === 'GET') {
          const url = new URL(req.url ?? '/', 'http://127.0.0.1')
          const workspace = resolveWorkspace(ctx, { sessionId: url.searchParams.get('sessionId') ?? undefined, workspace: url.searchParams.get('workspace') ?? undefined })
          // 🔴 2026-12-13：把**唯一判活入口** `hostAliveProbe(ctx)` 传进去 ——
          //    侧边栏双层行要显示「在跑 / 空闲 / 未知」三态，靠的就是轨迹项的
          //    `carrierAlive`。⛔ 不在这里另判"文件在不在"（那会长出第二份会漂的判据）。
          const status = getStatus(workspace, configPaths, hostAliveProbe(ctx))
          // P2-7：附加 codeRuntime 装配态（WebUI 停靠栏可显示 PTC/Code Mode 是否可用）
          const runtime = ctx.get('codeRuntime') as { language?: string; isolation?: string } | undefined
          sendJson(res, 200, {
            ...status,
            ...runtime === undefined ? { codeRuntime: null } : { codeRuntime: { language: runtime.language, isolation: runtime.isolation } },
          })
          return
        }
        if (req.method === 'POST') {
          // safe-mode 是用户能力：POST 需 WebUI 专属头，agent 工具/curl 无法自行开关
          if (!requireWebUi(req, res, 'safe-mode 切换仅限 WebUI（agent 不可自行开关）')) return
          const raw = await readBody(req, 64 * 1024)
          const body = JSON.parse(raw) as { sessionId?: string; workspace?: string; on?: boolean }
          const workspace = resolveWorkspace(ctx, { sessionId: body.sessionId, workspace: body.workspace })
          const root = cccRootForCwd(workspace)
          if (!root) {
            sendJson(res, 404, { error: `no CCC found from workspace: ${workspace}` })
            return
          }
          const on = body.on === true
          const result = setSafeMode(root, on)
          sendJson(res, 200, { ...getStatus(workspace, configPaths), ...result })
          return
        }
        sendJson(res, 405, { error: 'method not allowed' })
      } catch (err: any) {
        sendJson(res, 400, { error: err.message ?? String(err) })
      }
    },
  })
}
