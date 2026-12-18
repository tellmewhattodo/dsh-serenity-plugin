/**
 * file-fallback-api.ts — 非图片文件粘贴自动落盘的浏览器操作面（v1.24.1）
 *
 * DSH 原生只收图片附件（InputBar.onPaste 把所有文件交给 intakeImages → 非图片被拒绝），
 * 因此非图片文件由本模块主动拦截落盘：
 *  - planPaste(items, text)      → 纯函数：筛出非图片文件 + 是否 preventDefault
 *  - uploadFile(file, sessionId) → POST /serenity/file-upload（node half 写 _tmp/files_from_user/）
 *  - fileNoteTemplate(paths)     → 消息模板（draft 追加，随发送进消息——用户拍板）
 *
 * 图片一律不拦、不落盘：走 DSH 原生图片链路（owner 2026-12-18 令）。
 */

/** 文件落盘接口路径（node half surface/http.ts，client 专属 x-serenity-ui 头） */
const FILE_UPLOAD_PATH = '/serenity/file-upload'

/**
 * 文件提示消息模板（协议固有，用户拍板：draft 追加 + 对话里写名具体路径，agent 直接可用）：
 * 单文件：The user provided a file (path: ...)；多文件：每行一条路径
 */
export function fileNoteTemplate(paths: string[]): string {
  if (paths.length === 1) return `The user provided a file (path: ${paths[0]})`
  return `The user provided ${paths.length} files:\n${paths.map((p) => `- ${p}`).join('\n')}`
}

export interface PastePlan {
  /** 是否阻止 DSH 原生粘贴处理 */
  preventDefault: boolean
  /** 应由 ACC 落盘的非图片文件 */
  files: File[]
}

/**
 * 决定一次粘贴该由谁处理（纯函数，可单测）。
 *
 * - 图片：不拦、不落盘（走 DSH 原生图片链路）；
 * - 非图片文件：纯文件粘贴 preventDefault 并落盘；含文本或图片的混合粘贴不拦，DSH 正常处理。
 */
export function planPaste(
  items: readonly { kind?: string; type?: string; getAsFile?: () => File | null }[],
  text: string,
): PastePlan {
  const files: File[] = []
  let hasImage = false
  for (const item of items) {
    if (item?.kind !== 'file') continue
    const file = typeof item.getAsFile === 'function' ? item.getAsFile() : null
    if (file === null) continue
    const type = typeof item.type === 'string' && item.type !== '' ? item.type : file.type
    if (type.startsWith('image/')) {
      hasImage = true
      continue
    }
    files.push(file)
  }
  return { preventDefault: !hasImage && files.length > 0 && text === '', files }
}

/** 一次粘贴事件的最小形状（与 DOM ClipboardEvent 兼容，便于单测）。 */
export interface PasteEventLike {
  clipboardData: {
    items: ArrayLike<{ kind?: string; type?: string; getAsFile?: () => File | null }>
    getData: (type: string) => string
  } | null
  preventDefault(): void
  stopPropagation(): void
}

/**
 * 判一次粘贴事件是否归 ACC 接管；接管时**同时** preventDefault 与 stopPropagation。
 *
 * ⚠️ 必须 stopPropagation：宿主编辑器（Lexical PASTE_COMMAND）挂在编辑区，不检查
 * defaultPrevented ⇒ 只 preventDefault 时仍会被宿主收进附件 rail（真机 2026-12-15 实证）。
 */
export function claimPasteEvent(e: PasteEventLike): PastePlan | null {
  const data = e.clipboardData
  if (data === null) return null
  const plan = planPaste(Array.from(data.items), data.getData('text/plain'))
  if (plan.files.length === 0) return null
  if (plan.preventDefault) {
    e.preventDefault()
    e.stopPropagation()
  }
  return plan
}

/** 浏览器 File → base64 */
function fileToBase64(file: File): Promise<string> {
  return file.arrayBuffer().then((buffer) => {
    const bytes = new Uint8Array(buffer)
    let binary = ''
    const chunk = 0x8000
    for (let offset = 0; offset < bytes.length; offset += chunk) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk))
    }
    return btoa(binary)
  })
}

/**
 * 上传一个文件到 CCC _tmp/files_from_user/，返回相对路径（如 _tmp/files_from_user/<ts>-<rand>-x.pdf）。
 * sessionId 必传：node half 经会话 header.cwd 解析 CCC 根（进程 cwd 不可靠）。
 */
export async function uploadFile(file: File, sessionId: string): Promise<string> {
  const data = await fileToBase64(file)
  const res = await fetch(FILE_UPLOAD_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-serenity-ui': '1' },
    body: JSON.stringify({ sessionId, name: file.name, data }),
  })
  const body = (await res.json()) as { path?: string; error?: string }
  if (!res.ok || typeof body.path !== 'string') {
    throw new Error(`serenity file upload failed: ${body.error ?? res.status}`)
  }
  return body.path
}
