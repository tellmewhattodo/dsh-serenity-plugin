/**
 * surface/routes/config.ts — `/serenity/config`：插件全局配置读写 + knownWorkspaces 投影。
 */

import type { Context } from 'cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { hostService } from '../../host/access.js'
import { workspaceDirectoryOf, type HostWorkspaceRegistryLike } from '../../host/workspace-path.js'
import { readAdvancedSettings, toWire, applyWirePatch, projectKnownWorkspaces } from '../../kernel/config.js'
import { sendJson } from '../http-io.js'
import { readBody, requireWebUi, type RouteTable } from '../shared-read.js'

const CONFIG_PATH = '/serenity/config'

export function registerConfigRoute(webServer: RouteTable, ctx: Context): void {
  // /serenity/config：plugin 全局配置读写（v1.21 面板数据源；v1.22 全局化——
  // 归属原则：账号密码/gateway 监听是 plugin 级能力，存 ~/.dsh/serenity-hooks.json，
  // 不依赖任何具体 CCC。client 专属头）
  // GET  → wire 形态（密码 hash 永不返回；accounts 只含 id/user/hasPassword）
  // PUT  → wire patch 应用（新账号必须带 pass；既有账号 pass 空=保留原 hash）
  webServer.register({
    kind: 'exact',
    path: CONFIG_PATH,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      try {
        if (!requireWebUi(req, res, '高级设定仅限 WebUI（client 专用）')) return
        if (req.method === 'GET') {
          // v1.28.0 适配 0.1.2-rc.1 A2 方案 A′：响应附 knownWorkspaces（host workspaceRegistry
          // 投影 + 白名单过滤）——rc.1 workspace.list unary 删除，AccountsEditor 白名单下拉
          // 数据源改走 gateway 自有配置接口，零 WS 介入。
          const settings = readAdvancedSettings()
          let known: Array<{ path: string; title: string }> = []
          try {
            const registry = hostService<HostWorkspaceRegistryLike>(ctx, 'workspaceRegistry')
            const rows = (registry?.list?.() ?? []).map((w) => ({
              path: workspaceDirectoryOf(registry, w),
              title: w.title,
            }))
            known = projectKnownWorkspaces(rows, settings.gateway.workspaces)
          } catch {
            /* workspace 服务不可用 → 空列表（面板显示"暂无可选工作区"） */
          }
          sendJson(res, 200, { config: toWire(settings), knownWorkspaces: known })
          return
        }
        if (req.method === 'PUT') {
          const raw = await readBody(req, 128 * 1024)
          const body = JSON.parse(raw) as { config?: Partial<ReturnType<typeof toWire>> }
          const saved = applyWirePatch(body.config ?? {})
          // 通知 gateway 重建（第二监听器配置/账号变化后立即生效）
          try {
            (ctx as unknown as { emit?: (name: string, payload?: unknown) => void }).emit?.('serenity/config-updated')
          } catch {
            /* 事件通知失败不影响保存结果 */
          }
          sendJson(res, 200, { config: toWire(saved) })
          return
        }
        sendJson(res, 405, { error: 'method not allowed' })
      } catch (err: any) {
        sendJson(res, 400, { error: err.message ?? String(err) })
      }
    },
  })
}
