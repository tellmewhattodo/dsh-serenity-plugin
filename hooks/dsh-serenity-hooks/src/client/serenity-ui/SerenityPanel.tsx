import * as React from 'react'
import type { SerenityPanelProps, SerenityPanelTab, Trajectory } from './types'
import { subtitle, versionText } from './labels'
import { MeetingControl } from '../meeting/MeetingControl.js'

function Chevron({ className }: { className?: string }) {
  return <svg className={className} width="13" height="13" viewBox="0 0 16 16" fill="none"
    stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d="m3 6 5 5 5-5" /></svg>
}

const labels = ['活跃轨迹', '技能', '订阅']
const prompts = ['查找编号或轨迹名称', '查找技能名称', '查找观察者、成员或备注']
const tabIds: readonly SerenityPanelTab[] = ['trajectories', 'skills', 'subscriptions']

interface Entry {
  key: string
  name: string
  item?: Trajectory
  tag?: string
  details: React.ReactNode
}

function Records({ trajectories, skills = [], subscriptions = [], subscriptionsDetail,
  selectedCode, onSelectTrajectory, onTabChange, root, now = Date.now() }: SerenityPanelProps) {
  const [tab, setTab] = React.useState(0)
  const [query, setQuery] = React.useState('')
  const [expanded, setExpanded] = React.useState<string>()
  const id = React.useId()
  const counts = [trajectories.length, skills.length, subscriptions.length]
  function selectTab(index: number) {
    if (index === tab) return
    setTab(index)
    setQuery('')
    setExpanded(undefined)
    onTabChange?.(tabIds[index] ?? 'trajectories')
  }

  const needle = query.toLowerCase().trim()
  const matches = (...values: (string | undefined | null)[]) =>
    !needle || values.some(value => value?.toLowerCase().includes(needle))
  const entries: Entry[] = []
  if (tab === 0) {
    // Preserve the server's order (recent first); no client-side date grouping.
    trajectories.forEach(item => {
      if (!matches(item.code, item.name, item.sessionTitle, item.dirName)) return
      const detail = subtitle(item)
      entries.push({
        key: item.dirName || item.code, name: item.name, item,
        tag: item.ageDays == null ? undefined : '存续 ' + item.ageDays + ' 天',
        details: <>
          <strong>{item.code} · {item.name}</strong>
          {detail && <div>{detail}</div>}
          {item.hasSessionMd === false && <div>缺少 SESSION.md</div>}
          {item.dirName && <MeetingControl root={root ?? null} dirName={item.dirName} code={item.code} />}
        </>,
      })
    })
  } else if (tab === 1) {
    skills.forEach(skill => {
      if (matches(skill.name)) entries.push({
        key: skill.name, name: skill.name, tag: skill.modeled ? '建模' : undefined,
        details: <><strong>{skill.name}</strong><div>{skill.modeled ? '已建模' : '未建模'}</div></>,
      })
    })
  } else if (subscriptionsDetail === undefined) {
    subscriptions.forEach((sub, index) => {
      const name = sub.watcherLabel || sub.watcher
      const members = sub.members.map((member, i) => sub.memberLabels?.[i] || member)
      if (matches(name, sub.watcher, ...sub.members, ...members, sub.note)) entries.push({
        key: sub.watcher + ':' + index, name, tag: members.length + ' 名成员',
        details: <>
          <strong>观察者 · {name}</strong>
          <div>成员 · {members.join('、') || '无'}</div>
          {sub.note && <div>{sub.note}</div>}
        </>,
      })
    })
  }

  return (
    <div className="sui-tabs">
      <div className="sui-controls">
        <div className="sui-tabBar" role="tablist" aria-label="Serenity">
          {labels.map((label, index) => (
            <button type="button" role="tab" key={label} id={id + '-' + index}
              aria-controls={id} aria-selected={tab === index} tabIndex={tab === index ? 0 : -1}
              className={tab === index ? 'sui-tab sui-tabActive' : 'sui-tab'}
              onClick={() => selectTab(index)} onKeyDown={event => {
                const change = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
                if (!change) return
                event.preventDefault()
                const next = (index + change + labels.length) % labels.length
                selectTab(next)
                document.getElementById(id + '-' + next)?.focus()
              }}>
              {label}<span className="sui-count">{counts[index]}</span>
            </button>
          ))}
        </div>
        <label className="sui-search">
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true">
            <circle cx="7" cy="7" r="5.5" /><path d="M11 11l4 4" />
          </svg>
          <input type="search" placeholder={prompts[tab]} aria-label={prompts[tab]}
            value={query} onChange={event => { setQuery(event.target.value); setExpanded(undefined) }} />
          <kbd>/</kbd>
        </label>
      </div>
      <div role="tabpanel" key={tab} className="sui-records" id={id} aria-labelledby={id + '-' + tab}>
        {tab === 2 && subscriptionsDetail !== undefined
          ? subscriptionsDetail
          : <>
            {!entries.length && <p className="sui-panelEmpty">{needle ? '无匹配结果' : '暂无' + labels[tab]}</p>}
            {entries.map(({ key, name, item, tag, details }) => (
              <div className="sui-entry" key={key}>
                <button type="button" className="sui-item" aria-expanded={expanded === key}
                  data-selected={!!item && item.code === selectedCode} title={name}
                  onClick={() => {
                    const opening = expanded !== key
                    setExpanded(opening ? key : undefined)
                    if (item && opening) onSelectTrajectory?.(item)
                  }}>
                  {item && <code className="sui-itemId" title={item.code}>{item.code}</code>}
                  <span className="sui-itemName">{name}</span>
                  {tag && <span className="sui-itemTag">{tag}</span>}
                  {item?.hasSessionMd === false && <span className="sui-itemWarn">空壳</span>}
                  <Chevron />
                </button>
                {expanded === key && <div className="sui-detail">{details}</div>}
              </div>
            ))}
          </>}
      </div>
    </div>
  )
}

export function SerenityPanel(props: SerenityPanelProps) {
  const { project, version, active = true, safeModeOn, open, onOpenChange, renderOverlay,
    onSafeModeChange, inline, voyage, blacklistCount } = props
  const [about, setAbout] = React.useState(false)
  const trigger = React.useRef<HTMLButtonElement>(null)
  const panel = React.useRef<HTMLDivElement>(null)
  const id = React.useId()
  const dot = <span className={active ? 'sui-dot' : 'sui-dot sui-dotOff'} />

  React.useLayoutEffect(() => {
    if (!open) return
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      onOpenChange(false)
      trigger.current?.focus()
    }
    function outside(event: PointerEvent) {
      const target = event.target as Node
      if (!trigger.current?.contains(target) && !panel.current?.contains(target)) onOpenChange(false)
    }
    function position() {
      if (!panel.current || !trigger.current) return
      const rect = trigger.current.getBoundingClientRect()
      const { offsetWidth, offsetHeight } = panel.current
      const left = Math.min(rect.right - offsetWidth, window.innerWidth - offsetWidth - 8)
      const bottomLimit = window.innerHeight - offsetHeight - 8
      const top = rect.bottom + 8 <= bottomLimit ? rect.bottom + 8
        : rect.top >= offsetHeight + 16 ? rect.top - offsetHeight - 8 : bottomLimit
      panel.current.style.left = Math.max(8, left) + 'px'
      panel.current.style.top = Math.max(8, top) + 'px'
    }
    document.addEventListener('keydown', escape)
    if (!inline) {
      position()
      window.addEventListener('scroll', position, true)
      window.addEventListener('resize', position)
      document.addEventListener('pointerdown', outside)
    }
    return () => {
      document.removeEventListener('keydown', escape)
      window.removeEventListener('scroll', position, true)
      window.removeEventListener('resize', position)
      document.removeEventListener('pointerdown', outside)
    }
  }, [inline, open, onOpenChange])

  const content = open && (
    <div className={inline ? 'sui-pop sui-inline' : 'sui-pop'} role="dialog"
      aria-label="Serenity" id={id} ref={panel}>
      <div className="sui-content">
        <div className={about ? 'sui-hero sui-about' : 'sui-hero'}>
          <div className="sui-intro">
            <div className="sui-live">
              {dot}{active ? '运行中' : '未激活'}
              <button type="button" aria-expanded={about} onClick={() => setAbout(!about)}>
                {versionText(version)} <Chevron />
              </button>
            </div>
            <strong title={project}>{project || 'Serenity'}</strong>
            {active && <div className="sui-meta">
              <button type="button" role="switch" aria-checked={safeModeOn} aria-label="安全模式"
                className={'sui-quickSwitch ' + (safeModeOn ? 'sui-quickSwitchOn' : 'sui-quickSwitchOff')}
                disabled={!onSafeModeChange} title={onSafeModeChange ? '切换安全模式' : '安全模式（只读）'}
                onClick={() => onSafeModeChange?.(!safeModeOn)}>
                <span className="sui-quickSwitchThumb" />
              </button>
              <span>{safeModeOn ? '安全模式已开启' : '安全模式已关闭'}</span>
              {blacklistCount != null && <span>黑名单 {blacklistCount} 项</span>}
            </div>}
          </div>
          <div className="sui-voyage" aria-hidden="true">{voyage}</div>
        </div>
        {about ? <div className="sui-info">
          <strong>Serenity {versionText(version)}</strong>
          <div>{project}</div>
          <button type="button" onClick={() => setAbout(false)}>返回列表</button>
        </div> : active ? <Records {...props} /> : <p className="sui-panelEmpty">Serenity 未激活</p>}
      </div>
    </div>
  )
  return (
    <div className={inline ? 'sui-root sui-embedded' : 'sui-root'} onKeyDown={event => {
      if (!open || event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey ||
          event.defaultPrevented || event.nativeEvent.isComposing) return
      const target = event.target as HTMLElement
      if (!target.closest('button') || target.closest('input, textarea, select, [contenteditable]')) return
      const search = panel.current?.querySelector<HTMLInputElement>('.sui-search input')
      if (search) {
        event.preventDefault()
        search.focus()
      }
    }}>
      <button type="button" ref={trigger} className="sui-capsule" aria-expanded={open}
        aria-haspopup="dialog" aria-controls={open ? id : undefined} onClick={() => onOpenChange(!open)}>
        {dot}<span className="sui-brand">Serenity</span>
        <span className="sui-ver">{versionText(version)}</span>
        {active && <span className={'sui-safeBadge ' + (safeModeOn ? 'sui-safeBadgeOn' : 'sui-safeBadgeOff')}>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M12 2 20 5V11C20 16.6 15.2 20.2 12 22 8.8 20.2 4 16.4 4 11V5Z M8.5 11.5l2.5 2.4 4.5-4.7" />
          </svg>
          SAFE {safeModeOn ? 'ON' : 'OFF'}
        </span>}
        <Chevron className="sui-chev" />
      </button>
      {content && (!inline && renderOverlay ? renderOverlay(content) : content)}
    </div>
  )
}
