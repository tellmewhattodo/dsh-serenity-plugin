/**
 * client/ccc-panel.ts — 工作区右键「查看 CCC 详情」面板
 *
 * 数据源 = GET /serenity/ccc-detail?workspace=<path>（服务端取数，客户端只渲染）。
 * 纯 DOM（与 trajectory-panel 同理由：右键菜单回调没有 React 槽；自建 React root 会与宿主
 * renderer 的生命周期打架）。CSS 复用 trajectory-panel 的 PANEL_CSS。
 */

import { PANEL_CSS, PANEL_NARROW_PX } from './trajectory-panel.js'

/** 工作区右键目标（`ContextMenuTargetMap['workspace']` 的同形子集，客户端可测）。 */
export interface CccDetailTarget {
  readonly workspaceId: string
  readonly path: string
  readonly displayTitle: string
}

/** 一条轨迹的目录事实（与 `trajectory/catalog.ts` 的 TrajectoryCatalogEntry 同形）。 */
export interface CccTrajectoryRow {
  dirName: string
  code: string
  name: string
  carrierSessionId: string | null
  carrierAlive: boolean | null
  ageDays: number
  hasSessionMd: boolean
  nextWakeAt?: string | null
  pendingWakes?: number
  cro: boolean
  hasPrompt: boolean
  resident: boolean
  model?: string
  pinned: boolean
}

/** `/serenity/ccc-detail` 的响应（与服务端 `surface/routes/cccs.ts` 同形）。 */
export interface CccDetailData {
  root: string
  name: string
  cccName: string | null
  safeModeOn: boolean
  accVersion: string
  dshVersion: string | null
  threshold: number | null
  roles: string[]
  trajectories: CccTrajectoryRow[]
  skills: Array<{ name: string; modeled: boolean }>
}

export interface CccTrajectorySummary {
  /** 活跃轨迹总数 */
  active: number
  /** 有载体声明的轨迹数 */
  withCarrier: number
  /** 载体在跑（carrierAlive === true）的轨迹数 */
  running: number
  /** 声明常驻（resident.serves）的轨迹数 */
  resident: number
  /** 有待唤醒的轨迹数 */
  pendingWake: number
}

/** 把轨迹清单压成四五个计数（面板「轨迹」行用；纯函数）。 */
export function summarizeCccTrajectories(rows: readonly CccTrajectoryRow[]): CccTrajectorySummary {
  let withCarrier = 0
  let running = 0
  let resident = 0
  let pendingWake = 0
  for (const r of rows) {
    if (r.carrierSessionId !== null && r.carrierSessionId !== '') withCarrier += 1
    if (r.carrierAlive === true) running += 1
    if (r.resident === true) resident += 1
    if (typeof r.pendingWakes === 'number' && r.pendingWakes > 0) pendingWake += 1
  }
  return { active: rows.length, withCarrier, running, resident, pendingWake }
}

/** 拉一个 CCC 的详情（只读；失败抛错，由调用方决定如何显示）。 */
export async function fetchCccDetail(workspace: string): Promise<CccDetailData> {
  const url = `/serenity/ccc-detail?workspace=${encodeURIComponent(workspace)}`
  const res = await fetch(url, { headers: { accept: 'application/json' } })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return await res.json() as CccDetailData
}

/**
 * 工作区右键菜单的「查看 CCC 详情」贡献项。
 * 只对服务端确认的认知容器（`isCognitiveContainer`）贡献 —— ⛔ 不做死项。
 */
export function registerCccDetailMenu(
  contextMenus: { register: (c: never) => () => void },
  isCognitiveContainer: (workspaceId: string) => boolean,
  label: string,
  onOpen: (target: CccDetailTarget) => void,
): () => void {
  const register = contextMenus.register as unknown as (c: {
    id: string
    target: 'workspace'
    order: number
    resolve: (target: CccDetailTarget) => Array<{
      id: string
      label: string
      icon: { key: string }
      run: () => void
    }>
  }) => () => void

  return register({
    id: 'serenity-ccc-detail',
    target: 'workspace',
    // 排在「重命名」(100) 之前：查看是入口动作，不是尾部动作。
    order: 50,
    resolve: (target) => {
      if (!isCognitiveContainer(target.workspaceId)) return []
      return [{
        id: 'cccDetail',
        label,
        icon: { key: 'workspace.info' },
        run: () => { onOpen(target) },
      }]
    },
  })
}

export interface CccPanelHandle {
  show(target: CccDetailTarget): void
  dispose(): void
}

const CCC_PANEL_STYLE_ID = 'serenity-ccc-panel-style'

function el(tag: string, cls: string, text?: string): HTMLElement {
  const e = document.createElement(tag)
  e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

/** 建一个 CCC 详情面板实例（纯 DOM，与 trajectory-panel 同一套 CSS/交互）。 */
export function createCccDetailPanel(): CccPanelHandle {
  if (!document.getElementById(CCC_PANEL_STYLE_ID)) {
    const s = document.createElement('style')
    s.id = CCC_PANEL_STYLE_ID
    s.textContent = PANEL_CSS
    document.head.appendChild(s)
  }

  const panel = document.createElement('div')
  panel.className = 'sr-panel'
  panel.style.display = 'none'
  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-label', 'CCC 详情')

  const close = (): void => { panel.style.display = 'none' }
  const onDocPointer = (e: PointerEvent): void => {
    if (panel.style.display === 'none') return
    if (!panel.contains(e.target as Node)) close()
  }
  const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') close() }
  document.addEventListener('pointerdown', onDocPointer)
  window.addEventListener('keydown', onKey, true)

  let showSeq = 0

  const render = (target: CccDetailTarget, detail: CccDetailData | null, error: string | null): void => {
    panel.replaceChildren()

    const ph = el('div', 'sr-ph')
    const ttl = el('div', 'sr-ttl')
    ttl.appendChild(el('span', 'sr-c', '认知容器'))
    ttl.appendChild(el('span', 'sr-n', target.displayTitle))
    ph.appendChild(ttl)
    const x = el('div', 'sr-x', '✕')
    x.addEventListener('click', close)
    ph.appendChild(x)
    panel.appendChild(ph)

    const body = el('div', 'sr-body')
    const kv = (k: string, v: string, mono = false): void => {
      const row = el('div', 'sr-kv')
      row.appendChild(el('span', 'k', k))
      row.appendChild(el('span', mono ? 'v mono' : 'v', v))
      body.appendChild(row)
    }

    if (detail === null) {
      if (error !== null) {
        const warn = el('div', 'sr-meta', `读取失败：${error}`)
        warn.style.color = '#f5b942'
        body.appendChild(warn)
      } else {
        body.appendChild(el('div', 'sr-meta', '读取中…'))
      }
    } else {
      if (detail.cccName !== null) kv('CCC 名', detail.cccName, true)
      kv('根目录', detail.root, true)
      const s = summarizeCccTrajectories(detail.trajectories)
      const counts = [`${s.active} 条`]
      if (s.running > 0) counts.push(`在跑 ${s.running}`)
      if (s.withCarrier > 0) counts.push(`有载体 ${s.withCarrier}`)
      kv('轨迹', counts.join(' · '))
      if (s.resident > 0) kv('常驻', `${s.resident} 条`)
      if (s.pendingWake > 0) kv('待唤醒', `${s.pendingWake} 条`)
      kv('轨迹约束', detail.roles.length > 0 ? detail.roles.join('、') : '无')
      kv('技能', `${detail.skills.length} 个`)
      kv('安全模式', detail.safeModeOn ? '开' : '关')
      kv('版本', `ACC ${detail.accVersion}${detail.dshVersion === null ? '' : ` · DSH ${detail.dshVersion}`}`)

      if (detail.trajectories.length > 0) {
        body.appendChild(el('div', 'sr-sec', `轨迹清单（${detail.trajectories.length}）`))
        for (const t of detail.trajectories) {
          const row = el('div', 'sr-kv')
          row.appendChild(el('span', 'k', t.code))
          row.appendChild(el('span', 'v', t.name))
          body.appendChild(row)
        }
      }
    }

    panel.appendChild(body)
    panel.style.display = 'block'

    if (window.innerWidth <= PANEL_NARROW_PX) {
      panel.style.removeProperty('left')
      panel.style.removeProperty('top')
    } else {
      const w = panel.offsetWidth || 460
      const h = panel.offsetHeight || 320
      panel.style.left = `${Math.max(8, Math.min(296, window.innerWidth - w - 12))}px`
      panel.style.top = `${Math.max(56, Math.min(120, window.innerHeight - h - 12))}px`
    }
  }

  const show = (target: CccDetailTarget): void => {
    const seq = ++showSeq
    render(target, null, null)
    void fetchCccDetail(target.path).then((detail) => {
      if (seq !== showSeq) return
      render(target, detail, null)
    }).catch((err: unknown) => {
      if (seq !== showSeq) return
      render(target, null, err instanceof Error ? err.message : String(err))
    })
  }

  document.body.appendChild(panel)

  return {
    show,
    dispose: (): void => {
      showSeq++
      document.removeEventListener('pointerdown', onDocPointer)
      window.removeEventListener('keydown', onKey, true)
      panel.remove()
      document.getElementById(CCC_PANEL_STYLE_ID)?.remove()
    },
  }
}
