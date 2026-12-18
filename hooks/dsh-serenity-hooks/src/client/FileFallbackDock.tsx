/**
 * FileFallbackDock.tsx — 非图片文件粘贴落盘
 *
 * 挂在 conversation.input.dock（不渲染任何 UI）：
 * document 级 capture 阶段监听 paste（先于 DSH textarea onPaste）——
 *  - 非图片文件：纯文件粘贴 → preventDefault → /serenity/file-upload → _tmp/files_from_user/，
 *    draft 追加路径提示（不自动发送）；
 *  - 图片：一律不拦、不落盘，走 DSH 原生图片链路（owner 2026-12-18 令）；
 *  - 混合含文本/图片的粘贴：不拦，DSH 正常处理。
 * 失败仅 console.warn（不打断用户）。
 */

import type {} from '@deepseek-ai/dsh-client-ui-conversation'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import { useEffect, useRef } from 'react'
import { claimPasteEvent, fileNoteTemplate } from './file-fallback-api.js'

/** inject 面：apply 闭包提供的上传回调 */
export interface FileFallbackInjected {
  uploadFile: (file: File, sessionId: string) => Promise<string>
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

/** input.dock 条目（静默）：非图片文件落盘 + draft 追加，无 UI */
export function FileFallbackDock(props: FileFallbackDockProps): null {
  const zone = props as unknown as { input?: InputLike }
  const sessionId = props.sessionId
  const { uploadFile } = props
  const inputActions = (props as unknown as { inputActions?: InputActionsLike }).inputActions

  const inputRef = useRef<InputLike | undefined>(zone.input)
  inputRef.current = zone.input
  const queueRef = useRef<Promise<void>>(Promise.resolve())

  useEffect(() => {
    const handler = (e: ClipboardEvent): void => {
      const plan = claimPasteEvent(e)
      if (plan === null) return

      // 串行队列：连续粘贴不会后一次基于旧的 draft 把前一次提示冲掉
      queueRef.current = queueRef.current.then(async () => {
        const savedFiles: string[] = []
        for (const file of plan.files) {
          try {
            savedFiles.push(await uploadFile(file, String(sessionId)))
          } catch (err) {
            console.warn(`[serenity] file fallback failed: ${String((err as Error)?.message ?? err)}`)
          }
        }
        if (savedFiles.length === 0) return
        const base = inputRef.current?.draft ?? ''
        const text = [base, fileNoteTemplate(savedFiles)].filter(Boolean).join('\n')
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
  }, [sessionId, uploadFile, inputActions])

  return null
}
