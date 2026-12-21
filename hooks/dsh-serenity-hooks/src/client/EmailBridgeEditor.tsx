/**
 * EmailBridgeEditor.tsx — 设置面板「邮箱桥（本 CCC）」区块。
 *
 * 全局账号/凭据在「全局设置 → 邮箱桥（ACC 全局）」（EmailAccountsEditor）编辑；
 * 本组件只读显示 bound/allowed 并支持测试连接，同时编辑本 CCC 的 email.enabled / routes / hook
 * （写 .opencode/serenity.json 的 email 段）。
 */

import { useEffect, useState } from 'react'

export interface EmailBridgeEditorProps {
  cccRoot: string
}

interface EmailAccountWire {
  accountId: string
  address: string
  name: string | null
  enabled: boolean
  bound: boolean
  allowed: boolean
  allowCccs: string[]
}

interface EmailRouteWire {
  account?: string
  from?: string
  to?: string
  subject?: string
  trajectory: string
  targetExists?: boolean
}

interface EmailStatusWire {
  global: { enabled: boolean; pollIntervalSec: number }
  accounts: EmailAccountWire[]
  pollers: Array<{ accountId: string; lastPollAt: number | null; lastError: string | null; failures: number }>
  ccc: { enabled: boolean; hook: string | null; routes: EmailRouteWire[] }
}

export function EmailBridgeEditor({ cccRoot }: EmailBridgeEditorProps): React.JSX.Element {
  const [status, setStatus] = useState<EmailStatusWire | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [routesDraft, setRoutesDraft] = useState('[]')
  const [hookDraft, setHookDraft] = useState('')
  const [enabledDraft, setEnabledDraft] = useState(false)
  const [testNotice, setTestNotice] = useState<Record<string, string>>({})

  const refresh = async (root: string): Promise<void> => {
    try {
      const res = await fetch(`/serenity/email?ccc=${encodeURIComponent(root)}`, {
        headers: { accept: 'application/json', 'x-serenity-ui': '1' },
      })
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null
        setError(body?.error ?? `HTTP ${res.status}`)
        return
      }
      const body = (await res.json()) as EmailStatusWire
      setStatus(body)
      setEnabledDraft(body.ccc.enabled)
      setHookDraft(body.ccc.hook ?? '')
      setRoutesDraft(JSON.stringify(body.ccc.routes.map(({ targetExists: _t, ...r }) => r), null, 2))
      setError(null)
    } catch {
      /* 静默 */
    }
  }

  useEffect(() => {
    if (!cccRoot) return
    let alive = true
    setStatus(null)
    setError(null)
    void (async () => {
      try {
        const res = await fetch(`/serenity/email?ccc=${encodeURIComponent(cccRoot)}`, {
          headers: { accept: 'application/json', 'x-serenity-ui': '1' },
        })
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { error?: string } | null
          if (alive) setError(body?.error ?? `HTTP ${res.status}`)
          return
        }
        const body = (await res.json()) as EmailStatusWire
        if (!alive) return
        setStatus(body)
        setEnabledDraft(body.ccc.enabled)
        setHookDraft(body.ccc.hook ?? '')
        setRoutesDraft(JSON.stringify(body.ccc.routes.map(({ targetExists: _t, ...r }) => r), null, 2))
      } catch {
        /* 静默 */
      }
    })()
    return () => { alive = false }
  }, [cccRoot])

  const saveCcc = async (): Promise<void> => {
    if (!cccRoot) return
    let routes: Array<Record<string, unknown>>
    try {
      routes = JSON.parse(routesDraft) as Array<Record<string, unknown>>
      if (!Array.isArray(routes)) throw new Error('not array')
    } catch {
      setError('路由表 JSON 格式错误（期望 [{trajectory, from?, account?, to?, subject?}, ...]）')
      return
    }
    try {
      const res = await fetch('/serenity/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-serenity-ui': '1' },
        body: JSON.stringify({ action: 'save-ccc', ccc: cccRoot, enabled: enabledDraft, hook: hookDraft.trim(), routes }),
      })
      const body = (await res.json().catch(() => null)) as { error?: string } | null
      if (!res.ok) {
        setError(body?.error ?? `HTTP ${res.status}`)
        return
      }
      await refresh(cccRoot)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const testAccount = async (accountId: string): Promise<void> => {
    if (!cccRoot) return
    setTestNotice((prev) => ({ ...prev, [accountId]: '测试中…' }))
    try {
      const res = await fetch('/serenity/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-serenity-ui': '1' },
        body: JSON.stringify({ action: 'test-account', ccc: cccRoot, accountId }),
      })
      const body = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null
      setTestNotice((prev) => ({ ...prev, [accountId]: body?.ok ? '连接成功' : (body?.error ?? `HTTP ${res.status}`) }))
    } catch (err) {
      setTestNotice((prev) => ({ ...prev, [accountId]: err instanceof Error ? err.message : String(err) }))
    }
  }

  const pollerText = (accountId: string): string => {
    const p = status?.pollers.find((x) => x.accountId === accountId)
    if (!p) return '未运行'
    if (p.lastError) return `错误: ${p.lastError}`
    if (p.lastPollAt) return `轮询中（${new Date(p.lastPollAt).toLocaleTimeString()}）`
    return '启动中'
  }

  return (
    <>
      {error && (
        <li>
          <div className="ss-rowCard">
            <div className="ss-rowText">
              <span className="ss-rowName">提示</span>
              <span className="ss-rowDesc">{error}</span>
            </div>
            <div className="ss-rowControl" />
          </div>
        </li>
      )}
      {status && (
        <>
          <li>
            <div className="ss-rowCard">
              <div className="ss-rowText">
                <span className="ss-rowName">ACC 邮箱桥</span>
                <span className="ss-rowDesc">
                  {status.global.enabled
                    ? `已启用 · 轮询 ${status.global.pollIntervalSec}s · 账号 ${status.accounts.length}`
                    : '未启用（在全局设置 → 邮箱桥（ACC 全局）开启并填账号）'}
                </span>
              </div>
              <div className="ss-rowControl" />
            </div>
          </li>
          {status.accounts.map((a) => (
            <li key={a.accountId}>
              <div className="ss-rowCard">
                <div className="ss-rowText">
                  <span className="ss-rowName">{a.accountId} · {a.address}</span>
                  <span className="ss-rowDesc">
                    {a.bound ? '已绑定凭据' : '未绑定凭据'} · {a.allowed ? '允许本 CCC' : '不允许本 CCC'}（{pollerText(a.accountId)}）
                    {testNotice[a.accountId] ? ` · ${testNotice[a.accountId]}` : ''}
                  </span>
                </div>
                <div className="ss-rowControl">
                  <button type="button" className="ss-loginBtn" onClick={() => void testAccount(a.accountId)}>
                    测试连接
                  </button>
                </div>
              </div>
            </li>
          ))}
          <li>
            <div className="ss-rowCard">
              <div className="ss-rowText">
                <span className="ss-rowName">本 CCC 邮件桥</span>
                <span className="ss-rowDesc">启用后本 CCC 才可收发与接收路由投递</span>
              </div>
              <div className="ss-rowControl">
                <label className="ss-switch">
                  <input
                    type="checkbox"
                    checked={enabledDraft}
                    onChange={(e) => setEnabledDraft(e.target.checked)}
                  />
                  <span className="ss-switchTrack" />
                </label>
              </div>
            </div>
          </li>
          <li>
            <div className="ss-rowCard">
              <div className="ss-rowText">
                <span className="ss-rowName">收件路由表</span>
                <span className="ss-rowDesc">account/from/to/subject → 轨迹编码（所有指定条件 AND；from 支持 *@domain 与 *）</span>
              </div>
              <div className="ss-rowControl">
                <button type="button" className="ss-loginBtn" onClick={() => void saveCcc()}>保存</button>
              </div>
            </div>
            <textarea
              className="ss-routesEditor"
              rows={4}
              value={routesDraft}
              onChange={(e) => setRoutesDraft(e.target.value)}
            />
            <p className="ss-rowDesc">
              {'[{"from":"*@example.com","trajectory":"<轨迹编码>"}]；targetExists=false 表示轨迹编码写错'}
            </p>
          </li>
          <li>
            <div className="ss-rowCard">
              <div className="ss-rowText">
                <span className="ss-rowName">邮件记录 hook</span>
                <span className="ss-rowDesc">相对本 CCC 根的脚本路径（可选；incoming/outgoing 事件 JSON 经 stdin）</span>
              </div>
              <div className="ss-rowControl">
                <input
                  className="ss-input"
                  type="text"
                  placeholder="scripts/email-hook.ts"
                  value={hookDraft}
                  onChange={(e) => setHookDraft(e.target.value)}
                />
              </div>
            </div>
          </li>
        </>
      )}
      {!status && !error && (
        <li>
          <div className="ss-rowCard">
            <div className="ss-rowText">
              <span className="ss-rowName">加载中…</span>
              <span className="ss-rowDesc">读取所选 CCC 的邮箱桥配置</span>
            </div>
            <div className="ss-rowControl" />
          </div>
        </li>
      )}
    </>
  )
}
