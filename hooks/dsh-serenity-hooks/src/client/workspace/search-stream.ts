/**
 * 0.4.0-rc.1 删除了 `ISessions.search`，只剩流式 `searchStream`。
 * 这里把流式帧聚合成 WorkspaceBrowser 仍在消费的 `{ items, hasMore }` 契约：
 * 合并所有 `matches` 帧，取 `done` 帧的 `hasMore`，索引不可用（available=false）时返回空集而非抛错。
 */
import type {
  SessionSearchFrame, SessionSearchItem, SessionSearchStreamRequest,
} from '@deepseek-ai/dsh-api-session-controller/client'

export interface AggregatedSessionSearch {
  items: readonly SessionSearchItem[]
  hasMore: boolean
}

/** 旧 `sessions.search` 不按归档集合过滤，故这里显式 `archived: 'include'`。 */
export function sessionSearchStreamRequest(query: string): SessionSearchStreamRequest {
  return { query, archived: 'include' }
}

export async function collectSessionSearch(frames: AsyncIterable<SessionSearchFrame>): Promise<AggregatedSessionSearch> {
  const items: SessionSearchItem[] = []
  let hasMore = false
  for await (const frame of frames) {
    if (frame.type === 'matches') {
      items.push(...frame.items)
      continue
    }
    if (!frame.available) return { items: [], hasMore: false }
    hasMore = frame.hasMore
    break
  }
  return { items, hasMore }
}
