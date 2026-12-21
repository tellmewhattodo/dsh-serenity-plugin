/**
 * session-cleanup.test.ts — DSH 平台旧会话清理纯逻辑（v1.29 需求③）
 */

import { existsSync, mkdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  collectEligibleSessions,
  collectEligibleSessionsAsync,
  cutoffDaysAgo,
  findSessionLog,
  hasSessionLogById,
  hasSessionLogByIdAsync,
  hasSessionLogInProject,
  hasSessionLogInProjectAsync,
  performCleanup,
  performCleanupAsync,
  sessionLogArtifacts,
  sessionLogBytesById,
  sessionLogBytesByIdAsync,
} from '../src/trajectory/cleanup.js'

/** 造一个真实会话目录（project/session-id/session.jsonl），mtime 可调 */
function makeSession(root: string, project: string, id: string, mtimeAgoMs: number, suffix = '.jsonl'): string {
  const dir = join(root, project, id)
  mkdirSync(dir, { recursive: true })
  const log = join(dir, `session${suffix}`)
  writeFileSync(log, `{"type":"session/header","sessionId":"${id}"}\n`, 'utf-8')
  const now = Date.now()
  // mtime 直接设置（文件系统允许）
  const past = new Date(now - mtimeAgoMs)
  utimesSync(log, past, past)
  utimesSync(dir, past, past)
  return dir
}

let root: string
let roots: string[] = []

beforeEach(() => {
  root = join(tmpdir(), `session-cleanup-${Math.random().toString(36).slice(2, 8)}`)
  mkdirSync(root, { recursive: true })
  roots.push(root)
})

afterEach(() => {
  for (const r of roots) {
    rmSync(r, { recursive: true, force: true })
  }
  roots = []
})

describe('findSessionLog', () => {
  it('识别 session.jsonl 与 .zstd，忽略其他文件', () => {
    const d = makeSession(root, '--proj--', 's1', 0)
    expect(findSessionLog(d)).toBe(join(d, 'session.jsonl'))
    expect(findSessionLog(root)).toBeNull()
  })

  /**
   * v1.31.13 回归（S142 §25.5 发现的 dsp 缺陷）：
   * 宿主自 DSH 0.1.5 起按**世代**写文件（`session.v3.jsonl.zstd`），且迁移**保留 v0 源文件**
   * ⇒ 旧实现（只认 `session.jsonl[.zstd]`）对新格式会话**完全不可见** = 清理静默 no-op。
   */
  it('识别世代文件 session.vN.jsonl[.zstd]（v1.31.13 修复）', () => {
    const d = join(root, '--proj--', 's-gen')
    mkdirSync(d, { recursive: true })
    writeFileSync(join(d, 'session.v3.jsonl.zstd'), 'x', 'utf-8')
    expect(findSessionLog(d)).toBe(join(d, 'session.v3.jsonl.zstd'))
  })

  it('多世代并存 → 返回**最高世代**（宿主 findLog 语义）；同代内 .zstd 优先', () => {
    const d = join(root, '--proj--', 's-multi')
    mkdirSync(d, { recursive: true })
    writeFileSync(join(d, 'session.jsonl.zstd'), 'v0', 'utf-8')
    writeFileSync(join(d, 'session.v3.jsonl.zstd'), 'v3', 'utf-8')
    expect(findSessionLog(d)).toBe(join(d, 'session.v3.jsonl.zstd'))

    const d2 = join(root, '--proj--', 's-same')
    mkdirSync(d2, { recursive: true })
    writeFileSync(join(d2, 'session.v2.jsonl'), 'plain', 'utf-8')
    writeFileSync(join(d2, 'session.v2.jsonl.zstd'), 'zstd', 'utf-8')
    expect(findSessionLog(d2)).toBe(join(d2, 'session.v2.jsonl.zstd'))
  })

  it('sessionLogArtifacts：按代递增枚举且忽略无关文件', () => {
    const d = join(root, '--proj--', 's-art')
    mkdirSync(d, { recursive: true })
    writeFileSync(join(d, 'session.v3.jsonl.zstd'), '3', 'utf-8')
    writeFileSync(join(d, 'session.jsonl.zstd'), '0', 'utf-8')
    writeFileSync(join(d, 'session.lock'), '', 'utf-8')
    writeFileSync(join(d, 'notes.txt'), '', 'utf-8')
    expect(sessionLogArtifacts(d).map((a) => [a.name, a.generation])).toEqual([
      ['session.jsonl.zstd', 0],
      ['session.v3.jsonl.zstd', 3],
    ])
    expect(sessionLogArtifacts(join(root, 'nope'))).toEqual([])
  })
})

describe('collectEligibleSessions', () => {
  it('只收最后活动早于 cutoff 的非 live 会话', () => {
    // 旧会话（10 天前）→ 应入选；新会话（1 天前）→ 不入选
    makeSession(root, '--proj--', 'old-1', 10 * 24 * 3600 * 1000)
    makeSession(root, '--proj--', 'new-1', 1 * 24 * 3600 * 1000)
    const cutoff = cutoffDaysAgo(7)
    const found = collectEligibleSessions(root, cutoff)
    expect(found.map((c) => c.id)).toEqual(['old-1'])
    expect(found[0]!.project).toBe('--proj--')
  })

  it('live 会话跳过（安全底线）', () => {
    makeSession(root, '--proj--', 'live-1', 30 * 24 * 3600 * 1000)
    makeSession(root, '--proj--', 'dead-1', 30 * 24 * 3600 * 1000)
    const found = collectEligibleSessions(root, cutoffDaysAgo(7), new Set(['live-1']))
    expect(found.map((c) => c.id)).toEqual(['dead-1'])
  })

  it('多项目目录都扫描；非会话目录（无日志文件）忽略', () => {
    makeSession(root, '--proj-a--', 's1', 30 * 24 * 3600 * 1000)
    makeSession(root, '--proj-b--', 's2', 30 * 24 * 3600 * 1000)
    mkdirSync(join(root, '--proj-c--', 'not-a-session'), { recursive: true }) // 无日志
    writeFileSync(join(root, '--proj-c--', 'not-a-session', 'random.txt'), 'x')
    const found = collectEligibleSessions(root, cutoffDaysAgo(7))
    expect(found.map((c) => c.id).sort()).toEqual(['s1', 's2'])
  })

  it('root 不存在 → 空（非错误）', () => {
    expect(collectEligibleSessions(join(root, 'nope'), Date.now())).toEqual([])
  })

  it('世代会话（session.vN）也被收——旧实现对其静默不可见（v1.31.13 修复）', () => {
    const dir = join(root, '--proj--', 'gen-old')
    mkdirSync(dir, { recursive: true })
    const log = join(dir, 'session.v3.jsonl.zstd')
    writeFileSync(log, 'x', 'utf-8')
    const past = new Date(Date.now() - 30 * 24 * 3600 * 1000)
    utimesSync(log, past, past)
    const found = collectEligibleSessions(root, cutoffDaysAgo(7))
    expect(found.map((c) => c.id)).toEqual(['gen-old'])
    expect(found[0]!.logPath).toBe(log)
  })

  it('多世代并存 → lastActive 取**最大 mtime**（保守：任一世代被写过就不算旧）', () => {
    const dir = join(root, '--proj--', 'gen-mixed')
    mkdirSync(dir, { recursive: true })
    const old = join(dir, 'session.jsonl.zstd') // v0：很旧
    const fresh = join(dir, 'session.v3.jsonl.zstd') // v3：刚写过
    writeFileSync(old, 'v0', 'utf-8')
    writeFileSync(fresh, 'v3', 'utf-8')
    const past = new Date(Date.now() - 30 * 24 * 3600 * 1000)
    utimesSync(old, past, past)
    // fresh 保持"现在"的 mtime → 该会话不应被回收
    expect(collectEligibleSessions(root, cutoffDaysAgo(7))).toEqual([])

    // 两个世代都很旧 → 应被回收，且 lastActive 取两者最大（= 较新的那个）
    utimesSync(fresh, past, past)
    const found = collectEligibleSessions(root, cutoffDaysAgo(7))
    expect(found.map((c) => c.id)).toEqual(['gen-mixed'])
    expect(Date.now() - found[0]!.lastActiveMs).toBeGreaterThan(7 * 24 * 3600 * 1000)
  })
})

describe('performCleanup', () => {
  it('dryRun 不删只预览', () => {
    const dir = makeSession(root, '--proj--', 'old-1', 30 * 24 * 3600 * 1000)
    const { candidates, result } = performCleanup(root, cutoffDaysAgo(7), new Set(), { dryRun: true })
    expect(candidates).toHaveLength(1)
    expect(result).toBeNull()
    expect(existsSync(dir)).toBe(true)
  })

  it('物理删除会话目录（整个目录含日志）', () => {
    const dir = makeSession(root, '--proj--', 'old-1', 30 * 24 * 3600 * 1000)
    const { result } = performCleanup(root, cutoffDaysAgo(7))
    expect(result!.deleted).toEqual(['old-1'])
    expect(existsSync(dir)).toBe(false)
    // 再跑一次 → 无可删
    expect(performCleanup(root, cutoffDaysAgo(7)).candidates).toHaveLength(0)
  })

  it('新会话不受影响（阈值过滤）', () => {
    const newDir = makeSession(root, '--proj--', 'new-1', 1 * 24 * 3600 * 1000)
    performCleanup(root, cutoffDaysAgo(7))
    expect(existsSync(newDir)).toBe(true)
  })
})

/**
 * S142 §0y：绑定会话的**日志体积**与**存在性**判据。
 *
 * 体积为什么重要：宿主恢复一条会话必须重放全部事件 ⇒ 代价 ∝ 日志体积
 * （实测 72.2 MB 的日志读一遍峰值 RSS +1 175 MB）。
 * 存在性判据供 (c) 清理悬空绑定 —— **必须 fail-closed**（读不到 root ⇒ 当作"在"）。
 */
describe('session-cleanup: sessionLogBytesById / hasSessionLogById（§0y）', () => {
  it('按会话 id 命中并返回字节数 + 路径（跨 project 目录查找）', () => {
    const dir = makeSession(root, '--proj--', 'session-abc', 1000)
    const log = join(dir, 'session.jsonl')
    const hit = sessionLogBytesById(root, 'session-abc')
    expect(hit?.path).toBe(log)
    expect(hit?.bytes).toBe(statSync(log).size)
  })

  it('裸 id（无 session- 前缀）同样命中（回退到 `session-<id>` 形态）', () => {
    makeSession(root, '--proj--', 'session-abc', 1000)
    expect(sessionLogBytesById(root, 'abc')?.bytes).toBeGreaterThan(0)
  })

  /**
   * 🔴🔴 **D211（2026-10-23 owner 实测报障：「载体明明在，却报不在了」）**。
   *
   * `skiff-*` 会话的**目录名逐字等于 id**（无 `session-` 前缀）。
   * 旧实现无条件拼 `session-${id}` ⇒ 得到一个**从不存在的目录** ⇒ 判 false
   * ⇒ 一条活得好好的载体被判成 `occupied`（"曾经有过、此刻不在了"）
   * ⇒ `send-now` / CRO 自举闸门据此**拒绝投递并拒绝建载体**，而文案还说"把那个会话恢复"。
   *
   * ⇒ 本用例是那条报障的**最小复现**：目录名 `skiff-weixin-x`，用同名 id 去查。
   * ⚠️ 反向钉（下一条）保证"回退前缀"没有把**未命中**变成**假命中**。
   */
  it('🔴 D211：`skiff-*` 形态的会话 id（目录名逐字等于 id）必须命中', () => {
    makeSession(root, '--proj--', 'skiff-weixin-x', 1000)
    const hit = sessionLogBytesById(root, 'skiff-weixin-x')
    expect(hit, 'skiff 会话的目录名就是 id，不能给它补 session- 前缀').not.toBeNull()
    expect(hit!.bytes).toBeGreaterThan(0)
  })

  it('🔴 D211 反向钉：一个真不存在的 id 仍然 null（回退不等于放松）', () => {
    makeSession(root, '--proj--', 'skiff-weixin-x', 1000)
    // 既没有 `skiff-weixin-y` 目录，也没有 `session-skiff-weixin-y` 目录 ⇒ 必须 null
    expect(sessionLogBytesById(root, 'skiff-weixin-y')).toBeNull()
  })

  it('多世代并存 → 取**最高世代**（= 宿主 findLog 选中的当前世代）', () => {
    const dir = makeSession(root, '--proj--', 'session-gen', 1000, '.jsonl.zstd')
    writeFileSync(join(dir, 'session.v3.jsonl.zstd'), 'x'.repeat(99), 'utf-8')
    expect(sessionLogBytesById(root, 'session-gen')?.bytes).toBe(99)
  })

  it('未命中 / root 不存在 / 空 id → null（非错误）', () => {
    expect(sessionLogBytesById(root, 'nope')).toBeNull()
    expect(sessionLogBytesById(join(root, '不存在'), 'session-abc')).toBeNull()
    expect(sessionLogBytesById(root, '')).toBeNull()
  })

  it('hasSessionLogById：命中 → true；确认缺失 → false', () => {
    makeSession(root, '--proj--', 'session-abc', 1000)
    expect(hasSessionLogById(root, 'session-abc')).toBe(true)
    expect(hasSessionLogById(root, 'session-gone')).toBe(false)
  })

  it('🔴 hasSessionLogById **fail-closed**：root 不存在 → 一律 true（否则换 DSH_HOME 会误清整张绑定表）', () => {
    const ghostRoot = join(root, '根本没有这个目录')
    expect(hasSessionLogById(ghostRoot, 'session-anything')).toBe(true)
    expect(hasSessionLogById(ghostRoot, 'whatever')).toBe(true)
  })
})

/**
 * 2026-12-17（owner 报「都慢」）：判活探针的磁盘维原本每条绑定全扫 sessions root 下全部 project
 * 目录（现场 865 个）。新的判据 `hasSessionLogInProject` 只查该 CCC 自己的 project 目录。
 */
describe('session-cleanup: hasSessionLogInProject（作用域判据，2026-12-17）', () => {
  const SLUG = '--home-yh-home-home-serenity--'

  it('该 project 下有日志 ⇒ true；别的 project 下有、这个没有 ⇒ false（⛔ 不是全盘扫）', () => {
    makeSession(root, SLUG, 'session-abc', 1000)
    makeSession(root, '--other--', 'session-xyz', 1000)
    expect(hasSessionLogInProject(root, SLUG, 'session-abc')).toBe(true)
    expect(hasSessionLogInProject(root, SLUG, 'session-xyz')).toBe(false)
  })

  it('裸 id（无 session- 前缀）与 skiff 形态同 hasSessionLogById 的约定', () => {
    makeSession(root, SLUG, 'session-abc', 1000)
    makeSession(root, SLUG, 'skiff-weixin-x', 1000)
    expect(hasSessionLogInProject(root, SLUG, 'abc')).toBe(true)
    expect(hasSessionLogInProject(root, SLUG, 'skiff-weixin-x')).toBe(true)
    expect(hasSessionLogInProject(root, SLUG, 'skiff-weixin-y')).toBe(false)
  })

  it('🔴 fail-closed：sessions root 不存在 ⇒ true（同 hasSessionLogById）', () => {
    expect(hasSessionLogInProject(join(root, '不存在'), SLUG, 'session-anything')).toBe(true)
  })

  it('空 sessionId / 空 projectDir ⇒ false（形状守卫，不抛）', () => {
    expect(hasSessionLogInProject(root, SLUG, '')).toBe(false)
    expect(hasSessionLogInProject(root, '', 'session-abc')).toBe(false)
  })
})

describe('session-cleanup: 异步版与同步版同判据', () => {
  it('collectEligibleSessionsAsync 与同步版结果一致（含 live 过滤与多世代 mtime）', async () => {
    makeSession(root, '--proj--', 'old-1', 30 * 24 * 3600 * 1000)
    makeSession(root, '--proj--', 'new-1', 1 * 24 * 3600 * 1000)
    const live = new Set(['old-1'])
    const cutoff = cutoffDaysAgo(7)
    expect(await collectEligibleSessionsAsync(root, cutoff, live)).toEqual(
      collectEligibleSessions(root, cutoff, live),
    )
    expect(await collectEligibleSessionsAsync(join(root, 'nope'), cutoff)).toEqual([])
  })

  it('performCleanupAsync：dryRun 不删、非 dryRun 删目录且返回字段一致', async () => {
    const dir = makeSession(root, '--proj--', 'old-1', 30 * 24 * 3600 * 1000)
    const preview = await performCleanupAsync(root, cutoffDaysAgo(7), new Set(), { dryRun: true })
    expect(preview.candidates.map((c) => c.id)).toEqual(['old-1'])
    expect(preview.result).toBeNull()
    expect(existsSync(dir)).toBe(true)

    const { result } = await performCleanupAsync(root, cutoffDaysAgo(7))
    expect(result!.deleted).toEqual(['old-1'])
    expect(result!.errors).toEqual([])
    expect(existsSync(dir)).toBe(false)
  })

  it('sessionLogBytesByIdAsync / hasSessionLogByIdAsync / hasSessionLogInProjectAsync 一致', async () => {
    const dir = makeSession(root, '--proj--', 'session-abc', 1000)
    const log = join(dir, 'session.jsonl')
    expect(await sessionLogBytesByIdAsync(root, 'session-abc')).toEqual(sessionLogBytesById(root, 'session-abc'))
    expect((await sessionLogBytesByIdAsync(root, 'session-abc'))?.path).toBe(log)
    expect(await sessionLogBytesByIdAsync(root, 'abc')).toEqual(sessionLogBytesById(root, 'abc'))
    expect(await sessionLogBytesByIdAsync(root, 'nope')).toBeNull()
    expect(await hasSessionLogByIdAsync(root, 'session-abc')).toBe(true)
    expect(await hasSessionLogByIdAsync(root, 'session-gone')).toBe(false)
    expect(await hasSessionLogByIdAsync(join(root, '不存在'), 'anything')).toBe(true)
    expect(await hasSessionLogInProjectAsync(root, '--proj--', 'session-abc')).toBe(true)
    expect(await hasSessionLogInProjectAsync(root, '--proj--', 'session-gone')).toBe(false)
    expect(await hasSessionLogInProjectAsync(join(root, '不存在'), '--proj--', 'x')).toBe(true)
    expect(await hasSessionLogInProjectAsync(root, '--proj--', '')).toBe(false)
  })
})
