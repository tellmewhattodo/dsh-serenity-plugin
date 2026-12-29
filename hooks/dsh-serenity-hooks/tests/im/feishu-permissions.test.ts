import { describe, it, expect } from 'vitest'
import {
  FEISHU_PERMISSION_HOWTO,
  FEISHU_REQUIRED_SCOPES,
  checkFeishuPermissions,
} from '../../src/im/feishu-permissions.js'

/**
 * 飞书「必要权限」检查：凭据换 tenant_access_token → 查租户授权状态 → 对照必要 scope 组。
 * 所有网络调用走注入 fetchImpl（真网要真凭据，这里不碰）。
 */

function jsonResponse(body: unknown, status = 200): Response {
  return { status, text: async () => JSON.stringify(body) } as unknown as Response
}

/** 造一个按 URL 分流的 fake fetch；记录每次调用的 url/init 供断言 */
function fakeFetch(
  tokenBody: unknown,
  scopesBody: unknown,
  calls: Array<{ url: string; init?: RequestInit }> = [],
): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, init })
    if (url.includes('tenant_access_token')) return jsonResponse(tokenBody)
    return jsonResponse(scopesBody)
  }) as typeof fetch
}

const readyScopes = [
  { scope_name: 'im:message.p2p_msg:readonly', grant_status: 1 },
  { scope_name: 'im:message.group_at_msg:readonly', grant_status: 1 },
  { scope_name: 'im:message:send_as_bot', grant_status: 1 },
]

describe('飞书必要权限检查：凭据门与网络面', () => {
  it('App ID / App Secret 缺一 ⇒ stage auth，不发起网络', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    const r = await checkFeishuPermissions({ appId: ' ', appSecret: 's', fetchImpl: fakeFetch({}, {}, calls) })
    expect(r.ok).toBe(false)
    expect(r.stage).toBe('auth')
    expect(r.message).toContain('都必须填')
    expect(calls).toHaveLength(0)
  })

  it('换 token 连不上 ⇒ stage network，提示账号已保存可重试', async () => {
    const fetchImpl = (async () => {
      throw new Error('ECONNREFUSED')
    }) as unknown as typeof fetch
    const r = await checkFeishuPermissions({ appId: 'a', appSecret: 's', fetchImpl })
    expect(r).toMatchObject({ ok: false, stage: 'network' })
    expect(r.message).toContain('ECONNREFUSED')
  })

  it('token 返回 code≠0 ⇒ stage auth，消息带 code/msg', async () => {
    const r = await checkFeishuPermissions({
      appId: 'a',
      appSecret: 's',
      fetchImpl: fakeFetch({ code: 10003, msg: 'invalid app_secret' }, {}),
    })
    expect(r).toMatchObject({ ok: false, stage: 'auth' })
    expect(r.message).toContain('code=10003')
    expect(r.message).toContain('invalid app_secret')
  })

  it('token 返回非 JSON ⇒ stage network（HTTP 状态进详情）', async () => {
    const fetchImpl = (async () => ({ status: 502, text: async () => '<html>bad gateway</html>' })) as unknown as typeof fetch
    const r = await checkFeishuPermissions({ appId: 'a', appSecret: 's', fetchImpl })
    expect(r).toMatchObject({ ok: false, stage: 'network' })
    expect(r.message).toContain('HTTP 502 非 JSON 响应')
  })

  it('查权限列表 code≠0 ⇒ stage scopes；212100 附「未在企业内安装」', async () => {
    const r = await checkFeishuPermissions({
      appId: 'a',
      appSecret: 's',
      fetchImpl: fakeFetch({ code: 0, tenant_access_token: 'tok' }, { code: 212100, msg: 'app not installed' }),
    })
    expect(r).toMatchObject({ ok: false, stage: 'scopes' })
    expect(r.message).toContain('code=212100')
    expect(r.message).toContain('应用未在企业内安装')
  })

  it('权限列表响应缺 data.scopes 数组 ⇒ stage scopes', async () => {
    const r = await checkFeishuPermissions({
      appId: 'a',
      appSecret: 's',
      fetchImpl: fakeFetch({ code: 0, tenant_access_token: 'tok' }, { code: 0 }),
    })
    expect(r).toMatchObject({ ok: false, stage: 'scopes' })
  })
})

describe('飞书必要权限检查：对照必要 scope 组', () => {
  it('三组齐全 ⇒ ok，消息含「权限检查通过」', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    const r = await checkFeishuPermissions({
      appId: 'a',
      appSecret: 's',
      fetchImpl: fakeFetch({ code: 0, tenant_access_token: 'tok' }, { code: 0, data: { scopes: readyScopes } }, calls),
    })
    expect(r).toEqual({
      ok: true,
      stage: 'ok',
      missing: [],
      message: `权限检查通过：必要权限齐全（${FEISHU_REQUIRED_SCOPES.map((x) => x.label).join(' / ')}）`,
    })
    // 第二次请求带 Bearer token；请求体带 app_id/app_secret
    expect(calls[0]!.init?.body).toContain('"app_id":"a"')
    expect((calls[1]!.init?.headers as Record<string, string>).Authorization).toBe('Bearer tok')
  })

  it('组内任一替代 scope 已授权即满足（如用 im:message 顶替 im:message:send_as_bot）', async () => {
    const r = await checkFeishuPermissions({
      appId: 'a',
      appSecret: 's',
      fetchImpl: fakeFetch(
        { code: 0, tenant_access_token: 'tok' },
        {
          code: 0,
          data: {
            scopes: [
              { scope_name: 'im:message.p2p_msg:readonly', grant_status: 1 },
              { scope_name: 'im:message.group_at_msg:readonly', grant_status: 1 },
              { scope_name: 'im:message', grant_status: 1 },
            ],
          },
        },
      ),
    })
    expect(r.ok).toBe(true)
    expect(r.missing).toEqual([])
  })

  it('应用没申请发送权限 ⇒ missing 记 not_requested，消息列 scope 与替代项＋操作指引', async () => {
    const r = await checkFeishuPermissions({
      appId: 'a',
      appSecret: 's',
      fetchImpl: fakeFetch(
        { code: 0, tenant_access_token: 'tok' },
        { code: 0, data: { scopes: readyScopes.slice(0, 2) } },
      ),
    })
    expect(r.ok).toBe(false)
    expect(r.stage).toBe('scopes')
    expect(r.missing).toEqual([
      {
        scope: 'im:message:send_as_bot',
        alternatives: ['im:message', 'im:message:send'],
        label: '以应用的身份发消息',
        status: 'not_requested',
      },
    ])
    expect(r.message).toContain('缺少必要权限')
    expect(r.message).toContain('im:message:send_as_bot 或 im:message 或 im:message:send')
    expect(r.message).toContain('未开通')
    expect(r.message).toContain(FEISHU_PERMISSION_HOWTO)
  })

  it('已申请未获租户授权（grant_status=2）⇒ status not_granted，提示区分两种状态', async () => {
    const r = await checkFeishuPermissions({
      appId: 'a',
      appSecret: 's',
      fetchImpl: fakeFetch(
        { code: 0, tenant_access_token: 'tok' },
        {
          code: 0,
          data: {
            scopes: [
              { scope_name: 'im:message.p2p_msg:readonly', grant_status: 1 },
              { scope_name: 'im:message.group_at_msg:readonly', grant_status: 2 },
              { scope_name: 'im:message:send_as_bot', grant_status: 1 },
            ],
          },
        },
      ),
    })
    expect(r.ok).toBe(false)
    expect(r.missing[0]).toMatchObject({
      scope: 'im:message.group_at_msg:readonly',
      status: 'not_granted',
    })
    expect(r.message).toContain('已申请但未获租户授权')
  })
})
