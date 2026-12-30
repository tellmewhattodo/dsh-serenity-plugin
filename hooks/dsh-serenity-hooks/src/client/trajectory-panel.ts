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
 *
 * 2026-12-20 owner 令「轨迹详情目前不够详情，需要更详情，支持查看 PROMPT.md」：
 * 面板先画 catalog 事实，再异步拉 `/serenity/trajectory-detail` 补详情（PROMPT.md 正文、
 * 绑定、SESSION.md 元数据、约束白名单、待唤醒清单）。
 */

/** 面板要的一条轨迹事实（来自 catalog 流 / `describeActiveTrajectories`） */
export interface SidebarTrajectory {
  code: string
  name: string
  dirName: string
  root: string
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
  pinned?: boolean
}

/** `/serenity/trajectory-detail` 的响应（与服务端 `src/trajectory/detail.ts` 同形） */
export interface TrajectoryDetailData {
  dirName: string
  promptMd: {
    exists: boolean
    bytes: number | null
    mtimeMs: number | null
    text: string | null
    truncated: boolean
    error?: string
  }
  sessionMd: { exists: boolean; bytes: number | null; mtimeMs: number | null }
  bind: { sessionId: string; at: number; action: string; note?: string; createdAsUser?: boolean } | null
  constraint: {
    file: string
    model?: string
    tools?: string[]
    msms?: string[]
    commands?: string[]
    writes?: string[]
    cognitiveTrajectory: { session: boolean; keeper: boolean; rebuild: boolean }
    resident?: { serves?: string }
    promptInjection?: { injection?: string; replaces?: string[] }
    systemPromptFile?: string
    systemPromptChars: number
  } | null
  wakes: { readable: boolean; pending: Array<{ at: string; message: string }> }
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

/** 目录名 `YYYY-MM-DD--…` 的创建日期段；不是这个形态 ⇒ null */
export function createdDateOf(dirName: string): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})--/.exec(dirName)
  return m === null ? null : m[1]!
}

/** 字节数的人读形态 */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) return '?'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** 时刻（epoch ms 或 RFC3339）→ 本地 `YYYY-MM-DD HH:mm`；取不到 ⇒ `—` */
export function formatTime(value: number | string | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return String(value)
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** 白名单字段三态文案（缺省＝不收窄；空数组＝全部禁止；非空＝列出） */
export function whitelistText(list: string[] | undefined): string {
  if (list === undefined) return '不收窄'
  if (list.length === 0) return '空数组（全部禁止）'
  return list.join('、')
}

/** 提示词注入模式的显示文案 */
export function formatPromptInjection(p?: { injection?: string; replaces?: string[] }): string {
  if (p === undefined) return 'append（追加）'
  const raw = typeof p.injection === 'string' ? p.injection.trim() : ''
  if (raw === 'replace') {
    const replaces = Array.isArray(p.replaces) && p.replaces.length > 0
      ? p.replaces.join('、')
      : '默认四块'
    return `replace（取代 ${replaces}）`
  }
  return 'append（追加）'
}

/** 认知轨迹参与项（session / keeper / rebuild）→ 文案 */
export function cognitiveFlagsText(c: { session: boolean; keeper: boolean; rebuild: boolean }): string {
  const on: string[] = []
  if (c.session) on.push('session')
  if (c.keeper) on.push('keeper')
  if (c.rebuild) on.push('rebuild')
  return on.length === 0 ? '全关' : on.join('、')
}

/** 一行摘要（换行压成空格 + 超长截断） */
export function previewLine(text: string, max = 100): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

/** 拉一条轨迹的详情（只读；失败抛错给调用方决定怎么显示） */
export async function fetchTrajectoryDetail(t: Pick<SidebarTrajectory, 'root' | 'dirName'>): Promise<TrajectoryDetailData> {
  const url = `/serenity/trajectory-detail?workspace=${encodeURIComponent(t.root)}&dirName=${encodeURIComponent(t.dirName)}`
  const res = await fetch(url, { headers: { accept: 'application/json' } })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return await res.json() as TrajectoryDetailData
}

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
export const PANEL_NARROW_PX = 560
export const PANEL_CSS = `
.sr-panel{position:fixed;z-index:1200;width:460px;max-width:calc(100vw - 24px);
  background:var(--dsw-alias-bg-base,#1e1f22);border:1px solid var(--dsw-alias-border-l2,#ffffff1f);
  border-radius:14px;box-shadow:0 18px 48px rgba(0,0,0,.5),0 3px 10px rgba(0,0,0,.35);
  overflow:hidden;font-size:12.5px;color:var(--dsw-alias-label-secondary,#cfd3d6)}
.sr-panel .sr-ph{padding:15px 17px 13px;border-bottom:1px solid var(--dsw-alias-border-l1,#ffffff0f);position:relative}
.sr-panel .sr-ph .sr-ttl{display:flex;align-items:center;gap:9px;margin-bottom:3px}
.sr-panel .sr-ph .sr-c{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:15px;font-weight:600;
  color:var(--dsw-alias-brand-primary,#7fb2f0)}
.sr-panel .sr-ph .sr-n{font-size:13px}
.sr-panel .sr-x{position:absolute;right:12px;top:13px;width:22px;height:22px;border-radius:6px;
  display:flex;align-items:center;justify-content:center;cursor:pointer;
  color:var(--dsw-alias-label-tertiary,#adb2b8)}
.sr-panel .sr-x:hover{background:#ffffff14}
.sr-panel .sr-kv{display:flex;gap:10px;line-height:1.55;padding:4px 0}
.sr-panel .sr-kv .k{flex:0 0 76px;color:var(--dsw-alias-label-tertiary,#adb2b8)}
.sr-panel .sr-kv .v{min-width:0;word-break:break-all}
.sr-panel .sr-kv .v.mono{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:11px}
.sr-panel .sr-body{padding:13px 17px 16px;max-height:min(66vh,520px);overflow-y:auto}
.sr-panel .sr-pill{display:inline-flex;align-items:center;gap:5px;height:18px;padding:0 8px;
  border-radius:999px;font-size:10.5px;border:1px solid var(--dsw-alias-border-l2,#ffffff1f)}
.sr-panel .sr-pill .d{width:5px;height:5px;border-radius:50%;background:currentColor}
.sr-panel .sr-pill[data-st=run]{color:#4ade80;border-color:rgba(74,222,128,.25);background:rgba(74,222,128,.08)}
.sr-panel .sr-pill[data-st=idle]{color:#8b8f96}
.sr-panel .sr-pill[data-st=unknown]{color:#f5b942;border-color:rgba(245,185,66,.25);background:rgba(245,185,66,.08)}
.sr-panel .sr-sec{display:flex;align-items:center;justify-content:space-between;gap:8px;
  margin:11px 0 2px;padding-top:9px;border-top:1px solid var(--dsw-alias-border-l1,#ffffff0f);
  font-size:11px;color:var(--dsw-alias-label-tertiary,#adb2b8)}
.sr-panel .sr-btn{cursor:pointer;padding:2px 7px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2,#ffffff1f);
  font-size:10.5px;color:var(--dsw-alias-label-secondary,#cfd3d6)}
.sr-panel .sr-btn:hover{background:#ffffff14}
.sr-panel .sr-meta{font-size:10.5px;color:var(--dsw-alias-label-tertiary,#adb2b8);padding:4px 0 0;line-height:1.5}
.sr-panel .sr-pre{margin:6px 0 0;padding:9px 10px;border-radius:8px;background:rgba(0,0,0,.22);
  border:1px solid var(--dsw-alias-border-l1,#ffffff0f);
  font-family:ui-monospace,Menlo,Consolas,monospace;font-size:11.5px;line-height:1.55;
  white-space:pre-wrap;word-break:break-word;max-height:300px;overflow:auto;
  color:var(--dsw-alias-label-secondary,#cfd3d6)}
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
  .sr-panel .sr-kv .k { flex: 0 0 64px; }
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

  let showSeq = 0

  const render = (t: SidebarTrajectory, detail: TrajectoryDetailData | null, error: string | null): void => {
    const state = carrierStateOf(t.carrierAlive)
    panel.replaceChildren()

    const ph = el('div', 'sr-ph')
    const ttl = el('div', 'sr-ttl')
    ttl.appendChild(el('span', 'sr-c', t.code))
    ttl.appendChild(el('span', 'sr-n', t.name))
    ph.appendChild(ttl)
    /**
     * 🔴 v1.143.1：**面板删掉两层废话**（owner「轨迹详情少点废话」）：口号行零信息。
     * ⚠️ 判据不是"少即是好"：**留下的每一行都要回答一个别处答不了的问题**；
     * 2026-12-20 owner 又要求「更详情」⇒ 补的是磁盘事实（目录/绑定/唤醒/约束/PROMPT.md 正文）。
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

    const created = createdDateOf(t.dirName)
    kv('存续', created === null ? `${t.ageDays} 天` : `${t.ageDays} 天 · 创建于 ${created}`)
    kv('目录', t.dirName, true)
    kv('载体', t.carrierSessionId, true)
    if (detail !== null) {
      if (detail.bind !== null) {
        const note = detail.bind.note === undefined ? '' : ` · ${detail.bind.note}`
        kv('绑定', `${detail.bind.action} · ${formatTime(detail.bind.at)}${note}`)
      } else {
        kv('绑定', '无载体绑定声明')
      }
    }
    const sessionMeta = detail?.sessionMd
    let sessionText = t.hasSessionMd ? '有' : '无'
    if (sessionMeta !== undefined) {
      sessionText = sessionMeta.exists
        ? `有 · ${formatBytes(sessionMeta.bytes)}${sessionMeta.mtimeMs === null ? '' : ` · 更新于 ${formatTime(sessionMeta.mtimeMs)}`}`
        : '无'
    }
    kv('SESSION.md', sessionText)
    const wakeText = t.pendingWakes === undefined
      ? '读不到（唤醒注册表）'
      : t.pendingWakes === 0
        ? '无'
        : `${t.pendingWakes} 条 · 下次 ${formatTime(t.nextWakeAt)}`
    kv('唤醒', wakeText)

    /**
     * 🔴 **「装配」—— 这一节回答"这条轨迹为什么与那一条不同"**。
     * 用词判据：写出**它意味着什么**，⛔ 不只写内部名词；全部**缺席就不画**。
     */
    const settings: string[] = []
    if (t.cro === true) settings.push('调度器会自动复核')
    if (t.hasPrompt === true) settings.push('有自定章程')
    if (t.resident === true) settings.push('声明常驻，别的轨迹找得到它')
    if (typeof t.model === 'string' && t.model !== '') settings.push(`指定模型 ${t.model}`)
    if (t.pinned === true) settings.push('已置顶')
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
    if (error !== null) kv('详情', `读取失败：${error}`)

    if (detail !== null) {
      if (detail.wakes.pending.length > 0) {
        body.appendChild(el('div', 'sr-sec', `待唤醒（${detail.wakes.pending.length}）`))
        for (const w of detail.wakes.pending) {
          const row = el('div', 'sr-kv')
          row.appendChild(el('span', 'k', formatTime(w.at)))
          row.appendChild(el('span', 'v', previewLine(w.message)))
          body.appendChild(row)
        }
      } else if (!detail.wakes.readable) {
        kv('待唤醒', '读不到（唤醒注册表）')
      }

      const p = detail.promptMd
      if (p.exists) {
        const sec = el('div', 'sr-sec')
        sec.appendChild(el('span', '', '章程 · PROMPT.md'))
        if (p.text !== null) {
          const copy = el('span', 'sr-btn', '复制')
          copy.setAttribute('role', 'button')
          copy.addEventListener('click', () => {
            const text = p.text ?? ''
            if (navigator.clipboard === undefined) {
              copy.textContent = '复制失败'
              return
            }
            void navigator.clipboard.writeText(text).then(() => {
              copy.textContent = '已复制'
              setTimeout(() => { if (copy.isConnected) copy.textContent = '复制' }, 1200)
            }).catch(() => {
              copy.textContent = '复制失败'
              setTimeout(() => { if (copy.isConnected) copy.textContent = '复制' }, 1200)
            })
          })
          sec.appendChild(copy)
        }
        body.appendChild(sec)
        const meta: string[] = []
        if (p.bytes !== null) meta.push(formatBytes(p.bytes))
        if (p.mtimeMs !== null) meta.push(`更新于 ${formatTime(p.mtimeMs)}`)
        if (p.truncated) meta.push('已截断（仅显示前 256KB）')
        if (meta.length > 0) body.appendChild(el('div', 'sr-meta', meta.join(' · ')))
        if (p.text !== null) {
          body.appendChild(el('pre', 'sr-pre', p.text))
        } else {
          const warn = el('div', 'sr-meta', `读取失败：${p.error ?? '未知错误'}`)
          warn.style.color = '#f5b942'
          body.appendChild(warn)
        }
      } else {
        kv('PROMPT.md', '无')
      }

      const c = detail.constraint
      if (c !== null) {
        body.appendChild(el('div', 'sr-sec', `约束 · ${c.file}`))
        kv('工具白名单', whitelistText(c.tools))
        kv('MSM 白名单', whitelistText(c.msms))
        kv('命令白名单', whitelistText(c.commands))
        kv('写白名单', whitelistText(c.writes))
        kv('提示词注入', formatPromptInjection(c.promptInjection))
        kv('认知轨迹', cognitiveFlagsText(c.cognitiveTrajectory))
        if (c.resident?.serves !== undefined && c.resident.serves !== '') kv('常驻自述', c.resident.serves)
        if (c.systemPromptFile !== undefined) kv('旧提示词文件', c.systemPromptFile, true)
        if (c.systemPromptChars > 0) kv('内嵌提示词', `${c.systemPromptChars} 字符`)
      }
    }

    panel.appendChild(body)
    panel.style.display = 'block'

    // 位置：贴侧栏右侧，夹在视口内（⛔ 不许超出）
    if (window.innerWidth <= PANEL_NARROW_PX) {
      // 🔴 D6：窄屏走 CSS 的底部弹层；显式清空内联 left/top 防宽屏缩窄后残留。
      panel.style.removeProperty('left')
      panel.style.removeProperty('top')
    } else {
      const w = panel.offsetWidth || 460
      const h = panel.offsetHeight || 320
      panel.style.left = `${Math.max(8, Math.min(296, window.innerWidth - w - 12))}px`
      panel.style.top = `${Math.max(56, Math.min(120, window.innerHeight - h - 12))}px`
    }
  }

  const show = (t: SidebarTrajectory): void => {
    const seq = ++showSeq
    render(t, null, null)
    void fetchTrajectoryDetail(t).then((detail) => {
      if (seq !== showSeq) return
      render(t, detail, null)
    }).catch((err: unknown) => {
      if (seq !== showSeq) return
      render(t, null, err instanceof Error ? err.message : String(err))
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
      document.getElementById(PANEL_STYLE_ID)?.remove()
    },
  }
}
