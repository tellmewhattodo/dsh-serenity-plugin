import { describe, it, expect } from 'vitest'
import { join } from 'node:path'
import { withTempCcc, type TempDir } from './helpers/temp-dir.js'
import {
  normalizeHostToolAllocation,
  hostToolAllocationAllows,
  hostToolAllocationDenyNames,
  type HostToolAllocationScope,
} from '../src/trajectory/policy/rules.js'
import { decideGuard, computeVisibilitySources, syncToolVisibility } from '../src/seams/guards.js'
import { forgetToolVisibility, getToolVisibilityDiagnostics } from '../src/seams/tool-visibility.js'

/**
 * 宿主级按轨迹分配（hostToolAllocation，owner 2026-12-18）回归钉。
 *
 * 它补的缺口：CCC 级 `toolAllocation` 只管本 CCC；别的 CCC（及非 CCC 会话）的
 * `.opencode/serenity.json` 没有那张表 ⇒ 第三方插件工具（如 computer_*）照常可见。
 * 宿主级表 = 同一语义（分配=独占），作用域 = 整台 dsh 宿主。
 */

const POLICY_RAW = {
  'home-serenity/desktop-operator': ['computer_click'],
}

function bindSession(t: TempDir, dirName: string, sessionId: string): void {
  t.write(join('AGENT_SESSIONS', dirName, 'SESSION.md'), `# SESSION: ${dirName}\n`)
  t.write(
    join('AGENT_SESSIONS', dirName, 'current.dsh_session_bind'),
    JSON.stringify({ sessionId, at: 1, action: 'activate' }),
  )
}

describe('hostToolAllocation：归一化', () => {
  it('限定 CCC 键与裸键都归一；非法条目跳过；工具去重排序', () => {
    const p = normalizeHostToolAllocation({
      'home-serenity/desktop-operator': ['computer_click', 'computer_click', ' computer_windows '],
      'desktop-operator': ['computer_click'],
      '': ['x'],
      bad: 'not-an-array',
      empty: [],
    })
    expect(p.rules).toHaveLength(2)
    expect(p.rules[0]).toMatchObject({ ccc: 'home-serenity', trajectory: 'desktop-operator' })
    expect(p.rules[1]).toMatchObject({ ccc: null, trajectory: 'desktop-operator' })
    expect(p.tools).toEqual(['computer_click', 'computer_windows'])
  })

  it('非对象输入 ⇒ 空表；缺省/空对象 ⇒ 空表（默认行为不变）', () => {
    for (const raw of [undefined, null, 'x', ['a'], 42, {}]) {
      const p = normalizeHostToolAllocation(raw)
      expect(p.rules).toEqual([])
      expect(p.tools).toEqual([])
    }
  })
})

describe('hostToolAllocation：纯判据', () => {
  const policy = normalizeHostToolAllocation(POLICY_RAW)

  it('表外工具不受影响（任何会话都允许）', () => {
    expect(hostToolAllocationAllows(policy, 'read', { cccName: 'tg-serenity', identifiers: ['x'] })).toBe(true)
  })

  it('表内工具：限定 CCC 名 + 轨迹标识同时命中才允许；别的 CCC / 别的轨迹 / 未绑定 / 非 CCC 全拒', () => {
    const scope = (cccName: string | null, identifiers: string[]): HostToolAllocationScope => ({ cccName, identifiers })
    expect(hostToolAllocationAllows(policy, 'computer_click', scope('home-serenity', ['desktop-operator']))).toBe(true)
    // 键写的是编码 ⇒ 只带目录名的 identifiers 不算命中（生产里两者都放进 identifiers）
    expect(hostToolAllocationAllows(policy, 'computer_click', scope('home-serenity', ['2026-12-17--desktop-operator--桌面操作']))).toBe(false)
    expect(hostToolAllocationAllows(policy, 'computer_click', scope('tg-serenity', ['desktop-operator']))).toBe(false)
    expect(hostToolAllocationAllows(policy, 'computer_click', scope('home-serenity', ['other-trajectory']))).toBe(false)
    expect(hostToolAllocationAllows(policy, 'computer_click', scope(null, []))).toBe(false)
  })

  it('裸键（无 CCC 限定）：任意 CCC 里命中该轨迹标识即可；deny 名单 = 表内全部工具', () => {
    const bare = normalizeHostToolAllocation({ 'desktop-operator': ['computer_click', 'computer_move'] })
    expect(hostToolAllocationAllows(bare, 'computer_move', { cccName: 'tg-serenity', identifiers: ['desktop-operator'] })).toBe(true)
    expect(hostToolAllocationAllows(bare, 'computer_move', { cccName: 'tg-serenity', identifiers: ['someone-else'] })).toBe(false)
    expect(hostToolAllocationDenyNames(bare, { cccName: 'tg-serenity', identifiers: [] }))
      .toEqual(['computer_click', 'computer_move'])
  })
})

describe('hostToolAllocation：调用面守卫（decideGuard 0c）', () => {
  const policy = normalizeHostToolAllocation(POLICY_RAW)
  const base = {
    root: '/ccc',
    toolName: 'computer_click',
    safeModeOn: false,
    blacklist: [],
    hostToolAllocation: policy,
    cccName: 'tg-serenity',
    trajectoryIdentifiers: ['desktop-operator'],
  }

  it('别的 CCC（限定 CCC 不匹配）⇒ deny，带 hostToolAllocation 字样', () => {
    const d = decideGuard(base)
    expect(d.kind).toBe('deny')
    expect(d.deny).toContain('hostToolAllocation')
  })

  it('限定 CCC + 轨迹命中 ⇒ allow；未绑定（identifiers 空）⇒ deny', () => {
    expect(decideGuard({ ...base, cccName: 'home-serenity' }).kind).toBe('allow')
    expect(decideGuard({ ...base, cccName: 'home-serenity', trajectoryIdentifiers: [] }).kind).toBe('deny')
  })

  it('没有宿主分配表 ⇒ 既有行为（不拦）', () => {
    expect(decideGuard({ ...base, hostToolAllocation: null }).kind).toBe('allow')
  })
})

describe('hostToolAllocation：可见性源（computeVisibilitySources）', () => {
  const policy = normalizeHostToolAllocation(POLICY_RAW)
  const sourceOf = (sid: string, root: string | null) =>
    computeVisibilitySources(sid, root, { hostToolAllocation: policy }).find((s) => s.id === 'hostToolAllocation')!

  it('非 CCC 会话 ⇒ 表内工具全部 deny（在非 CCC 早返回之前计算）', () => {
    expect([...sourceOf('s-any', null).deny]).toEqual(['computer_click'])
  })

  it('别的 CCC：即便绑定轨迹同名，限定 CCC 不匹配 ⇒ deny', async () => {
    await withTempCcc(async (t) => {
      t.write('.serenity', 'tg-serenity')
      bindSession(t, '2026-12-17--desktop-operator--桌面操作', 's-desk')
      expect([...sourceOf('s-desk', t.path).deny]).toEqual(['computer_click'])
    })
  })

  it('限定 CCC + 绑定轨迹命中 ⇒ 不 deny（正控）；同 CCC 未绑定会话 ⇒ 仍 deny', async () => {
    await withTempCcc(async (t) => {
      t.write('.serenity', 'home-serenity')
      bindSession(t, '2026-12-17--desktop-operator--桌面操作', 's-desk')
      expect([...sourceOf('s-desk', t.path).deny]).toEqual([])
      expect([...sourceOf('s-unbound', t.path).deny]).toEqual(['computer_click'])
    })
  })

  it('无宿主分配表 ⇒ 空 deny（不新增隐藏）', () => {
    const src = computeVisibilitySources('s-x', null).find((s) => s.id === 'hostToolAllocation')!
    expect([...src.deny]).toEqual([])
    expect(src.ok).toBe(true)
  })
})

describe('hostToolAllocation：syncToolVisibility 真发射', () => {
  it('另一 CCC 的会话：hostToolAllocation 的 deny 名进入 host restrict', async () => {
    const SESSION = 's-host-deny'
    await withTempCcc(async (t) => {
      const policy = normalizeHostToolAllocation(POLICY_RAW)
      t.write('.serenity', 'tg-serenity')
      t.mkdir(join('AGENT_SESSIONS', '2026-12-17--other--别的'))
      const calls: string[][] = []
      const agent = {
        session: { id: SESSION },
        ctx: {
          tools: {
            restrict: (opts: { deny: string[] }) => {
              calls.push([...opts.deny])
              return () => {}
            },
          },
        },
      } as never
      try {
        syncToolVisibility(agent, t.path, policy)
        expect(calls.length).toBe(1)
        expect(calls[0]).toContain('computer_click')
        // 诊断面必须读真实发射表（旧的 safeModeRestrictions 已无人写入 ⇒ 恒空）
         expect(getToolVisibilityDiagnostics().denyByKey[SESSION] ?? []).toContain('computer_click')
      } finally {
        forgetToolVisibility(SESSION)
      }
    })
  })
})
