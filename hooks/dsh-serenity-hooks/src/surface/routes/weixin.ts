/**
 * surface/routes/weixin.ts — `/serenity/weixin` 配置面与 `/serenity/weixin/login` 扫码状态轮询。
 */

import type { Context } from 'cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { sendJson } from '../http-io.js'
import { readBody, requireCcc, requireWebUi, type RouteTable } from '../shared-read.js'

const WEIXIN_PATH = '/serenity/weixin'

/** 进行中的扫码登录（loginKey → 状态；进程内，5min 有效） */
const weixinLogins = new Map<string, {
  root: string
  qrcode: string
  startedAt: number
  polling: boolean
}>()

const WEIXIN_LOGIN_TTL_MS = 5 * 60_000

export function registerWeixinRoute(webServer: RouteTable, ctx: Context): void {
  // /serenity/weixin：微信桥 CCC 级配置（F4c-3，v1.27.0 实验性；S142 用户拍板——
  // 配置归 CCC + 显式 ccc 参数 + 面板扫码）。全部 x-serenity-ui 头限定（client 专属）。
  // GET ?ccc=<root> → { enabled, accounts[]（脱敏）, routes[], bridgeStatus[] }
  // POST { action: 'login-start', ccc } → { qrcode, qrcode_img_content, loginKey }
  // GET /serenity/weixin/login?key=<loginKey> → { status, accountId?, tokenSaved?, error? }
  // POST { action: 'remove-account', ccc, accountId } → 移除（serenity.json + localstore + 停桥）
  // POST { action: 'save-routes', ccc, routes } / { action: 'set-enabled', ccc, enabled }
  webServer.register({
    kind: 'exact',
    path: WEIXIN_PATH,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      try {
        if (!requireWebUi(req, res, '微信桥配置仅限 WebUI（client 专用）')) return
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')

        if (req.method === 'GET') {
          const rootParam = url.searchParams.get('ccc') ?? undefined
          const chk = requireCcc(rootParam)
          if (!chk.ok) {
            sendJson(res, 400, { error: chk.error })
            return
          }
          const { readWeixinSettings } = await import('../../im/route.js')
          const { weixinBridgeStatus } = await import('../../im/bridge.js')
          const settings = readWeixinSettings(chk.root)
          const bridge = weixinBridgeStatus().find((b) => b.ccc === chk.root)
          // accounts 脱敏：只回元信息 + 是否已绑定（token 永不落 wire）
          //
          // 🔴 **2026-10-19（P2 面板）修：必须回 `channel`** —— 原先这里不发这个字段，
          //    而面板按 `a.channel` 选显示名与表单（扫码 vs 凭据）。缺字段 ⇒ 面板把**每个账号
          //    都当微信**：QQ 账号显示成「微信」、且只提供扫码绑定（对 QQ 无意义）。
          //    症状极像"QQ 没配"，实际是**读数面缺一格**（同族：D151 引用失效、T4 promptSource）。
          const { imCredentialBound } = await import('../../im/route.js')
          const { normalizeAccountChannel } = await import('../../im/accounts.js')
          const accounts = (settings.accounts ?? []).map((a) => {
            const channel = normalizeAccountChannel((a as { channel?: string }).channel)
            return {
              accountId: a.accountId,
              name: a.name ?? undefined,
              enabled: a.enabled !== false,
              channel,
              bound: imCredentialBound(chk.root, a.accountId, channel),
            }
          })
          const { listImBindingRows } = await import('../../im/route.js')
          const { findDirNameByCode } = await import('../../trajectory/policy/profile.js')
          const bindings = listImBindingRows(chk.root).map((b) => {
            let targetExists = false
            try {
              targetExists = findDirNameByCode(chk.root, b.trajectory) !== null
            } catch {
              targetExists = false
            }
            return { ...b, targetExists }
          })
          sendJson(res, 200, {
            enabled: settings.enabled === true,
            botType: settings.botType ?? undefined,
            accounts,
            routes: settings.routes ?? [],
            bindings,
            bridge: bridge?.accounts ?? [],
          })
          return
        }

        if (req.method !== 'POST') {
          sendJson(res, 405, { error: 'method not allowed' })
          return
        }

        const raw = await readBody(req, 128 * 1024)
        const body = JSON.parse(raw) as {
          action?: string
          ccc?: string
          accountId?: string
          routes?: Array<{ user: string; trajectory: string }>
          enabled?: boolean
          /** add-qq-account：QQ 开放平台机器人 appId */
          appId?: string
          /** add-qq-account：机器人 appSecret（**凭据**，只落 localstore，不回 wire） */
          appSecret?: string
          /** add-qq-account：展示名（可选） */
          name?: string
        }
        const chk = requireCcc(body.ccc)
        if (!chk.ok) {
          sendJson(res, 400, { error: chk.error })
          return
        }
        const root = chk.root

        // login-start：出码（进程内调 iLink get_bot_qrcode；无需凭据）→ 存 loginKey 供轮询
        if (body.action === 'login-start') {
          const { fetchQRCode } = await import('../../im/ilink.js')
          const { randomUUID } = await import('node:crypto')
          // 清理过期登录
          for (const [key, v] of weixinLogins) {
            if (Date.now() - v.startedAt > WEIXIN_LOGIN_TTL_MS) weixinLogins.delete(key)
          }
          const { readWeixinSettings } = await import('../../im/route.js')
          const settings = readWeixinSettings(root)
          const qr = await fetchQRCode({ botType: settings.botType ?? undefined })
          const loginKey = randomUUID()
          weixinLogins.set(loginKey, { root, qrcode: qr.qrcode, startedAt: Date.now(), polling: false })
          sendJson(res, 200, { qrcode: qr.qrcode, qrcode_img_content: qr.qrcode_img_content, loginKey })
          return
        }

        // remove-account：移除账号（serenity.json 结构 + localstore 凭据 + 停桥重建）
        if (body.action === 'remove-account') {
          if (!body.accountId) {
            sendJson(res, 400, { error: 'missing accountId' })
            return
          }
          const { removeWeixinAccount } = await import('../../im/route.js')
          const { syncCccBridge } = await import('../../im/bridge.js')
          removeWeixinAccount(root, body.accountId)
          syncCccBridge(ctx, root)
          sendJson(res, 200, { removed: body.accountId })
          return
        }

        // save-routes：保存路由表（整体替换；校验目标轨迹存在）
        if (body.action === 'save-routes') {
          const raw = body.routes ?? []
          if (!Array.isArray(raw)) {
            sendJson(res, 400, { error: 'invalid routes (expected [{user, trajectory}, ...])' })
            return
          }
          // 路由目标 = 认知轨迹编码（owner 2026-10-19 令：微信桥路由表为 user → 认知轨迹的映射）。
          const routes: Array<{ user: string; trajectory: string }> = []
          for (const r of raw as Array<{ user?: unknown; trajectory?: unknown }>) {
            const user = typeof r?.user === 'string' ? r.user : ''
            const code = typeof r?.trajectory === 'string' ? r.trajectory : ''
            if (user === '' || code === '') {
              sendJson(res, 400, { error: 'invalid routes (each row needs non-empty user and trajectory)' })
              return
            }
            routes.push({ user, trajectory: code })
          }
          const { saveWeixinRoutes } = await import('../../im/route.js')
          const { findDirNameByCode } = await import('../../trajectory/policy/profile.js')
          for (const r of routes) {
            if (findDirNameByCode(root, r.trajectory) === null) {
              sendJson(res, 400, { error: `unknown trajectory: ${r.trajectory} (no such trajectory code in ${root})` })
              return
            }
          }
          saveWeixinRoutes(root, routes)
          sendJson(res, 200, { saved: routes.length })
          return
        }

        // set-enabled：切换总开关（启用时无账号/无路由 → 400 提示先绑定）
        if (body.action === 'set-enabled') {
          const enabled = body.enabled === true
          const { readWeixinSettings, setWeixinEnabled } = await import('../../im/route.js')
          const { syncCccBridge } = await import('../../im/bridge.js')
          const settings = readWeixinSettings(root)
          if (enabled && (settings.accounts ?? []).length === 0) {
            sendJson(res, 400, { error: '启用前请先扫码绑定至少一个账号' })
            return
          }
          setWeixinEnabled(root, enabled)
          if (enabled) syncCccBridge(ctx, root)
          else {
            const { stopCccBridge } = await import('../../im/bridge.js')
            stopCccBridge(root)
          }
          sendJson(res, 200, { enabled })
          return
        }

        // QQ 账号：面板表单提交
        //
        // 微信靠扫码出账号；QQ 没有扫码形态 ⇒ 表单收 AppID + AppSecret，否则用户只能手写 localstore。
        // 落点（与装配处同源，勿另造）：结构进 serenity.json 的账号行（含 channel:'qq'），
        // 凭据进 localstore（`QQ_<A>_APPID|SECRET`）。
        if (body.action === 'add-qq-account') {
          const appId = (body.appId ?? '').trim()
          const appSecret = (body.appSecret ?? '').trim()
          if (appId === '' || appSecret === '') {
            sendJson(res, 400, { error: 'appId 与 appSecret 都必须填（只填一个等于没绑）' })
            return
          }
          const { readWeixinSettings, upsertWeixinAccount, writeQqCredential, nextQqAccountId } = await import('../../im/route.js')
          const { syncCccBridge } = await import('../../im/bridge.js')
          const before = readWeixinSettings(root)
          const accountId = (body.accountId ?? '').trim() !== '' ? body.accountId!.trim() : nextQqAccountId(before)
          // ① 结构：追加一行（channel 显式写 'qq'——缺省会被归一成 weixin）
          upsertWeixinAccount(root, {
            accountId,
            name: (body.name ?? '').trim() !== '' ? body.name!.trim() : undefined,
            channel: 'qq',
            enabled: true,
          } as never)
          // ② 凭据：写 localstore
          writeQqCredential(root, accountId, { appId, appSecret })
          // ③ 起桥（已启用才起；未启用只落配置——与微信扫码路径同款）
          if (before.enabled) syncCccBridge(ctx, root)
          sendJson(res, 200, { accountId, channel: 'qq', saved: true })
          return
        }

        // 飞书账号：面板表单提交（与 QQ 同形：App ID + App Secret → localstore；
        // 配置时顺带检查必要权限，结果随回执返回给面板直接提示）
        if (body.action === 'add-feishu-account') {
          const appId = (body.appId ?? '').trim()
          const appSecret = (body.appSecret ?? '').trim()
          if (appId === '' || appSecret === '') {
            sendJson(res, 400, { error: 'appId 与 appSecret 都必须填（只填一个等于没绑）' })
            return
          }
          const { readWeixinSettings, upsertWeixinAccount, writeFeishuCredential, nextFeishuAccountId } = await import('../../im/route.js')
          const { syncCccBridge } = await import('../../im/bridge.js')
          const { checkFeishuPermissions } = await import('../../im/feishu-permissions.js')
          const before = readWeixinSettings(root)
          const accountId = (body.accountId ?? '').trim() !== '' ? body.accountId!.trim() : nextFeishuAccountId(before)
          upsertWeixinAccount(root, {
            accountId,
            name: (body.name ?? '').trim() !== '' ? body.name!.trim() : undefined,
            channel: 'feishu',
            enabled: true,
          } as never)
          writeFeishuCredential(root, accountId, { appId, appSecret })
          if (before.enabled) syncCccBridge(ctx, root)
          const permission = await checkFeishuPermissions({ appId, appSecret })
          sendJson(res, 200, { accountId, channel: 'feishu', saved: true, permission })
          return
        }

        // 飞书账号权限检查（配置后重查：补齐权限/发布版本后点面板「检查权限」）
        if (body.action === 'check-feishu-permissions') {
          const accountId = (body.accountId ?? '').trim()
          if (accountId === '') {
            sendJson(res, 400, { error: 'missing accountId' })
            return
          }
          const { readFeishuCredential } = await import('../../im/route.js')
          const { checkFeishuPermissions } = await import('../../im/feishu-permissions.js')
          const cred = readFeishuCredential(root, accountId)
          if (!cred) {
            sendJson(res, 400, { error: `飞书账号未绑定凭据: ${accountId}` })
            return
          }
          const permission = await checkFeishuPermissions(cred)
          sendJson(res, 200, { accountId, permission })
          return
        }

        sendJson(res, 400, { error: `unsupported action: ${body.action ?? ''}` })
      } catch (err: any) {
        sendJson(res, 400, { error: err.message ?? String(err) })
      }
    },
  })
}

export function registerWeixinLoginRoute(webServer: RouteTable, ctx: Context): void {
  // GET /serenity/weixin/login?key=<loginKey>：扫码状态轮询（面板 1s 间隔）
  webServer.register({
    kind: 'exact',
    path: `${WEIXIN_PATH}/login`,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      try {
        if (!requireWebUi(req, res, '微信桥配置仅限 WebUI（client 专用）')) return
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: 'method not allowed' })
          return
        }
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        const key = url.searchParams.get('key') ?? ''
        const login = weixinLogins.get(key)
        if (!login) {
          sendJson(res, 404, { error: 'login not found or expired' })
          return
        }
        if (Date.now() - login.startedAt > WEIXIN_LOGIN_TTL_MS) {
          weixinLogins.delete(key)
          sendJson(res, 200, { status: 'expired' })
          return
        }

        const { pollQRStatus } = await import('../../im/ilink.js')
        const { readWeixinSettings } = await import('../../im/route.js')
        const settings = readWeixinSettings(login.root)
        const status = await pollQRStatus({ baseUrl: undefined, qrcode: login.qrcode })

        switch (status.status) {
          case 'confirmed': {
            // confirmed → 写凭据（localstore）+ 账号元信息（serenity.json）→ 停桥重建
            if (!status.bot_token) {
              sendJson(res, 200, { status: 'error', error: 'confirmed but no bot_token' })
              return
            }
            const { upsertWeixinAccount, writeWeixinCredential, nextWeixinAccountId } = await import('../../im/route.js')
            const { syncCccBridge } = await import('../../im/bridge.js')
            // 多账号：每次扫码生成最小未占用 id（移除中间账号后复用，不冲突）
            const accountId = nextWeixinAccountId(settings)
            upsertWeixinAccount(login.root, { accountId, name: `微信 ${accountId}`, enabled: true })
            writeWeixinCredential(login.root, accountId, {
              token: status.bot_token,
              baseUrl: status.baseurl ?? '',
              userId: status.ilink_user_id,
            })
            syncCccBridge(ctx, login.root)
            weixinLogins.delete(key)
            sendJson(res, 200, { status: 'confirmed', accountId, tokenSaved: true })
            return
          }
          case 'expired':
            weixinLogins.delete(key)
            sendJson(res, 200, { status: 'expired' })
            return
          default:
            sendJson(res, 200, { status: status.status ?? 'wait' })
            return
        }
      } catch (err: any) {
        sendJson(res, 400, { error: err.message ?? String(err) })
      }
    },
  })
}
