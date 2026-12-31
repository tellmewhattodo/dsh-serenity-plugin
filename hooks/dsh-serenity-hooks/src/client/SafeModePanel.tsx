/**
 * dsh-serenity-hooks — 浏览器端会话头部 Serenity 状态胶囊。
 *
 * 展示层用 Serenity-UI 的 SerenityPanel（状态胶囊 + 展开面板 + 三 tab 搜索 + 航行）；
 * 数据与写通道保持 dsp 既有真相源：GET/POST /serenity/status、GET /serenity/subscriptions。
 */

import type {} from '@deepseek-ai/dsh-client-ui-conversation'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { useEffect, useState, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { HOST_DARK_ATTR, themeKeyPart, themeParamFor } from './voyage-theme.js'
import { SerenityPanel } from './serenity-ui/SerenityPanel.js'
import type { SerenityPanelTab, Trajectory as PanelTrajectory } from './serenity-ui/types.js'
import './SafeModePanel.css'
import './serenity-ui/styles.css'

/** inject 面：由 apply 闭包提供的会话跳转 */
export interface SerenityHeaderInjected {
  openSession: (sessionId: string) => void
}

type SafeModePanelProps = PropsRuntime<'conversation.session.header.actions'> &
  Partial<SerenityHeaderInjected>

interface SerenityStatus {
  root: string | null
  accVersion: string
  safeModeOn: boolean
  blacklist: string[]
  threshold: number | null
  trajectories?: TrajectorySummary[]
  skills?: SkillSummary[]
}

interface TrajectorySummary {
  dirName: string
  /** 轨迹编码（parser 产物），不是宿主会话 id；载体会话 id 见 carrierSessionId。 */
  sessionId: string
  /** 服务端计算的显示名（`name.md` 优先，否则目录名 desc／编码）。 */
  name?: string
  uid: string | null
  ageDays: number
  hasSessionMd: boolean
  carrierSessionId?: string | null
  carrierAlive?: boolean | null
}

interface SkillSummary {
  name: string
  modeled: boolean
}

const API = '/serenity/status'
const SUBSCRIPTIONS_API = '/serenity/subscriptions'

interface SubscriptionsWire {
  root: string
  subscriptions: Array<{
    watcher: string
    members: string[]
    note: string | null
    watcherLabel?: string
    memberLabels?: string[]
  }>
  problems: string[]
  deliveries: Array<{ key: string; ok: number; failed: number; lastError: string | null; lastAt: number | null }>
  eval: {
    statusEvents: number
    runningSeen: number
    idleSeen: number
    turnFinished: number
    skips: Record<string, number>
  }
}

function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ')
}

function labelOf(name: string): string {
  const m = /^\d{4}-\d{2}-\d{2}--(.*)$/.exec(name)
  if (!m) return name
  return (m[1] as string).replace(/--/g, ' · ')
}

/** 轨迹目录名 → 面板展示名（去掉日期与编码前缀，只留描述）。 */
function displayNameOf(dirName: string, code: string): string {
  const parts = dirName.split('--')
  if (/^\d{4}-\d{2}-\d{2}$/.test(parts[0] ?? '')) {
    const desc = parts.slice(2).join(' · ').trim()
    if (desc !== '') return desc
    // issue-only dirs (YYYY-MM-DD--<ticket>) have no desc; show the ticket, never the raw date.
    const part1 = parts[1] ?? ''
    return part1 !== '' ? part1 : code
  }
  return dirName
}

function splitDeliveryKey(key: string): { watcher: string; member: string } {
  const at = key.indexOf('←')
  if (at === -1) return { watcher: labelOf(key), member: '' }
  return { watcher: labelOf(key.slice(0, at)), member: labelOf(key.slice(at + 1)) }
}

async function fetchSubscriptions(workspace: string): Promise<SubscriptionsWire> {
  const qs = workspace ? `?workspace=${encodeURIComponent(workspace)}` : ''
  const res = await fetch(`${SUBSCRIPTIONS_API}${qs}`, { headers: { accept: 'application/json' } })
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null
    throw new Error(body?.error ?? `HTTP ${res.status}`)
  }
  return (await res.json()) as SubscriptionsWire
}

function useHostDarkTheme(): boolean {
  const read = (): boolean =>
    typeof document !== 'undefined' && document.body?.hasAttribute(HOST_DARK_ATTR) === true
  const [dark, setDark] = useState<boolean>(read)
  useEffect(() => {
    if (typeof document === 'undefined' || !document.body) return
    const body = document.body
    setDark(body.hasAttribute(HOST_DARK_ATTR))
    const mo = new MutationObserver(() => setDark(body.hasAttribute(HOST_DARK_ATTR)))
    mo.observe(body, { attributes: true, attributeFilter: [HOST_DARK_ATTR] })
    return () => mo.disconnect()
  }, [])
  return dark
}

export function SafeModePanel(props: SafeModePanelProps): React.JSX.Element {
  const [status, setStatus] = useState<SerenityStatus | null>(null)
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<SerenityPanelTab>('trajectories')
  const [busy, setBusy] = useState(false)
  const [subs, setSubs] = useState<SubscriptionsWire | null>(null)
  const [subsBusy, setSubsBusy] = useState(false)
  const [subsError, setSubsError] = useState<string | null>(null)
  const hostDark = useHostDarkTheme()
  const sessionId = props.sessionId
  const trajectories = status?.trajectories ?? []
  const skills = status?.skills ?? []
  const subsRoot = status?.root ?? null

  const refresh = useCallback(async () => {
    const qs = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ''
    try {
      const r = await fetch(`${API}${qs}`, { headers: { accept: 'application/json' } })
      setStatus((await r.json()) as SerenityStatus)
    } catch {
      setStatus(null)
    }
  }, [sessionId])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const loadSubs = useCallback(async (): Promise<void> => {
    if (subsRoot === null) return
    setSubsBusy(true)
    setSubsError(null)
    try {
      setSubs(await fetchSubscriptions(subsRoot))
    } catch (err) {
      setSubsError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubsBusy(false)
    }
  }, [subsRoot])

  useEffect(() => {
    if (open && tab === 'subscriptions' && subs === null && !subsBusy) void loadSubs()
  }, [open, tab, subs, subsBusy, loadSubs])

  const toggleSafeMode = useCallback(async (on: boolean): Promise<void> => {
    if (busy) return
    setBusy(true)
    try {
      const r = await fetch(API, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-serenity-ui': '1' },
        body: JSON.stringify({ sessionId, on }),
      })
      if (r.ok) {
        setStatus((await r.json()) as SerenityStatus)
      } else {
        await refresh()
      }
    } catch {
      await refresh()
    } finally {
      setBusy(false)
    }
  }, [busy, sessionId, refresh])

  if (!status) {
    return (
      <div className="sui-root">
        <button type="button" className="sui-capsule" disabled>
          <span className="sui-dot sui-dotOff" />
          <span className="sui-brand">Serenity…</span>
        </button>
      </div>
    )
  }

  const active = status.root !== null
  const rootParts = (status.root ?? '').split('/').filter(Boolean)
  const project = rootParts.length > 0 ? (rootParts[rootParts.length - 1] as string) : 'Serenity'
  const panelTrajectories: PanelTrajectory[] = trajectories.map((t) => {
    const code = t.uid ?? (t.sessionId || '—')
    return {
      code,
      name: t.name ?? displayNameOf(t.dirName, code),
      dirName: t.dirName,
      ageDays: t.ageDays,
      hasSessionMd: t.hasSessionMd,
      sessionId: t.sessionId,
      uid: t.uid,
      carrierSessionId: t.carrierSessionId ?? null,
      carrierAlive: t.carrierAlive ?? null,
    }
  })
  const voyage = (
    <iframe
      key={`${status.accVersion}|${status.root ?? ''}|${themeKeyPart(hostDark)}`}
      src={`/serenity/voyage?card=1&v=${encodeURIComponent(status.accVersion)}${
        status.root ? `&workspace=${encodeURIComponent(status.root)}` : ''
      }${themeParamFor(hostDark)}`}
      title=""
      loading="lazy"
      tabIndex={-1}
    />
  )

  return (
    <SerenityPanel
      project={project}
      root={status.root}
      version={status.accVersion}
      active={active}
      safeModeOn={status.safeModeOn}
      open={open}
      onOpenChange={setOpen}
      onSafeModeChange={busy ? undefined : (on) => void toggleSafeMode(on)}
      blacklistCount={status.blacklist.length}
      voyage={voyage}
      trajectories={panelTrajectories}
      skills={skills}
      subscriptions={subs?.subscriptions ?? []}
      subscriptionsDetail={
        <SubscriptionsView
          data={subs}
          busy={subsBusy}
          error={subsError}
          onRefresh={() => void loadSubs()}
        />
      }
      onTabChange={setTab}
      onSelectTrajectory={(t) => {
        if (t.carrierSessionId && props.openSession) props.openSession(t.carrierSessionId)
      }}
      renderOverlay={(node) => createPortal(node, document.body)}
    />
  )
}

function SubscriptionsView(props: {
  data: SubscriptionsWire | null
  busy: boolean
  error: string | null
  onRefresh: () => void
}): React.JSX.Element {
  const { data, busy, error, onRefresh } = props
  return (
    <div className={cx('sp-subs')}>
      <div className={cx('sp-subsBar')}>
        <button type="button" className={cx('sp-subsBtn')} disabled={busy} onClick={onRefresh}>
          {busy ? '读取中…' : '刷新'}
        </button>
        <span className={cx('sp-subsHint')} title="投递计数仅保存在宿主进程内存中，宿主重启后清零">
          计数于宿主重启后清零
        </span>
      </div>
      {error !== null && <p className={cx('sp-subsError')}>⚠ {error}</p>}
      {data === null ? (
        <p className={cx('sp-panelEmpty')}>{busy ? '读取中…' : '尚未读取'}</p>
      ) : (
        <div className={cx('sp-subsBody')}>
          {data.problems.length > 0 && (
            <p className={cx('sp-subsError')}>
              ⚠ 配置有误 {data.problems.length} 项（已声明但未生效）：{data.problems.join('；')}
            </p>
          )}
          <div className={cx('sp-subsSectionTitle')}>订阅关系（配置）</div>
          {data.subscriptions.length === 0 ? (
            <p className={cx('sp-panelEmpty')}>
              尚未配置：请在 .opencode/serenity.json 的 trajectorySubscriptions 中声明
            </p>
          ) : (
            data.subscriptions.map((s, i) => {
              const wLabel = s.watcherLabel ?? labelOf(s.watcher)
              return (
                <div key={`${s.watcher}-${i}`} className={cx('sp-subsCard')}>
                  <div className={cx('sp-subsCardHead')} title={`观察者：${s.watcher}`}>
                    <span className={cx('sp-subsWho')}>{wLabel}</span>
                    <span className={cx('sp-subsArrow')}>→</span>
                    <span className={cx('sp-subsCount')}>成员 {s.members.length} 项</span>
                  </div>
                  <ul className={cx('sp-subsMembers')}>
                    {s.members.map((m, j) => (
                      <li key={m} className={cx('sp-subsMember')} title={m}>
                        {s.memberLabels?.[j] ?? labelOf(m)}
                      </li>
                    ))}
                  </ul>
                  {s.note !== null && (
                    <div className={cx('sp-subsNote')} title={s.note}>{s.note}</div>
                  )}
                </div>
              )
            })
          )}
          <div className={cx('sp-subsSectionTitle')}>投递记录（实际发生）</div>
          {data.deliveries.length === 0 ? (
            <p className={cx('sp-panelEmpty')}>
              暂无投递记录：已配置但尚未触发；尚无记录不代表机制未生效
            </p>
          ) : (
            <ul className={cx('sp-subsMembers')}>
              {data.deliveries.map((d) => {
                const { watcher, member } = splitDeliveryKey(d.key)
                return (
                  <li key={d.key} className={cx('sp-subsDelivery')} title={d.lastError ?? d.key}>
                    <span className={cx('sp-subsDlvWho')}>{member || watcher}</span>
                    <span className={cx('sp-subsDlvStat', d.failed > 0 ? 'sp-subsDlvBad' : 'sp-subsDlvOk')}>
                      {d.failed > 0 ? `失败 ${d.failed}` : `成功 ${d.ok}`}
                    </span>
                  </li>
                )
              })}
            </ul>
          )}
          <div className={cx('sp-subsSectionTitle')}>机制运行情况</div>
          <p className={cx('sp-subsMeter')}>
            已接收状态事件 {data.eval.statusEvents} 次 ｜ 运行 {data.eval.runningSeen} ／ 空闲{' '}
            {data.eval.idleSeen} ｜ 判定一轮结束 {data.eval.turnFinished}
          </p>
          {Object.keys(data.eval.skips).length > 0 && (
            <p className={cx('sp-subsMeter')}>
              跳过：{Object.entries(data.eval.skips).map(([k, v]) => `${SKIP_LABELS[k] ?? k} ${v} 次`).join('、')}
            </p>
          )}
          {data.eval.statusEvents === 0 && (
            <p className={cx('sp-panelEmpty')}>
              ⚠ 未收到任何状态事件：可能当前无轨迹运行，或订阅机制尚未装配；两种情形读数相同。
            </p>
          )}
        </div>
      )}
    </div>
  )
}

/** 跳过原因的展示名（未知键原样显示，不吞） */
const SKIP_LABELS: Record<string, string> = {
  'no-ccc': '会话不在任何 CCC 内',
  'no-subscriptions': '本容器未配置订阅',
  'unbound-member': '会话未绑定轨迹',
  'not-in-any-members': '不属于任何订阅的成员',
  'idle-without-running': '无前置运行的空闲事件',
}
