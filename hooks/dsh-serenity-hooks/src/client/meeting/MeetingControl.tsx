/** 会话面板环境区的「会议记录」行：开始/停止/状态（录制放到模块级单例，折叠面板不打断采集）。 */

import * as React from 'react'
import { engineLabel, type MeetingSummaryWire } from './types.js'
import { meetingRecorder, type RecorderSnapshot } from './recorder.js'
import './meeting.css'

export interface MeetingControlProps {
  root: string | null
  dirName: string
  code?: string
}

function fmtElapsed(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const p = (n: number): string => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function PlayIcon(): React.JSX.Element {
  return (
    <svg className="sui-meetingIcon" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M8 5.6v12.8L19 12Z" fill="currentColor" />
    </svg>
  )
}

function StopIcon(): React.JSX.Element {
  return (
    <svg className="sui-meetingIcon" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="6.5" y="6.5" width="11" height="11" rx="2.2" fill="currentColor" />
    </svg>
  )
}

export function MeetingControl(props: MeetingControlProps): React.JSX.Element {
  const { root, dirName, code } = props
  const [snapshot, setSnapshot] = React.useState<RecorderSnapshot>(() => meetingRecorder.getSnapshot())
  const [meetings, setMeetings] = React.useState<MeetingSummaryWire[]>([])
  const [error, setError] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [now, setNow] = React.useState(() => Date.now())

  React.useEffect(() => meetingRecorder.subscribe(() => setSnapshot(meetingRecorder.getSnapshot())), [])

  React.useEffect(() => {
    if (root === null || root === '') return
    let alive = true
    const load = async (): Promise<void> => {
      try {
        const res = await fetch(`/serenity/meeting/active?root=${encodeURIComponent(root)}`, {
          headers: { accept: 'application/json' },
        })
        if (!res.ok) return
        const body = (await res.json()) as { meetings?: MeetingSummaryWire[] }
        if (alive && Array.isArray(body.meetings)) setMeetings(body.meetings)
      } catch {
        /* 轮询失败保留上次读数 */
      }
    }
    void load()
    const poll = setInterval(() => { void load() }, 2_000)
    return () => { alive = false; clearInterval(poll) }
  }, [root])

  const active = meetings.find((m) => m.dirName === dirName)
  const localRecording = snapshot.phase === 'recording' || snapshot.phase === 'stopping'
  const localOwnsActive = localRecording && snapshot.meetingId === active?.meetingId
  const starting = busy || snapshot.phase === 'starting'

  React.useEffect(() => {
    if (active === undefined && !localRecording) return
    const tick = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(tick)
  }, [active, localRecording])

  const start = async (): Promise<void> => {
    if (root === null || root === '' || busy) return
    setBusy(true)
    setError(null)
    meetingRecorder.clearError()
    try {
      await meetingRecorder.start(root, dirName, code)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  const stop = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      if (localOwnsActive) {
        await meetingRecorder.stop()
      } else if (active !== undefined) {
        await meetingRecorder.stopServerMeeting(active.meetingId)
      }
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  const shownError = error ?? snapshot.error

  if (active !== undefined || localRecording) {
    const startedAt = active?.startedAt ?? snapshot.startedAt ?? now
    const elapsed = Math.max(0, (now - startedAt) / 1000)
    const engine = active?.engine ?? snapshot.config?.engine ?? null
    const injected = active?.injectedSegments ?? 0
    const backlog = active?.pendingChunks ?? snapshot.queuedChunks
    const stopping = snapshot.phase === 'stopping' || active?.status === 'stopping'
    return (
      <div className="sui-meeting">
        <div className="sui-meetingRow">
          <span className={stopping ? 'sui-meetingDot sui-meetingDotIdle' : 'sui-meetingDot'} />
          <strong className="sui-meetingStatus">{stopping ? '正在收尾…' : '录制中'}</strong>
          <span className="sui-meetingTime">{fmtElapsed(elapsed)}</span>
          <button type="button" className="sui-meetingStop" disabled={busy || stopping} onClick={() => void stop()}>
            <StopIcon />
            <span>{busy ? '处理中…' : '停止'}</span>
          </button>
        </div>
        <span className="sui-meetingMeta">
          {engineLabel(engine)} · 已注入 {injected} 段 · 积压 {backlog} 片
        </span>
        {!localOwnsActive && active !== undefined && !stopping && (
          <span className="sui-meetingHint">该会议由其他页面或上次会话录制；停止将结束服务端会议。</span>
        )}
        {shownError !== null && <span className="sui-meetingError" role="alert">{shownError}</span>}
      </div>
    )
  }

  return (
    <div className="sui-meeting">
      <div className="sui-meetingRow">
        <button
          type="button"
          className="sui-meetingStart"
          disabled={starting || root === null || root === ''}
          aria-busy={starting}
          title={root === null || root === '' ? '当前会话未绑定工作区' : '用本机麦克风开始会议记录'}
          onClick={() => void start()}
        >
          <PlayIcon />
          <span>{starting ? '启动中…' : '开始会议记录'}</span>
        </button>
        <span className="sui-meetingHint">使用本机麦克风；每 5 分钟把转写注入本轨迹。</span>
      </div>
      {shownError !== null && <span className="sui-meetingError" role="alert">{shownError}</span>}
    </div>
  )
}
