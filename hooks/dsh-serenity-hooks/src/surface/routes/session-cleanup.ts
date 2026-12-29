/**
 * surface/routes/session-cleanup.ts — `/serenity/session-cleanup`：DSH 旧会话清理（预览 + 物理删）。
 */

import type { Context } from 'cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { hostSessions } from '../../host/access.js'
import { isoLocal } from '../../kernel/time.js'
import { sendJson } from '../http-io.js'
import { requireWebUi, type RouteTable } from '../shared-read.js'

const SESSION_CLEANUP_PATH = '/serenity/session-cleanup'

export function registerSessionCleanupRoute(webServer: RouteTable, ctx: Context): void {
  // ── 旧会话清理（v1.29 需求③，S142 用户拍板：lastActive 基准 + 手动按钮 + 直接物理删）──
  // GET  → 预览（dryRun：列出将删会话，不删）
  // POST { action:'cleanup', olderThanDays } → 执行物理删（x-serenity-ui 头限定——WebUI 按钮）
  webServer.register({
    kind: 'exact',
    path: SESSION_CLEANUP_PATH,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      try {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        const daysParam = Number(url.searchParams.get('olderThanDays') ?? '30')
        const days = Number.isFinite(daysParam) && daysParam >= 1 ? daysParam : 30
        // live 会话保护：删除前取当前 live id 集合（安全底线——绝不动正在跑的会话）
        // 🔴 2026-09-25 走收口层（F-06 残留收敛）：原先直接 `ctx.get('sessions')`，
        //    绕过了 `host/access` 的**唯一读取入口**（该层会吞掉 getter 抛错 ⇒ 失败模式一致为"缺失"）。
        //    行为无影响：`sessions` 是 injected 服务 ⇒ `hostSessions` 先属性读、再回落 `ctx.get`（超集）。
        const sessions = hostSessions(ctx)
        const liveIds = new Set<string>()
        if (sessions?.list) {
          for (const s of sessions.list()) {
            const id = s.id ?? s.header?.id
            if (id) liveIds.add(id)
          }
        }
        const { sessionsRootDir, performCleanupAsync, cutoffDaysAgo } = await import('../../trajectory/cleanup.js')
        const root = sessionsRootDir()

        if (req.method === 'GET') {
          const { candidates } = await performCleanupAsync(root, cutoffDaysAgo(days), liveIds, { dryRun: true })
          sendJson(res, 200, {
            root,
            olderThanDays: days,
            dryRun: true,
            count: candidates.length,
            candidates: candidates.map((c) => ({
              id: c.id,
              project: c.project,
              lastActive: isoLocal(c.lastActiveMs),
            })),
          })
          return
        }

        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'method not allowed' })
          return
        }
        if (!requireWebUi(req, res, '会话清理仅限 WebUI（client 专用）')) return
        const { result } = await performCleanupAsync(root, cutoffDaysAgo(days), liveIds)
        sendJson(res, 200, {
          root,
          olderThanDays: days,
          dryRun: false,
          deleted: result!.deleted,
          errors: result!.errors,
        })
      } catch (err: any) {
        sendJson(res, 400, { error: err.message ?? String(err) })
      }
    },
  })
}
