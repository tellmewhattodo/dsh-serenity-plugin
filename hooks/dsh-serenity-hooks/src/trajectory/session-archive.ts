/**
 * trajectory/session-archive.ts — 归档轨迹时一并归档其载体会话（owner 2026-12-18）
 *
 * 轨迹行的「归档轨迹」是一次动作：目录移入 `_archived/`，绑定声明指向的载体会话也一并归档，
 * 避免界面先归档轨迹、再对回落成普通会话的行点一次「归档会话」。
 */
import { hostService } from '../host/access.js'

export type CarrierArchiveOutcome = 'archived' | 'already-archived' | 'unavailable' | 'failed'

export interface CarrierArchiveResult {
  outcome: CarrierArchiveOutcome
  detail?: string
}

/**
 * 归档轨迹的载体会话：调宿主 `workspaceRegistry.archiveSession`，再回读 `archivedSessionIds`
 * （调用 resolve 不等于归档成立，归档集包含该 id 才是）。不抛错，结果交给调用方表达。
 */
export async function archiveCarrierSession(ctx: unknown, sessionId: string): Promise<CarrierArchiveResult> {
  const reg = hostService<{
    archiveSession?: (id: string, opts?: { stopActivity?: boolean }) => Promise<void> | void
    archivedSessionIds?: readonly string[]
  }>(ctx, 'workspaceRegistry')
  if (reg === undefined || typeof reg.archiveSession !== 'function') {
    return { outcome: 'unavailable', detail: 'workspaceRegistry.archiveSession unavailable' }
  }
  if (Array.isArray(reg.archivedSessionIds) && reg.archivedSessionIds.includes(sessionId)) {
    return { outcome: 'already-archived' }
  }
  try {
    await reg.archiveSession(sessionId, { stopActivity: true })
  } catch (error) {
    return { outcome: 'failed', detail: String((error as Error)?.message ?? error) }
  }
  if (Array.isArray(reg.archivedSessionIds)) {
    return reg.archivedSessionIds.includes(sessionId)
      ? { outcome: 'archived' }
      : { outcome: 'failed', detail: 'archiveSession resolved but archivedSessionIds does not include the session' }
  }
  return { outcome: 'archived' }
}
