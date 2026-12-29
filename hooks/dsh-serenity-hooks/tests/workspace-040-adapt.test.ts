/**
 * DSH 0.4.0-rc.1 适配判据（M1–M5）：
 *  ① M1–M3：searchStream 流式帧聚合（items 合并 / hasMore 取 done / available=false 空集）
 *     ＋ 请求带 `archived:'include'`（旧 search 不看归档集合）＋ 行目录读列表投影（listedWorkingDirectory）。
 *  ② M4：MessageSourceMap 声明合并目标在 `@deepseek-ai/dsh-llm/types`。
 *  ③ M5：Cordis 关联服务键名用冒号（remote:directoryPicker / uiSession:sessionStatus /
 *     remote:serenityTrajectory / connection:authentication），旧点号键不再出现。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type {
  SessionListState, SessionSearchFrame, SessionSearchItem,
} from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { collectSessionSearch, sessionSearchStreamRequest } from '../src/client/workspace/search-stream.js'
import { deriveFlat } from '../src/client/workspace/tree.js'
import { HOST_SERVICES } from '../src/host/contract.js'

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'src')

function item(id: string, snippet = `snippet ${id}`): SessionSearchItem {
  return { sessionId: id as SessionId, field: 'prompt', snippet, highlights: [] }
}

async function* frames(...list: SessionSearchFrame[]): AsyncIterable<SessionSearchFrame> {
  for (const f of list) yield f
}

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')
}

describe('M2：searchStream → 聚合 { items, hasMore }', () => {
  it('合并多个 matches 帧，hasMore 取 done 帧', async () => {
    const got = await collectSessionSearch(frames(
      { type: 'matches', items: [item('s1'), item('s2')] },
      { type: 'matches', items: [item('s3')] },
      { type: 'done', hasMore: true, available: true, complete: true },
    ))
    expect(got.items.map((i) => i.sessionId)).toEqual(['s1', 's2', 's3'])
    expect(got.hasMore).toBe(true)
  })

  it('🔴 done.available=false ⇒ 空集且不抛错（索引不可用不是错误）', async () => {
    const got = await collectSessionSearch(frames(
      { type: 'done', hasMore: false, available: false, complete: true },
    ))
    expect(got).toEqual({ items: [], hasMore: false })
    // 变异：去掉 available 分支而直接取 hasMore/保留 items 时，这里若带 matches 也会漏出来
    const got2 = await collectSessionSearch(frames(
      { type: 'matches', items: [item('s1')] },
      { type: 'done', hasMore: true, available: false, complete: true },
    ))
    expect(got2).toEqual({ items: [], hasMore: false })
  })

  it('done.hasMore=false 正常返回（负控：不是恒 true）', async () => {
    const got = await collectSessionSearch(frames(
      { type: 'matches', items: [item('s1')] },
      { type: 'done', hasMore: false, available: true, complete: true },
    ))
    expect(got.hasMore).toBe(false)
  })

  it('流抛错时原样传播（搜索面板走 error 状态）', async () => {
    const bad: AsyncIterable<SessionSearchFrame> = {
      async *[Symbol.asyncIterator]() {
        yield { type: 'matches', items: [item('s1')] }
        throw new Error('gateway failure')
      },
    }
    await expect(collectSessionSearch(bad)).rejects.toThrow('gateway failure')
  })

  it('🔴 请求显式带 archived:\'include\'（旧 search 不按归档过滤；变异：去掉该字段 → 红）', () => {
    expect(sessionSearchStreamRequest('hello')).toEqual({ query: 'hello', archived: 'include' })
  })

  it('index.ts 的 searchSessions 走 searchStream 聚合，不再调用已删除的 sessions.search', () => {
    const code = stripComments(readFileSync(join(SRC_DIR, 'client', 'workspace', 'index.ts'), 'utf-8'))
    expect(code).toContain('collectSessionSearch(sessions.searchStream(sessionSearchStreamRequest(query), signal))')
    expect(code).not.toMatch(/\bsessions\.search\(/)
  })
})

function listWith(rows: Array<{ id: string; cwd?: string; projectionValues?: Record<string, unknown> }>): SessionListState {
  const byId: Record<string, unknown> = {}
  for (const r of rows) {
    byId[r.id] = {
      id: r.id,
      displayTitle: r.id,
      updatedAt: 100,
      running: false,
      blank: false,
      retainedBy: { mainView: 0 },
      ...(r.cwd === undefined ? {} : { cwd: r.cwd }),
      ...(r.projectionValues === undefined ? {} : { projectionValues: r.projectionValues }),
    }
  }
  return { phase: 'ready', ids: rows.map((r) => r.id), byId, projectionsBySession: {} } as unknown as SessionListState
}

describe('M3：行目录取列表投影（listedWorkingDirectory 语义）', () => {
  const state = { pinnedSessionIds: [], archivedSessionIds: [], archivedFilter: 'default' as const }
  const flat = (list: SessionListState) =>
    deriveFlat(list, list.ids, state, new Map()).map((n) => ({ id: n.id, cwd: n.cwd }))

  it('🔴 投影里的 workingDirectory 优先于行 cwd（变异：换回只看 cwd → 红）', () => {
    const list = listWith([
      { id: 's1', cwd: '/header/dir', projectionValues: { workingDirectory: '/projected/dir' } },
    ])
    expect(flat(list)).toEqual([{ id: 's1', cwd: '/projected/dir' }])
  })

  it('无投影时回落行 cwd；两处都无则节点不带 cwd', () => {
    const list = listWith([
      { id: 's1', cwd: '/header/dir' },
      { id: 's2' },
    ])
    expect(flat(list)).toEqual([
      { id: 's1', cwd: '/header/dir' },
      { id: 's2', cwd: undefined },
    ])
  })
})

describe('M4：LLM 映射表声明合并在 @deepseek-ai/dsh-llm/types', () => {
  it('declare module 目标为 /types，且不再挂根入口（变异：改回根 → 红）', () => {
    const code = stripComments(readFileSync(join(SRC_DIR, 'kernel', 'message-source.ts'), 'utf-8'))
    expect(code).toContain("declare module '@deepseek-ai/dsh-llm/types'")
    expect(code).not.toContain("declare module '@deepseek-ai/dsh-llm'")
    expect(code).toContain("from '@deepseek-ai/dsh-llm/types'")
  })
})

describe('M5：Cordis 关联服务键名用冒号', () => {
  const files = [
    join(SRC_DIR, 'client', 'workspace', 'index.ts'),
    join(SRC_DIR, 'gateway', 'dsh-peer.ts'),
    join(SRC_DIR, 'host', 'contract.ts'),
  ].map((f) => stripComments(readFileSync(f, 'utf-8'))).join('\n')

  it('🔴 新冒号键在场（逐条点名）', () => {
    expect(files).toContain("'remote:directoryPicker'")
    expect(files).toContain("'uiSession:sessionStatus'")
    expect(files).toContain("'remote:serenityTrajectory'")
    expect(files).toContain("'connection:authentication'")
  })

  it('🔴 旧点号键字面量不再出现（变异：只改回一处 → 红）', () => {
    expect(files).not.toContain("'remote.directoryPicker'")
    expect(files).not.toContain("'uiSession.sessionStatus'")
    expect(files).not.toContain("'remote.serenityTrajectory'")
    expect(files).not.toContain("'connection.authentication'")
  })

  it('契约表登记的 connection:authentication 与其 id 一致', () => {
    const entry = HOST_SERVICES.find((s) => s.name === 'connection:authentication')
    expect(entry?.id).toBe('connection:authentication')
    expect(entry?.members.map((m) => m.name)).toContain('register')
  })
})
