/**
 * DSH 0.4.0-rc.1 工作区主目录形状适配（续 769 缺陷：send-now / 活化 / 硬重建建的会话落「未分组」）
 *
 * 形状漂移：`Workspace` 记录在 0.4.0 起**没有 `path`**（目录在 `defaultEnvironmentId` →
 * `workspaceRegistry.environments.mainDirectory(id)`）。旧实现只读 `ws.path` ⇒ 处处理 undefined
 * ⇒ `findWorkspaceByPath` 恒 undefined ⇒ send-now 走 `{ cwd }` 分支且补挂也找不到工作区。
 */
import { describe, expect, it } from 'vitest'
import { withTempCcc } from './helpers/temp-dir.js'
import { useTempDshHome } from './helpers/env-isolation.js'
import { workspaceDirectoryOf, type HostWorkspaceRegistryLike } from '../src/host/workspace-path.js'
import { listCccs } from '../src/kernel/ccc-roots.js'
import { pathOfWorkspaceId } from '../src/surface/http.js'
import { sendToCognitiveTrajectory } from '../src/wake/scheduler.js'

const DIR_NAME = '2026-09-13--S999--workspace-path-target'

/** 0.4.0 形态注册表：行无 path，目录从 environments.mainDirectory 读 */
function registry040(dir: string, id = 'ws-040'): HostWorkspaceRegistryLike {
  const row = { id, defaultEnvironmentId: 'env-040', sessionIds: [], attachSession: async () => {} }
  return {
    list: () => [row],
    get: (wid: string) => (wid === id ? row : undefined),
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
