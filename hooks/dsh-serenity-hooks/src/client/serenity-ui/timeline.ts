// Read only the fields needed from the optional Timeline projection. Keep the
// browser independent of the plugin's server schemas and task-editing code.
export const timelineLabels = {
  active: '进行中', blocked: '已阻塞', paused: '已暂停', pending: '待开始', done: '已完成',
}
type Status = keyof typeof timelineLabels
type Task = {
  id: string; parent: string | null; updatedAt: number; title: string
  note?: string; description?: string; details?: string
  status: Status | 'retired'; timeShare: number; done: [number, number]
}
type Tree = { id: string; title: string; createdAt: number; lastTaskUpdate?: number; tasks: Task[] }

export type TimelineTask = {
  id: string; title: string; status: Status; percent: number
  summary: string; details: string[]; children: TimelineTask[]
}

function taskText(task: Task) {
  const text = [task.note, task.description, task.details].map(v => typeof v === 'string' ? v.trim() : '')
  const details = [...new Set(text.filter(v => v && v !== task.title.trim()))]
  const first = details[0] ?? ''
  const chars = Array.from(first)
  if (chars.length > 20) return { summary: chars.slice(0, 20).join('') + '…', details }
  return { summary: first, details }
}

const priority: Record<Status, number> = { active: 4, blocked: 3, paused: 2, pending: 1, done: 0 }
const percent = (status: Status, progress: number) => status === 'done' ? 100 : Math.min(99, Math.round(progress * 100))

function summarize(tree: Tree) {
  if (!tree || typeof tree.id !== 'string' || !tree.id.trim() || typeof tree.title !== 'string' || !tree.title.trim() ||
    !Number.isFinite(tree.createdAt) || !Array.isArray(tree.tasks) || tree.tasks.length > 1000 || // Host maxTasks upper limit.
    (tree.lastTaskUpdate !== undefined && !Number.isFinite(tree.lastTaskUpdate))) return
  const children = new Map<string | null, Task[]>()
  const ids = new Set<string>()
  let observedAt = tree.createdAt
  for (const task of tree.tasks) {
    if (!task || !Number.isFinite(task.updatedAt)) return
    observedAt = Math.max(observedAt, task.updatedAt)
    if (task.status === 'retired') continue
    if (typeof task.id !== 'string' || !task.id.trim() || ids.has(task.id) ||
      typeof task.title !== 'string' || !task.title.trim() || typeof task.status !== 'string' || !Object.prototype.hasOwnProperty.call(timelineLabels, task.status) ||
      !Number.isFinite(task.timeShare) || task.timeShare <= 0 || !Array.isArray(task.done) || task.done.length !== 2 ||
      !Number.isFinite(task.done[0]) || !Number.isFinite(task.done[1]) || task.done[1] <= 0 ||
      task.done[0] < 0 || task.done[0] > task.done[1]) return
    ids.add(task.id)
    const siblings = children.get(task.parent)
    if (siblings) siblings.push(task)
    else children.set(task.parent, [task])
  }
  const roots = children.get(null)
  const updatedAt = Math.max(observedAt, tree.lastTaskUpdate ?? tree.createdAt)
  if (!roots) return

  // Match native measureAll: sibling weights apply at each level. Only
  // terminal tasks determine the leaf counts and effective status.
  let visited = 0, total = 0, done = 0
  function measure(rows: Task[]): { progress: number; status: Status; tasks: TimelineTask[] } {
    const max = rows.reduce((value, task) => Math.max(value, task.timeShare), 0)
    let weights = 0, completed = 0
    let status: Status = 'done'
    const tasks: TimelineTask[] = []
    for (const task of rows) {
      if (task.status === 'retired') continue
      visited++
      const nested = children.get(task.id)
      const group = nested && measure(nested)
      const state = group?.status ?? task.status
      const progress = group?.progress ?? (state === 'done' ? 1 : task.done[0] / task.done[1])
      if (!group) {
        total++
        if (state === 'done') done++
      }
      const weight = task.timeShare / max
      weights += weight
      completed += weight * progress
      if (priority[state] > priority[status]) status = state
      tasks.push({ id: task.id, title: task.title, status: state, percent: percent(state, progress),
        ...taskText(task), children: group?.tasks ?? [] })
    }
    return { progress: status === 'done' ? 1 : Math.min(0.9999, completed / weights), status, tasks }
  }
  const { progress, status, tasks } = measure(roots)
  if (visited !== ids.size) return // Disconnected tasks, orphan or cycle.
  return { id: tree.id, title: tree.title, updatedAt, status, done, total, percent: percent(status, progress),
    elapsed: observedAt - tree.createdAt, tasks } as const
}

export function recentTimeline(view: unknown) {
  const { trees, error } = (view ?? {}) as { trees?: Tree[]; error?: string | null }
  if (error != null || !Array.isArray(trees)) return []
  const rows = trees.map(summarize)
    .filter((row): row is NonNullable<typeof row> => row !== undefined)
    .sort((a, b) => b.updatedAt - a.updatedAt)
  const seen = new Set<string>()
  return rows.filter(row => {
    if (seen.has(row.id)) return false
    seen.add(row.id)
    return true
  })
}
