import { describe, it, expect } from 'vitest'
import { join } from 'node:path'
import { withTempCcc, type TempDir } from './helpers/temp-dir.js'
import { readToolAllocation } from '../src/kernel/ccc.js'
import { toolAllocationAllows, toolAllocationDenyNames } from '../src/trajectory/policy/rules.js'
import { decideGuard, computeVisibilitySources } from '../src/seams/guards.js'
import { validateToolAllocation, validateTrajectoryConstraint } from '../src/tools/trajectory-constraint-admin.js'

/**
 * 按轨迹分配工具（toolAllocation，owner 2026-12-17 令）回归钉。
 *
 * 语义：表内工具 = 分配/独占（只有列它的轨迹可见+可调；其它轨迹与未绑定会话一律隐藏+拒）；
 * 表外工具不受影响。两处判定必须同向：guard（调用面）与 visibility（schema 面）。
 */

const ALLOCATION = {
  'desktop-operator': ['computer_screenshot', 'computer_click'],
}

function writeConfig(t: TempDir, config: unknown): void {
  t.writeJSON(join('.opencode', 'serenity.json'), config)
}

/** 造一条轨迹 + 一条指向它的绑定声明（持久绑定 = 跨进程判据） */
function bindSession(t: TempDir, dirName: string, sessionId: string): void {
  const dir = t.mkdir(join('AGENT_SESSIONS', dirName))
  t.write(join('AGENT_SESSIONS', dirName, 'SESSION.md'), `# SESSION: ${dirName}\n`)
  t.write(
    join('AGENT_SESSIONS', dirName, 'current.dsh_session_bind'),
    JSON.stringify({ sessionId, at: 1, action: 'activate' }),
  )
  void dir
}

describe('toolAllocation：配置读取', () => {
  it('合法形态 → 归一成 工具名 → 轨迹标识集合', async () => {
    await withTempCcc(async (t) => {
      writeConfig(t, { toolAllocation: ALLOCATION })
      const map = readToolAllocation(t.path)
      expect([...map.get('computer_screenshot')!].sort()).toEqual(['desktop-operator'])
      expect(map.get('computer_click')).toEqual(new Set(['desktop-operator']))
      expect(map.has('computer_windows')).toBe(false)
    })
  })

  it('缺键 / 非法条目 ⇒ 跳过，不抛', async () => {
    await withTempCcc(async (t) => {
      writeConfig(t, {
        toolAllocation: {
          '': ['x'],
          'traj-a': 'not-an-array',
          'traj-b': ['computer_click', '', 42, null],
        },
      })
      const map = readToolAllocation(t.path)
      expect(map.has('x')).toBe(false)
      expect(map.get('computer_click')).toEqual(new Set(['traj-b']))
    })
  })

  it('没有配置文件 / 没有该键 ⇒ 空表（既有行为不变）', async () => {
    await withTempCcc(async (t) => {
      expect(readToolAllocation(t.path).size).toBe(0)
    })
  })
})

describe('toolAllocation：纯判据', () => {
  const map = new Map<string, Set<string>>([['computer_click', new Set(['desktop-operator'])]])
  it('表外工具 ⇒ 一律允许', () => {
    expect(toolAllocationAllows(map, 'read', [])).toBe(true)
    expect(toolAllocationDenyNames(map, [])).toEqual(['computer_click'])
  })
  it('表内工具：只有列它的轨迹标识允许；未绑定会话（空 identifiers）拒', () => {
    expect(toolAllocationAllows(map, 'computer_click', ['desktop-operator'])).toBe(true)
    expect(toolAllocationAllows(map, 'computer_click', ['other'])).toBe(false)
    expect(toolAllocationAllows(map, 'computer_click', [])).toBe(false)
  })
  it('无分配表 ⇒ 任何工具都允许、无 deny', () => {
    expect(toolAllocationAllows(null, 'computer_click', [])).toBe(true)
    expect(toolAllocationDenyNames(null, [])).toEqual([])
  })
})

describe('toolAllocation：调用面守卫（decideGuard）', () => {
  const allocation = new Map<string, Set<string>>([['computer_click', new Set(['desktop-operator'])]])
  const base = (over: Partial<Parameters<typeof decideGuard>[0]>) =>
    ({ root: '/ccc', toolName: 'computer_click', safeModeOn: false, blacklist: [], ...over })

  it('被分配到别的轨迹 ⇒ deny（带 toolAllocation 字样）', () => {
    const d = decideGuard(base({ toolAllocation: allocation, trajectoryIdentifiers: ['other-trajectory'] }))
    expect(d.kind).toBe('deny')
    expect(d.deny).toContain('toolAllocation')
  })

  it('被分配的轨迹 ⇒ allow', () => {
    expect(decideGuard(base({ toolAllocation: allocation, trajectoryIdentifiers: ['desktop-operator'] })).kind).toBe('allow')
  })

  it('未绑定轨迹（identifiers 缺省/空）⇒ deny（fail-closed）', () => {
    expect(decideGuard(base({ toolAllocation: allocation })).kind).toBe('deny')
    expect(decideGuard(base({ toolAllocation: allocation, trajectoryIdentifiers: [] })).kind).toBe('deny')
  })

  it('表外工具不受分配影响', () => {
    expect(decideGuard(base({ toolName: 'read', toolAllocation: allocation, trajectoryIdentifiers: ['other'] })).kind).toBe('allow')
  })

  it('没有分配表 ⇒ 既有行为：不拦', () => {
    expect(decideGuard(base({ toolAllocation: null, trajectoryIdentifiers: ['other'] })).kind).toBe('allow')
  })
})

describe('toolAllocation：可见性源（computeVisibilitySources.toolAllocation）', () => {
  it('被分配轨迹 ⇒ 不 deny；其它轨迹/未绑定会话 ⇒ deny 该工具；表外工具不出现', async () => {
    await withTempCcc(async (t) => {
      writeConfig(t, { toolAllocation: ALLOCATION })
      bindSession(t, '2026-12-17--desktop-operator--桌面操作', 's-desk')
      bindSession(t, '2026-12-16--other--别的', 's-other')

      const srcOf = (sid: string) =>
        computeVisibilitySources(sid, t.path).find((s) => s.id === 'toolAllocation')!
      expect([...srcOf('s-desk').deny]).toEqual([])
      expect([...srcOf('s-other').deny].sort()).toEqual(['computer_click', 'computer_screenshot'])
      expect([...srcOf('s-unbound').deny].sort()).toEqual(['computer_click', 'computer_screenshot'])
      // 正控：表外工具不进入 deny
      expect(srcOf('s-other').deny).not.toContain('computer_windows')
    })
  })

  it('配置改动即时生效（每次重读，不缓存）', async () => {
    await withTempCcc(async (t) => {
      bindSession(t, '2026-12-17--desktop-operator--桌面操作', 's-desk')
      writeConfig(t, { toolAllocation: ALLOCATION })
      const before = computeVisibilitySources('s-desk', t.path).find((s) => s.id === 'toolAllocation')!
      expect([...before.deny]).toEqual([])
      writeConfig(t, { toolAllocation: { 'another-trajectory': ['computer_screenshot', 'computer_click'] } })
      const after = computeVisibilitySources('s-desk', t.path).find((s) => s.id === 'toolAllocation')!
      expect([...after.deny].sort()).toEqual(['computer_click', 'computer_screenshot'])
    })
  })

  it('没有分配表 ⇒ 空 deny（不新增任何隐藏）', async () => {
    await withTempCcc(async (t) => {
      const src = computeVisibilitySources('s-x', t.path).find((s) => s.id === 'toolAllocation')!
      expect([...src.deny]).toEqual([])
      expect(src.ok).toBe(true)
    })
  })
})

describe('toolAllocation：配置自洽校验（admin config validate）', () => {
  it('合法分配且键匹配活跃轨迹 ⇒ ok', async () => {
    await withTempCcc(async (t) => {
      t.mkdir(join('AGENT_SESSIONS', '2026-12-17--desktop-operator--桌面操作'))
      t.write(join('AGENT_SESSIONS', '2026-12-17--desktop-operator--桌面操作', 'SESSION.md'), '# S\n')
      writeConfig(t, { toolAllocation: ALLOCATION })
      const r = validateToolAllocation(t.path)
      expect(r.ok).toBe(true)
      expect(r.issues).toEqual([])
      expect(r.allocation).toEqual({ 'desktop-operator': ['computer_screenshot', 'computer_click'] })
    })
  })

  it('键用目录名也认', async () => {
    await withTempCcc(async (t) => {
      const dir = '2026-12-17--desktop-operator--桌面操作'
      t.mkdir(join('AGENT_SESSIONS', dir))
      writeConfig(t, { toolAllocation: { [dir]: ['computer_click'] } })
      expect(validateToolAllocation(t.path).ok).toBe(true)
    })
  })

  it('键匹配不到任何活跃轨迹 ⇒ issue（fail-closed：该工具对所有人隐藏）', async () => {
    await withTempCcc(async (t) => {
      writeConfig(t, { toolAllocation: { 'no-such-trajectory': ['computer_click'] } })
      const r = validateToolAllocation(t.path)
      expect(r.ok).toBe(false)
      expect(r.issues.join('\n')).toContain('matches no active trajectory')
    })
  })

  it('形状非法：非对象 / 值不是数组 / 空键 / 非字符串项 / 空列表 各自点名', async () => {
    await withTempCcc(async (t) => {
      writeConfig(t, { toolAllocation: ['wrong'] })
      expect(validateToolAllocation(t.path).issues.join('\n')).toContain('must be an object')
    })
    await withTempCcc(async (t) => {
      t.mkdir(join('AGENT_SESSIONS', '2026-12-17--desktop-operator--桌面操作'))
      writeConfig(t, {
        toolAllocation: {
          '': ['x'],
          'desktop-operator': 'not-an-array',
        },
      })
      const text = validateToolAllocation(t.path).issues.join('\n')
      expect(text).toContain('empty trajectory key')
      expect(text).toContain('must be an array')
    })
    await withTempCcc(async (t) => {
      t.mkdir(join('AGENT_SESSIONS', '2026-12-17--desktop-operator--桌面操作'))
      writeConfig(t, { toolAllocation: { 'desktop-operator': ['computer_click', '', 42] } })
      const r = validateToolAllocation(t.path)
      expect(r.ok).toBe(false)
      expect(r.issues.join('\n')).toContain('non-string or empty tool name')
      expect(r.allocation['desktop-operator']).toEqual(['computer_click'])
    })
    await withTempCcc(async (t) => {
      t.mkdir(join('AGENT_SESSIONS', '2026-12-17--desktop-operator--桌面操作'))
      writeConfig(t, { toolAllocation: { 'desktop-operator': [] } })
      expect(validateToolAllocation(t.path).issues.join('\n')).toContain('is an empty list')
    })
  })

  it('validateTrajectoryConstraint 在零约束轨迹时也检查 toolAllocation（不因早退漏检）', async () => {
    await withTempCcc(async (t) => {
      writeConfig(t, { toolAllocation: { ghost: ['computer_click'] } })
      const r = validateTrajectoryConstraint(t.path) as { ok: boolean; issues: string[]; constraintCount: number }
      expect(r.constraintCount).toBe(0)
      expect(r.ok).toBe(false)
      expect(r.issues.join('\n')).toContain('matches no active trajectory')
    })
  })
})
