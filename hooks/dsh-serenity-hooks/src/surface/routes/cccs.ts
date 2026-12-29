/**
 * surface/routes/cccs.ts — `/serenity/cccs`：候选认知容器（CCC）的只读枚举。
 */

import type { Context } from 'cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { cccRootForCwd, listCccs } from '../../kernel/ccc-roots.js'
import { listTrajectoryConstraints } from '../../trajectory/policy/profile.js'
import { sendJson } from '../http-io.js'
import { resolveWorkspace, type RouteTable } from '../shared-read.js'

const CCCS_PATH = '/serenity/cccs'

export function registerCccsRoute(webServer: RouteTable, ctx: Context): void {
  // /serenity/cccs：候选认知容器列表（v1.26.2；**原**为设置面板「开放容器」白名单选择的数据源——
  // 该面板区已随面 E 退役，2026-10-15；本端点本身保留，仍是 CCC 枚举的只读口）
  // 只读；与 轨迹约束调试页/微信桥**同一** listCccs——工作区注册表 ∪ 持久化会话 ∪ live）
  webServer.register({
    kind: 'exact',
    path: CCCS_PATH,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      try {
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: 'method not allowed' })
          return
        }
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        const workspace = resolveWorkspace(ctx, { sessionId: url.searchParams.get('sessionId') ?? undefined, workspace: url.searchParams.get('workspace') ?? undefined })
        const root = cccRootForCwd(workspace) ?? ''
        // C2：枚举归 ccc-roots（不再绕 trajectory-debug.js 加载整条 轨迹约束链）；
        // CccEntry 带 name + roles ⇒ 面板选择器需要的字段齐备（与旧 discoverCccs 输出同形）。
        const cccs = await listCccs(ctx, {
          defaultRoot: root,
          withRoles: true,
          rolesOf: (cccRoot) => {
            try {
              return listTrajectoryConstraints(cccRoot).map((p) => p.code)
            } catch {
              return [] // 读不到 = 这个 CCC 没有 轨迹约束（与"没配角色"同义）
            }
          },
        })
        sendJson(res, 200, { cccs })
      } catch (err: any) {
        sendJson(res, 400, { error: err.message ?? String(err) })
      }
    },
  })
}
