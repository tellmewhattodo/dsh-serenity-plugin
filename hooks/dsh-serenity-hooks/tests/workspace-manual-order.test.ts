/**
 * workspace-manual-order.test.ts — 「手动排序」下新会话的位置（2026-12-17，owner 报「rebuild 换载体后排最后」）
 *
 * 根因：换代/重建会建出一条**新 session id**，它不在浏览器已保存的手动顺序里。
 * 旧规则把「不在清单里的新成员」按 recency 追加在已保存块**之后** ⇒ 刚换的载体沉到末尾。
 * 新规则：新成员按 recency 排在置顶块之后、**已保存块之前**。
 */
import { describe, it, expect } from 'vitest'
import type { SessionListState } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { reconcileManualOrder } from '../src/client/workspace/tree.js'

function summaries(entries: ReadonlyArray<readonly [string, number]>): SessionListState['byId'] {
  const byId: Record<string, unknown> = {}
  for (const [id, updatedAt] of entries) {
    byId[id] = { id, displayTitle: id, updatedAt, running: false, blank: false }
  }
  return byId as unknown as SessionListState['byId']
}

const ids = (values: string[]): SessionId[] => values as unknown as SessionId[]

describe('reconcileManualOrder —— 新会话排在已保存块之前', () => {
  it('🔴 不在已保存顺序里的新会话按最近更新倒序排在最前（变异：改回追加末尾 ⇒ 本用例红）', () => {
    const byId = summaries([['old1', 300], ['old2', 100], ['new1', 500], ['new2', 400]])
    const out = reconcileManualOrder(
      ids(['old1', 'old2', 'new1', 'new2']),
      ['old2', 'old1'],
      byId,
      { pinnedSessionIds: [], archivedSessionIds: [] },
    )
    expect(out).toEqual(['new1', 'new2', 'old2', 'old1'])
  })

  it('负控：没有新成员 ⇒ 与已保存顺序逐字一致（没有把整表重排）', () => {
    const byId = summaries([['old1', 300], ['old2', 100]])
    const out = reconcileManualOrder(
      ids(['old1', 'old2']),
      ['old2', 'old1'],
      byId,
      { pinnedSessionIds: [], archivedSessionIds: [] },
    )
    expect(out).toEqual(['old2', 'old1'])
  })

  it('归档成员仍落在最末（不参与新成员前置）', () => {
    const byId = summaries([['old1', 300], ['old2', 100], ['new1', 500], ['arch1', 900]])
    const out = reconcileManualOrder(
      ids(['old1', 'old2', 'new1', 'arch1']),
      ['old2', 'old1'],
      byId,
      { pinnedSessionIds: [], archivedSessionIds: ids(['arch1']) },
    )
    expect(out).toEqual(['new1', 'old2', 'old1', 'arch1'])
  })
})
