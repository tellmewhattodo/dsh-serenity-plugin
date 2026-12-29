/**
 * surface/routes/email.ts — `/serenity/email`：邮箱桥面板数据（全局账号只读 + 本 CCC 路由/hook 编辑 + 测试连接）。
 */

import type { IncomingMessage, ServerResponse } from 'node:http'
import { sendJson } from '../http-io.js'
import { readBody, requireCcc, requireWebUi, type RouteTable } from '../shared-read.js'

const EMAIL_PATH = '/serenity/email'

export function registerEmailRoute(webServer: RouteTable): void {
  // /serenity/email：ACC 邮箱桥面板数据（全局账号只读 + 本 CCC email 路由/hook 编辑 + 测试连接）
  webServer.register({
    kind: 'exact',
    path: EMAIL_PATH,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      try {
        if (!requireWebUi(req, res, '邮箱桥配置仅限 WebUI（client 专用）')) return
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        if (req.method === 'GET') {
          const chk = requireCcc(url.searchParams.get('ccc') ?? undefined)
          if (!chk.ok) {
            sendJson(res, 400, { error: chk.error })
            return
          }
          const { readSimpleSettings } = await import('../settings.js')
          const { readCccEmailSettings } = await import('../../email/route.js')
          const { accountBound, isAccountAllowedForCcc } = await import('../../email/accounts.js')
          const { emailPollerStatus } = await import('../../email/poller.js')
          const { findDirNameByCode } = await import('../../trajectory/policy/profile.js')
          const { readCccName } = await import('../../kernel/ccc.js')
          const { readAccountBindings } = await import('../../trajectory/account-binding.js')
          const global = readSimpleSettings().email
          const ccc = readCccEmailSettings(chk.root)
          const name = readCccName(chk.root)
          const bindings = readAccountBindings(chk.root, 'email').bindings.map((b) => ({
            trajectory: b.code,
            dirName: b.dirName,
            accountId: b.accountId,
            accountExists: global.accounts.some((a) => a.accountId === b.accountId),
            targetExists: (() => {
              try {
                return findDirNameByCode(chk.root, b.code) !== null
              } catch {
                return false
              }
            })(),
          }))
          sendJson(res, 200, {
            global: { enabled: global.enabled, pollIntervalSec: global.pollIntervalSec },
            accounts: global.accounts.map((a) => ({
              accountId: a.accountId,
              address: a.address,
              name: a.name ?? null,
              enabled: a.enabled !== false,
              bound: accountBound(a),
              allowed: isAccountAllowedForCcc(a, name, chk.root),
              allowCccs: a.allowCccs ?? ['*'],
            })),
            pollers: emailPollerStatus(),
            ccc: {
              enabled: ccc.enabled,
              hook: ccc.hook ?? null,
              bindings,
              routes: ccc.routes.map((r) => ({
                ...r,
                targetExists: (() => {
                  try {
                    return findDirNameByCode(chk.root, r.trajectory) !== null
                  } catch {
                    return false
                  }
                })(),
              })),
            },
          })
          return
        }
        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'method not allowed' })
          return
        }
        const body = JSON.parse(await readBody(req, 64 * 1024)) as {
          action?: string
          ccc?: string
          enabled?: boolean
          hook?: string
          routes?: Array<Record<string, unknown>>
          accountId?: string
        }
        const chk = requireCcc(body.ccc)
        if (!chk.ok) {
          sendJson(res, 400, { error: chk.error })
          return
        }
        const root = chk.root
        if (body.action === 'save-ccc') {
          const { readCccEmailSettings, saveCccEmailSettings } = await import('../../email/route.js')
          const existing = readCccEmailSettings(root)
          // 面板不再编辑路由表（改用轨迹目录 `email-account` 绑定文件）；
          // body.routes **未提供 = 保留旧 routes**（向前兼容，⛔ 不能当成 [] 抹掉存量配置）。
          let routes = existing.routes
          if (body.routes !== undefined) {
            if (!Array.isArray(body.routes)) {
              sendJson(res, 400, { error: 'invalid routes (expected array)' })
              return
            }
            const parsed: Array<{ account?: string; from?: string; to?: string; subject?: string; trajectory: string }> = []
            for (const r of body.routes) {
              const trajectory = typeof r?.trajectory === 'string' ? r.trajectory.trim() : ''
              if (trajectory === '') {
                sendJson(res, 400, { error: 'each email route needs a non-empty trajectory' })
                return
              }
              const route: { account?: string; from?: string; to?: string; subject?: string; trajectory: string } = { trajectory }
              for (const key of ['account', 'from', 'to', 'subject'] as const) {
                if (typeof r?.[key] === 'string' && (r[key] as string).trim() !== '') route[key] = (r[key] as string).trim()
              }
              if (route.account === undefined && route.from === undefined && route.to === undefined && route.subject === undefined) {
                sendJson(res, 400, { error: 'each email route needs at least one match condition (account/from/to/subject)' })
                return
              }
              const { findDirNameByCode } = await import('../../trajectory/policy/profile.js')
              if (findDirNameByCode(root, trajectory) === null) {
                sendJson(res, 400, { error: `unknown trajectory: ${trajectory} (no such trajectory code in ${root})` })
                return
              }
              parsed.push(route)
            }
            routes = parsed
          }
          const hook = typeof body.hook === 'string' && body.hook.trim() !== '' ? body.hook.trim() : undefined
          saveCccEmailSettings(root, { enabled: body.enabled === true, routes, ...(hook ? { hook } : {}) })
          sendJson(res, 200, { saved: routes.length, enabled: body.enabled === true })
          return
        }
        if (body.action === 'test-account') {
          const { readSimpleSettings } = await import('../settings.js')
          const { resolveEmailAccount } = await import('../../email/accounts.js')
          const { testEmailAccount } = await import('../../email/bridge.js')
          const { readCccName } = await import('../../kernel/ccc.js')
          const resolved = resolveEmailAccount(readSimpleSettings().email, {
            ...(typeof body.accountId === 'string' ? { accountId: body.accountId } : {}),
            cccName: readCccName(root),
            cccRoot: root,
          })
          if (!resolved.ok) {
            sendJson(res, 400, { ok: false, code: resolved.code, error: resolved.error })
            return
          }
          const result = await testEmailAccount(resolved.account)
          sendJson(res, result.ok ? 200 : 502, result)
          return
        }
        sendJson(res, 400, { error: `unsupported action: ${body.action ?? ''}` })
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) })
      }
    },
  })
}
