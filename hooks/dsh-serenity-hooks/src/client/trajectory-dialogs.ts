/**
 * client/trajectory-dialogs.ts — 轨迹级改名输入与归档确认（纯 DOM 弹层，2026-12-16）
 *
 * 为什么不用 window.prompt / window.confirm：原生弹窗不可样式化，且这一层要嵌在宿主 shell 之外；
 * 本仓已有同风格的纯 DOM 先例（轨迹详情面板 `.sr-panel`）。这里只负责「取回用户的一个决定」，
 * 网络与刷新一律归调用方（`workspace/session-actions/trajectory-menus.ts`）。
 * 关闭路径三条：取消按钮 / 点遮罩 / Escape —— 少一条就会留一个关不掉的浮层。
 */
const STYLE_ID = 'serenity-trajectory-dialog-style'
const CSS = `
.sr-modal-overlay{position:fixed;inset:0;z-index:1300;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;padding:20px}
.sr-modal{width:360px;max-width:100%;background:var(--dsw-alias-bg-base,#1e1f22);border:1px solid var(--dsw-alias-border-l2,#ffffff1f);border-radius:14px;box-shadow:0 18px 48px rgba(0,0,0,.5);padding:16px 17px 14px;color:var(--dsw-alias-label-secondary,#cfd3d6);font-size:12.5px}
.sr-modal-title{font-size:13.5px;font-weight:600;color:var(--dsw-alias-label-primary,#e8eaed);margin-bottom:6px}
.sr-modal-msg{line-height:1.55;margin-bottom:10px;word-break:break-word}
.sr-modal-input{width:100%;box-sizing:border-box;height:32px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,#ffffff24);background:var(--dsw-alias-bg-input,#141517);color:inherit;padding:0 9px;font-size:12.5px;outline:none;margin-bottom:12px}
.sr-modal-input:focus{border-color:var(--dsw-alias-brand-primary,#7fb2f0)}
.sr-modal-actions{display:flex;justify-content:flex-end;gap:8px}
.sr-modal-btn{height:28px;padding:0 12px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2,#ffffff24);background:transparent;color:inherit;font-size:12px;cursor:pointer}
.sr-modal-btn:hover{background:#ffffff14}
.sr-modal-primary{background:var(--dsw-alias-brand-primary,#7fb2f0);color:#0b1220;border-color:transparent}
.sr-modal-danger{color:#f87171;border-color:rgba(248,113,113,.4)}
`

function ensureStyle(): void {
  if (typeof document.getElementById === 'function' && document.getElementById(STYLE_ID) !== null) return
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = CSS
  document.head.appendChild(style)
}

interface DialogOptions {
  title: string
  message: string
  /** 需要文本输入时的初值/占位/上限；缺省 = 纯确认弹层 */
  input?: { value: string; placeholder: string; maxLength: number }
  confirmLabel: string
  danger?: boolean
}

/**
 * 开一个弹层并等用户决定。
 * @returns 确认时 = 输入文本（已 trim，非空）或 `'ok'`；取消/关闭 = `null`。
 */
function runDialog(options: DialogOptions): Promise<string | null> {
  ensureStyle()
  return new Promise((resolve) => {
    const overlay = document.createElement('div')
    overlay.className = 'sr-modal-overlay'
    const card = document.createElement('div')
    card.className = 'sr-modal'
    card.setAttribute('role', 'dialog')
    card.setAttribute('aria-modal', 'true')
    card.setAttribute('aria-label', options.title)

    const title = document.createElement('div')
    title.className = 'sr-modal-title'
    title.textContent = options.title
    const message = document.createElement('div')
    message.className = 'sr-modal-msg'
    message.textContent = options.message
    card.append(title, message)

    let input: HTMLInputElement | null = null
    if (options.input !== undefined) {
      input = document.createElement('input')
      input.className = 'sr-modal-input'
      input.type = 'text'
      input.value = options.input.value
      input.placeholder = options.input.placeholder
      input.maxLength = options.input.maxLength
      card.appendChild(input)
    }

    const actions = document.createElement('div')
    actions.className = 'sr-modal-actions'
    const cancelButton = document.createElement('button')
    cancelButton.type = 'button'
    cancelButton.className = 'sr-modal-btn'
    cancelButton.textContent = '取消'
    const confirmButton = document.createElement('button')
    confirmButton.type = 'button'
    confirmButton.className = options.danger === true ? 'sr-modal-btn sr-modal-danger' : 'sr-modal-btn sr-modal-primary'
    confirmButton.textContent = options.confirmLabel
    actions.append(cancelButton, confirmButton)
    card.appendChild(actions)
    overlay.appendChild(card)
    document.body.appendChild(overlay)

    const inputRef = input
    let settled = false
    const finish = (value: string | null): void => {
      if (settled) return
      settled = true
      document.removeEventListener('keydown', onKey, true)
      overlay.remove()
      resolve(value)
    }
    const submit = (): void => {
      if (inputRef === null) {
        finish('ok')
        return
      }
      const value = inputRef.value.trim()
      if (value === '') {
        inputRef.focus()
        return
      }
      finish(value)
    }
    function onKey(event: KeyboardEvent): void {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        finish(null)
      } else if (event.key === 'Enter') {
        event.preventDefault()
        event.stopPropagation()
        submit()
      }
    }
    cancelButton.addEventListener('click', () => { finish(null) })
    confirmButton.addEventListener('click', submit)
    overlay.addEventListener('pointerdown', (event) => { if (event.target === overlay) finish(null) })
    document.addEventListener('keydown', onKey, true)
    if (inputRef !== null) {
      inputRef.focus()
      inputRef.select()
    } else {
      confirmButton.focus()
    }
  })
}

/** 改名弹层：返回新名称（trim 后非空）或 `null`（取消） */
export function requestTrajectoryRename(currentName: string): Promise<string | null> {
  return runDialog({
    title: '重命名轨迹',
    message: '只改显示名（写入轨迹目录的 name.md 首行），不改目录名。',
    input: { value: currentName, placeholder: '轨迹名称', maxLength: 80 },
    confirmLabel: '保存',
  })
}

/** 归档确认：单向（界面无还原入口）；返回 true 才继续 */
export function confirmTrajectoryArchive(label: string): Promise<boolean> {
  return runDialog({
    title: '归档轨迹',
    message: `「${label}」将移入 AGENT_SESSIONS/_archived/，其载体会话也会一并归档（不再出现在侧边栏；若正在运行，工作会被停止）。目录与 SESSION.md 原样保留；归档不可在界面还原（恢复需手工移回）。`,
    confirmLabel: '归档',
    danger: true,
  }).then((value) => value !== null)
}
