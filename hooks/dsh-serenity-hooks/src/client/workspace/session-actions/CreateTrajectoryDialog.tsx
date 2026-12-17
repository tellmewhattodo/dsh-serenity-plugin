/**
 * 创建并绑定轨迹弹层（普通会话行右键「创建并绑定轨迹」）。
 *
 * 结构照 `RenameSession.tsx`：一个可选的描述输入（初值 = 会话标题，留空由服务端用会话标题），
 * 确认后 POST `/serenity/trajectory-action` action:'createAndBind'；写成功 ⇒ 服务端推一帧更新，
 * 该会话行由流自己变成轨迹行 —— 这里不造任何本地刷新。
 */
import { useCallback, useRef, useState } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type {
  CreateTrajectoryDialogInjected, CreateTrajectoryDialogProps, CreateTrajectoryRequest,
} from '../contract/slots.ts'
import css from '../rows/WorkspaceBrowser.module.css'

/**
 * The `shell.overlay` entry: nothing while no create is requested, otherwise one dialog per
 * request (keyed by the Session, so a new request starts a fresh draft).
 * @param props - the request hook, its settlement, the create hop, and the locale seat.
 * @returns the open dialog, or null.
 */
export function CreateTrajectoryDialog({ useCreateTrajectoryRequest, settleCreateTrajectory, createTrajectory, t }: CreateTrajectoryDialogProps) {
  const request = useCreateTrajectoryRequest(pending => pending)
  if (request === null) return null
  return (
    <CreateForm
      key={request.sessionId}
      request={request}
      createTrajectory={createTrajectory}
      onSettle={settleCreateTrajectory}
      t={t}
    />
  )
}

/** One request's dialog: the draft seeds from the request on mount; in-flight and error state die with it. */
function CreateForm({ request, createTrajectory, onSettle, t }: {
  request: CreateTrajectoryRequest
  createTrajectory: CreateTrajectoryDialogInjected['createTrajectory']
  onSettle: () => void
  t: CreateTrajectoryDialogProps['t']
}) {
  const [draft, setDraft] = useState(request.displayTitle)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // IME composition: Enter that commits a composition must not submit.
  const composingRef = useRef(false)
  const trimmed = draft.trim()
  const close = useCallback((): void => {
    if (creating) return
    onSettle()
  }, [onSettle, creating])
  const confirm = useCallback((): void => {
    if (creating) return
    setCreating(true)
    setError(null)
    createTrajectory(request, trimmed).then(() => {
      setCreating(false)
      onSettle()
    }).catch((reason: unknown) => {
      setCreating(false)
      setError(reason instanceof Error ? reason.message : String(reason))
    })
  }, [createTrajectory, creating, onSettle, request, trimmed])
  return (
    <Modal
      open
      onClose={close}
      closeLabel={t('close')}
      title={t('createTrajectory.title')}
      footer={(
        <>
          <Button variant="outline" disabled={creating} onClick={close}>{t('cancel')}</Button>
          <Button variant="primary" disabled={creating} onClick={confirm}>{t('createTrajectory.confirm')}</Button>
        </>
      )}
    >
      <input
        className={css.renameInput}
        value={draft}
        aria-label={t('createTrajectory.field')}
        placeholder={t('createTrajectory.placeholder')}
        data-modal-autofocus
        disabled={creating}
        onFocus={(e) => { e.target.select() }}
        onChange={(e) => { setDraft(e.target.value); setError(null) }}
        onCompositionStart={() => { composingRef.current = true }}
        onCompositionEnd={() => { composingRef.current = false }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !composingRef.current) {
            e.preventDefault()
            confirm()
          }
        }}
      />
      {error !== null && <div className={css.renameError} role="alert">{error}</div>}
    </Modal>
  )
}
