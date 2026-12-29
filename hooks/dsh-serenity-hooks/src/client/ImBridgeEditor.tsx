/**
 * ImBridgeEditor.tsx — 「IM 桥」配置区块（原 `WeixinBridgeEditor`，2026-10-19 泛化）
 *
 * ## 为什么改名 + 泛化（R↓，这不是"改个标题"）
 *
 * 「微信」与「QQ」是**并列的账号实现**：装配处只认 `account.channel`
 * （`im/accounts.ts` 的派发表），而账号、路由、会话**全部与渠道无关**。
 * ⇒ 面板属于"设定账号"这一层，标题若仍叫「微信桥」，第二家 IM 一接上就开始说谎
 * （**正是 D151 记过的那类失效：引用与口径随别的功能演进失效，且零机械信号**）。
 *
 * ⚠️ **扫码绑定是微信独有形态**；QQ 走**凭据表单**（appId/appSecret）。
 * 二者在同一个「IM 桥」块里按账号行的 `channel` 分列。
 * 判据：**面板不是判据**（施工图 P4 原文），它只负责把统一配置显示出来并可写。
 *
 * **CCC 级配置**（S142 用户拍板：dsh 一个进程含多个 CCC，每个 CCC 独立对接 IM 桥）：
 * - 顶部 **CCC 选择器**（数据源 /serenity/cccs——listCccs 复用）——显式选择配置目标，
 *   不隐式依赖"当前活跃会话"（WebUI 顶层全局，IM 桥是配置写入必须显式）
 * - 选中 CCC 后：总开关 / 账号列表 / 轨迹绑定（只读；绑定由轨迹目录里的 `im-account` 文件决定）
 * - 扫码绑定（**微信专用**）：POST login-start → qrcode-generator 生成二维码 SVG
 *
 * 全部端点带显式 ccc 参数 + x-serenity-ui 头（服务端校验）。
 */

import { useEffect, useState } from 'react'
import qrcode from 'qrcode-generator'

export interface ImBridgeEditorProps {
  /** 「按 CCC 设置」区顶部共用选择器选中的 CCC root（空串 = 尚未载入） */
  cccRoot: string
}

/**
 * /serenity/weixin GET wire。
 *
 * ⚠️ **端点名仍是 `weixin`**（路径不是本次改的对象）：它是"IM 桥配置"这个端点的历史名，
 * 改路径会砸掉正在用的前端与真机验证。（判据：改名类改动要么全链同批，要么不改——
 * 半改会制造 D151 那种"引用失效且无信号"。本批只改**界面语言**，端点保持。）
 */
interface ImStatusWire {
  enabled: boolean
  botType?: string
  /** `channel` 是账号实现名（`weixin` / `qq` …）；缺省 ⇒ 后端按 `weixin` 归一 */
  accounts: Array<{ accountId: string; name?: string; enabled: boolean; bound: boolean; channel?: string }>
  routes: Array<{ user: string; trajectory: string }>
  bindings?: Array<{ trajectory: string; dirName: string; accountId: string; targetExists: boolean; accountExists: boolean }>
  bridge: Array<{ accountId: string; lastPollAt: number; lastError?: string }>
}

/** 扫码登录状态 */
type LoginPhase = 'idle' | 'waiting' | 'confirmed' | 'error' | 'expired'

/** 生成二维码 SVG（内容 = iLink qrcode_img_content URL——用户微信扫它打开 liteapp 确认页） */
function qrSvgFor(content: string): string {
  const qr = qrcode(0, 'M')
  qr.addData(content)
  qr.make()
  return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true })
}

/** 账号渠道的显示名（未登记的新渠道原样显示，不猜） */
function channelLabel(channel: string | undefined): string {
  const c = (channel ?? 'weixin').trim() || 'weixin'
  if (c === 'weixin') return '微信'
  if (c === 'qq') return 'QQ'
  if (c === 'feishu') return '飞书'
  return c
}

export function ImBridgeEditor({ cccRoot }: ImBridgeEditorProps): React.JSX.Element {
  const selectedRoot = cccRoot
  const [status, setStatus] = useState<ImStatusWire | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)

  // 扫码登录状态
  const [loginPhase, setLoginPhase] = useState<LoginPhase>('idle')
  const [loginQrSvg, setLoginQrSvg] = useState<string>('')
  const [loginKey, setLoginKey] = useState<string>('')
  const [loginError, setLoginError] = useState<string | null>(null)
  const [loginNotice, setLoginNotice] = useState<string | null>(null)

  // QQ 凭据表单
  const [qqAppId, setQqAppId] = useState<string>('')
  const [qqAppSecret, setQqAppSecret] = useState<string>('')
  const [qqName, setQqName] = useState<string>('')
  const [qqBusy, setQqBusy] = useState<boolean>(false)
  const [qqNotice, setQqNotice] = useState<string | null>(null)

  // 飞书凭据表单
  const [feishuAppId, setFeishuAppId] = useState<string>('')
  const [feishuAppSecret, setFeishuAppSecret] = useState<string>('')
  const [feishuName, setFeishuName] = useState<string>('')
  const [feishuBusy, setFeishuBusy] = useState<boolean>(false)
  const [feishuNotice, setFeishuNotice] = useState<string | null>(null)
  /** 飞书账号 → 最近一次权限检查提示（面板按账号显示） */
  const [feishuChecks, setFeishuChecks] = useState<Record<string, { ok: boolean; text: string }>>({})
  /**
   * 添加账号的**渠道二选一**（owner 2026-10-21：「不对称，交互上要体现二选一」）。
   *
   * ## 改之前为什么"不对称"（这是真问题，不是审美）
   *
   * 微信与 QQ 各是**一张常驻卡片**，并且 QQ 那张的**三格表单一直展开**：
   * · 视觉上像是"**两件事都要填**"，而实际是二选一；
   * · 微信只有一个按钮，QQ 有一整块输入区 ⇒ 两边**分量不等**，读起来像"微信是次要的"；
   * · 空着两格 App ID/Secret 长期占版面，把真正的动作（扫码）挤到上面去。
   *
   * ## 改成什么
   *
   * **一个「添加账号」入口 + 渠道切换**：先选渠道，再只显示该渠道的一条路径。
   * `null` = 还没选（**初始收起**，不默认展开任何一家 —— 默认展开就等于替用户做了选择）。
   *
   * ⚠️ **为什么仍是同一个块的两种形态，而不是两个并列卡片**：渠道是**互斥**的
   * （一个账号只属于一家），并列会把"互斥"读成"并列"。
   */
  const [addChannel, setAddChannel] = useState<'weixin' | 'qq' | 'feishu' | null>(null)

  // 选中 CCC 变化 → 拉取该 CCC 的 IM 桥状态
  useEffect(() => {
    if (!selectedRoot) return
    let alive = true
    setStatus(null)
    setLoadError(null)
    setLoginPhase('idle')
    void (async () => {
      try {
        const res = await fetch(`/serenity/weixin?ccc=${encodeURIComponent(selectedRoot)}`, { headers: { accept: 'application/json', 'x-serenity-ui': '1' } })
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { error?: string } | null
          if (alive) setLoadError(body?.error ?? `HTTP ${res.status}`)
          return
        }
        const body = (await res.json()) as ImStatusWire
        if (!alive) return
        setStatus(body)
      } catch {
        /* 静默 */
      }
    })()
    return () => { alive = false }
  }, [selectedRoot])

  // 扫码轮询（loginKey 有效期间 1s 间隔）
  useEffect(() => {
    if (loginPhase !== 'waiting' || !loginKey) return
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async (): Promise<void> => {
      try {
        const res = await fetch(`/serenity/weixin/login?key=${encodeURIComponent(loginKey)}`, { headers: { accept: 'application/json', 'x-serenity-ui': '1' } })
        if (!alive) return
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { error?: string } | null
          setLoginPhase('error')
          setLoginError(body?.error ?? `HTTP ${res.status}`)
          return
        }
        const body = (await res.json()) as { status?: string; accountId?: string; error?: string }
        if (body.status === 'confirmed') {
          setLoginPhase('confirmed')
          setLoginNotice(`账号 ${body.accountId} 已绑定`)
          // 刷新状态显示新账号
          if (selectedRoot) {
            const sres = await fetch(`/serenity/weixin?ccc=${encodeURIComponent(selectedRoot)}`, { headers: { accept: 'application/json', 'x-serenity-ui': '1' } })
            const sbody = (await sres.json().catch(() => null)) as ImStatusWire | null
            if (alive && sbody) setStatus(sbody)
          }
          return
        }
        if (body.status === 'expired' || body.status === 'error') {
          setLoginPhase('error')
          setLoginError(body.error ?? '二维码已过期，请重新获取')
          return
        }
        // wait/scaned → 继续轮询
        timer = setTimeout(() => void poll(), 1000)
      } catch {
        if (alive) timer = setTimeout(() => void poll(), 1000)
      }
    }
    void poll()
    return () => { alive = false; if (timer) clearTimeout(timer) }
  }, [loginPhase, loginKey, selectedRoot])

  const startLogin = async (): Promise<void> => {
    if (!selectedRoot || loginPhase === 'waiting') return
    setLoginPhase('waiting')
    setLoginError(null)
    setLoginNotice(null)
    try {
      const res = await fetch('/serenity/weixin', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-serenity-ui': '1' },
        body: JSON.stringify({ action: 'login-start', ccc: selectedRoot }),
      })
      const body = (await res.json()) as { qrcode_img_content?: string; loginKey?: string; error?: string }
      if (!res.ok || !body.qrcode_img_content || !body.loginKey) {
        setLoginPhase('error')
        setLoginError(body.error ?? `HTTP ${res.status}`)
        return
      }
      setLoginQrSvg(qrSvgFor(body.qrcode_img_content))
      setLoginKey(body.loginKey)
    } catch (err) {
      setLoginPhase('error')
      setLoginError(err instanceof Error ? err.message : String(err))
    }
  }

  const removeAccount = async (accountId: string): Promise<void> => {
    if (!selectedRoot) return
    try {
      const res = await fetch('/serenity/weixin', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-serenity-ui': '1' },
        body: JSON.stringify({ action: 'remove-account', ccc: selectedRoot, accountId }),
      })
      if (!res.ok) return
      // 刷新状态
      const sres = await fetch(`/serenity/weixin?ccc=${encodeURIComponent(selectedRoot)}`, { headers: { accept: 'application/json', 'x-serenity-ui': '1' } })
      const sbody = (await sres.json().catch(() => null)) as ImStatusWire | null
      if (sbody) setStatus(sbody)
    } catch {
      /* 静默 */
    }
  }

  const toggleEnabled = async (on: boolean): Promise<void> => {
    if (!selectedRoot) return
    try {
      const res = await fetch('/serenity/weixin', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-serenity-ui': '1' },
        body: JSON.stringify({ action: 'set-enabled', ccc: selectedRoot, enabled: on }),
      })
      const body = (await res.json().catch(() => null)) as { error?: string } | null
      if (!res.ok) {
        setLoadError(body?.error ?? `HTTP ${res.status}`)
        return
      }
      setLoadError(null)
      const sres = await fetch(`/serenity/weixin?ccc=${encodeURIComponent(selectedRoot)}`, { headers: { accept: 'application/json', 'x-serenity-ui': '1' } })
      const sbody = (await sres.json().catch(() => null)) as ImStatusWire | null
      if (sbody) setStatus(sbody)
    } catch {
      /* 静默 */
    }
  }

  const bridgeStateText = (accountId: string): string => {
    const b = status?.bridge.find((x) => x.accountId === accountId)
    if (!b) return '未运行'
    if (b.lastError) return `错误: ${b.lastError}`
    if (b.lastPollAt > 0) return `轮询中（${new Date(b.lastPollAt).toLocaleTimeString()}）`
    return '启动中'
  }

  /**
   * 添加 QQ 账号。
   *
   * 🔴 为什么 QQ 是表单而微信用二维码：**扫码是微信独有形态**。QQ 的身份是
   * QQ 开放平台机器人的 AppID + AppSecret ⇒ 只能由人从开放平台后台抄过来。
   * 成功后**清空表单**：这是"可反复添加"的判据。
   */
  const addQqAccount = async (): Promise<void> => {
    if (!selectedRoot || qqBusy) return
    setQqBusy(true)
    setQqNotice(null)
    try {
      const res = await fetch('/serenity/weixin', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-serenity-ui': '1' },
        body: JSON.stringify({
          action: 'add-qq-account',
          ccc: selectedRoot,
          appId: qqAppId.trim(),
          appSecret: qqAppSecret.trim(),
          name: qqName.trim(),
        }),
      })
      const body = (await res.json().catch(() => null)) as { accountId?: string; error?: string } | null
      if (!res.ok) {
        setQqNotice(body?.error ?? `HTTP ${res.status}`)
        return
      }
      setQqNotice(`账号 ${body?.accountId ?? ''} 已添加`)
      setQqAppId('')
      setQqAppSecret('')
      setQqName('')
      // 刷新状态显示新账号
      const sres = await fetch(`/serenity/weixin?ccc=${encodeURIComponent(selectedRoot)}`, { headers: { accept: 'application/json', 'x-serenity-ui': '1' } })
      const sbody = (await sres.json().catch(() => null)) as ImStatusWire | null
      if (sbody) setStatus(sbody)
    } catch (err) {
      setQqNotice(err instanceof Error ? err.message : String(err))
    } finally {
      setQqBusy(false)
    }
  }

  /**
   * 添加飞书账号：填 App ID + App Secret 即可。
   * 回执里带权限检查结果 —— 缺权限时**当场提示**缺哪些 scope，账号本身已保存。
   */
  const addFeishuAccount = async (): Promise<void> => {
    if (!selectedRoot || feishuBusy) return
    setFeishuBusy(true)
    setFeishuNotice(null)
    try {
      const res = await fetch('/serenity/weixin', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-serenity-ui': '1' },
        body: JSON.stringify({
          action: 'add-feishu-account',
          ccc: selectedRoot,
          appId: feishuAppId.trim(),
          appSecret: feishuAppSecret.trim(),
          name: feishuName.trim(),
        }),
      })
      const body = (await res.json().catch(() => null)) as
        | { accountId?: string; error?: string; permission?: { ok: boolean; message: string } }
        | null
      if (!res.ok) {
        setFeishuNotice(body?.error ?? `HTTP ${res.status}`)
        return
      }
      const accountId = body?.accountId ?? ''
      setFeishuNotice(
        `账号 ${accountId} 已添加${body?.permission?.ok ? '，权限检查通过' : ''}`,
      )
      if (body?.permission) {
        setFeishuChecks((prev) => ({ ...prev, [accountId]: { ok: body.permission!.ok, text: body.permission!.message } }))
      }
      setFeishuAppId('')
      setFeishuAppSecret('')
      setFeishuName('')
      // 刷新状态显示新账号
      const sres = await fetch(`/serenity/weixin?ccc=${encodeURIComponent(selectedRoot)}`, { headers: { accept: 'application/json', 'x-serenity-ui': '1' } })
      const sbody = (await sres.json().catch(() => null)) as ImStatusWire | null
      if (sbody) setStatus(sbody)
    } catch (err) {
      setFeishuNotice(err instanceof Error ? err.message : String(err))
    } finally {
      setFeishuBusy(false)
    }
  }

  /** 重查某个飞书账号的必要权限（补权限/发布版本后点它） */
  const checkFeishuAccount = async (accountId: string): Promise<void> => {
    if (!selectedRoot) return
    try {
      const res = await fetch('/serenity/weixin', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-serenity-ui': '1' },
        body: JSON.stringify({ action: 'check-feishu-permissions', ccc: selectedRoot, accountId }),
      })
      const body = (await res.json().catch(() => null)) as
        | { error?: string; permission?: { ok: boolean; message: string } }
        | null
      if (!res.ok || !body?.permission) {
        setFeishuChecks((prev) => ({
          ...prev,
          [accountId]: { ok: false, text: body?.error ?? `HTTP ${res.status}` },
        }))
        return
      }
      setFeishuChecks((prev) => ({
        ...prev,
        [accountId]: { ok: body.permission!.ok, text: body.permission!.message },
      }))
    } catch (err) {
      setFeishuChecks((prev) => ({
        ...prev,
        [accountId]: { ok: false, text: err instanceof Error ? err.message : String(err) },
      }))
    }
  }

  return (
    <>
      {loadError && (
        <li>
          <div className="ss-rowCard">
            <div className="ss-rowText">
              <span className="ss-rowName">提示</span>
              <span className="ss-rowDesc">{loadError}</span>
            </div>
            <div className="ss-rowControl" />
          </div>
        </li>
      )}

      {status && (
        <>
          {/* 总开关 + 账号列表（v1.27.5 紧凑化：并成一行） */}
          <li>
            <div className="ss-rowCard">
              <div className="ss-rowText">
                <span className="ss-rowName">总开关 · 账号（{status.accounts.length}）</span>
                <span className="ss-rowDesc">
                  {status.accounts.length === 0
                    ? '未绑定账号'
                    : status.accounts.map((a) => `${channelLabel(a.channel)}·${a.accountId}${a.bound ? '✓' : '✗'}`).join('  ')}
                </span>
              </div>
              <div className="ss-rowControl">
                <label className="ss-switch">
                  <input
                    type="checkbox"
                    checked={status.enabled}
                    onChange={(e) => void toggleEnabled(e.target.checked)}
                  />
                  <span className="ss-switchTrack" />
                </label>
              </div>
            </div>
          </li>
          {status.accounts.map((a) => (
            <li key={a.accountId}>
              <div className="ss-rowCard">
                <div className="ss-rowText">
                  <span className="ss-rowName">
                    <span className="ss-channelTag">{channelLabel(a.channel)}</span>
                    {a.accountId}{a.name ? ` · ${a.name}` : ''}
                  </span>
                  <span className="ss-rowDesc">{a.bound ? '已绑定凭据' : '未绑定凭据'}（{bridgeStateText(a.accountId)}）</span>
                  {feishuChecks[a.accountId] && (
                    <span className="ss-rowDesc">{feishuChecks[a.accountId]!.text}</span>
                  )}
                </div>
                <div className="ss-rowControl">
                  {(a.channel ?? 'weixin') === 'feishu' && (
                    <button
                      type="button"
                      className="ss-loginBtn"
                      onClick={() => void checkFeishuAccount(a.accountId)}
                    >
                      检查权限
                    </button>
                  )}
                  <button
                    type="button"
                    className="ss-removeBtn"
                    onClick={() => void removeAccount(a.accountId)}
                  >
                    移除
                  </button>
                </div>
              </div>
            </li>
          ))}

          {/* ── 添加账号：**渠道二选一**（owner 2026-10-21：「不对称，交互上要体现二选一」）──
              改之前是两张常驻卡片（微信扫码 / QQ 凭据表单，且表单**一直展开**）⇒
              读起来像"两件事都要填"，而实际互斥。现在收成一个入口 + 渠道切换。 */}
          <li>
            <div className="ss-rowCard">
              <div className="ss-rowText">
                <span className="ss-rowName">添加账号</span>
                <span className="ss-rowDesc">
                  {addChannel === null && '选一个渠道绑定（每个账号只属于一家）'}
                  {addChannel === 'weixin' && '微信：手机微信扫码确认'}
                  {addChannel === 'qq' && 'QQ：填 QQ 开放平台机器人的 App ID 与 App Secret'}
                  {addChannel === 'feishu' && '飞书：填飞书开放平台应用的 App ID 与 App Secret'}
                </span>
              </div>
              <div className="ss-rowControl">
                {addChannel !== null && (
                  <button
                    type="button"
                    className="ss-removeBtn"
                    onClick={() => { setAddChannel(null); setQqNotice(null) }}
                  >
                    收起
                  </button>
                )}
              </div>
            </div>

            {/* 渠道切换（二选一：只有一个能被选中） */}
            <div className="ss-channelPicker" role="radiogroup" aria-label="选择添加渠道">
              <button
                type="button"
                role="radio"
                aria-checked={addChannel === 'weixin'}
                className={`ss-channelOption${addChannel === 'weixin' ? ' ss-channelOptionOn' : ''}`}
                onClick={() => { setAddChannel('weixin'); setQqNotice(null) }}
              >
                微信
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={addChannel === 'qq'}
                className={`ss-channelOption${addChannel === 'qq' ? ' ss-channelOptionOn' : ''}`}
                onClick={() => { setAddChannel('qq'); setQqNotice(null); setFeishuNotice(null) }}
              >
                QQ
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={addChannel === 'feishu'}
                className={`ss-channelOption${addChannel === 'feishu' ? ' ss-channelOptionOn' : ''}`}
                onClick={() => { setAddChannel('feishu'); setQqNotice(null); setFeishuNotice(null) }}
              >
                飞书
              </button>
            </div>

            {/* 微信路径：只有一个按钮 */}
            {addChannel === 'weixin' && (
              <div className="ss-channelBody">
                <div className="ss-rowText">
                  <span className="ss-rowDesc">
                    {loginPhase === 'idle' && '点击后用手机微信「扫一扫」确认'}
                    {loginPhase === 'waiting' && '二维码已生成（5 分钟有效）——微信扫一扫 → 手机确认'}
                    {loginPhase === 'confirmed' && (loginNotice ?? '绑定成功')}
                    {loginPhase === 'error' && (loginError ?? '绑定失败')}
                    {loginPhase === 'expired' && '二维码已过期，请重新获取'}
                  </span>
                </div>
                <div className="ss-rowControl">
                  <button
                    type="button"
                    className="ss-loginBtn"
                    disabled={loginPhase === 'waiting'}
                    onClick={() => void startLogin()}
                  >
                    {loginPhase === 'waiting' ? '等待扫码…' : '扫码绑定'}
                  </button>
                </div>
              </div>
            )}

            {/* QQ 路径：三格表单 + 提交 */}
            {addChannel === 'qq' && (
              <div className="ss-channelBody ss-channelBodyCol">
                {qqNotice !== null && (
                  <span className="ss-rowDesc">{qqNotice}</span>
                )}
                <div className="ss-qqForm">
                  <input
                    className="ss-input"
                    type="text"
                    placeholder="App ID（QQ 开放平台）"
                    value={qqAppId}
                    onChange={(e) => setQqAppId(e.target.value)}
                  />
                  <input
                    className="ss-input"
                    type="password"
                    placeholder="App Secret"
                    value={qqAppSecret}
                    onChange={(e) => setQqAppSecret(e.target.value)}
                  />
                  <input
                    className="ss-input"
                    type="text"
                    placeholder="账号名（可选，如「家庭群机器人」）"
                    value={qqName}
                    onChange={(e) => setQqName(e.target.value)}
                  />
                </div>
                <div className="ss-channelActions">
                  <button
                    type="button"
                    className="ss-loginBtn"
                    disabled={qqBusy || qqAppId.trim() === '' || qqAppSecret.trim() === ''}
                    onClick={() => void addQqAccount()}
                  >
                    {qqBusy ? '添加中…' : '添加 QQ 账号'}
                  </button>
                </div>
              </div>
            )}

            {/* 飞书路径：三格表单 + 提交（配置时自动查必要权限并提示） */}
            {addChannel === 'feishu' && (
              <div className="ss-channelBody ss-channelBodyCol">
                {feishuNotice !== null && (
                  <span className="ss-rowDesc">{feishuNotice}</span>
                )}
                <div className="ss-qqForm">
                  <input
                    className="ss-input"
                    type="text"
                    placeholder="App ID（飞书开放平台）"
                    value={feishuAppId}
                    onChange={(e) => setFeishuAppId(e.target.value)}
                  />
                  <input
                    className="ss-input"
                    type="password"
                    placeholder="App Secret"
                    value={feishuAppSecret}
                    onChange={(e) => setFeishuAppSecret(e.target.value)}
                  />
                  <input
                    className="ss-input"
                    type="text"
                    placeholder="账号名（可选，如「飞书家庭机器人」）"
                    value={feishuName}
                    onChange={(e) => setFeishuName(e.target.value)}
                  />
                </div>
                <div className="ss-channelActions">
                  <button
                    type="button"
                    className="ss-loginBtn"
                    disabled={feishuBusy || feishuAppId.trim() === '' || feishuAppSecret.trim() === ''}
                    onClick={() => void addFeishuAccount()}
                  >
                    {feishuBusy ? '添加中…' : '添加飞书账号'}
                  </button>
                </div>
              </div>
            )}
          </li>

          {/* 二维码展示（等待扫码时；v1.27.5 紧凑化：更小 + 步骤横排） */}
          {loginPhase === 'waiting' && loginQrSvg !== '' && (
            <li>
              <div className="ss-rowCard ss-qrRow">
                <div
                  className="ss-qrSvg"
                  // qrcode-generator 生成的 SVG 是可信静态内容（本地生成，非用户输入）
                  dangerouslySetInnerHTML={{ __html: loginQrSvg }}
                />
              </div>
            </li>
          )}

          {/* 轨迹绑定（只读；绑定 = 轨迹目录里的 im-account 文件，一行账号 id） */}
          <li>
            <div className="ss-rowCard">
              <div className="ss-rowText">
                <span className="ss-rowName">轨迹绑定（im-account 文件）</span>
                <span className="ss-rowDesc">
                  在轨迹目录写一行账号 id 的 im-account 文件即完成绑定（账号 1:1）；此处只读列出。
                  {(status.bindings ?? []).length === 0 ? ' 当前无绑定文件' : ''}
                </span>
              </div>
              <div className="ss-rowControl" />
            </div>
            {(status.bindings ?? []).map((b) => (
              <p key={`${b.dirName}:${b.accountId}`} className="ss-rowDesc">
                {`${b.trajectory} ← ${b.accountId}${b.accountExists ? '' : '（账号不存在）'}${b.targetExists ? '' : '（轨迹目录不存在）'}`}
              </p>
            ))}
            {status.routes.length > 0 && (
              <p className="ss-rowDesc">
                {`旧路由表（向前兼容，仍生效）：${status.routes.length} 行`}
              </p>
            )}
          </li>
        </>
      )}

      {!status && !loadError && (
        <li>
          <div className="ss-rowCard">
            <div className="ss-rowText">
              <span className="ss-rowName">加载中…</span>
              <span className="ss-rowDesc">读取所选 CCC 的 IM 桥配置</span>
            </div>
            <div className="ss-rowControl" />
          </div>
        </li>
      )}
    </>
  )
}
