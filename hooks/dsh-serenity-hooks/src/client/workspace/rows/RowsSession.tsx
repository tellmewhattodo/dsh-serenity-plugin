/**
 * Session (top-level) row: status/leading slot, title or trajectory subtitle
 * with the copyable code badge, trailing time/pin, row actions, and hover card.
 */
import { useCallback, useEffect, useId, useRef, useState, type MouseEvent } from 'react'
import clsx from 'clsx'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import {
  HoverCard, IconArchiveOutlineRegular, MarqueeText,
  IconPinFillRegular,
  StateDot, Tooltip, useHoverMarquee, useRowDragPreview,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ContextMenuTarget } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import { abbreviateHomePath } from '@deepseek-ai/dsh-util-workspace-path'
import type { WorkspaceBrowserProps } from '../contract/slots.ts'
import type { SessionNode } from '../tree.ts'
import { trajectorySubtitleOf } from '../../trajectory-row-text.ts'
import { copyTextToClipboard } from '../trajectory-actions.ts'
import {
  DRAG_PREVIEW_PROPERTIES, SESSION_DRAG_TYPE, displayTitle, hoverTimeLabel, sessionStatuses, timeLabel,
  type RowTranslate, type SessionStatus,
} from './row-text.ts'
import css from './Rows.module.css'

/**
 * Row drag wiring supplied by the tree owner. `drop` reports the half of the
 * row where the pointer released so the owner can resolve an insert anchor.
 */
export interface RowDragProps {
  /** Start dragging this row. */
  start: () => void
  /** A compatible row drag is in flight. */
  active: boolean
  /** Current marker on this row: insert line above, below, or none. */
  marker: 'before' | 'after' | null
  /** Report the hovered half while a compatible drag passes over this row. */
  hover: (half: 'before' | 'after') => void
  drop: (half: 'before' | 'after') => void
  /**
   * End the drag.
   * @param claimed - another drop target accepted the Session as a copy; the owner discards the insert marker.
   */
  end: (claimed: boolean) => void
}

/** Pointer-position half of a row (insert line above or below). */
function rowHalf(e: { clientY: number; currentTarget: HTMLElement }): 'before' | 'after' {
  const rect = e.currentTarget.getBoundingClientRect()
  return e.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
}

/** Primary status dot plus every status's screen-reader label, shared by the search and session rows. */
export function SessionStatusDots({ statuses }: { statuses: readonly [SessionStatus, ...SessionStatus[]] }) {
  return (
    <>
      <StateDot state={statuses[0].state} />
      {statuses.map(status => (
        <span className={css.visuallyHidden} key={status.label}>{status.label}</span>
      ))}
    </>
  )
}

/** Non-interactive pinned-row marker; the enclosing row remains the only action. */
function PinnedIndicator({ t }: { t: RowTranslate }) {
  const label = t('row.pinned')
  return (
    <span className={css.pinIndicator} role="img" aria-label={label} title={label}>
      <IconPinFillRegular size={14} />
    </span>
  )
}

/**
 * Hover-card body: full title, display working directory, relative time, the Session's own scheduled-task
 * section, and every relevant live status. The task section sits above the
 * status lines so they stay the card's trailing status line.
 */
function SessionHoverContent({ node, cwd, now, renderSlot, t }: {
  node: SessionNode
  /** Display working directory; absent omits the line. */
  cwd: string | undefined
  now: number
  renderSlot: RowRenderSlots
  t: RowTranslate
}) {
  // Archived rows show live activity but suppress idle and unread reminders.
  const statuses = sessionStatuses(node.archived ? { ...node, completed: false } : node, t)
    .filter(status => !(node.archived && status.state === 'idle'))
  return (
    <div className={css.hoverContent}>
      <div className={css.hoverTitle}>{displayTitle(node, t)}</div>
      {cwd !== undefined && <div className={css.hoverPath}>{cwd}</div>}
      {/* Same placeholder rule as the row's trailing cell: no timestamp
          before the first prompt. */}
      {!node.blank && <div className={css.hoverTime}>{hoverTimeLabel(node.updatedAt, now, t)}</div>}
      {renderSlot('sidebar.session.row.hover', { sessionId: node.id })}
      {statuses.map(status => (
        <div className={css.hoverStatus} key={status.label}>
          <StateDot state={status.state} />
          <span>{status.label}</span>
        </div>
      ))}
      {node.archived && (
        <div className={clsx(css.hoverStatus, css.hoverArchived)}>
          <IconArchiveOutlineRegular size={14} />
          <span>{t('row.archived')}</span>
        </div>
      )}
    </div>
  )
}

/** 复制成功反馈的显示时长（ms）。 */
const CODE_COPY_FEEDBACK_MS = 1000

/**
 * 轨迹档号章（`.rowSubtitleCode`）：点击把轨迹编号复制到剪贴板，约 1 秒内显示「已复制」。
 * 点击不透传到行（⛔ 不打开会话）；复制失败不改文案（不假装成功）。
 */
function TrajectoryCodeBadge({ code, t }: { code: string; t: RowTranslate }) {
  const [copied, setCopied] = useState(false)
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const mounted = useRef(true)
  useEffect(() => () => {
    mounted.current = false
    if (resetTimer.current !== null) clearTimeout(resetTimer.current)
  }, [])
  const onCopy = useCallback((e: MouseEvent<HTMLButtonElement>): void => {
    e.stopPropagation()
    void copyTextToClipboard(code).then((ok) => {
      if (!ok || !mounted.current) return
      setCopied(true)
      if (resetTimer.current !== null) clearTimeout(resetTimer.current)
      resetTimer.current = setTimeout(() => {
        resetTimer.current = null
        setCopied(false)
      }, CODE_COPY_FEEDBACK_MS)
    })
  }, [code])
  return (
    <button
      type="button"
      className={clsx(css.rowSubtitleCode, copied && css.rowSubtitleCodeCopied)}
      title={t('menu.copyTrajectoryId')}
      aria-label={`${t('menu.copyTrajectoryId')} ${code}`}
      onClick={onCopy}
    >
      {copied ? t('hover.copied') : code}
    </button>
  )
}

/**
 * Child-seat renderer threaded from the browser root: the row's action lists,
 * its leading and trailing decorations, and its hover-card section. The leading
 * seat is rendered only while the row's primary state is idle, so a status dot and a
 * leading occupant never share the row; the hover seat only while the row's
 * card is open.
 */
type RowRenderSlots = PropsRenderSlots<
  | 'sidebar.workspaces.session.row.action'
  | 'sidebar.session.row.trailing'
  | 'sidebar.session.row.leading'
  | 'sidebar.session.row.hover'
>['renderSlot']

/**
 * One top-level 32px session row: leading 16px cell (status dot, or the
 * leading seat while the row's primary state is idle), title, relative time or
 * compact pending label, and the row actions menu. A row that owns a state dot
 * keeps that cell and renders no seat, so an ambient automation mark never
 * appears beside the row's own state dot. An archived row keeps the cell blank:
 * neither marker renders there, and its live status stays on the hover card.
 * The row accepts Tab focus and opens with unmodified Enter or Space; descendant controls
 * handle their own activation without opening the row.
 * @param props.node - derived session node.
 * @param props.currentId - selected session id (row highlight).
 * @param props.now - epoch ms for relative-time formatting.
 * @param props.onOpen - open a session by id.
 * @param props.onRenameRequest - open the rename dialog from a title double-click (id + current title);
 * called only after a single press on the title since the window last lost focus.
 * @param props.renderSlot - child-seat renderer for the row's action lists
 * (`sidebar.workspaces.session.menu.item` / `sidebar.workspaces.session.row.action`),
 * its leading and trailing decorations, and its hover-card section.
 * @param props.onReveal - scroll the given row into view after search navigation, then acknowledge it.
 * @param props.drag - optional row-drag target wiring; blank rows, and rows whose access excludes
 * `workspace/insertSessionBefore`, cannot start a drag.
 * @param props.home - host account home for POSIX hover-path abbreviation.
 * @param props.useSessionAccess - the browser root's Session access Hook; the title double-click
 * renames only while it allows `session/rename`.
 * @param props.t - the browser root's locale seat.
 * @returns the session row.
 */
export function SessionNodeItem({
  node, currentId, now, onOpen, onRenameRequest, renderSlot, renderFactorySlot, useContextMenuOpener,
  useContextMenu, onReveal, drag, home, useSessionAccess, t,
}: {
  useContextMenu: WorkspaceBrowserProps['useContextMenu']
  renderFactorySlot: WorkspaceBrowserProps['renderFactorySlot']
  useContextMenuOpener: WorkspaceBrowserProps['useContextMenuOpener']
  node: SessionNode
  currentId: string | undefined
  now: number
  onOpen: (id: SessionNode['id']) => void
  /** Open the rename dialog from a title double-click (id + current title); see the function JSDoc for the press precondition. */
  onRenameRequest: (id: SessionNode['id'], currentTitle: string) => void
  /** Scroll this row into view after search navigation, then acknowledge it; the row passes itself back. */
  onReveal?: ((node: SessionNode) => void) | undefined
  /** Present on reorderable-list rows so every row can remain a drop target. */
  drag?: RowDragProps | undefined
  /** Host account home; POSIX home-rooted hover paths display as `~`. */
  home?: string | undefined
  t: RowTranslate
} & Pick<WorkspaceBrowserProps, 'useSessionAccess'> & PropsRenderSlots<
  | 'sidebar.workspaces.session.row.action'
  | 'sidebar.session.row.trailing'
  | 'sidebar.session.row.leading'
  | 'sidebar.session.row.hover'
>) {
  const { getTriggerProps } = useContextMenu()
  const row = node
  const selected = node.id === currentId
  const statuses = sessionStatuses(node, t)
  const primaryStatus = statuses[0]
  const showStatus = primaryStatus.state !== 'idle'
  // 轨迹行：右键菜单目标从宿主的 `session` 族切到 `trajectory` 族（v1.157.0-dev.2）。
  // 轨迹有自己的生命周期（唯一状态变化 = 归档），会话的读态/分叉/应用内打开对它没有意义。
  const trajectory = node.trajectory
  // 行＝会话 ＋ 可选轨迹字段：轨迹行第一行显示轨迹名，第二行显示编号／唤醒／仍不同的宿主标题。
  const title = trajectory === undefined ? displayTitle(node, t) : trajectory.name
  const subtitle = trajectory === undefined ? null : trajectorySubtitleOf(trajectory, node.title, now)
  const menuTarget: ContextMenuTarget = trajectory === undefined
    ? { kind: 'session', value: { sessionId: node.id, displayTitle: row.title } }
    : {
        kind: 'trajectory',
        value: {
          root: trajectory.root,
          dirName: trajectory.dirName,
          code: trajectory.code,
          name: trajectory.name,
          pinned: trajectory.pinned,
          carrierSessionId: node.id,
        },
      }
  // Archived rows hold their in-place grayed slot, so manual reorder cannot
  // move them. Pinned rows drag within the pinned block: the browser gates
  // their drop targets to fellow pinned rows.
  const renamable = useSessionAccess(node.id, 'session/rename')
  const reorderable = useSessionAccess(node.id, 'workspace/insertSessionBefore')
  const draggable = !row.blank && !row.archived
  const reorderDraggable = draggable && drag !== undefined && reorderable
  // The row's gesture and its button share one opener id, so the conversation
  // title's menu for the same Session leaves this row unchanged.
  const menuOpener = useId()
  const menuOpen = useContextMenuOpener(opener => opener === menuOpener)
  const dragPreview = useRowDragPreview(css.dragPreview as string, DRAG_PREVIEW_PROPERTIES)
  const rowRef = useRef<HTMLDivElement>(null)
  const titleRef = useRef<HTMLSpanElement>(null)
  // A browser or desktop shell may withhold the click that activates the window, and the next
  // click then arrives with detail 2 and fires dblclick, so rename requires a
  // detail-1 press on this title since the window last lost focus.
  const renameArmed = useRef(false)
  const disarmRename = useRef(() => { renameArmed.current = false }).current
  const marquee = useHoverMarquee(titleRef, { hold: menuOpen })
  useEffect(() => {
    if (onReveal === undefined) return
    rowRef.current?.scrollIntoView({ block: 'nearest' })
    onReveal(node)
  }, [node, onReveal])
  const armRename = useCallback((e: MouseEvent<HTMLSpanElement>): void => {
    if (e.detail !== 1) return
    renameArmed.current = true
    // One shared function and options: repeated presses add one listener.
    window.addEventListener('blur', disarmRename, { once: true })
  }, [disarmRename])
  const requestRename = useCallback((e: MouseEvent<HTMLSpanElement>): void => {
    e.stopPropagation()
    if (!renameArmed.current) return
    renameArmed.current = false
    onRenameRequest(node.id, row.title)
  }, [node.id, onRenameRequest, row.title])
  const ownRow = (
    <div
      ref={rowRef}
      data-row-key={`session:${node.id}`}
      className={clsx(
        css.sessionRow, selected && css.selected, menuOpen && css.menuOpen,
        row.archived && css.archived,
        subtitle !== null && css.sessionRowTwoLine,
        trajectory !== undefined && css.trajectoryRow,
        drag?.marker === 'before' && css.dropBefore, drag?.marker === 'after' && css.dropAfter,
      )}
      role="treeitem"
      aria-selected={selected}
      aria-description={row.archived ? t('toast.archivedNotOpenable') : undefined}
      tabIndex={0}

      onClick={() => { onOpen(node.id) }}
      {...getTriggerProps(row.blank ? undefined : menuTarget, { onKeyDown: (event) => {
        if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
        event.preventDefault()
        onOpen(node.id)
      } }, menuOpener)}
      onPointerEnter={marquee.onPointerEnter}
      onPointerLeave={marquee.onPointerLeave}
      draggable={draggable}
      onDragStart={!draggable
        ? undefined
        : (e) => {
          e.dataTransfer.effectAllowed = reorderDraggable ? 'copyMove' : 'copy'
          e.dataTransfer.setData(SESSION_DRAG_TYPE, node.id)
          if (reorderDraggable) {
            e.dataTransfer.setData('text/plain', node.id)
            drag.start()
          }
          dragPreview.start(e)
        }}
      onDragEnd={(e) => { if (dragPreview.clear()) drag?.end(e.dataTransfer.dropEffect === 'copy') }}
      onDragOver={drag === undefined
        ? undefined
        : (e) => {
          if (!drag.active) return
          e.preventDefault()
          e.dataTransfer.dropEffect = 'move'
          drag.hover(rowHalf(e))
        }}
      onDrop={drag === undefined
        ? undefined
        : (e) => {
          if (!drag.active) return
          e.preventDefault()
          drag.drop(rowHalf(e))
        }}
    >
      {/* Pending interaction and own or descendant activity outrank the
          unread reminder, which returns after activity stops
          and clears after the visible content is acknowledged. Archived rows keep the slot
          blank — the grayed row carries the archived look — and their live
          status stays on the hover card only. */}
      <span className={css.slot}>
        {!row.archived && !row.blank && (showStatus
          ? <SessionStatusDots statuses={statuses} />
          : renderSlot('sidebar.session.row.leading', { sessionId: node.id }))}
      </span>
      {subtitle === null
        ? (
          <MarqueeText
            ref={titleRef}
            className={css.title}
            onMouseDown={armRename}
            onDoubleClick={row.blank || !renamable || trajectory !== undefined ? undefined : requestRename}
          >
            {title}
          </MarqueeText>
        )
        : (
          <div className={css.rowText}>
            <MarqueeText
              ref={titleRef}
              className={css.title}
              onMouseDown={armRename}
              onDoubleClick={undefined}
            >
              {title}
            </MarqueeText>
            <span className={css.rowSubtitle}>
              {subtitle.text !== null && <span>{subtitle.text}</span>}
            </span>
          </div>
        )}
      {/* Blank rows have no first prompt, so neither trailing details nor
          actions for existing content are available. */}
      {!row.blank && (subtitle === null
        ? (
          <span className={css.rowResting}>
            <span
              className={clsx(css.time, primaryStatus.trailingLabel === undefined && css.timestamp)}
              aria-hidden={primaryStatus.trailingLabel === undefined ? undefined : true}
            >
              {primaryStatus.trailingLabel ?? timeLabel(row.updatedAt, now, t)}
            </span>
            {renderSlot('sidebar.session.row.trailing', { sessionId: node.id })}
            {(trajectory !== undefined ? trajectory.pinned : row.pinned) && !row.archived && <PinnedIndicator t={t} />}
          </span>
        )
        : (
          /* 轨迹行（owner 2026-12-29 选 C）：首行右＝档号章；次行右＝时间。
             档号章留在行内（hover 时也要能点它复制），时间与尾槽按原规则 hover 让位给动作按钮。 */
          <span className={css.trajResting}>
            <span className={css.trajHead}>
              {subtitle.code !== null && <TrajectoryCodeBadge code={subtitle.code} t={t} />}
            </span>
            <span className={css.rowResting}>
              <span
                className={clsx(css.time, primaryStatus.trailingLabel === undefined && css.timestamp)}
                aria-hidden={primaryStatus.trailingLabel === undefined ? undefined : true}
              >
                {primaryStatus.trailingLabel ?? timeLabel(row.updatedAt, now, t)}
              </span>
              {renderSlot('sidebar.session.row.trailing', { sessionId: node.id })}
              {(trajectory !== undefined ? trajectory.pinned : row.pinned) && !row.archived && <PinnedIndicator t={t} />}
            </span>
          </span>
        ))}
      {/* The strip's clicks stay in the strip: the trigger and every
          row.action entry act without also opening the row, so an entry's
          button needs no propagation handling of its own. */}
      {!row.blank && (
        <span className={css.rowActions} onClick={(e) => { e.stopPropagation() }}>
          {renderFactorySlot('contextMenu.button', {
            target: menuTarget,
            label: t('actions.session.aria', { name: title }),
            size: 'row',
            opener: menuOpener,
          })}
          {trajectory === undefined && (
            <span className={css.rowQuickActions}>
              {renderSlot('sidebar.workspaces.session.row.action', { sessionId: node.id, displayTitle: row.title })}
            </span>
          )}
        </span>
      )}
    </div>
  )
  return (
    <HoverCard
      anchor={ownRow}
      content={<SessionHoverContent
        node={node}
        cwd={row.cwd === undefined ? undefined : abbreviateHomePath(row.cwd, home)}
        now={now}
        renderSlot={renderSlot}
        t={t}
      />}
      openDelayMs={800}
      grouped
      disabled={menuOpen || drag?.active === true}
      copyText={row.blank || row.title === '' ? undefined : row.title}
      copyLabel={t('copy')}
      copiedLabel={t('hover.copied')}
    />
  )
}
