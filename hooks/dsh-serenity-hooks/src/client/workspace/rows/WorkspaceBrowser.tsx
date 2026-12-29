/**
 * The workspace/session browsing region filling the sidebar shell's
 * `sidebar.workspaces` hole: owns the browser state and assembles the split
 * surfaces (header bar, search, grouped tree, flat list) plus the dialogs.
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import clsx from 'clsx'
import { WorkspaceDialogs } from './WorkspaceDialogs.tsx'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { workspaceDisplayTitle } from '@deepseek-ai/dsh-api-workspace-controller/default-workspace'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { WorkspaceBrowserProps } from '../contract/slots.ts'
import type { SessionNode, SessionOrderBy, SessionRowState } from '../tree.ts'
import {
  currentRowSessionId, orderByRecency, pinCurrentBlank, reconcileManualOrder, scopeSessionList,
  sessionMemberIds, UNGROUPED_KEY, workspaceRailLabel,
} from '../tree.ts'
import { FLAT_SESSION_ORDER_KEY, type SessionGroupBy } from '../stores.ts'
import {
  cognitiveContainerWorkspaceIds, trajectoryRowsBySession, trajectoryRowsByWorkspace,
  type TrajectoryRowMap,
} from '../trajectory-catalog.ts'
import { WorkspaceBrowserHeaderBar, type ScopeTabItem } from './WorkspaceBrowserHeader.tsx'
import { SearchResults, SessionListSkeleton, useBrowserSearch } from './WorkspaceBrowserSearch.tsx'
import { SessionTree } from './WorkspaceBrowserGrouped.tsx'
import { FlatList } from './WorkspaceBrowserFlat.tsx'
import css from './WorkspaceBrowser.module.css'

export type SessionTreeProps = Pick<
  WorkspaceBrowserProps,
  'useSessionStatus' | 'startSession' | 'open' | 'renderFactorySlot' | 'useContextMenuOpener' | 'useContextMenu'
  | 'insertWorkspaceBefore' | 't' | 'usePanelInfo'
  | 'useSessionAccess' | 'useWorkspaceAccess'
> & PropsRenderSlots<
  | 'sidebar.workspaces.session.row.action'
  | 'sidebar.session.row.trailing'
  | 'sidebar.session.row.leading'
  | 'sidebar.session.row.hover'
> & {
  shortcuts: readonly import('@deepseek-ai/dsh-client-shortcuts/client').ShortcutCatalogEntry[]
  /** Always-mounted Session list snapshot. */
  list: SessionListState
  /** Host account home for POSIX hover-path abbreviation. */
  home?: string | undefined
  /** Workspaces in Host group order with browser-projected Session order. */
  workspaces: readonly WorkspaceView[]
  /** Browser-projected order for Sessions outside every Workspace. */
  ungroupedSessionIds: readonly SessionId[]
  /** Whether the current Workspace stream has a complete Host baseline. */
  workspaceReady: boolean
  /** Grouping, ordering, and filter changes replace the view without row motion. */
  animationResetKey: string
  /** Nest Workspaces under their nearest registered ancestors. */
  nestWorkspaces: boolean
  /** Scope-tab single-Workspace view: its group header row is redundant and hidden. */
  hideGroupHeader?: boolean
  /** Explicit persisted group expansion, including descendants in tree mode. */
  groupExpansion: Readonly<Record<string, boolean>>
  /** Persist one Workspace group's expansion. */
  setGroupExpanded: (key: string, expanded: boolean) => void
  /** Save a drag order and select Manual. */
  setSessionOrder: (accountKey: string, order: readonly string[]) => void
  /** Registry-global pin and archive sets plus the archived-visibility choice. */
  rowState: SessionRowState
  /** 工作区 → 轨迹载体会话的行身份（只有 CCC 工作区有键；缺键 = 保持宿主原样）。 */
  trajectoryRows: TrajectoryRowMap
  /** 轨迹清单流基线到齐（`ready` 帧或安全阀）—— 就绪门的一半，⛔ 不与 `workspaceReady` 合成一个布尔。 */
  catalogReady: boolean
  /** 认知容器（CCC）工作区 id 集：组头据此标「认知容器」。 */
  cccWorkspaceIds: ReadonlySet<string>
  /** Switch the archived filter back to the default hide-archived view. */
  onLeaveArchivedOnly: () => void
  /** Open the rename dialog from a row title double-click. */
  onSessionRenameRequest: (sessionId: SessionNode['id'], currentTitle: string) => void
  /** One Session chosen from search that must be exposed and scrolled into view. */
  revealSessionId?: SessionId | undefined
  /** Acknowledge that the chosen Session row has been revealed. */
  onSessionRevealed: (sessionId: SessionId) => void
}

/**
 * Render the browsing region.
 * @param props - composed slot props (shell owner share + store + injected actions).
 * @returns the region element tree.
 */
export function WorkspaceBrowser({
  wide,
  usePanelInfo,
  expandSidebar,
  useSectionScroller,
  useSessions,
  useSessionStatus,
  useSessionAccess,
  useWorkspaceAccess,
  useWorkspaces,
  useStore,
  actions,
  startSession,
  open,
  requestSessionRename,
  notifyArchivedNotOpenable,
  renameWorkspace, useWorkspaceActionRequest, settleWorkspaceAction,
  deleteWorkspace,
  insertWorkspaceBefore,
  unarchiveSession,
  createWorkspace,
  searchSessions,
  searchResultLimit,
  isSessionVisible,
  isWorkspaceVisible,
  useSessionVisibility,
  useWorkspaceVisibility,
  useDirectoryFlow,
  useHostInfo,
  useShortcuts,
  useWorkspaceShortcuts,
  useTrajectoryCatalog,
  requestSearch,
  requestAddWorkspace,
  closeAddWorkspace,
  setDirectoryBusy,
  renderSlot, renderFactorySlot, useContextMenuOpener, useContextMenu,
  t,
}: WorkspaceBrowserProps) {
  const home = useHostInfo(info => info.home)
  const shortcuts = useShortcuts(rows => rows)
  const searchShortcut = shortcuts.find(row => row.id === 'session.search')
  const addShortcut = shortcuts.find(row => row.id === 'workspace.add')
  const newSessionShortcut = shortcuts.find(row => row.id === 'session.new')
  const shortcutState = useWorkspaceShortcuts(state => state)
  // Ordering remains live while the rail or search replaces the list body.
  const sourceList = useSessions(state => state)
  const sessionStatuses = useSessionStatus(state => state)
  const sessionVisibilityRevision = useSessionVisibility(revision => revision)
  const workspaceVisibilityRevision = useWorkspaceVisibility(revision => revision)
  const list = useMemo(() => {
    const ids = sourceList.ids.filter(isSessionVisible)
    const visible = new Set<string>(ids)
    return {
      ...sourceList,
      ids,
      byId: Object.fromEntries(Object.entries(sourceList.byId).filter(([id]) => visible.has(id))),
    }
  }, [isSessionVisible, sessionVisibilityRevision, sourceList])
  const storedWorkspaces = useWorkspaces(state => state.items)
  // The resolved name, not `t`, is the memo dependency: the bound seat keeps
  // its identity across a language switch.
  const defaultWorkspaceName = t('workspace.defaultName')
  const workspaces = useMemo(
    () => storedWorkspaces
      .filter(workspace => isWorkspaceVisible(workspace.workspaceId))
      .map(workspace => ({
        ...workspace,
        sessionIds: workspace.sessionIds.filter(isSessionVisible),
        title: workspaceDisplayTitle(workspace.title, defaultWorkspaceName),
      }))
      .filter(workspace => workspace.sessionIds.length > 0),
    [storedWorkspaces, defaultWorkspaceName, isSessionVisible, sessionVisibilityRevision, isWorkspaceVisible, workspaceVisibilityRevision],
  )
  const workspacePhase = useWorkspaces(state => state.phase)
  const workspaceStreamState = useWorkspaces(state => state.state)
  const archivedSessionIds = useWorkspaces(state => state.archivedSessionIds)
  const pinnedSessionIds = useWorkspaces(state => state.pinnedSessionIds)
  // Live occupancy of this surface's directory-flow hole (the same source the
  // flow reads): a composition without a picking affordance can add nothing.
  const directoryFlowAvailable = useDirectoryFlow(occupied => occupied)
  const groupBy = useStore(s => s.groupBy)
  const orderBy = useStore(s => s.orderBy)
  // Persisted view blobs written before the archived filter existed rehydrate
  // without the field; they read as the default hide-archived view.
  const archivedFilter = useStore(s => s.archivedFilter ?? 'default')
  const scopeStored = useStore(s => s.scope ?? '')
  const groupExpansion = useStore(s => s.groupExpansion)
  const sessionOrderByAccount = useStore(s => s.sessionOrderByAccount)
  // Archived sessions are not openable: the row stays visible under the
  // filter but a click explains instead of navigating.
  const guardedOpen = useCallback((sessionId: SessionId): void => {
    if (archivedSessionIds.includes(sessionId)) {
      notifyArchivedNotOpenable()
      return
    }
    open(sessionId)
  }, [archivedSessionIds, notifyArchivedNotOpenable, open])
  const leaveArchivedOnly = useCallback((): void => { actions.setArchivedFilter('default') }, [actions])
  const workspaceReady = workspacePhase === 'ready' && workspaceStreamState !== 'loading'
  // 侧栏宁静号切换（2026-12-29 owner 选定标题行标签条）：scope '' = 全部；workspaceId = 单宁静号。
  const scopedWorkspace = scopeStored === '' ? undefined : workspaces.find(w => w.workspaceId === scopeStored)
  const scopeWorkspaceId = scopedWorkspace?.workspaceId ?? ''
  const scopeActive = scopeWorkspaceId !== ''
  const scopeSessionIds = useMemo(
    () => (scopeActive ? new Set(scopedWorkspace?.sessionIds ?? []) : null),
    [scopeActive, scopedWorkspace],
  )
  const scopedList = useMemo(() => scopeSessionList(list, scopeSessionIds), [list, scopeSessionIds])
  const scopedWorkspaces = useMemo(
    () => (scopeActive ? workspaces.filter(w => w.workspaceId === scopeWorkspaceId) : workspaces),
    [scopeActive, scopeWorkspaceId, workspaces],
  )
  const scopeItems = useMemo(() => {
    const taken = new Set<string>()
    return workspaces.map((w) => {
      const label = workspaceRailLabel(w.title, taken)
      taken.add(label)
      return { workspaceId: w.workspaceId, title: w.title, label }
    })
  }, [workspaces])
  const runningWorkspaceIds = useMemo(() => {
    const ids = new Set<string>()
    for (const w of workspaces) {
      if (w.sessionIds.some(id => (sessionStatuses.get(id)?.running ?? list.byId[id]?.running) === true)) {
        ids.add(w.workspaceId)
      }
    }
    return ids
  }, [workspaces, sessionStatuses, list.byId])
  const viewGroupBy: SessionGroupBy = scopeActive ? 'workspace' : groupBy
  useEffect(() => {
    if (workspaceReady && scopeStored !== '' && !workspaces.some(w => w.workspaceId === scopeStored)) {
      actions.setScope('')
    }
  }, [actions, scopeStored, workspaces, workspaceReady])
  const currentRowId = currentRowSessionId(list)
  const currentBlank = currentRowId !== undefined && list.byId[currentRowId]?.blank === true ? currentRowId : undefined
  const ungroupedMemberIds = useMemo(() => {
    const accounted = new Set(workspaces.flatMap(workspace => workspace.sessionIds))
    return list.ids.filter(id => list.byId[id] !== undefined && !accounted.has(id))
  }, [list, workspaces])
  const orderState = useMemo(
    () => ({ pinnedSessionIds, archivedSessionIds }),
    [archivedSessionIds, pinnedSessionIds],
  )
  const rowState = useMemo<SessionRowState>(
    () => ({ ...orderState, archivedFilter }),
    [orderState, archivedFilter],
  )
  const flatMemberIds = useMemo(() => sessionMemberIds(list), [list])
  // 行＝会话：每一条会话行照常出现（I1）；有轨迹的行多挂 `SessionNode.trajectory`。
  const catalogState = useTrajectoryCatalog(state => state)
  const catalogReady = catalogState.ready
  /** 就绪门：三条基线都到齐才渲染列表（骨架代替半成品列表）。 */
  const listReady = list.phase === 'ready' && workspaceReady && catalogReady
  const trajectoryRows = useMemo(
    () => trajectoryRowsByWorkspace(workspaces, catalogState.catalogs),
    [workspaces, catalogState.catalogs],
  )
  const trajectoryBySession = useMemo(() => trajectoryRowsBySession(trajectoryRows), [trajectoryRows])
  const cccWorkspaceIds = useMemo(
    () => cognitiveContainerWorkspaceIds(catalogState.catalogs),
    [catalogState.catalogs],
  )
  const scopedWorkspaceIsCcc = scopeActive && cccWorkspaceIds.has(scopeWorkspaceId)
  const orderedWorkspaces = useMemo(() => workspaces.map((workspace) => {
    const memberIds = workspace.sessionIds
    const baseOrder = orderBy === 'updated'
      ? orderByRecency(memberIds, list.byId)
      : reconcileManualOrder(memberIds, sessionOrderByAccount[workspace.workspaceId], list.byId, orderState)
    return {
      ...workspace,
      sessionIds: pinCurrentBlank(
        baseOrder,
        currentBlank !== undefined && memberIds.includes(currentBlank) ? currentBlank : undefined,
      ),
    }
  }), [currentBlank, list.byId, orderBy, orderState, sessionOrderByAccount, workspaces])
  const orderedUngroupedSessionIds = useMemo(() => {
    const baseOrder = orderBy === 'updated'
      ? orderByRecency(ungroupedMemberIds, list.byId)
      : reconcileManualOrder(ungroupedMemberIds, sessionOrderByAccount[UNGROUPED_KEY], list.byId, orderState)
    return pinCurrentBlank(
      baseOrder,
      currentBlank !== undefined && ungroupedMemberIds.includes(currentBlank) ? currentBlank : undefined,
    )
  }, [currentBlank, list.byId, orderBy, orderState, sessionOrderByAccount, ungroupedMemberIds])
  const orderedFlatSessionIds = useMemo(() => {
    const baseOrder = orderBy === 'updated'
      ? orderByRecency(flatMemberIds, list.byId)
      : reconcileManualOrder(flatMemberIds, sessionOrderByAccount[FLAT_SESSION_ORDER_KEY], list.byId, orderState)
    return pinCurrentBlank(
      baseOrder,
      currentBlank !== undefined && flatMemberIds.includes(currentBlank) ? currentBlank : undefined,
    )
  }, [currentBlank, flatMemberIds, list.byId, orderBy, orderState, sessionOrderByAccount])
  const activeSessionOrders = useMemo<Readonly<Record<string, readonly SessionId[]>>>(() => Object.fromEntries([
    ...orderedWorkspaces.map(workspace => [workspace.workspaceId, workspace.sessionIds] as const),
    [UNGROUPED_KEY, orderedUngroupedSessionIds] as const,
    [FLAT_SESSION_ORDER_KEY, orderedFlatSessionIds] as const,
  ]), [orderedFlatSessionIds, orderedUngroupedSessionIds, orderedWorkspaces])
  useEffect(() => {
    if (workspacePhase !== 'ready') return
    actions.retainAccountKeys([
      UNGROUPED_KEY,
      FLAT_SESSION_ORDER_KEY,
      ...workspaces.map(workspace => workspace.workspaceId),
    ])
  }, [actions.retainAccountKeys, workspacePhase, workspaces])
  useEffect(() => {
    if (list.phase !== 'ready' || workspaceReady || orderBy !== 'manual' || currentBlank === undefined) return
    // A first prompt can end blank pinning before the Workspace baseline arrives.
    // Preserve saved members until that baseline can establish departures.
    const changed: Record<string, readonly string[]> = {}
    for (const [key, ids] of Object.entries(activeSessionOrders)) {
      if (key !== FLAT_SESSION_ORDER_KEY && workspacePhase !== 'ready') continue
      const saved = sessionOrderByAccount[key] ?? []
      if (ids[0] !== currentBlank || saved[0] === currentBlank) continue
      changed[key] = [currentBlank, ...saved.filter(id => id !== currentBlank)]
    }
    if (Object.keys(changed).length > 0) actions.syncSessionOrders(changed)
  }, [
    actions.syncSessionOrders,
    activeSessionOrders,
    currentBlank,
    list.phase,
    orderBy,
    sessionOrderByAccount,
    workspacePhase,
    workspaceReady,
  ])
  useEffect(() => {
    if (list.phase !== 'ready' || !workspaceReady || orderBy !== 'manual' || currentBlank === undefined) return
    const moved = Object.entries(activeSessionOrders).some(([key, ids]) =>
      ids[0] === currentBlank && sessionOrderByAccount[key]?.[0] !== currentBlank)
    if (moved) actions.syncSessionOrders(activeSessionOrders)
  }, [
    actions.syncSessionOrders,
    activeSessionOrders,
    currentBlank,
    list.phase,
    orderBy,
    sessionOrderByAccount,
    workspaceReady,
  ])
  const saveSessionOrder = useCallback((accountKey: string, order: readonly string[]): void => {
    actions.setSessionOrder(accountKey, order, activeSessionOrders)
  }, [actions, activeSessionOrders])
  const {
    query, setQuery, normalizedQuery, searchExpanded, changeSearchExpanded, searchSpacingMotionEnabled,
    searchRoot, searchInput, focusSearch, remoteSearch, revealSessionId, acknowledgeSessionReveal, openSearchResult,
  } = useBrowserSearch({
    wide,
    searchRequest: shortcutState.searchRequest,
    expandSidebar,
    closeAddWorkspace,
    searchSessions,
    open,
    archivedSessionIds,
    notifyArchivedNotOpenable,
  })
  const pickOrder = useCallback((mode: SessionOrderBy): void => {
    actions.setOrderBy(mode, activeSessionOrders)
  }, [actions, activeSessionOrders])
  // Section-header ＋ opens the picker menu (same popover in wide and rail
  // states; the menu anchors on this button).
  const wsPickerOpen = shortcutState.addRequested
  const workspaceActionRequest = useWorkspaceActionRequest(value => value)
  // The list area is this section's own vertical scroller; the sidebar hands wheel
  // scrolling over its viewport to it once the navigation has moved away.
  const { bindScrollerRef } = useSectionScroller()
  return (
    <div className={clsx(css.root, !wide && css.rail)}>
      <div className={css.body}>
      <WorkspaceBrowserHeaderBar
        wide={wide}
        searchSpacingMotionEnabled={searchSpacingMotionEnabled}
        t={t}
        scopeItems={scopeItems}
        scopeWorkspaceId={scopeWorkspaceId}
        runningWorkspaceIds={runningWorkspaceIds}
        cccWorkspaceIds={cccWorkspaceIds}
        onScopePick={actions.setScope}
        searchExpanded={searchExpanded}
        searchRoot={searchRoot}
        closeAddWorkspace={closeAddWorkspace}
        changeSearchExpanded={changeSearchExpanded}
        focusSearch={focusSearch}
        searchShortcut={searchShortcut}
        requestSearch={requestSearch}
        query={query}
        setQuery={setQuery}
        scopeActive={scopeActive}
        scopedWorkspace={scopedWorkspace}
        scopedWorkspaceIsCcc={scopedWorkspaceIsCcc}
        searchInput={searchInput}
        newSessionShortcut={newSessionShortcut}
        startSession={startSession}
        groupBy={groupBy}
        orderBy={orderBy}
        archivedFilter={archivedFilter}
        setGroupBy={actions.setGroupBy}
        pickOrder={pickOrder}
        setArchivedFilter={actions.setArchivedFilter}
        directoryFlowAvailable={directoryFlowAvailable}
        addShortcut={addShortcut}
        requestAddWorkspace={requestAddWorkspace}
        wsPickerOpen={wsPickerOpen}
        useWorkspaces={useWorkspaces}
        createWorkspace={createWorkspace}
        useDirectoryFlow={useDirectoryFlow}
        setDirectoryBusy={setDirectoryBusy}
        renderSlot={renderSlot}
      />

      {/* Always-mounted seat keeps the region's flex slot while the list
          itself is wide-only. */}
      <div ref={wide ? bindScrollerRef : undefined} className={css.listArea} data-sidebar-list-area="">
        {wide && (normalizedQuery !== ''
          ? (
            <SearchResults
              usePanelInfo={usePanelInfo}
              useSessionAccess={useSessionAccess}
              list={scopedList}
              useSessionStatus={useSessionStatus}
              open={openSearchResult}
              unarchiveSession={unarchiveSession}
              workspaces={scopedWorkspaces}
              archivedSessionIds={archivedSessionIds}
              archivedFilter={archivedFilter}
              query={normalizedQuery}
              remote={remoteSearch}
              resultLimit={searchResultLimit}
              t={t}
            />
          )
          : viewGroupBy === 'flat'
            ? (listReady
              ? (
                <FlatList
                  useSessionAccess={useSessionAccess}
                  usePanelInfo={usePanelInfo}
                  list={scopedList}
                  sessionIds={orderedFlatSessionIds}
                  rowState={rowState}
                  trajectoryBySession={trajectoryBySession}
                  catalogReady={catalogReady}
                  onLeaveArchivedOnly={leaveArchivedOnly}
                  workspaceReady={workspaceReady}
                  animationResetKey={`${viewGroupBy}/${orderBy}/${archivedFilter}`}
                  useSessionStatus={useSessionStatus}
                  open={guardedOpen}
                  onSessionRenameRequest={requestSessionRename}
                  renderSlot={renderSlot}
                  renderFactorySlot={renderFactorySlot} useContextMenu={useContextMenu}
                  useContextMenuOpener={useContextMenuOpener}
                  setSessionOrder={saveSessionOrder}
                  revealSessionId={revealSessionId}
                  onSessionRevealed={acknowledgeSessionReveal}
                  home={home}
                  t={t}
                />
              )
              : <SessionListSkeleton t={t} />)
            : (listReady
              ? <SessionTree
                useSessionAccess={useSessionAccess}
                useWorkspaceAccess={useWorkspaceAccess}
                usePanelInfo={usePanelInfo}
                list={scopedList}
                shortcuts={shortcuts}
                useSessionStatus={useSessionStatus}
                onSessionRenameRequest={requestSessionRename}
                renderSlot={renderSlot}
                renderFactorySlot={renderFactorySlot} useContextMenu={useContextMenu}
                useContextMenuOpener={useContextMenuOpener}
                workspaces={scopeActive
                  ? orderedWorkspaces.filter(w => w.workspaceId === scopeWorkspaceId)
                  : orderedWorkspaces}
                ungroupedSessionIds={scopeActive ? [] : orderedUngroupedSessionIds}
                workspaceReady={workspaceReady}
                nestWorkspaces={viewGroupBy === 'workspace-tree'}
                hideGroupHeader={scopeActive}
                animationResetKey={`${viewGroupBy}/${orderBy}/${archivedFilter}`}
                groupExpansion={groupExpansion}
                setGroupExpanded={actions.setGroupExpanded}
                setSessionOrder={saveSessionOrder}
                rowState={rowState}
                trajectoryRows={trajectoryRows}
                catalogReady={catalogReady}
                cccWorkspaceIds={cccWorkspaceIds}
                onLeaveArchivedOnly={leaveArchivedOnly}
                startSession={startSession}
                open={guardedOpen}
                insertWorkspaceBefore={insertWorkspaceBefore}
                revealSessionId={revealSessionId}
                onSessionRevealed={acknowledgeSessionReveal}
                home={home}
                t={t}
              />
              : <SessionListSkeleton t={t} />))}
      </div>
      </div>

      {workspaceActionRequest !== null && <WorkspaceDialogs key={`${workspaceActionRequest.action}/${workspaceActionRequest.workspaceId}`}
        request={workspaceActionRequest} workspaces={workspaces} renameWorkspace={renameWorkspace} deleteWorkspace={deleteWorkspace}
        settleWorkspaceAction={settleWorkspaceAction} t={t} />}
    </div>
  )
}
