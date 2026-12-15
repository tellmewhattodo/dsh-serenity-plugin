/**
 * FileFallbackDock.tsx — 粘贴落盘（非图片文件 + CCC 内图片）
 *
 * 挂在 conversation.input.dock（不渲染任何 UI）：
 * document 级 capture 阶段监听 paste（先于 DSH textarea onPaste）——
 *  - CCC 会话里的图片：主动拦截（owner 2026-12-15 方案 A）→ preventDefault →
 *    /serenity/image-upload → _tmp/images_from_user/，draft 追加路径提示（不自动发送）；
 *  - 非 CCC 会话：图片不拦截，交还 DSH 原生图片 rail；
 *  - 非图片文件：沿用既有行为（纯文件粘贴 preventDefault；混合含文本/图片时不拦，DSH 正常处理）。
 * 失败仅 console.warn（不打断用户）。
 */

import type {} from '@deepseek-ai/dsh-client-ui-conversation'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { useEffect, useRef } from 'react'
import { planPaste, fileNoteTemplate } from './file-fallback-api.js'
import { imageNoteTemplate } from './image-fallback-api.js'
import { fetchSessionInCcc } from './ccc-session-api.js'

/** inject 面：apply 闭包提供的上传回调 */
export interface FileFallbackInjected {
  uploadFile: (file: File, sessionId: string) => Promise<string>
  uploadImage: (file: File, sessionId: string) => Promise<string>
}

type FileFallbackDockProps = PropsRuntime<'conversation.input.dock'> & FileFallbackInjected

/** 输入快照（InputZone.input）读取面 */
interface InputLike {
  draft?: string
}

/** session-scope 标准 provide channel 的 inputActions（ui-conversation sessions.provide：setDraft） */
interface InputActionsLike {
  setDraft: (text: string) => void
}

/** input.dock 条目（静默）：粘贴落盘 + draft 追加，无 UI */
export function FileFallbackDock(props: FileFallbackDockProps): null {
  const zone = props as unknown as { input?: InputLike }
  const sessionId = props.sessionId
  const { uploadFile, uploadImage } = props
  const inputActions = (props as unknown as { inputActions?: InputActionsLike }).inputActions

  const inputRef = useRef<InputLike | undefined>(zone.input)
  inputRef.current = zone.input
  const cccRef = useRef(false)
  const queueRef = useRef<Promise<void>>(Promise.resolve())

  // 闸门预取：CCC 归属只在服务端判；节点挂载后先问一次，之后每次粘贴读 ref（同步）
  useEffect(() => {
    let alive = true
    cccRef.current = false
    void fetchSessionInCcc(String(sessionId)).then((inCcc) => {
      if (alive) cccRef.current = inCcc
    })
    return () => { alive = false }
  }, [sessionId])

  useEffect(() => {
    const handler = (e: ClipboardEvent): void => {
      const data = e.clipboardData
      if (!data) return
      const plan = planPaste(Array.from(data.items), data.getData('text/plain'), cccRef.current)
      if (plan.images.length === 0 && plan.files.length === 0) return
      if (plan.preventDefault) e.preventDefault()

      // 串行队列：连续粘贴不会后一次基于旧的 draft 把前一次提示冲掉
      queueRef.current = queueRef.current.then(async () => {
        const savedImages: string[] = []
        const savedFiles: string[] = []
        for (const file of plan.images) {
          try {
            savedImages.push(await uploadImage(file, String(sessionId)))
          } catch (err) {
            console.warn(`[serenity] image paste failed: ${String((err as Error)?.message ?? err)}`)
          }
        }
        for (const file of plan.files) {
          try {
            savedFiles.push(await uploadFile(file, String(sessionId)))
          } catch (err) {
            console.warn(`[serenity] file fallback failed: ${String((err as Error)?.message ?? err)}`)
          }
        }
        const parts: string[] = []
        if (plan.text !== '') parts.push(plan.text)
        if (savedImages.length > 0) parts.push(imageNoteTemplate(savedImages))
        if (savedFiles.length > 0) parts.push(fileNoteTemplate(savedFiles))
        if (parts.length === 0) return
        const base = inputRef.current?.draft ?? ''
        const text = [base, ...parts].filter(Boolean).join('\n')
        if (inputActions?.setDraft !== undefined) {
          inputRef.current = { ...(inputRef.current ?? {}), draft: text }
          inputActions.setDraft(text)
        } else {
          console.warn('[serenity] paste fallback: inputActions.setDraft unavailable — files saved but draft not annotated')
        }
      })
    }
    document.addEventListener('paste', handler, true)
    return () => document.removeEventListener('paste', handler, true)
  }, [sessionId, uploadFile, uploadImage, inputActions])

  return null
}
