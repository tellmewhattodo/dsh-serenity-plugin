/**
 * DSH 0.4.0-rc.1 工作区主目录形状适配（续 769 缺陷：send-now / 活化 / 硬重建建的会话落「未分组」）
 *
 * 形状漂移：`Workspace` 记录在 0.4.0 起**没有 `path`**（目录在 `defaultEnvironmentId` →
 * `workspaceRegistry.environments.mainDirectory(id)`）。旧实现只读 `ws.path` ⇒ 处处理 undefined
 * ⇒ `findWorkspaceByPath` 恒 undefined ⇒ send-now 走 `{ cwd }` 分支且补挂也找不到工作区。
 */
import { describe, expect, it, vi } from 'vitest'
import { withTempCcc } from './helpers/temp-dir.js'
import { useTempDshHome } from './helpers/env-isolation.js'
import { workspaceDirectoryOf, type HostWorkspaceRegistryLike } from '../src/host/workspace-path.js'
import { listCccs } from '../src/kernel/ccc-roots.js'
import { pathOfWorkspaceId } from '../src/surface/http.js'
import { registerWakeScheduler, repairCarrierWorkspaceAttach, sendToCognitiveTrajectory, __resetCarrierWorkspaceRepairForTest, __resetWakeSchedulerStateForTest } from '../src/wake/scheduler.js'
import { __setSimpleSourceForTest, defaultSimpleSettings } from '../src/surface/settings.js'

const DIR_NAME = '2026-09-13--S999--workspace-path-target'

/** 0.4.0 形态注册表：行无 path，目录从 environments.mainDirectory 读 */
function registry040(
  dir: string,
  opts: { sessionIds?: string[]; onAttach?: (sid: string) => void } = {},
): HostWorkspaceRegistryLike {
  const row = {
    id: 'ws-040',
    defaultEnvironmentId: 'env-040',
    sessionIds: opts.sessionIds ?? [],
    attachSession: async (sid: string) => { opts.onAttach?.(sid) },
  }
  return {
    list: () => [row],
    get: (wid: string) => (wid === 'ws-040' ? row : undefined),
    environments: { mainDirectory: (eid: string) => (eid === 'env-040' ? dir : '') },
  }
}

describe('workspaceDirectoryOf（两代工作区行形状）', () => {
  it('0.3.x：有 path 就直接用（不需要 environments）', () => {
    expect(workspaceDirectoryOf(undefined, { path: '/a/ccc' })).toBe('/a/ccc')
  })

  it('0.4.0：无 path，走 defaultEnvironmentId → environments.mainDirectory', () => {
    const reg = registry040('/b/ccc')
    const row = reg.list!()[0]
    expect(workspaceDirectoryOf(reg, row)).toBe('/b/ccc')
  })

  it('path 与 environments 同时在 ⇒ path 优先', () => {
    const reg = registry040('/from-env')
    expect(workspaceDirectoryOf(reg, { path: '/from-path', defaultEnvironmentId: 'env-040' })).toBe('/from-path')
  })

  it('两种形状都给不出 ⇒ undefined（不抛、不猜）', () => {
    expect(workspaceDirectoryOf(undefined, {})).toBeUndefined()
    expect(workspaceDirectoryOf(undefined, { defaultEnvironmentId: 'env-040' })).toBeUndefined()
    expect(workspaceDirectoryOf({}, { defaultEnvironmentId: 'env-040' })).toBeUndefined()
    expect(workspaceDirectoryOf({ environments: {} }, { defaultEnvironmentId: 'env-040' })).toBeUndefined()
    expect(workspaceDirectoryOf(registry040('/x'), { path: '', defaultEnvironmentId: '' })).toBeUndefined()
    expect(workspaceDirectoryOf(undefined, undefined)).toBeUndefined()
  })

  it('mainDirectory 抛错或返回空串 ⇒ undefined（读不到不猜）', () => {
    const boom: HostWorkspaceRegistryLike = { environments: { mainDirectory: () => { throw new Error('ENVIRONMENT_UNKNOWN') } } }
    expect(workspaceDirectoryOf(boom, { defaultEnvironmentId: 'env-x' })).toBeUndefined()
    expect(workspaceDirectoryOf({ environments: { mainDirectory: () => '' } }, { defaultEnvironmentId: 'env-x' })).toBeUndefined()
  })
})

describe('调用点：0.4.0 形态工作区行不再被当不存在', () => {
  it('listCccs：workspaceRegistry 层经 environments 读出 CCC 根并上溯命中 .serenity', async () => {
    await withTempCcc(async (t) => {
      const ctx = { get: (name: string) => (name === 'workspaceRegistry' ? registry040(t.join('sub')) : undefined) }
      const cccs = await listCccs(ctx as never)
      expect(cccs.map((c) => c.root)).toEqual([t.path])
    })
  })

  it('pathOfWorkspaceId：按 id 查到工作区并返回其主目录', async () => {
    await withTempCcc(async (t) => {
      const ctx = { get: (name: string) => (name === 'workspaceRegistry' ? registry040(t.path) : undefined) }
      expect(pathOfWorkspaceId(ctx as never, 'ws-040')).toBe(t.path)
    })
  })

  it('🔴 send-now 首次激活：0.4.0 形态 ⇒ 仍走 workspaceId 分支（= 宿主自己挂工作区，不落未分组）', async () => {
    const dshHome = useTempDshHome()
    try {
      await withTempCcc(async (t) => {
        const root = t.path
        t.write(`AGENT_SESSIONS/${DIR_NAME}/SESSION.md`, '# SESSION\n')

        let created: { cwd?: string; workspaceId?: string } | null = null
        const madeAgent = { followup: () => {}, steer: () => {} }
        const ctx = {
          agents: { get: () => undefined },
          get: (name: string) => {
            if (name === 'sessionController') {
              return {
                create: async (req: { cwd?: string; workspaceId?: string }) => { created = req; return { sessionId: 'sess-040' } },
                resolveAgent: async () => ({ agent: madeAgent }),
              }
            }
            if (name === 'workspaceRegistry') return registry040(root)
            return undefined
          },
        }
        const res = await sendToCognitiveTrajectory(ctx as never, root, DIR_NAME, '给从未激活的轨迹', 'S142')
        expect(res.ok).toBe(true)
        expect(created).toEqual({ workspaceId: 'ws-040' })
      })
    } finally {
      dshHome.restore()
    }
  })
})

/** 临时 DSH_HOME 隔离（探针判活看 <DSH_HOME>/sessions；绝不读本机真实会话） */
async function inTempDsh<T>(fn: () => Promise<T>): Promise<T> {
  const home = useTempDshHome()
  // 判活探针对「sessions root 不存在」是保守 true（fail-closed）⇒ 先造出它，让判据只看真日志
  home.sessions('probe', 'probe')
  try {
    return await fn()
  } finally {
    home.restore()
  }
}

describe('补挂存量：repairCarrierWorkspaceAttach（续 769 存量修复）', () => {
  /** 造一条有绑定文件的轨迹目录 */
  function carrier(t: { write: (rel: string, content: string) => string }, dirName: string, sessionId: string): void {
    t.write(`AGENT_SESSIONS/${dirName}/SESSION.md`, '# SESSION\n')
    t.write(`AGENT_SESSIONS/${dirName}/current.dsh_session_bind`, JSON.stringify({ sessionId, at: 1, action: 'activate' }))
  }

  it('🔴 未进任何工作区的存活载体会话 ⇒ 挂进该 CCC 的工作区（回收未分组存量）', async () => {
    await inTempDsh(async () => {
      await withTempCcc(async (t) => {
        carrier(t, DIR_NAME, 'sess-orphan')
        const attached: string[] = []
        const ctx = {
          agents: { get: (id: string) => (id === 'sess-orphan' ? {} : undefined) },
          get: (name: string) =>
            name === 'workspaceRegistry' ? registry040(t.path, { onAttach: (sid) => attached.push(sid) }) : undefined,
        }
        const log = await repairCarrierWorkspaceAttach(ctx as never, t.path)
        expect(attached).toEqual(['sess-orphan'])
        expect(log.join('\n')).toContain('sess-orphan')
      })
    })
  })

  it('已在该工作区记账 ⇒ 不重复 attach（幂等）', async () => {
    await inTempDsh(async () => {
      await withTempCcc(async (t) => {
        carrier(t, DIR_NAME, 'sess-in')
        const attached: string[] = []
        const ctx = {
          agents: { get: (id: string) => (id === 'sess-in' ? {} : undefined) },
          get: (name: string) =>
            name === 'workspaceRegistry'
              ? registry040(t.path, { sessionIds: ['sess-in'], onAttach: (sid) => attached.push(sid) })
              : undefined,
        }
        const log = await repairCarrierWorkspaceAttach(ctx as never, t.path)
        expect(attached).toEqual([])
        expect(log).toEqual([])
      })
    })
  })

  it('不在活（无 agent、无日志）的载体 ⇒ 不 attach、不留日志（不刷噪）', async () => {
    await inTempDsh(async () => {
      await withTempCcc(async (t) => {
        carrier(t, DIR_NAME, 'sess-dead')
        const attached: string[] = []
        const ctx = {
          agents: { get: () => undefined },
          get: (name: string) =>
            name === 'workspaceRegistry' ? registry040(t.path, { onAttach: (sid) => attached.push(sid) }) : undefined,
        }
        const log = await repairCarrierWorkspaceAttach(ctx as never, t.path)
        expect(attached).toEqual([])
        expect(log).toEqual([])
      })
    })
  })

  it('attachSession 抛错 ⇒ 写日志不抛（单条失败不连累 tick）', async () => {
    await inTempDsh(async () => {
      await withTempCcc(async (t) => {
        carrier(t, DIR_NAME, 'sess-boom')
        const ctx = {
          agents: { get: (id: string) => (id === 'sess-boom' ? {} : undefined) },
          get: (name: string) => {
            if (name !== 'workspaceRegistry') return undefined
            const reg = registry040(t.path)
            const row = reg.list!()[0] as { attachSession: (sid: string) => Promise<void> }
            row.attachSession = async () => { throw new Error('WorkspaceSessionOwnedError') }
            return reg
          },
        }
        const log = await repairCarrierWorkspaceAttach(ctx as never, t.path)
        expect(log.join('\n')).toContain('补挂失败')
        expect(log.join('\n')).toContain('WorkspaceSessionOwnedError')
      })
    })
  })

  it('workspaceRegistry 缺席 ⇒ 空日志（不抛）', async () => {
    await withTempCcc(async (t) => {
      const log = await repairCarrierWorkspaceAttach({ agents: { get: () => undefined }, get: () => undefined } as never, t.path)
      expect(log).toEqual([])
    })
  })

  it('同一个根只扫一遍（一次性修复：第二次调用直接空日志，不再 attach）', async () => {
    await inTempDsh(async () => {
      await withTempCcc(async (t) => {
        carrier(t, DIR_NAME, 'sess-once')
        const attached: string[] = []
        const ctx = {
          agents: { get: (id: string) => (id === 'sess-once' ? {} : undefined) },
          get: (name: string) =>
            name === 'workspaceRegistry' ? registry040(t.path, { onAttach: (sid) => attached.push(sid) }) : undefined,
        }
        await repairCarrierWorkspaceAttach(ctx as never, t.path)
        expect(attached).toEqual(['sess-once'])
        // 第二次调用：根已标记 ⇒ 直接返回，不再 attach（即使给它一个新绑定）
        const again = await repairCarrierWorkspaceAttach(ctx as never, t.path)
        expect(again).toEqual([])
        expect(attached).toEqual(['sess-once'])
      })
    })
  })

  it('有失败 ⇒ 不标记该根，下次再试', async () => {
    await inTempDsh(async () => {
      await withTempCcc(async (t) => {
        carrier(t, DIR_NAME, 'sess-retry')
        const attached: string[] = []
        let fail = true
        const registry = registry040(t.path)
        const row = registry.list!()[0] as { attachSession: (sid: string) => Promise<void> }
        row.attachSession = async (sid: string) => {
          if (fail) throw new Error('transient')
          attached.push(sid)
        }
        const ctx = {
          agents: { get: (id: string) => (id === 'sess-retry' ? {} : undefined) },
          get: (name: string) => (name === 'workspaceRegistry' ? registry : undefined),
        }
        const log1 = await repairCarrierWorkspaceAttach(ctx as never, t.path)
        expect(log1.join('\n')).toContain('补挂失败')
        expect(attached).toEqual([])
        // 第二次：恢复成功 ⇒ 根未被标记 ⇒ 仍会再试并成功
        fail = false
        await repairCarrierWorkspaceAttach(ctx as never, t.path)
        expect(attached).toEqual(['sess-retry'])
      })
    })
  })

  it('🔴 tick 调用点：注册调度器后的第一拍就把未挂载体会话补挂回工作区', async () => {
    const interval = vi.spyOn(global, 'setInterval').mockImplementation((() => ({ unref: () => undefined }) as unknown as ReturnType<typeof setInterval>) as typeof setInterval)
    vi.spyOn(global, 'clearInterval').mockImplementation(() => undefined)
    __resetWakeSchedulerStateForTest()
    __resetCarrierWorkspaceRepairForTest()
    __setSimpleSourceForTest(() => defaultSimpleSettings())
    try {
      await inTempDsh(async () => {
        await withTempCcc(async (t) => {
          carrier(t, DIR_NAME, 'sess-tick')
          const attached: string[] = []
          const ctx = {
            agents: { get: (id: string) => (id === 'sess-tick' ? {} : undefined) },
            sessions: { list: () => [] },
            get: (name: string) =>
              name === 'workspaceRegistry' ? registry040(t.path, { onAttach: (sid) => attached.push(sid) }) : undefined,
            on: () => undefined,
            effect: (cb: () => () => void) => { cb() },
          }
          registerWakeScheduler(ctx as never)
          await new Promise((r) => setTimeout(r, 40))
          expect(attached).toEqual(['sess-tick'])
        })
      })
    } finally {
      __resetCarrierWorkspaceRepairForTest()
      __resetWakeSchedulerStateForTest()
      __setSimpleSourceForTest(null)
      interval.mockRestore()
      vi.restoreAllMocks()
    }
  })
})
