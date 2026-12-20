import { describe, expect, it } from 'vitest'
import {
  isSubagentOwnershipError,
  resolveSubagentRootId,
  type SessionHeaderLike,
} from '../../src/trajectory/subagent-recovery.js'

function readerOf(map: Record<string, SessionHeaderLike | null>) {
  return async (id: string): Promise<SessionHeaderLike | null> => map[id] ?? null
}

describe('trajectory/subagent-recovery: 找子智能体树根', () => {
  it('child → parent → root：返回第一个非 subagent 祖先的 id', async () => {
    const read = readerOf({
      child: { id: 'child', origin: 'subagent', parentSession: 'mid' },
      mid: { id: 'mid', origin: 'subagent', parentSession: 'root' },
      root: { id: 'root' },
    })
    await expect(resolveSubagentRootId('child', read)).resolves.toBe('root')
  })

  it('起点本身不是 subagent ⇒ null', async () => {
    const read = readerOf({ root: { id: 'root' } })
    await expect(resolveSubagentRootId('root', read)).resolves.toBeNull()
  })

  it('链断（读不到父头）或父 id 缺失 ⇒ null', async () => {
    await expect(resolveSubagentRootId('child', readerOf({
      child: { id: 'child', origin: 'subagent', parentSession: 'missing' },
    }))).resolves.toBeNull()
    await expect(resolveSubagentRootId('child', readerOf({
      child: { id: 'child', origin: 'subagent' },
    }))).resolves.toBeNull()
  })

  it('成环 ⇒ null（不死循环）', async () => {
    await expect(resolveSubagentRootId('a', readerOf({
      a: { id: 'a', origin: 'subagent', parentSession: 'b' },
      b: { id: 'b', origin: 'subagent', parentSession: 'a' },
    }))).resolves.toBeNull()
  })

  it('isSubagentOwnershipError 认出宿主 sessionController 的拒绝（含对象/Error 两形态）', () => {
    expect(isSubagentOwnershipError(new Error('session "s1" is owned by subagent routing'))).toBe(true)
    expect(isSubagentOwnershipError({ message: 'session "s1" is owned by subagent routing' })).toBe(true)
    expect(isSubagentOwnershipError('普通错误')).toBe(false)
    expect(isSubagentOwnershipError(undefined)).toBe(false)
  })
})
