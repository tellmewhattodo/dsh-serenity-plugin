import * as React from 'react'
import type { EnvironmentRowsProps, HostWorktree, Issue, Repository } from './types'
import { recentTimeline, timelineLabels, type TimelineTask } from './timeline'
import { foldWorktrees } from './worktree-fold'

const icons = {
  issue: 'M4 5h16a1 1 0 0 1 1 1v4a2 2 0 0 0 0 4v4a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-4a2 2 0 0 0 0-4V6a1 1 0 0 1 1-1ZM15 5v3m0 3v2m0 3v3',
  repository: 'M3.5 5a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0 M3.5 19a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0 M15.5 6a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0 M6 7.5v9M18 8.5c0 9-9 .8-12 8',
}

function Arrow() {
  return <svg className="sui-arrow" viewBox="0 0 16 16" aria-hidden="true"><path d="m6 3 5 5-5 5" /></svg>
}

const text = (value: unknown) => typeof value === 'string' ? value.trim() : ''
const count = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

function issueDate(at?: number) {
  if (typeof at !== 'number' || !Number.isFinite(new Date(at).getTime())) return ''
  return new Date(at).toLocaleString()
}

type RefreshProps = Pick<EnvironmentRowsProps, 'onRefreshIssue' | 'refreshingIssue'>
function IssueRow({ issue, onRefreshIssue, refreshingIssue }: { issue: Issue } & RefreshProps) {
  const [open, setOpen] = React.useState(false)
  const number = text(issue.number)
  const title = issue.source === 'branch' ? '分支线索 · 未核实' : text(issue.title)
  const status = issue.source === 'branch' ? '' : text(issue.status)
  const date = issueDate(issue.at)
  return <>
    <button type="button" data-issue={number} aria-expanded={open} onClick={() => setOpen(!open)}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d={icons.issue} /></svg>
      <span className="sui-env-body">
        <span className="sui-env-line">
          <b title={number}>{number}</b>
          {status && <small className="sui-issue-status" title={status}>{status}</small>}
        </span>
        {title && <span className="sui-env-sub" title={title}>{title}</span>}
      </span>
      <Arrow />
    </button>
    {open && <div className="sui-env-detail">
      <b>{number}</b>{status && ' · ' + status}
      {title && <div>{title}</div>}
      {date && <div>{issue.source === 'snapshot' ? '本地快照 · ' : issue.source === 'online' ? '在线查询 · ' : ''}{date}</div>}
      {onRefreshIssue && <button type="button" data-refresh-issue="" disabled={refreshingIssue}
        onClick={() => onRefreshIssue(number)}>{refreshingIssue ? '查询中…' : '查询猪齿鱼'}</button>}
    </div>}
  </>
}

function repositoryLabel(r: Repository) {
  if (r.status === 'missing') return '目录缺失'
  if (r.status === 'unavailable') return '无法读取'
  if (r.status === 'detached') return '分离 HEAD'
  if (r.status === 'mismatch') return '登记不符'
  if (count(r.conflicts) && r.conflicts > 0) return r.conflicts + ' 项冲突'
  if (count(r.changed) && r.changed > 0) return r.changed + ' 项改动'
  if (r.status === 'ok' && r.changed === 0 && r.conflicts === 0) return '干净'
  return ''
}

function RepositoryRow({ entry }: { entry: Repository }) {
  const [open, setOpen] = React.useState(false)
  const name = text(entry.repo)
  const branch = text(entry.branch)
  const label = repositoryLabel(entry)
  const registered = text(entry.registered)
  const upstream = text(entry.upstream)
  const difference = [
    count(entry.ahead) && '领先 ' + entry.ahead,
    count(entry.behind) && '落后 ' + entry.behind,
  ].filter(Boolean)
  const changes = [
    count(entry.changed) && entry.changed + ' 项改动',
    count(entry.conflicts) && entry.conflicts + ' 项冲突',
  ].filter(Boolean)
  return <>
    <button type="button" data-repository={name} aria-expanded={open} onClick={() => setOpen(!open)}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d={icons.repository} /></svg>
      <span className="sui-env-body">
        <span className="sui-env-line">
          <b title={name}>{name}</b>
          {label && <small data-clean={label === '干净'}>{label}</small>}
        </span>
        <span className="sui-env-sub" title={branch}>{branch}</span>
      </span>
      <Arrow />
    </button>
    {open && <div className="sui-env-detail">
      <b>{name}</b>
      {registered && <div>登记分支　{registered}</div>}
      <div>当前分支　{branch}</div>
      {upstream && <div>本地上游引用　{upstream}</div>}
      {difference.length > 0 && <div>{difference.join('，')}</div>}
      {changes.length > 0 && <div>{changes.join('，')}</div>}
    </div>}
  </>
}

function WorktreeRow({ entry }: { entry: HostWorktree }) {
  const [open, setOpen] = React.useState(false)
  const branch = text(entry.branch)
  const name = entry.path.split(/[\\/]/).filter(Boolean).pop() ?? entry.path
  return <>
    <button type="button" data-worktree={name} aria-expanded={open} onClick={() => setOpen(!open)}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d={icons.repository} /></svg>
      <span className="sui-env-body">
        <span className="sui-env-line">
          <b title={name}>{name}</b>
          {entry.owned === true && <small>本会话创建</small>}
        </span>
        <span className="sui-env-sub" title={branch}>{branch}</span>
      </span>
      <Arrow />
    </button>
    {open && <div className="sui-env-detail">
      <b>{name}</b>
      {branch && <div>分支　{branch}</div>}
      <div>路径　{entry.path}</div>
      {entry.repositoryRoot && <div>主仓　{entry.repositoryRoot}</div>}
    </div>}
  </>
}

function Worktrees({ worktrees, repositories }: {
  worktrees: readonly HostWorktree[]; repositories: readonly Repository[]
}) {
  const [all, setAll] = React.useState(false)
  const fold = foldWorktrees(worktrees, repositories, all)
  return <section data-environment="worktrees" aria-label="Git worktree">
    <div className="sui-env-heading"><b>Git worktree</b><span>{fold.total} 个</span></div>
    {fold.worktrees.map((entry, index) =>
      <WorktreeRow entry={entry} key={JSON.stringify([entry.path, entry.branch, index])} />)}
    {fold.repositories.map((entry, index) =>
      <RepositoryRow entry={entry} key={JSON.stringify([entry.repo, entry.branch, index])} />)}
    {fold.collapsible && <button type="button" data-more-worktrees="" aria-expanded={all}
      onClick={() => setAll(!all)}>{all ? '收起' : '查看全部 worktree'}</button>}
  </section>
}

type ExtrasProps = Pick<EnvironmentRowsProps, 'issues' | 'repositories' | 'worktrees' | 'timeline'> & RefreshProps
export function EnvironmentExtras({ issues, repositories, worktrees, timeline, onRefreshIssue, refreshingIssue }: ExtrasProps) {
  const tickets = Array.isArray(issues) ? issues.filter(issue => text(issue?.number)) : []
  const repos = Array.isArray(repositories)
    ? repositories.filter(r => text(r?.repo) && text(r?.branch) &&
      (r.status == null || r.status === 'ok' || r.status === 'mismatch')) : []
  const trees = Array.isArray(worktrees) ? worktrees.filter(tree => text(tree?.path)) : []
  const rows = React.useMemo(() => recentTimeline(timeline), [timeline])
  return <>
    {tickets.length > 0 && <section data-environment="issues" aria-label="猪齿鱼">
      <div className="sui-env-heading"><b>猪齿鱼</b></div>
      {tickets.map((issue, index) => <IssueRow key={issue.number + ':' + index} issue={issue}
        onRefreshIssue={tickets.length === 1 ? onRefreshIssue : undefined} refreshingIssue={refreshingIssue} />)}
    </section>}
    {(trees.length > 0 || repos.length > 0) && <Worktrees worktrees={trees} repositories={repos} />}
    {rows.length > 0 && <TimelineRows rows={rows} />}
  </>
}

type TimelineRow = ReturnType<typeof recentTimeline>[number]

function TimelineRows({ rows }: { rows: TimelineRow[] }) {
  const [expanded, setExpanded] = React.useState(false)
  return <section data-environment="timeline" aria-label="时间线">
    <div className="sui-env-heading">
      <b>时间线</b>
      {rows.length > 1 && <button type="button" data-more-trees="" aria-expanded={expanded}
        title={expanded ? '收起' : '展开最近 ' + Math.min(3, rows.length) + ' 条'} onClick={() => setExpanded(!expanded)}>
        共 {rows.length} 条<Arrow/>
      </button>}
    </div>
    {rows.slice(0, expanded ? 3 : 1).map((row, index) =>
      <TimelineTree key={row.id} row={row} first={index === 0} />)}
  </section>
}

function TimelineTree({ row, first }: { row: TimelineRow; first: boolean }) {
  const [open, setOpen] = React.useState(false)
  return <div data-tree={row.id} data-status={row.status}>
    <button type="button" className="sui-env-tree-label" aria-expanded={open} onClick={() => setOpen(!open)}>
      <Arrow/>
      <b title={row.title}>{row.title}</b>
      {!first && <small>{row.percent}%</small>}
      <span>{timelineLabels[row.status]}</span>
    </button>
    {first && <div className="sui-env-progress">
      <progress aria-label={row.title} max={100} value={row.percent} />
      <span>{row.done}/{row.total}</span><b>{row.percent}%</b>
      <span>{row.elapsed < 60000 ? '不到 1 分钟' : '约 ' + Math.round(row.elapsed / 60000) + ' 分钟'}</span>
    </div>}
    {open && <TaskList tasks={row.tasks} />}
  </div>
}

function TaskList({ tasks }: { tasks: TimelineTask[] }) {
  return <ul className="sui-env-tasks">
    {tasks.map(task => <TaskRow key={task.id} task={task} />)}
  </ul>
}

function TaskRow({ task }: { task: TimelineTask }) {
  const [open, setOpen] = React.useState(false)
  const expandable = task.children.length > 0 || task.details.length > 0
  const summary = open && task.details.length ? '' : task.summary
  const label = <>
    {expandable ? <Arrow/> : <span aria-hidden="true" className="sui-env-dot"/>}
    <span className="sui-env-body">
      <span className="sui-env-task-title">{task.title}</span>
      <span className="sui-env-task-summary"><span>{timelineLabels[task.status]}</span>{summary && ' · ' + summary}</span>
    </span>
    <small>{task.percent}%</small>
  </>
  return <li data-task={task.id} data-status={task.status}>
    {expandable
      ? <button type="button" className="sui-env-task" aria-expanded={open}
          onClick={() => setOpen(!open)}>{label}</button>
      : <div className="sui-env-task">{label}</div>}
    {open && task.details.map((text, i) => <p key={i}>{text}</p>)}
    {open && task.children.length > 0 && <TaskList tasks={task.children} />}
  </li>
}
