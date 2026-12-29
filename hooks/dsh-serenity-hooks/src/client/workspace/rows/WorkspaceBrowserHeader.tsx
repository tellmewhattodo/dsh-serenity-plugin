/**
 * Header surface of the workspace browser: view-options menu, scope tabs,
 * section header bar, and the session watermark pure functions.
 */
import { type RefObject, useCallback, useRef, useState } from 'react'
import clsx from 'clsx'
import {
  IconArchiveCheckOutlineRegular, IconArchiveOffOutlineRegular,
  IconChevronsUpDownOutlineRegular, IconClockOutlineRegular, IconCloseFillRegular,
  IconFlatListOutlineRegular, IconFolderCloseRegular, IconNewChatOutlineRegular, IconProjectAddOutlineRegular,
  IconQueueOutlineRegular, IconSearchOutlineRegular, IconSlidersTwoOutlineRegular,
  IconWorkspaceTreeOutlineRegular, Menu, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { ShortcutCatalogEntry } from '@deepseek-ai/dsh-client-shortcuts/client'
import type { DirectoryFlowOwnerProps, WorkspaceBrowserProps } from '../contract/slots.ts'
import type { ArchivedFilter, SessionNode, SessionOrderBy } from '../tree.ts'
import type { SessionGroupBy } from '../stores.ts'
import { WorkspacePickFlow } from '../WorkspacePicker.tsx'
import { SEARCH_QUERY_MAX_CODE_UNITS, sanitizeSearchQuery } from './WorkspaceBrowserSearch.tsx'
import css from './WorkspaceBrowser.module.css'

/** Non-blank Session rows visible per Workspace while no Session raises its watermark. */
export const SESSION_WATERMARK_BASE = 5
/** Highest watermark that attention-bearing Sessions raise automatically; Show more and search reveals may exceed it. */
export const SESSION_WATERMARK_AUTO_MAX = 50

/** Show the blank row plus the first `watermark` non-blank rows, in list order. */
export function watermarkRows(sessions: readonly SessionNode[], watermark: number): {
  rows: readonly SessionNode[]
  hiddenCount: number
} {
  let count = 0
  const rows = sessions.filter((session) => {
    if (session.blank) return true
    count += 1
    return count <= watermark
  })
  return { rows, hiddenCount: sessions.length - rows.length }
}

/**
 * Smallest watermark that covers every non-blank row within the automatic maximum that is running, has a running
 * child, awaits the user, carries an unread completion, or is current, and the reveal target at any position.
 */
export function requiredWatermark(
  sessions: readonly SessionNode[],
  current: SessionId | undefined,
  revealSessionId: SessionId | undefined,
): number {
  let index = 0
  let required = 0
  for (const session of sessions) {
    if (session.blank) continue
    index += 1
    const attention = index <= SESSION_WATERMARK_AUTO_MAX && (
      session.running || session.runningSubagentCount > 0 || session.pendingInteraction !== undefined
      || session.completed || session.id === current
    )
    if (attention || session.id === revealSessionId) required = index
  }
  return required
}

/** Raise each listed group's watermark to its requirement; returns `marks` itself when nothing rises. */
export function raiseWatermarks(
  marks: Readonly<Record<string, number>>,
  required: ReadonlyMap<string, number>,
): Readonly<Record<string, number>> {
  let raised = marks
  for (const [key, watermark] of required) {
    if (watermark > (raised[key] ?? SESSION_WATERMARK_BASE)) raised = { ...raised, [key]: watermark }
  }
  return raised
}

/** Grouping, ordering, and archived-filter menu; own open state so it resets with the wide chrome. */
function ViewOptionsMenu({ groupBy, orderBy, archivedFilter, scopeActive, onGroupPick, onOrderPick, onArchivedFilterPick, t }: {
  groupBy: SessionGroupBy
  orderBy: SessionOrderBy
  archivedFilter: ArchivedFilter
  /** Single-Workspace scope hides grouping by Workspace (one group only). */
  scopeActive: boolean
  onGroupPick: (mode: SessionGroupBy) => void
  onOrderPick: (mode: SessionOrderBy) => void
  onArchivedFilterPick: (filter: ArchivedFilter) => void
  t: WorkspaceBrowserProps['t']
}) {
  const [open, setOpen] = useState(false)
  const closeOptions = useCallback((): void => { setOpen(false) }, [])
  const selectOption = useCallback((id: string): void => {
    if (id === 'workspace' || id === 'workspace-tree' || id === 'flat') onGroupPick(id)
    else if (id === 'manual' || id === 'updated') onOrderPick(id)
    else if (id === 'hide-archived') onArchivedFilterPick('default')
    else if (id === 'show-archived') onArchivedFilterPick('show')
    else if (id === 'only-archived') onArchivedFilterPick('only')
    setOpen(false)
  }, [onArchivedFilterPick, onGroupPick, onOrderPick])
  const items = [
    ...(scopeActive
      ? []
      : [
          { type: 'label' as const, id: 'group-by', text: t('groupBy.label') },
          { id: 'workspace', label: t('groupBy.workspace'), icon: <IconFolderCloseRegular /> },
          { id: 'workspace-tree', label: t('groupBy.workspaceTree'), icon: <IconWorkspaceTreeOutlineRegular /> },
          { id: 'flat', label: t('groupBy.flat'), icon: <IconFlatListOutlineRegular /> },
          { type: 'separator' as const, id: 'order-by-separator' },
        ]),
    { type: 'label' as const, id: 'order-by', text: t('orderBy.label') },
    { id: 'manual', label: t('orderBy.manual'), icon: <IconChevronsUpDownOutlineRegular /> },
    { id: 'updated', label: t('orderBy.updated'), icon: <IconClockOutlineRegular /> },
    { type: 'separator' as const, id: 'archived-filter-separator' },
    { type: 'label' as const, id: 'filter-by', text: t('filterBy.label') },
    { id: 'hide-archived', label: t('viewOptions.hideArchived'), icon: <IconArchiveOffOutlineRegular /> },
    { id: 'show-archived', label: t('viewOptions.showArchived'), icon: <IconQueueOutlineRegular /> },
    { id: 'only-archived', label: t('viewOptions.onlyArchived'), icon: <IconArchiveCheckOutlineRegular /> },
  ]
  return (
    <Menu
      open={open}
      onClose={closeOptions}
      items={items}
      selectedIds={[
        groupBy,
        orderBy,
        { default: 'hide-archived', show: 'show-archived', only: 'only-archived' }[archivedFilter],
      ]}
      onSelect={selectOption}
      align="end"
      dense
      listClassName={css.viewOptionsMenu}
      // Portal: the section header clips overflow, so an in-place list would
      // be cut off at the header's bounds.
      portal
      anchor={(
        <Tooltip label={t('viewOptions.label')} side="bottom" delayMs={500} portal>
          <button
            type="button"
            className={clsx(css.iconButton, css.wide)}
            aria-label={t('viewOptions.label')}
            onClick={() => { setOpen(v => !v) }}
          >
            <IconSlidersTwoOutlineRegular />
          </button>
        </Tooltip>
      )}
    />
  )
}

/** One scope-tab entry: a Workspace's short label and full title. */
export interface ScopeTabItem {
  workspaceId: WorkspaceId
  title: string
  label: string
}

/**
 * Sidebar scope tabs (2026-12-29 owner 选定「标题行标签条」): the "all" entry
 * plus one chip per Workspace with a running dot; clicking switches the
 * browser's scope to that Workspace (or back to all). 认知容器（CCC）workspaces
 * carry that label in their tooltip. The strip lives in the section header,
 * replacing the left activity bar that left most of its vertical column empty.
 */
function ScopeTabs({ items, activeWorkspaceId, runningWorkspaceIds, cccWorkspaceIds, onPick, hidden, t }: {
  items: readonly ScopeTabItem[]
  activeWorkspaceId: string
  runningWorkspaceIds: ReadonlySet<string>
  cccWorkspaceIds: ReadonlySet<string>
  onPick: (workspaceId: string) => void
  hidden?: boolean | undefined
  t: WorkspaceBrowserProps['t']
}) {
  return (
    <div className={clsx(css.scopeTabs, hidden && css.scopeTabsHidden)} role="tablist" aria-label={t('rail.aria')} data-sidebar-scope-tabs="">
      <button
        type="button"
        role="tab"
        aria-selected={activeWorkspaceId === ''}
        title={t('rail.all')}
        aria-label={t('rail.all')}
        data-scope="all"
        className={clsx(css.scopeTab, activeWorkspaceId === '' && css.scopeTabActive)}
        onClick={() => { onPick('') }}
      >
        <svg className={css.scopeTabIcon} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          <path d="M3 4h10M3 8h10M3 12h10" />
        </svg>
      </button>
      {items.map((item) => {
        const ccc = cccWorkspaceIds.has(item.workspaceId)
        const running = runningWorkspaceIds.has(item.workspaceId)
        const label = ccc ? `${t('workspace.cognitiveContainer')} · ${item.title}` : item.title
        const tip = running ? `${label} · ${t('rail.running')}` : label
        return (
          <button
            key={item.workspaceId}
            type="button"
            role="tab"
            aria-selected={activeWorkspaceId === item.workspaceId}
            title={tip}
            aria-label={tip}
            data-scope={item.workspaceId}
            data-ccc={ccc ? 'true' : undefined}
            className={clsx(css.scopeTab, activeWorkspaceId === item.workspaceId && css.scopeTabActive)}
            onClick={() => { onPick(item.workspaceId) }}
          >
            <span className={css.scopeTabLabel}>{item.label}</span>
            {running && <span className={css.scopeTabDot} aria-hidden="true" />}
          </button>
        )
      })}
    </div>
  )
}

/**
 * The section header bar: scope tabs, the wide search box, view options, add
 * workspace, the new-session shortcut, and the directory-pick flow.
 */
export function WorkspaceBrowserHeaderBar({
  wide, searchSpacingMotionEnabled, t, scopeItems, scopeWorkspaceId: storedScopeWorkspaceId, runningWorkspaceIds, cccWorkspaceIds,
  onScopePick, searchExpanded, searchRoot, closeAddWorkspace, changeSearchExpanded, focusSearch,
  searchShortcut, requestSearch, query, setQuery, scopeActive, scopedWorkspace, searchInput,
  scopedWorkspaceIsCcc,
  newSessionShortcut, startSession, groupBy, orderBy, archivedFilter, setGroupBy, pickOrder, setArchivedFilter,
  directoryFlowAvailable, addShortcut, requestAddWorkspace, wsPickerOpen, useWorkspaces, createWorkspace,
  useDirectoryFlow, setDirectoryBusy, renderSlot,
}: {
  wide: WorkspaceBrowserProps['wide']
  searchSpacingMotionEnabled: boolean
  t: WorkspaceBrowserProps['t']
  scopeItems: readonly ScopeTabItem[]
  scopeWorkspaceId: WorkspaceId | ''
  runningWorkspaceIds: ReadonlySet<string>
  cccWorkspaceIds: ReadonlySet<string>
  onScopePick: (workspaceId: string) => void
  searchExpanded: boolean
  searchRoot: RefObject<HTMLDivElement>
  closeAddWorkspace: WorkspaceBrowserProps['closeAddWorkspace']
  changeSearchExpanded: (expanded: boolean) => void
  focusSearch: () => void
  searchShortcut: ShortcutCatalogEntry | undefined
  requestSearch: WorkspaceBrowserProps['requestSearch']
  query: string
  setQuery: (value: string) => void
  scopeActive: boolean
  scopedWorkspace: WorkspaceView | undefined
  scopedWorkspaceIsCcc: boolean
  searchInput: RefObject<HTMLInputElement>
  newSessionShortcut: ShortcutCatalogEntry | undefined
  startSession: WorkspaceBrowserProps['startSession']
  groupBy: SessionGroupBy
  orderBy: SessionOrderBy
  archivedFilter: ArchivedFilter
  setGroupBy: (mode: SessionGroupBy) => void
  pickOrder: (mode: SessionOrderBy) => void
  setArchivedFilter: (filter: ArchivedFilter) => void
  directoryFlowAvailable: boolean
  addShortcut: ShortcutCatalogEntry | undefined
  requestAddWorkspace: WorkspaceBrowserProps['requestAddWorkspace']
  wsPickerOpen: boolean
  useWorkspaces: WorkspaceBrowserProps['useWorkspaces']
  createWorkspace: WorkspaceBrowserProps['createWorkspace']
  useDirectoryFlow: WorkspaceBrowserProps['useDirectoryFlow']
  setDirectoryBusy: WorkspaceBrowserProps['setDirectoryBusy']
  renderSlot: WorkspaceBrowserProps['renderSlot']
}) {
  // Section-header ＋ opens the picker menu (same popover in wide and rail
  // states; the menu anchors on this button).
  const scopeWorkspaceId: WorkspaceId | undefined = storedScopeWorkspaceId === '' ? undefined : storedScopeWorkspaceId
  const wsPlusRef = useRef<HTMLButtonElement>(null)
  const renderDirectoryFlow = useCallback(
    (owner: DirectoryFlowOwnerProps) => renderSlot('sidebar.workspaces.directoryFlow', owner),
    [renderSlot],
  )
  const pickWorkspace = useCallback((workspaceId: WorkspaceId): void => {
    closeAddWorkspace()
    startSession(workspaceId, { clearPreviousDraft: false })
  }, [closeAddWorkspace, startSession])
  const closePicker = useCallback((): void => { closeAddWorkspace() }, [closeAddWorkspace])
  return (
    <>
    <div className={clsx(css.sectionHeader, wide && searchSpacingMotionEnabled && css.searchSpacingMotion)} data-sidebar-workspace-header="">
      {wide && (
        <ScopeTabs
          items={scopeItems}
          activeWorkspaceId={scopeWorkspaceId ?? ''}
          runningWorkspaceIds={runningWorkspaceIds}
          cccWorkspaceIds={cccWorkspaceIds}
          onPick={(workspaceId) => { onScopePick(workspaceId) }}
          hidden={searchExpanded}
          t={t}
        />
      )}
      {wide && (
        <div className={clsx(css.searchSlot, searchExpanded && css.searchSlotExpanded)}>
          <div
            ref={searchRoot}
            className={clsx(css.search, searchExpanded && css.searchExpanded)}
            onClick={() => {
              closeAddWorkspace()
              changeSearchExpanded(true)
              focusSearch()
            }}
          >
            <Tooltip label={t('search')} shortcutKeys={searchShortcut?.keys} side="bottom" delayMs={500} disabled={searchExpanded} portal>
              <button
                type="button"
                className={css.searchButton}
                aria-label={t('search.sessions.aria')}
                aria-keyshortcuts={searchShortcut?.aria}
                aria-expanded={searchExpanded}
                onClick={() => {
                  requestSearch()
                }}
              >
                <IconSearchOutlineRegular size={searchExpanded ? 11 : 14} />
              </button>
            </Tooltip>
            <input
              ref={searchInput}
              className={css.searchInput}
              type="text"
              placeholder={scopeActive
                ? t('search.placeholderScope', { name: scopedWorkspace?.title ?? '' })
                : t('search.placeholder')}
              maxLength={SEARCH_QUERY_MAX_CODE_UNITS}
              value={query}
              tabIndex={searchExpanded ? 0 : -1}
              onChange={(e) => { setQuery(sanitizeSearchQuery(e.target.value)) }}
              onKeyDown={(e) => {
                if (e.key !== 'Escape') return
                setQuery('')
                changeSearchExpanded(false)
              }}
            />
            {searchExpanded && (
              <button
                type="button"
                className={css.clearButton}
                aria-label={t('search.clear')}
                onClick={(e) => {
                  e.stopPropagation()
                  setQuery('')
                  changeSearchExpanded(false)
                }}
              >
                <IconCloseFillRegular />
              </button>
            )}
          </div>
        </div>
      )}
      <div className={clsx(css.headerActions, wide && searchExpanded && css.headerActionsHidden)}>
        {wide && scopeActive && (
          <Tooltip label={t('actions.newSession')} shortcutKeys={newSessionShortcut?.keys} side="bottom" align="end" delayMs={500} portal>
            <button
              type="button"
              className={css.iconButton}
              data-sidebar-new-session=""
              aria-label={t('actions.newSession.aria', { name: scopedWorkspace?.title ?? '' })}
              aria-keyshortcuts={newSessionShortcut?.aria}
              onClick={() => { startSession(scopeWorkspaceId) }}
            >
              <IconNewChatOutlineRegular size={16} />
            </button>
          </Tooltip>
        )}
        {wide && (
          <ViewOptionsMenu
            groupBy={groupBy}
            orderBy={orderBy}
            archivedFilter={archivedFilter}
            scopeActive={scopeActive}
            onGroupPick={setGroupBy}
            onOrderPick={pickOrder}
            onArchivedFilterPick={setArchivedFilter}
            t={t}
          />
        )}
        {/* Adding is the button's one action, so a composition with no
            picking affordance has nothing to offer here: the region hides the
            button rather than leaving a dead one in the header. */}
        {directoryFlowAvailable && (
          <Tooltip label={t('workspace.add')} shortcutKeys={addShortcut?.keys} side="bottom" delayMs={500} portal>
            <button
              ref={wsPlusRef}
              type="button"
              className={css.iconButton}
              aria-label={t('workspace.add')}
              aria-keyshortcuts={addShortcut?.aria}
              onClick={() => {
                requestAddWorkspace()
              }}
            >
              <IconProjectAddOutlineRegular size={wide ? 16 : 18} />
            </button>
          </Tooltip>
        )}
      </div>
      {/* Add flow + its error dialog (same package — direct composition). */}
      <WorkspacePickFlow
        t={t}
        open={wsPickerOpen}
        anchorRef={wsPlusRef}
        useWorkspaces={useWorkspaces}
        createWorkspace={createWorkspace}
        useDirectoryFlow={useDirectoryFlow}
        renderDirectoryFlow={renderDirectoryFlow}
        addOnly
        onBusyChange={setDirectoryBusy}
        side="right"
        onPick={pickWorkspace}
        onClose={closePicker}
      />
    </div>
    {wide && scopeActive && (
      <div className={css.scopeCaption} data-sidebar-scope-caption="">
        <span className={css.scopeCaptionName}>{scopedWorkspace?.title ?? t('section.workspaces')}</span>
        {scopedWorkspaceIsCcc && (
          <span className={css.cccBadge} data-cognitive-container="">{t('workspace.cognitiveContainer')}</span>
        )}
      </div>
    )}
    {/* The collapsed rail keeps search as its own 36px control. */}
    {!wide && <div className={css.search}>
      <Tooltip label={t('search')} shortcutKeys={searchShortcut?.keys} portal>
        <button
          type="button"
          className={css.searchButton}
          aria-label={t('search.sessions.aria')}
          aria-keyshortcuts={searchShortcut?.aria}
          onClick={() => {
            requestSearch()
          }}
        >
          <IconSearchOutlineRegular size={18} />
        </button>
      </Tooltip>
    </div>}
    </>
  )
}
