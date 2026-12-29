/**
 * im/feishu-permissions.ts — 飞书应用「必要权限」检查（配置时提示）
 *
 * 依据官方「查询租户授权状态」：`GET /open-apis/application/v6/scopes`
 * （https://open.feishu.cn/document/application-v6/scope/list ）。
 * 该接口**无需额外权限**：用 app_id/app_secret 换 tenant_access_token 即可调。
 *
 * 判据：`data.scopes[]` 里 `grant_status===1` 才算已授权；不在列表 = 应用没申请该权限；
 * `grant_status===2` = 已申请但租户未授权。
 *
 * ⚠️ 边界：本层只查**应用权限**。事件订阅（`im.message.receive_v1`，长连接模式）与
 * 「发布应用版本」不在这个接口里——查事件要 `application:application:self_manage` 权限，
 * 不该为一个体检多要权限 ⇒ 只写进提示文案要求人去做。
 */

/** 飞书开放平台 API 根 */
const FEISHU_API_BASE = 'https://open.feishu.cn/open-apis'

export interface FeishuScopeRequirement {
  /** 组内任一 scope 已授权即满足（官方「开启任一权限即可」） */
  scopes: string[]
  /** 给人看的中文权限名 */
  label: string
}

/**
 * 必要权限清单（配一个能用 im-bridge 的飞书机器人所需的最小集合）。
 *
 * 1. 单聊接收：`im:message.p2p_msg:readonly`
 * 2. 群聊 @ 接收：`im:message.group_at_msg:readonly`
 * 3. 发送：`im:message:send_as_bot`（或同族 `im:message` / `im:message:send` 任一）
 */
export const FEISHU_REQUIRED_SCOPES: FeishuScopeRequirement[] = [
  { scopes: ['im:message.p2p_msg:readonly'], label: '读取用户发给机器人的单聊消息' },
  { scopes: ['im:message.group_at_msg:readonly'], label: '接收群聊中 @ 机器人消息事件' },
  { scopes: ['im:message:send_as_bot', 'im:message', 'im:message:send'], label: '以应用的身份发消息' },
]

/** 缺权限时给的操作指引（粘在提示末尾） */
export const FEISHU_PERMISSION_HOWTO =
  '请在飞书开放平台「开发配置 → 权限管理」开通上述应用身份权限，然后创建并发布应用版本'
  + '（权限变更须发布版本生效）；状态为「已申请未授权」的还需企业管理员在管理后台授权。'
  + '另外须在「事件与回调」订阅 im.message.receive_v1 并选择「使用长连接接收事件」。'

export interface FeishuMissingScope {
  /** 主 scope 名（给人复制去开放平台搜） */
  scope: string
  /** 同族替代 scope（任一授权即可） */
  alternatives?: string[]
  label: string
  /** not_requested = 应用没申请；not_granted = 已申请但租户未授权 */
  status: 'not_requested' | 'not_granted'
}

export interface FeishuPermissionCheck {
  ok: boolean
  /** auth = 取 tenant_access_token 失败；scopes = 权限列表查询失败；network = 连不上 */
  stage: 'ok' | 'auth' | 'scopes' | 'network'
  missing: FeishuMissingScope[]
  /** 给人看的一句中/多条提示（面板直接显示） */
  message: string
}

export interface FeishuPermissionCheckInput {
  appId: string
  appSecret: string
  /** 测试注入；缺省 = 全局 fetch */
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

interface TokenResponse {
  code?: number
  msg?: string
  tenant_access_token?: string
}

interface ScopesResponse {
  code?: number
  msg?: string
  data?: { scopes?: Array<{ scope_name?: string; grant_status?: number }> }
}

/** 调飞书 HTTP 并解析 JSON；任何网络/解析异常都折叠成一条可读错误 */
async function fetchFeishuJson<T>(
  fetchImpl: typeof fetch,
  url: string,
  init: RequestInit,
): Promise<{ ok: true; body: T } | { ok: false; detail: string }> {
  try {
    const res = await fetchImpl(url, init)
    const textBody = await res.text()
    let parsed: T
    try {
      parsed = JSON.parse(textBody) as T
    } catch {
      return { ok: false, detail: `HTTP ${res.status} 非 JSON 响应` }
    }
    return { ok: true, body: parsed }
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * 检查一个飞书应用的凭据与必要权限。
 *
 * 永不抛错（返回结构化结果）——调用方是配置动作与面板，错误必须变成人能读的提示。
 */
export async function checkFeishuPermissions(input: FeishuPermissionCheckInput): Promise<FeishuPermissionCheck> {
  const appId = input.appId.trim()
  const appSecret = input.appSecret.trim()
  if (appId === '' || appSecret === '') {
    return { ok: false, stage: 'auth', missing: [], message: 'App ID 与 App Secret 都必须填（只填一个等于没绑）' }
  }
  const fetchImpl = input.fetchImpl ?? fetch
  const timeout = (): AbortSignal => AbortSignal.timeout(input.timeoutMs ?? 10_000)

  // ① 凭据 → tenant_access_token（顺带证明 appId/appSecret 有效、应用已安装）
  const tokenRes = await fetchFeishuJson<TokenResponse>(fetchImpl, `${FEISHU_API_BASE}/auth/v3/tenant_access_token/internal`, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
    signal: timeout(),
  })
  if (!tokenRes.ok) {
    return {
      ok: false,
      stage: 'network',
      missing: [],
      message: `未能连接飞书开放平台检查权限（${tokenRes.detail}）——账号已保存，可稍后点「检查权限」重试`,
    }
  }
  if (tokenRes.body.code !== 0 || typeof tokenRes.body.tenant_access_token !== 'string' || tokenRes.body.tenant_access_token === '') {
    return {
      ok: false,
      stage: 'auth',
      missing: [],
      message: `飞书凭据校验失败（code=${tokenRes.body.code ?? '?'} ${tokenRes.body.msg ?? ''}）`
        + '：请确认 App ID 与 App Secret 正确、应用已在企业内安装',
    }
  }
  const token = tokenRes.body.tenant_access_token

  // ② 租户授权状态（无需额外权限）
  const scopesRes = await fetchFeishuJson<ScopesResponse>(fetchImpl, `${FEISHU_API_BASE}/application/v6/scopes`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: timeout(),
  })
  if (!scopesRes.ok) {
    return {
      ok: false,
      stage: 'network',
      missing: [],
      message: `未能查询飞书权限列表（${scopesRes.detail}）——可稍后点「检查权限」重试`,
    }
  }
  if (scopesRes.body.code !== 0 || !Array.isArray(scopesRes.body.data?.scopes)) {
    const code = scopesRes.body.code ?? '?'
    const hint = code === 212100 ? '：应用未在企业内安装' : ''
    return {
      ok: false,
      stage: 'scopes',
      missing: [],
      message: `查询飞书权限列表失败（code=${code} ${scopesRes.body.msg ?? ''}）${hint}`,
    }
  }

  const statusByName = new Map<string, number>()
  for (const s of scopesRes.body.data.scopes) {
    if (typeof s.scope_name === 'string' && s.scope_name !== '') {
      statusByName.set(s.scope_name, typeof s.grant_status === 'number' ? s.grant_status : 0)
    }
  }

  const missing: FeishuMissingScope[] = []
  for (const req of FEISHU_REQUIRED_SCOPES) {
    // 组内任一 scope 已授权即满足
    if (req.scopes.some((s) => statusByName.get(s) === 1)) continue
    const grantedCandidate = req.scopes.find((s) => statusByName.has(s))
    const [scope, ...alternatives] = req.scopes
    missing.push({
      scope: scope!,
      ...(alternatives.length > 0 ? { alternatives } : {}),
      label: req.label,
      status: grantedCandidate === undefined ? 'not_requested' : 'not_granted',
    })
  }

  if (missing.length === 0) {
    return {
      ok: true,
      stage: 'ok',
      missing: [],
      message: `权限检查通过：必要权限齐全（${FEISHU_REQUIRED_SCOPES.map((r) => r.label).join(' / ')}）`,
    }
  }

  const parts = missing.map((m) => {
    const scopeText = [m.scope, ...(m.alternatives ?? [])].join(' 或 ')
    const status = m.status === 'not_granted' ? '已申请但未获租户授权' : '未开通'
    return `${scopeText}（${m.label}，${status}）`
  })
  return {
    ok: false,
    stage: 'scopes',
    missing,
    message: `缺少必要权限：${parts.join('；')}。${FEISHU_PERMISSION_HOWTO}`,
  }
}
