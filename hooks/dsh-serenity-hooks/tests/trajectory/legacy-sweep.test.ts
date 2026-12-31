/**
 * trajectory/legacy-sweep.test.ts — 遗留物扫除（方案 A §3）的判据集
 *
 * 正控：REBUILD-TODO.md 被删、台账一行字段齐、第二遍幂等；
 * cro 残留：无 cro-rule.ts 时删、有 cro-rule.ts 时不删；
 * 负控：TRAJECTORY-UID 只报告不删；`_`/`.` 前缀目录、SESSION.md、PROMPT.md、`.bak-*`、cro-rule.ts 不碰；
 * dryRun：不删不写台账；调度相位：干净目录零日志、删了才一行。
 * 临时根一律走 helpers/temp-dir.ts（禁手写 mkdtempSync）。
 */
import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { withTempDir } from '../helpers/temp-dir.js'
import {
  LEGACY_SWEEP_LEDGER,
  activeTrajectoryDirNames,
  sweepLegacyTrajectories,
} from '../../src/trajectory/legacy.js'
import { runLegacySweepPhase } from '../../src/wake/legacy-phase.js'
import { planSerenityCommand } from '../../src/tools/serenity-bash/plan.js'
import { TRAJECTORY_CAPABILITY } from '../../src/tools/cognitive-trajectory.js'

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex')
const ledgerLines = (root: string): string[] => {
  const p = join(root, 'AGENT_SESSIONS', LEGACY_SWEEP_LEDGER)
  if (!existsSync(p)) return []
  return readFileSync(p, 'utf-8').trim().split('\n').filter((l) => l.length > 0)
}

describe('sweepLegacyTrajectories：REBUILD-TODO.md 正控 + 台账 + 幂等', () => {
  it('删除命中文件、台账记一行字段齐、第二遍零删除且台账不增', async () => {
    await withTempDir('legacy-sweep-', async (t) => {
      const dir = '2026-01-01--S900--demo'
      t.mkdir(`AGENT_SESSIONS/${dir}`)
      const f = t.write(`AGENT_SESSIONS/${dir}/REBUILD-TODO.md`, 'todo')
      const at = '2026-12-31T00:00:00.000Z'
      const r = sweepLegacyTrajectories(t.path, { now: () => new Date(at) })

      expect(r.dryRun).toBe(false)
      expect(r.deleted).toEqual([
        { dir, file: 'REBUILD-TODO.md', ruleId: 'legacy-rebuild-todo', size: 4, sha256: sha256('todo') },
      ])
      expect(r.planned).toEqual(r.deleted)
      expect(r.failed).toEqual([])
      expect(existsSync(f)).toBe(false)

      const lines = ledgerLines(t.path)
      expect(lines).toHaveLength(1)
      expect(JSON.parse(lines[0]!)).toEqual({
        at,
        dir,
        file: 'REBUILD-TODO.md',
        size: 4,
        sha256: sha256('todo'),
        ruleId: 'legacy-rebuild-todo',
      })

      // 幂等：再跑一遍零删除、零 planned、台账行数不变（无命中不写盘）
      const r2 = sweepLegacyTrajectories(t.path)
      expect(r2.deleted).toEqual([])
      expect(r2.planned).toEqual([])
      expect(r2.failed).toEqual([])
      expect(ledgerLines(t.path)).toHaveLength(1)
    })
  })
})

describe('sweepLegacyTrajectories：cro 残留的删除边界', () => {
  it('无 cro-rule.ts ⇒ 两个 cro 残留被删；有 cro-rule.ts ⇒ 一个都不碰', async () => {
    await withTempDir('legacy-sweep-', async (t) => {
      t.mkdir('AGENT_SESSIONS/2026-01-01--S901--orphan')
      t.write('AGENT_SESSIONS/2026-01-01--S901--orphan/cro-state.json', '{}')
      t.write('AGENT_SESSIONS/2026-01-01--S901--orphan/cro-failure-notice.json', '{}')
      t.mkdir('AGENT_SESSIONS/2026-01-01--S902--live')
      t.write('AGENT_SESSIONS/2026-01-01--S902--live/cro-rule.ts', 'export {}')
      t.write('AGENT_SESSIONS/2026-01-01--S902--live/cro-state.json', '{}')
      t.write('AGENT_SESSIONS/2026-01-01--S902--live/cro-failure-notice.json', '{}')

      const r = sweepLegacyTrajectories(t.path)
      expect(r.deleted.map((d) => `${d.dir}/${d.file}`).sort()).toEqual([
        '2026-01-01--S901--orphan/cro-failure-notice.json',
        '2026-01-01--S901--orphan/cro-state.json',
      ])
      expect(r.deleted.every((d) => d.ruleId === 'legacy-cro-residue')).toBe(true)
      expect(existsSync(t.join('AGENT_SESSIONS/2026-01-01--S901--orphan/cro-state.json'))).toBe(false)
      expect(existsSync(t.join('AGENT_SESSIONS/2026-01-01--S901--orphan/cro-failure-notice.json'))).toBe(false)
      expect(existsSync(t.join('AGENT_SESSIONS/2026-01-01--S902--live/cro-state.json'))).toBe(true)
      expect(existsSync(t.join('AGENT_SESSIONS/2026-01-01--S902--live/cro-failure-notice.json'))).toBe(true)
      expect(existsSync(t.join('AGENT_SESSIONS/2026-01-01--S902--live/cro-rule.ts'))).toBe(true)
    })
  })
})

describe('sweepLegacyTrajectories：负控（只报告 / 不碰）', () => {
  it('TRAJECTORY-UID 只在 notices 里、文件仍在', async () => {
    await withTempDir('legacy-sweep-', async (t) => {
      const dir = '2026-01-01--S903--uid'
      t.mkdir(`AGENT_SESSIONS/${dir}`)
      const f = t.write(`AGENT_SESSIONS/${dir}/TRAJECTORY-UID`, 'legacy-uid-1')
      const r = sweepLegacyTrajectories(t.path)
      expect(r.deleted).toEqual([])
      expect(r.planned).toEqual([])
      expect(r.notices).toEqual([
        { dir, file: 'TRAJECTORY-UID', ruleId: 'legacy-uid-file', title: expect.any(String) },
      ])
      expect(existsSync(f)).toBe(true)
      expect(ledgerLines(t.path)).toEqual([])
    })
  })

  it('`_`/`.` 前缀目录与受保护文件名都不被碰', async () => {
    await withTempDir('legacy-sweep-', async (t) => {
      t.write('AGENT_SESSIONS/_archived/2025-01-01--S1--old/REBUILD-TODO.md', 'todo')
      t.write('AGENT_SESSIONS/.hidden/2025-01-01--S2--old/REBUILD-TODO.md', 'todo')
      const dir = '2026-01-01--S904--keep'
      t.mkdir(`AGENT_SESSIONS/${dir}`)
      for (const [name, content] of [
        ['SESSION.md', '# s'],
        ['PROMPT.md', 'p'],
        ['cro-state.json.bak-1', '{}'],
        ['cro-rule.ts', 'export {}'],
      ] as const) {
        t.write(`AGENT_SESSIONS/${dir}/${name}`, content)
      }
      expect(activeTrajectoryDirNames(t.path)).toEqual([dir])

      const r = sweepLegacyTrajectories(t.path)
      expect(r.deleted).toEqual([])
      expect(r.planned).toEqual([])
      expect(r.failed).toEqual([])
      for (const p of [
        'AGENT_SESSIONS/_archived/2025-01-01--S1--old/REBUILD-TODO.md',
        'AGENT_SESSIONS/.hidden/2025-01-01--S2--old/REBUILD-TODO.md',
        `AGENT_SESSIONS/${dir}/SESSION.md`,
        `AGENT_SESSIONS/${dir}/PROMPT.md`,
        `AGENT_SESSIONS/${dir}/cro-state.json.bak-1`,
        `AGENT_SESSIONS/${dir}/cro-rule.ts`,
      ]) {
        expect(existsSync(t.join(p)), p).toBe(true)
      }
      expect(ledgerLines(t.path)).toEqual([])
    })
  })

  it('同名但非普通文件（目录）不算命中', async () => {
    await withTempDir('legacy-sweep-', async (t) => {
      const dir = '2026-01-01--S905--odd'
      t.mkdir(`AGENT_SESSIONS/${dir}/REBUILD-TODO.md`)
      const r = sweepLegacyTrajectories(t.path)
      expect(r.planned).toEqual([])
      expect(r.deleted).toEqual([])
      expect(existsSync(t.join(`AGENT_SESSIONS/${dir}/REBUILD-TODO.md`))).toBe(true)
    })
  })
})

describe('sweepLegacyTrajectories：dryRun', () => {
  it('不删文件、不建台账，planned 列出将删项', async () => {
    await withTempDir('legacy-sweep-', async (t) => {
      const dir = '2026-01-01--S906--dry'
      t.mkdir(`AGENT_SESSIONS/${dir}`)
      const f = t.write(`AGENT_SESSIONS/${dir}/REBUILD-TODO.md`, 'todo')
      const r = sweepLegacyTrajectories(t.path, { dryRun: true })
      expect(r.dryRun).toBe(true)
      expect(r.planned).toEqual([
        { dir, file: 'REBUILD-TODO.md', ruleId: 'legacy-rebuild-todo', size: 4, sha256: sha256('todo') },
      ])
      expect(r.deleted).toEqual([])
      expect(existsSync(f)).toBe(true)
      expect(existsSync(join(t.path, 'AGENT_SESSIONS', LEGACY_SWEEP_LEDGER))).toBe(false)
    })
  })
})

describe('runLegacySweepPhase：调度相位', () => {
  it('干净目录不改 log 长度；有文件被删时 log 多一行；UID 不产生 tick 日志', async () => {
    await withTempDir('legacy-sweep-', async (t) => {
      const dir = '2026-01-01--S907--phase'
      t.mkdir(`AGENT_SESSIONS/${dir}`)
      t.write(`AGENT_SESSIONS/${dir}/TRAJECTORY-UID`, 'uid')
      const log: string[] = []
      runLegacySweepPhase(t.path, log)
      expect(log).toHaveLength(0)

      t.write(`AGENT_SESSIONS/${dir}/REBUILD-TODO.md`, 'todo')
      runLegacySweepPhase(t.path, log)
      expect(log).toHaveLength(1)
      expect(log[0]).toContain('遗留物扫除 删除 1 个（legacy-rebuild-todo）')

      runLegacySweepPhase(t.path, log)
      expect(log).toHaveLength(1)
    })
  })
})

describe('planSerenityCommand：trajectory sweep', () => {
  it('sweep --dry-run 合法（ok、subcommand=sweep、dryRun=true）', () => {
    const r = planSerenityCommand('trajectory', ['sweep', '--dry-run'])
    expect(r.ok).toBe(true)
    if (r.ok) {
      expect(r.plan.subcommand).toBe('sweep')
      expect(r.plan.args).toEqual({ action: 'sweep', dryRun: true })
      expect(r.plan.writeAction).toBe('trajectory sweep')
    }
  })

  it('sweep 不接受位置参数', () => {
    const r = planSerenityCommand('trajectory', ['sweep', 'S142'])
    expect(r.ok).toBe(false)
  })
})

describe('TRAJECTORY_CAPABILITY.run：sweep 动作', () => {
  it('dryRun 只报告不删；真跑删并写出台账；再跑输出「无遗留物可删」', async () => {
    await withTempDir('legacy-sweep-', async (t) => {
      const dir = '2026-01-01--S908--cmd'
      const f = t.write(`AGENT_SESSIONS/${dir}/REBUILD-TODO.md`, 'todo')
      const env = { root: t.path, exec: {} as never, ctx: {} as never }

      const dry = (await TRAJECTORY_CAPABILITY.run({ action: 'sweep', dryRun: true }, env)) as Record<string, unknown>
      expect(dry.dryRun).toBe(true)
      expect(dry.deleted).toEqual([])
      expect(dry.planned).toHaveLength(1)
      expect(String(dry.output)).toContain('将删')
      expect(existsSync(f)).toBe(true)

      const real = (await TRAJECTORY_CAPABILITY.run({ action: 'sweep' }, env)) as Record<string, unknown>
      expect(real.deleted).toHaveLength(1)
      expect(String(real.output)).toContain('已删')
      expect(existsSync(f)).toBe(false)
      expect(ledgerLines(t.path)).toHaveLength(1)

      const again = (await TRAJECTORY_CAPABILITY.run({ action: 'sweep' }, env)) as Record<string, unknown>
      expect(String(again.output)).toContain('无遗留物可删')
    })
  })
})
