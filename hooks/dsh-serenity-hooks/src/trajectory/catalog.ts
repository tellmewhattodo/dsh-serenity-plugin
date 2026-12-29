/**
 * trajectory/catalog.ts — 活跃轨迹清单条目的单一构造点（从 surface/shared-read.ts 下沉：
 * trajectory/catalog-stream.ts 需要它，而 trajectory 不得 import surface）。
 */

import type { Context } from 'cordis'
import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { listActiveTrajectories, listActiveTrajectoriesAsync, type TrajectorySummary } from './core.js'
import { readTrajectoryPins, readTrajectoryPinsAsync } from './pins.js'
import { hasTrajectoryPrompt, trajectoryPromptPath } from './prompt.js'
import { readTrajectoryConstraintAt, readTrajectoryConstraintAtAsync } from './policy/profile.js'
import { hostAliveProbe } from './alive.js'
import { listWakes } from './wake-registry.js'
import { resolveWakeTarget } from './wake-target.js'
import { croRulePath, isCroEnabled } from './policy/files.js'

/**
 * 该 CCC 根下全部活跃轨迹的描述行。
 *
 * 单一构造点：`/serenity/trajectories`（按会话取值）与 `/serenity/trajectory-catalog`（按工作区取全量）
 * 共用同一份信号逻辑，避免两边各自演化。字段口径与原 `/serenity/trajectories` 逐条一致。
 */
export interface TrajectoryCatalogEntry {
  dirName: string
  code: string
  name: string
  carrierSessionId: string | null
  carrierAlive: boolean | null
  ageDays: number
  hasSessionMd: boolean
  nextWakeAt?: string | null
  pendingWakes?: number
  cro: boolean
  hasPrompt: boolean
  resident: boolean
  model?: string
  /** 轨迹级置顶（`.trajectory-pins.json`；与宿主的 session pin 是两套） */
  pinned: boolean
}

interface TrajectoryCatalogFacts {
  name: string
  resident: boolean
  model?: string
  cro: boolean
  hasPrompt: boolean
}

function collectWakesByDir(root: string): { wakesByDir: Map<string, string[]>; wakeOk: boolean } {
  const wakesByDir = new Map<string, string[]>()
  let wakeOk = true
  try {
    const { entries } = listWakes(root, { pendingOnly: true })
    for (const e of entries) {
      const dir = resolveWakeTarget(root, e.target)?.dirName
      if (dir === undefined) continue
      const list = wakesByDir.get(dir) ?? []
      list.push(e.at)
      wakesByDir.set(dir, list)
    }
  } catch {
    /* 读不到注册表 ⇒ 该维作废（omit 字段），⛔ 不冒充成"没有唤醒" */
    wakeOk = false
  }
  return { wakesByDir, wakeOk }
}

function buildCatalogEntry(
  t: TrajectorySummary,
  facts: TrajectoryCatalogFacts,
  pins: ReadonlySet<string>,
  wakesByDir: Map<string, string[]>,
  wakeOk: boolean,
): TrajectoryCatalogEntry {
  const at = wakesByDir.get(t.dirName)
  const nextWakeAt = at === undefined || at.length === 0
    ? null
    : [...at].sort((a, b) => Date.parse(a) - Date.parse(b))[0]!
  return {
    dirName: t.dirName,
    code: t.sessionId === '' ? t.dirName : t.sessionId,
    name: facts.name,
    carrierSessionId: t.carrierSessionId,
    carrierAlive: t.carrierAlive,
    ageDays: t.ageDays,
    hasSessionMd: t.hasSessionMd,
    cro: facts.cro,
    hasPrompt: facts.hasPrompt,
    resident: facts.resident,
    pinned: pins.has(t.dirName),
    ...(facts.model !== undefined ? { model: facts.model } : {}),
    ...(wakeOk ? { nextWakeAt, pendingWakes: at?.length ?? 0 } : {}),
  }
}

async function isCroEnabledAsync(root: string, dirName: string): Promise<boolean> {
  try {
    await access(croRulePath(root, dirName))
    return true
  } catch {
    return false
  }
}

async function hasTrajectoryPromptAsync(root: string, dirName: string): Promise<boolean> {
  try {
    await access(trajectoryPromptPath(root, dirName))
    return true
  } catch {
    return false
  }
}

export function describeActiveTrajectories(root: string, ctx: Context): TrajectoryCatalogEntry[] {
  const alive = hostAliveProbe(ctx, root)
  const pins = new Set(readTrajectoryPins(root))
  const { wakesByDir, wakeOk } = collectWakesByDir(root)
  return listActiveTrajectories(root, alive).map((t) => {
    let resident = false
    let model: string | undefined
    try {
      const prof = readTrajectoryConstraintAt(join(root, 'AGENT_SESSIONS', t.dirName), root)
      resident = prof?.resident?.serves !== undefined
      if (prof?.model !== undefined) model = prof.model
    } catch {
      /* 约束文件读不到 ⇒ 两项按"没有"报 */
    }
    return buildCatalogEntry(t, {
      name: t.name,
      cro: isCroEnabled(root, t.dirName),
      hasPrompt: hasTrajectoryPrompt(root, t.dirName),
      resident,
      ...(model !== undefined ? { model } : {}),
    }, pins, wakesByDir, wakeOk)
  })
}

export async function describeActiveTrajectoriesAsync(
  root: string,
  ctx: Context,
): Promise<TrajectoryCatalogEntry[]> {
  const alive = hostAliveProbe(ctx, root)
  const pins = new Set(await readTrajectoryPinsAsync(root))
  const { wakesByDir, wakeOk } = collectWakesByDir(root)
  const summaries = await listActiveTrajectoriesAsync(root, alive)
  const out: TrajectoryCatalogEntry[] = []
  for (const t of summaries) {
    let resident = false
    let model: string | undefined
    try {
      const prof = await readTrajectoryConstraintAtAsync(join(root, 'AGENT_SESSIONS', t.dirName), root)
      resident = prof?.resident?.serves !== undefined
      if (prof?.model !== undefined) model = prof.model
    } catch {
      /* 约束文件读不到 ⇒ 两项按"没有"报 */
    }
    out.push(buildCatalogEntry(t, {
      name: t.name,
      cro: await isCroEnabledAsync(root, t.dirName),
      hasPrompt: await hasTrajectoryPromptAsync(root, t.dirName),
      resident,
      ...(model !== undefined ? { model } : {}),
    }, pins, wakesByDir, wakeOk))
  }
  return out
}
