/**
 * trajectory/legacy.ts — 活跃轨迹目录里的「已属遗留」文件扫除
 *
 * 判据（方案稿 §3.1，三条同时成立才算遗留）：无读者、无写者、删了不丢在用能力。
 * 现白名单两条 delete（REBUILD-TODO.md；无 cro-rule.ts 时的 cro 残留）＋一条 notice
 * （TRAJECTORY-UID 仍有只读兼容读者 ⇒ 只报告、永不删）。
 *
 * 边界：只扫 AGENT_SESSIONS 下的活跃轨迹目录一级（跳过 `_`/`.` 前缀、不递归、不跟软链），
 * 只删精确文件名相等的普通文件；删除前把一行台账追加到 AGENT_SESSIONS/.legacy-sweep.jsonl。
 * 整函数永不抛：每个目录/文件各自 try/catch，失败进结果数组，下一 tick 再试。
 */

import { createHash } from 'node:crypto'
import { appendFileSync, lstatSync, readdirSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'

/** 台账文件名（相对 `<root>/AGENT_SESSIONS`） */
export const LEGACY_SWEEP_LEDGER = '.legacy-sweep.jsonl'

export interface LegacyRule {
  id: string
  title: string
  /** delete = ACC 直接删；notice = 只报告，不删 */
  remedy: 'delete' | 'notice'
  /** 对一条活跃轨迹目录判命中（返回要删/要通知的文件名）；只读、永不抛 */
  detect(dirAbs: string): string[]
}

export interface LegacySweepFile {
  dir: string
  file: string
  ruleId: string
  size: number
  sha256: string
}

export interface LegacySweepFailure {
  dir: string
  file?: string
  ruleId: string
  error: string
}

export interface LegacySweepNotice {
  dir: string
  file: string
  ruleId: string
  title: string
}

export interface LegacySweepResult {
  dryRun: boolean
  /** 命中 delete 规则的文件（dryRun 时是将删，否则是已删/尝试删的——见 deleted） */
  planned: LegacySweepFile[]
  /** 仅 dryRun=false 时：实际 unlink 成功的项 */
  deleted: LegacySweepFile[]
  failed: LegacySweepFailure[]
  notices: LegacySweepNotice[]
}

/** 该目录里是否有这个精确文件名（readdir 后逐名 `===`，不用 glob/前缀/正则），且是普通文件 */
function exactFile(dirAbs: string, name: string): boolean {
  try {
    if (!readdirSync(dirAbs).includes(name)) return false
    return lstatSync(join(dirAbs, name)).isFile()
  } catch {
    return false
  }
}

export const LEGACY_RULES: readonly LegacyRule[] = [
  {
    id: 'legacy-rebuild-todo',
    title: 'REBUILD-TODO.md 已无读者、无写者（死文件）',
    remedy: 'delete',
    detect: (dirAbs) => (exactFile(dirAbs, 'REBUILD-TODO.md') ? ['REBUILD-TODO.md'] : []),
  },
  {
    id: 'legacy-cro-residue',
    title: '没有 cro-rule.ts 时 cro-state.json / cro-failure-notice.json 无读者（孤儿残留）',
    remedy: 'delete',
    detect: (dirAbs) => {
      // 有 cro-rule.ts ⇒ CRO 在用，这两个状态文件是活的；否则是孤儿
      if (exactFile(dirAbs, 'cro-rule.ts')) return []
      return ['cro-state.json', 'cro-failure-notice.json'].filter((f) => exactFile(dirAbs, f))
    },
  },
  {
    id: 'legacy-uid-file',
    title: 'TRAJECTORY-UID 仍被只读兼容读取（不自动删，仅报告）',
    remedy: 'notice',
    detect: (dirAbs) => (exactFile(dirAbs, 'TRAJECTORY-UID') ? ['TRAJECTORY-UID'] : []),
  },
]

/**
 * 活跃轨迹目录名（排序、不跟软链、跳过 `_` / `.` 前缀）。
 * 目录不存在/读不了 ⇒ []。
 */
export function activeTrajectoryDirNames(root: string): string[] {
  const sessionsDir = join(root, 'AGENT_SESSIONS')
  try {
    return readdirSync(sessionsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('_') && !e.name.startsWith('.'))
      .map((e) => e.name)
      .sort()
  } catch {
    return []
  }
}

function errorText(err: unknown): string {
  return String((err as Error)?.message ?? err)
}

export interface LegacySweepOptions {
  dryRun?: boolean
  now?: () => Date
}

/**
 * 扫一遍所有 CCC 的活跃轨迹目录，按规则表删遗留物（或仅预演）。
 * 永不抛：任何一步失败都进 `failed`，其余继续。
 */
export function sweepLegacyTrajectories(root: string, opts: LegacySweepOptions = {}): LegacySweepResult {
  const dryRun = opts.dryRun === true
  const now = opts.now ?? (() => new Date())
  const result: LegacySweepResult = { dryRun, planned: [], deleted: [], failed: [], notices: [] }
  const sessionsDir = join(root, 'AGENT_SESSIONS')
  let dirNames: string[]
  try {
    dirNames = activeTrajectoryDirNames(root)
  } catch (err) {
    result.failed.push({ dir: '', ruleId: 'legacy-sweep', error: errorText(err) })
    return result
  }
  const ledgerPath = join(sessionsDir, LEGACY_SWEEP_LEDGER)
  for (const dirName of dirNames) {
    const dirAbs = join(sessionsDir, dirName)
    for (const rule of LEGACY_RULES) {
      let hits: string[]
      try {
        hits = rule.detect(dirAbs)
      } catch (err) {
        result.failed.push({ dir: dirName, ruleId: rule.id, error: errorText(err) })
        continue
      }
      for (const file of hits) {
        if (rule.remedy === 'notice') {
          result.notices.push({ dir: dirName, file, ruleId: rule.id, title: rule.title })
          continue
        }
        const abs = join(dirAbs, file)
        let size: number
        let sha256: string
        try {
          const st = lstatSync(abs)
          if (!st.isFile()) continue // 目录/软链即使同名也不碰
          size = st.size
          sha256 = createHash('sha256').update(readFileSync(abs)).digest('hex')
        } catch (err) {
          result.failed.push({ dir: dirName, file, ruleId: rule.id, error: errorText(err) })
          continue
        }
        const item: LegacySweepFile = { dir: dirName, file, ruleId: rule.id, size, sha256 }
        result.planned.push(item)
        if (dryRun) continue
        try {
          // 先记台账再删：删失败也会留下尝试记录（下一 tick 重试）
          appendFileSync(
            ledgerPath,
            `${JSON.stringify({ at: now().toISOString(), dir: dirName, file, size, sha256, ruleId: rule.id })}\n`,
          )
          unlinkSync(abs)
          result.deleted.push(item)
        } catch (err) {
          result.failed.push({ dir: dirName, file, ruleId: rule.id, error: errorText(err) })
        }
      }
    }
  }
  return result
}
