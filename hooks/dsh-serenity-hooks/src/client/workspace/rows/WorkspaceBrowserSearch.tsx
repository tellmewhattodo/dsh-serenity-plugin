/**
 * Search surface of the workspace browser: query sanitizer, the search-state
 * hook (query, expansion, remote search effect), results list and skeleton.
 */
import {
  type Dispatch, type RefObject, type SetStateAction, useCallback, useEffect, useMemo, useRef, useState,
} from 'react'
import clsx from 'clsx'
import type { SessionListState, SessionSearchItem } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceBrowserProps } from '../contract/slots.ts'
import type { ArchivedFilter, SessionNode } from '../tree.ts'
import { currentRowSessionId, deriveSearchResults, sessionSearchIndex } from '../tree.ts'
import { SearchResultItem } from './Rows.tsx'
import css from './WorkspaceBrowser.module.css'

/**
 * Column slide length (--ds-transition-duration-slow): rail-search focus waits it out —
 * focus() forces a synchronous layout and would jank the slide.
 */
const EXPAND_SLIDE_MS = 300
/** Pause between the latest keystroke and a Host content-search request. */
const SEARCH_DEBOUNCE_MS = 250
/** `session.search` wire bound, measured in JavaScript UTF-16 code units. */
export const SEARCH_QUERY_MAX_CODE_UNITS = 500

/** Keep controlled input and RPC payload inside the session.search wire contract. */
export function sanitizeSearchQuery(value: string): string {
  const withoutNul = value.replaceAll('\0', '')
  if (withoutNul.length <= SEARCH_QUERY_MAX_CODE_UNITS) return withoutNul
  let end = SEARCH_QUERY_MAX_CODE_UNITS
  const last = withoutNul.charCodeAt(end - 1)
  const next = withoutNul.charCodeAt(end)
  if (last >= 0xD800 && last <= 0xDBFF && next >= 0xDC00 && next <= 0xDFFF) end--
  return withoutNul.slice(0, end)
}

export interface RemoteSearchState {
  query: string
  status: 'idle' | 'loading' | 'ready' | 'error'
  items: readonly SessionSearchItem[]
  hasMore: boolean
}

/** The search state the browser keeps across the tree and the input both. */
export interface BrowserSearch {
  query: string
  setQuery: Dispatch<SetStateAction<string>>
  normalizedQuery: string
  searchExpanded: boolean
  changeSearchExpanded: (expanded: boolean) => void
  searchSpacingMotionEnabled: boolean
  searchRoot: RefObject<HTMLDivElement>
  searchInput: RefObject<HTMLInputElement>
  focusSearch: () => void
  remoteSearch: RemoteSearchState
  revealSessionId: SessionId | undefined
  acknowledgeSessionReveal: (sessionId: SessionId) => void
  openSearchResult: (sessionId: SessionId) => void
}

/**
 * Own the browser's search state: query lifetime, expansion animation, focus
 * hand-off from the rail, outside-click dismissal, and the debounced remote
 * content search with its abortable request.
 */
export function useBrowserSearch({
  wide, searchRequest, expandSidebar, closeAddWorkspace, searchSessions, open, archivedSessionIds,
  notifyArchivedNotOpenable,
}: {
  wide: WorkspaceBrowserProps['wide']
  searchRequest: number
  expandSidebar: () => void
  closeAddWorkspace: WorkspaceBrowserProps['closeAddWorkspace']
  searchSessions: WorkspaceBrowserProps['searchSessions']
  open: WorkspaceBrowserProps['open']
  archivedSessionIds: readonly SessionNode['id'][]
  notifyArchivedNotOpenable: WorkspaceBrowserProps['notifyArchivedNotOpenable']
}): BrowserSearch {
  // The query outlives the tree and the input (both wide-only) so collapsing
  // does not silently drop an in-progress filter.
  const [query, setQuery] = useState('')
  const [searchExpanded, setSearchExpanded] = useState(false)
  const [searchSpacingMotionEnabled, setSearchSpacingMotionEnabled] = useState(false)
  const [searchOnExpand, setSearchOnExpand] = useState(false)
  const [lastSearchRequest, setLastSearchRequest] = useState(0)
  // Search state must commit before the effect expands the shell's external store.
  if (lastSearchRequest !== searchRequest) {
    setLastSearchRequest(searchRequest)
    if (searchRequest !== 0) {
      setSearchExpanded(true)
      setSearchSpacingMotionEnabled(wide)
      if (!wide) setSearchOnExpand(true)
    }
  }
  // Search gestures animate spacing; entering wide layout from the rail lands at its final geometry.
  if (!wide && searchSpacingMotionEnabled) setSearchSpacingMotionEnabled(false)
  const changeSearchExpanded = useCallback((expanded: boolean): void => {
    setSearchSpacingMotionEnabled(wide)
    setSearchExpanded(expanded)
  }, [wide])
  const [revealSessionId, setRevealSessionId] = useState<SessionId | undefined>(undefined)
  const normalizedQuery = sanitizeSearchQuery(query).trim()
  const [remoteSearch, setRemoteSearch] = useState<RemoteSearchState>({
    query: '',
    status: 'idle',
    items: [],
    hasMore: false,
  })
  const searchRoot = useRef<HTMLDivElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)
  const focusSearch = useCallback(() => {
    searchInput.current?.focus({ preventScroll: true })
  }, [])

  const openSearchResult = useCallback((sessionId: SessionId): void => {
    if (archivedSessionIds.includes(sessionId)) {
      notifyArchivedNotOpenable()
      return
    }
    setRevealSessionId(sessionId)
    setQuery('')
    changeSearchExpanded(false)
    open(sessionId)
  }, [archivedSessionIds, changeSearchExpanded, notifyArchivedNotOpenable, open])
  const acknowledgeSessionReveal = useCallback((sessionId: SessionId): void => {
    setRevealSessionId(current => current === sessionId ? undefined : current)
  }, [])
  useEffect(() => {
    if (normalizedQuery !== '') setRevealSessionId(undefined)
  }, [normalizedQuery])

  // Rail search = expand + land in the search box: the flag arms before the
  // expand request; once the shell flips wide the input mounts and takes focus.
  useEffect(() => {
    if (wide && searchOnExpand) {
      const timer = window.setTimeout(() => {
        focusSearch()
        setSearchOnExpand(false)
      }, EXPAND_SLIDE_MS)
      return () => { window.clearTimeout(timer) }
    }
  }, [wide, searchOnExpand, focusSearch])
  useEffect(() => {
    if (searchRequest === 0) return
    closeAddWorkspace()
    if (!wide || searchInput.current?.closest('[inert]')) {
      setSearchOnExpand(true)
      expandSidebar()
    } else focusSearch()
  }, [searchRequest, focusSearch])

  useEffect(() => {
    if (!wide || !searchExpanded || searchOnExpand) return
    focusSearch()
  }, [wide, searchExpanded, searchOnExpand, focusSearch])

  // Outside-click dismissal stays off while the rail gesture is in flight
  // (searchOnExpand): the rail click flips the shell wide and mounts this
  // listener during its own dispatch, then keeps bubbling to document with
  // the now-unmounted rail button as its target — outside searchRoot, so the
  // listener would dismiss the search that click just opened.
  useEffect(() => {
    if (!wide || !searchExpanded || searchOnExpand) return
    const onClick = (event: MouseEvent): void => {
      if (searchRoot.current?.contains(event.target as Node) === true) return
      searchInput.current?.blur()
      if (normalizedQuery !== '') return
      changeSearchExpanded(false)
    }
    document.addEventListener('click', onClick)
    return () => { document.removeEventListener('click', onClick) }
  }, [normalizedQuery, wide, searchExpanded, searchOnExpand])

  useEffect(() => {
    if (normalizedQuery === '') {
      setRemoteSearch({ query: '', status: 'idle', items: [], hasMore: false })
      return
    }
    const controller = new AbortController()
    setRemoteSearch({
      query: normalizedQuery,
      status: 'loading',
      items: [],
      hasMore: false,
    })
    const timer = window.setTimeout(() => {
      searchSessions(normalizedQuery, controller.signal).then((result) => {
        if (controller.signal.aborted) return
        setRemoteSearch({
          query: normalizedQuery,
          status: 'ready',
          items: result.items,
          hasMore: result.hasMore,
        })
      }).catch(() => {
        if (controller.signal.aborted) return
        setRemoteSearch({
          query: normalizedQuery,
          status: 'error',
          items: [],
          hasMore: false,
        })
      })
    }, SEARCH_DEBOUNCE_MS)
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [normalizedQuery, searchSessions])

  return {
    query,
    setQuery,
    normalizedQuery,
    searchExpanded,
    changeSearchExpanded,
    searchSpacingMotionEnabled,
    searchRoot,
    searchInput,
    focusSearch,
    remoteSearch,
    revealSessionId,
    acknowledgeSessionReveal,
    openSearchResult,
  }
}

/** Flat search body: local metadata matches plus the current Host result page. */
export function SearchResults({
  list,
  useSessionStatus,
  open,
  unarchiveSession,
  workspaces,
  archivedSessionIds,
  archivedFilter,
  query,
  remote,
  resultLimit,
  usePanelInfo,
  useSessionAccess,
  t,
}: Pick<WorkspaceBrowserProps, 'useSessionStatus' | 'open' | 't' | 'usePanelInfo' | 'useSessionAccess'> & {
  list: SessionListState
  workspaces: readonly WorkspaceView[]
  archivedSessionIds: readonly SessionNode['id'][]
  /** Search matches follow the archived filter selected for the list. */
  archivedFilter: ArchivedFilter
  /** Remove a Session from the registry-global archived set (the results' restore button). */
  unarchiveSession: WorkspaceBrowserProps['unarchiveSession']
  query: string
  remote: RemoteSearchState
  resultLimit: number
}) {
  const panelActive = usePanelInfo(info => info.activePanelId !== null)
  const statuses = useSessionStatus(s => s)
  const currentRemote = remote.query === query
    ? remote
    : { query, status: 'loading' as const, items: [], hasMore: false }
  // The Session list republishes while replies run; each republish updates the
  // previous index so unchanged titles, labels, and ids keep their preparation.
  const [built, setBuilt] = useState(() => ({
    list, workspaces, archivedSessionIds, archivedFilter,
    index: sessionSearchIndex(list, workspaces, archivedSessionIds, archivedFilter),
  }))
  let index = built.index
  if (built.list !== list || built.workspaces !== workspaces
    || built.archivedSessionIds !== archivedSessionIds || built.archivedFilter !== archivedFilter) {
    index = sessionSearchIndex(list, workspaces, archivedSessionIds, archivedFilter, built.index)
    setBuilt({ list, workspaces, archivedSessionIds, archivedFilter, index })
  }
  const results = useMemo(
    () => deriveSearchResults(
      list,
      workspaces,
      query,
      archivedSessionIds,
      archivedFilter,
      statuses,
      currentRemote,
      resultLimit,
      index,
    ),
    [list, workspaces, query, archivedSessionIds, archivedFilter, statuses, currentRemote, resultLimit, index],
  )
  const pending = currentRemote.status === 'loading'
  const currentId = panelActive
    ? undefined
    : currentRowSessionId(list)
  // The search results' restore button; the row actions own the rest of the
  // Session verbs as slot entries.
  const onSessionUnarchive = useCallback((sessionId: SessionNode['id']) => {
    unarchiveSession(sessionId).catch((reason: unknown) => {
      console.warn('session unarchive rejected:', reason)
    })
  }, [unarchiveSession])

  return (
    <div className={clsx(css.treeBody, css.wide)}>
      <div className={css.list}>
        <div className={css.searchTree} role="tree" aria-label={t('search.results.aria')}>
          {results.items.map(result => (
            <SearchResultItem
              key={result.id}
              result={result}
              currentId={currentId}
              onOpen={open}
              onUnarchive={onSessionUnarchive}
              useSessionAccess={useSessionAccess}
              t={t}
            />
          ))}
        </div>
        {pending && (
          /* Two skeleton rows on an empty list, one when local matches already
             show and only the content hits are outstanding. */
          <div role="status" aria-label={t('search.pending')}>
            {(results.items.length === 0 ? [0, 1] : [0]).map(i => (
              <div key={i} className={css.skeletonRow} aria-hidden="true">
                <span className={css.skeletonDot} />
                <span className={css.skeletonBars}>
                  <span className={css.skeletonBar} />
                  <span className={clsx(css.skeletonBar, css.skeletonBarWide)} />
                </span>
              </div>
            ))}
          </div>
        )}
        {!pending && results.items.length === 0 && (
          <div className={css.empty}>{t('search.noMatches')}</div>
        )}
        {results.hasMore && (
          <div className={css.searchStatus}>
            {t('search.hasMore', { n: resultLimit })}
          </div>
        )}
      </div>
    </div>
  )
}

/**
 * 列表就绪门（I3）：宿主会话基线 与 轨迹清单基线 都到齐才出列表；未到齐给骨架行，
 * ⛔ 不出「先按会话渲染、轨迹到了再换脸」的那一帧（`ready` 前的门在 `WorkspaceBrowser` 里）。
 * @param props.t - the browser root's locale seat.
 * @returns three skeleton rows in the list body.
 */
export function SessionListSkeleton({ t }: { t: WorkspaceBrowserProps['t'] }) {
  return (
    <div className={clsx(css.treeBody, css.wide)}>
      <div className={css.list} role="status" aria-label={t('section.sessions')}>
        {[0, 1, 2].map(i => (
          <div key={i} className={css.skeletonRow} aria-hidden="true">
            <span className={css.skeletonDot} />
            <span className={css.skeletonBars}>
              <span className={css.skeletonBar} />
              <span className={clsx(css.skeletonBar, css.skeletonBarWide)} />
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}
