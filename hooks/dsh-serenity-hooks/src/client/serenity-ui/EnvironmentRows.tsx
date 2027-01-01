import * as React from 'react'
import type { EnvironmentRowsProps } from './types'
import { subtitle, versionText } from './labels'
import { EnvironmentExtras } from './EnvironmentExtras'
import { MeetingControl } from '../meeting/MeetingControl.js'

const shield = 'M12 2 20 5V11C20 16.6 15.2 20.2 12 22 8.8 20.2 4 16.4 4 11V5Z M8.5 11.5l2.5 2.4 4.5-4.7'

export function EnvironmentRows({ trajectory, sessionTitle, project, root, version, safeModeOn, active = true,
  issues, repositories, worktrees, timeline, onRefreshIssue, refreshingIssue }: EnvironmentRowsProps) {
  const [current, setCurrent] = React.useState<string>()
  const bound = active ? trajectory : undefined
  const status = !active ? '未激活' : safeModeOn ? '安全模式开启' : '安全模式关闭'
  const secondary = bound ? subtitle(bound, sessionTitle) : ''
  function row(kind: 'trajectory' | 'container', label: React.ReactNode, content: React.ReactNode) {
    const id = JSON.stringify([project, kind, bound?.code, bound?.sessionId])
    const expanded = current === id
    return (
      <div className="sui-env-section">
        <button type="button" data-environment={kind} aria-expanded={expanded}
          onClick={() => setCurrent(expanded ? undefined : id)}>
          {kind === 'container' && <svg viewBox="0 0 24 24" aria-hidden="true"><path d={shield} /></svg>}
          <span className="sui-env-body">{label}</span>
          <svg className="sui-arrow" viewBox="0 0 16 16" aria-hidden="true"><path d="m6 3 5 5-5 5" /></svg>
        </button>
        {expanded && <div className="sui-env-detail">{content}</div>}
      </div>
    )
  }
  return (
    <div className="sui-env" data-bound={bound ? 'true' : 'false'}>
      {row('trajectory', bound ? <>
        <span className="sui-env-line">
          <code title={bound.code}>{bound.code}</code>
          <b title={bound.name}>{bound.name}</b>
        </span>
        <span className="sui-env-sub" title={secondary}>{secondary}</span>
      </> : <span className="sui-env-line">会话轨迹<small>未绑定</small></span>,
      bound ? <>
        <b>{bound.code} · {bound.name}</b>
        {secondary && <div>{secondary}</div>}
        {bound.ageDays != null && <div>存续 {bound.ageDays} 天</div>}
        <div>已绑定当前会话</div>
      </> : '当前会话未绑定轨迹。')}
      {row('container', <span className="sui-env-line">宁静号容器
        <small data-safe={active && safeModeOn}>{status}</small>
      </span>, <>
        <b>{project}</b>
        {version && <div>Serenity {versionText(version)}</div>}
        <div>{status}</div>
      </>)}
      {bound?.dirName && root ? <section data-environment="meeting" aria-label="语音记录">
        <div className="sui-env-heading"><b>语音记录</b></div>
        <MeetingControl key={`${root}:${bound.dirName}`} root={root} dirName={bound.dirName} code={bound.code} />
      </section> : null}
      <EnvironmentExtras key={JSON.stringify([project, bound?.code, bound?.sessionId])}
        issues={issues} repositories={repositories} worktrees={worktrees} timeline={timeline}
        onRefreshIssue={onRefreshIssue} refreshingIssue={refreshingIssue} />
    </div>
  )
}
