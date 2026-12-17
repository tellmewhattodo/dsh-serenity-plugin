/**
 * client/trajectory-panel.ts — 轨迹详情面板 ＋ 轨迹行右键「查看轨迹详情」菜单
 *
 * 纯 DOM（不走 React）：本模块挂的位置（右键菜单回调）宿主没有提供 React 槽；
 * 自建 React root 会与宿主 renderer 的生命周期打架。拆除点是明确的 `remove()`。
 *
 * ## 三条实测过的实现细节
 * 1. **两行都必须钉死 `line-height` 与 `height`** —— 行盒高度由 `line-height` 决定。
 * 2. **状态三态各有形色**，`unknown` ⛔ 不与 `idle` 同形。
 * 3. 关闭路径三条：✕ / 点面板外 / Escape —— 少一条就留一个关不掉的浮层。
 */

/** 面板要的一条轨迹事实（来自 catalog 流 / `describeActiveTrajectories`） */
export interface SidebarTrajectory {
  code: string
  name: string
  dirName: string
  carrierSessionId: string
  carrierAlive: boolean | null
  ageDays: number
  hasSessionMd: boolean
  nextWakeAt?: string | null
  pendingWakes?: number
  cro?: boolean
  hasPrompt?: boolean
  resident?: boolean
  model?: string
}

/** 状态机的三态（UI 只认这三个，⛔ 不认 boolean） */
export type CarrierState = 'run' | 'idle' | 'unknown'

/** 从 `carrierAlive` 映射到三态 —— **唯一映射点**，⛔ 别在别处再写一遍 */
export function carrierStateOf(alive: boolean | null | undefined): CarrierState {
  if (alive === true) return 'run'
  if (alive === false) return 'idle'
  return 'unknown'
}

/** 三态标签（详情面板用） */
export const CARRIER_LABEL: Record<CarrierState, string> = { run: '在跑', idle: '空闲', unknown: '未知' }

function el(tag: string, cls: string, text?: string): HTMLElement {
  const e = document.createElement(tag)
  e.className = cls
  if (text !== undefined) e.textContent = text
  return e
}

/**
 * 轨迹行右键「查看轨迹详情」：**宿主内建上下文菜单**的 target `trajectory` 族贡献项。
 * 只有能解析到轨迹事实的会话才贡献（⛔ 不做死项）。
 * @param contextMenus 宿主的 `ctx.contextMenus`
 * @param resolve 按载体会话 id 取面板数据；返回 null ⇒ 不贡献该项
 * @param onOpen 选中后的动作（打开详情面板）
 * @returns 拆除函数
 */
export function registerTrajectoryMenu(
  contextMenus: { register: (c: never) => () => void },
  resolve: (carrierSessionId: string) => SidebarTrajectory | null,
  onOpen: (t: SidebarTrajectory) => void,
): () => void {
  const register = contextMenus.register as unknown as (c: {
    id: string
    target: 'trajectory'
    order: number
    resolve: (target: { carrierSessionId: string }) => Array<{
      id: string
      label: string
      run: () => void
    }>
  }) => () => void

  return register({
    id: 'serenity-trajectory-detail',
    target: 'trajectory',
    // 负数 order ⇒ 排在内建项（置顶/重命名/归档…）**之前**，因为它是本需求的主动作
    order: -100,
    resolve: (target) => {
      const t = resolve(target.carrierSessionId)
      if (t === null) return [] // ⛔ 不是轨迹 ⇒ 不贡献（不做死项）
      return [
        {
          id: 'serenity-trajectory-detail',
          label: `查看轨迹详情 · ${t.code}`,
          run: () => onOpen(t),
        },
      ]
    },
  })
}

export interface PanelHandle {
  /** 打开并显示某条轨迹 */
  show(t: SidebarTrajectory): void
  /** 卸载（插件拆除时调用） */
  dispose(): void
}

const PANEL_CLS = 'sr-panel'
const PANEL_STYLE_ID = 'serenity-trajectory-panel-style'
/** 窄屏断点（px）—— 与 `PANEL_CSS` 里的 `@media (max-width: 560px)` **必须同值** */
const PANEL_NARROW_PX = 560
export const PANEL_CSS = `
.sr-panel{position:fixed;z-index:1200;width:430px;max-width:calc(100vw - 24px);
  background:var(--dsw-alias-bg-base,#1e1f22);border:1px solid var(--dsw-alias-border-l2,#ffffff1f);
  border-radius:14px;box-shadow:0 18px 48px rgba(0,0,0,.5),0 3px 10px rgba(0,0,0,.35);
  overflow:hidden;font-size:12.5px;color:var(--dsw-alias-label-secondary,#cfd3d6)}
.sr-panel .sr-ph{padding:15px 17px 13px;border-bottom:1px solid var(--dsw-alias-border-l1,#ffffff0f);position:relative}
.sr-panel .sr-ph .sr-ttl{display:flex;align-items:center;gap:9px;margin-bottom:3px}
.sr-panel .sr-ph .sr-c{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:15px;font-weight:600;
  color:var(--dsw-alias-brand-primary,#7fb2f0)}
.sr-panel .sr-ph .sr-n{font-size:13px}
/* ⚠️ v1.143.1 删除了原来的口号行样式：它的节点已不存在（见 show() 里的注释） */
.sr-panel .sr-x{position:absolute;right:12px;top:13px;width:22px;height:22px;border-radius:6px;
  display:flex;align-items:center;justify-content:center;cursor:pointer;
  color:var(--dsw-alias-label-tertiary,#adb2b8)}
.sr-panel .sr-x:hover{background:#ffffff14}
.sr-panel .sr-kv{display:flex;gap:10px;line-height:1.55;padding:4px 0}
.sr-panel .sr-kv .k{flex:0 0 66px;color:var(--dsw-alias-label-tertiary,#adb2b8)}
.sr-panel .sr-kv .v{min-width:0;word-break:break-all}
.sr-panel .sr-kv .v.mono{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:11px}
.sr-panel .sr-body{padding:13px 17px 16px;max-height:330px;overflow-y:auto}
.sr-panel .sr-pill{display:inline-flex;align-items:center;gap:5px;height:18px;padding:0 8px;
  border-radius:999px;font-size:10.5px;border:1px solid var(--dsw-alias-border-l2,#ffffff1f)}
.sr-panel .sr-pill .d{width:5px;height:5px;border-radius:50%;background:currentColor}
.sr-panel .sr-pill[data-st=run]{color:#4ade80;border-color:rgba(74,222,128,.25);background:rgba(74,222,128,.08)}
.sr-panel .sr-pill[data-st=idle]{color:#8b8f96}
.sr-panel .sr-pill[data-st=unknown]{color:#f5b942;border-color:rgba(245,185,66,.25);background:rgba(245,185,66,.08)}
/* D6 窄屏：面板定位原为"贴桌面侧栏右侧"，靠以 296 为上限的夹位常量 —— 那是按桌面侧栏宽度推的。
   移动端 430px 宽的面板会盖满整屏，看起来像一张没关掉的遮罩。
   窄屏改成底部弹层：贴底、满宽、去掉上沿以外的桌面假设。 */
@media (max-width: 560px) {
  .sr-panel {
    width: 100vw !important; max-width: 100vw !important;
    left: 0 !important; right: 0 !important; bottom: 0 !important;
    top: auto !important; border-radius: 14px 14px 0 0;
    max-height: 70vh;
  }
  .sr-panel .sr-body { max-height: 52vh; }
  .sr-panel .sr-kv .k { flex: 0 0 56px; }
}
`

/** 建一个详情面板实例 */
export function createTrajectoryPanel(): PanelHandle {
  if (!document.getElementById(PANEL_STYLE_ID)) {
    const s = document.createElement('style')
    s.id = PANEL_STYLE_ID
    s.textContent = PANEL_CSS
    document.head.appendChild(s)
  }

  const panel = document.createElement('div')
  panel.className = PANEL_CLS
  panel.style.display = 'none'
  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-label', '轨迹详情')

  const close = (): void => { panel.style.display = 'none' }
  const onDocPointer = (e: PointerEvent): void => {
    if (panel.style.display === 'none') return
    if (!panel.contains(e.target as Node)) close()
  }
  const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') close() }
  document.addEventListener('pointerdown', onDocPointer)
  window.addEventListener('keydown', onKey, true)

  const show = (t: SidebarTrajectory): void => {
    const state = carrierStateOf(t.carrierAlive)
    panel.replaceChildren()

    const ph = el('div', 'sr-ph')
    const ttl = el('div', 'sr-ttl')
    ttl.appendChild(el('span', 'sr-c', t.code))
    ttl.appendChild(el('span', 'sr-n', t.name))
    ph.appendChild(ttl)
    /**
     * 🔴 v1.143.1：**面板只留宿主没有的事实，删掉两层废话**（owner「轨迹详情少点废话」）。
     * ① 口号行零信息（每条轨迹都一样）；② 「目录」行与标题重复（创建日已由「存续」表达）。
     * ⚠️ 判据不是"少即是好"：**留下的每一行都要回答一个别处答不了的问题**。
     */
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

    // 状态：三态各有形色（这里是详情页，用文字 pill）
    const rowSt = el('div', 'sr-kv')
    rowSt.appendChild(el('span', 'k', '状态'))
    const pill = el('span', 'sr-pill')
    pill.setAttribute('data-st', state)
    pill.appendChild(el('span', 'd'))
    pill.appendChild(document.createTextNode(CARRIER_LABEL[state]))
    const cell = el('span', 'v')
    cell.appendChild(pill)
    rowSt.appendChild(cell)
    body.appendChild(rowSt)

    kv('存续', `${t.ageDays} 天`)
    kv('载体', t.carrierSessionId, true)
    kv('SESSION.md', t.hasSessionMd ? '有' : '无')

    /**
     * 🔴 **「装了什么设定」—— 这一节回答"这条轨迹为什么与那一条不同"**。
     * 用词判据：写出**它意味着什么**，⛔ 不只写内部名词；全部**缺席就不画**。
     */
    const settings: string[] = []
    if (t.cro === true) settings.push('CRO 会自动复核')
    if (t.hasPrompt === true) settings.push('有自定章程')
    if (t.resident === true) settings.push('声明常驻，别的轨迹找得到它')
    if (typeof t.model === 'string' && t.model !== '') settings.push(`指定模型 ${t.model}`)
    if (settings.length > 0) kv('装配', settings.join(' · '))
    if (state === 'unknown') {
      // 🔴「未知不许并入空闲」在界面上的落点：说清它**不是**什么
      const row = el('div', 'sr-kv')
      row.appendChild(el('span', 'k', ''))
      const warn = el('span', 'v', '探针读不到 —— 不等于没有载体')
      warn.style.color = '#f5b942'
      row.appendChild(warn)
      body.appendChild(row)
    }
    panel.appendChild(body)

    // 位置：贴侧栏右侧，夹在视口内（⛔ 不许超出）
    panel.style.display = 'block'
    if (window.innerWidth <= PANEL_NARROW_PX) {
      // 🔴 D6：窄屏走 CSS 的底部弹层；显式清空内联 left/top 防宽屏缩窄后残留。
      panel.style.removeProperty('left')
      panel.style.removeProperty('top')
    } else {
      const w = panel.offsetWidth || 430
      const h = panel.offsetHeight || 260
      panel.style.left = `${Math.max(8, Math.min(296, window.innerWidth - w - 12))}px`
      panel.style.top = `${Math.max(56, Math.min(120, window.innerHeight - h - 12))}px`
    }
  }

  document.body.appendChild(panel)

  return {
    show,
    dispose: (): void => {
      document.removeEventListener('pointerdown', onDocPointer)
      window.removeEventListener('keydown', onKey, true)
      panel.remove()
      document.getElementById(PANEL_STYLE_ID)?.remove()
    },
  }
}
