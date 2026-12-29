/**
 * surface/status.ts — 状态与安全模式操作（纯逻辑，零 DSH 依赖，可独立单测）
 *
 * WebUI 停靠栏的数据源：ACC 版本 / CCC 根 / safe-mode 状态 / 黑名单 / keeper 阈值。
 * setSafeMode 直接读写 .serenity-safe-on 标记（守卫实时读取，写即生效）。
 */

import { existsSync, writeFileSync, rmSync } from 'node:fs'
import { resolve, join, basename } from 'node:path'
import {
  isSafeModeOn,
  readBlacklist,
  loadSerenityConfig,
  SAFE_MODE_MARKER,
  DEFAULT_SERENITY_CONFIG_PATHS,
} from '../kernel/ccc.js'
import { cccRootForCwd } from '../kernel/ccc-roots.js'
import { ACC_VERSION } from '../kernel/constants.js'
import { listActiveTrajectories, type TrajectorySummary } from '../trajectory/core.js'
import { listOpencodeSkillDirs } from '../skills/opencode-scan.js'
import { getToolVisibilityDiagnostics } from '../seams/tool-visibility.js'
import { isoLocal } from '../kernel/time.js'
import { readDshVersion } from '../host/dsh-version.js'

export { readDshVersion, dshVersionFromEntry } from '../host/dsh-version.js'

/** 面板用的技能摘要（owner 2026-10-18：skills 单独占一个 panel） */
interface SkillSummary {
  name: string
  /** 是否已建模（同目录存在 `skill.ttl`）。**无 skill.ttl 完全正常**，不是缺陷。 */
  modeled: boolean
}

interface SerenityStatus {  root: string | null
  accVersion: string
  dshVersion: string | null
  nodeVersion: string
  safeModeOn: boolean
  /** 黑名单条目（string 或 {pattern, message}，对齐 osp） */
  blacklist: { pattern: string; message?: string }[]
  threshold: number | null
  /**
   * 活跃轨迹清单（owner 2026-10-18：CCC 状态面板要展示"所有没有归档的轨迹"）。
   * 🔴 判据源 = `listActiveTrajectories`（它内含 `_` 前缀跳过 ⇒ 归档区自动不在域内）；
   * ⛔ 面板侧**不得自己扫目录** —— 那会长出第二份会漂的实现。
   * 无 CCC 根时为 `[]`。
   */
  trajectories: TrajectorySummary[]
  /**
   * 技能清单（owner 2026-10-18：「活跃轨迹、skills 分别占两个 panel」）。
   * 只给**面板要展示的最小事实**（名字 ＋ 是否已建模 `skill.ttl`），**不搬 description**：
   * 面板是**状态信息**，不是技能说明书；描述在 SKILL.md 里，搬一份即第二真相源。
   * ⚠️ 数据源 = `listOpencodeSkillDirs`（全量扫描 `.opencode/skills/` 下每个含 SKILL.md 的目录）。
   * ⛔ **不能用 `findEntrySkills`** —— 那只是入口 skill（`*-serenity`），不是全量。
   */
  skills: SkillSummary[]
  restrict: {
    lastKey: string | null
    lastAttemptAt: string | null
    lastSuccess: boolean | null
    lastError: string | null
    activeKeys: string[]
    /** v1.51.4：每个 key **实际生效**的 deny 清单（含 safeMode.hiddenTools 的并集） */
    denyByKey: Record<string, string[]>
  }
}

export function getStatus(
  cwd: string,
  configPaths: string[] = DEFAULT_SERENITY_CONFIG_PATHS,
  alive?: (sessionId: string, root?: string) => boolean,
): SerenityStatus {
  const root = cccRootForCwd(cwd)
  const vis = getToolVisibilityDiagnostics()
  // 只读诊断面（wire 形状保留旧四字段，恒为 null；真实数据来自统一可见性表）
  const restrict = {
    lastKey: null,
    lastAttemptAt: null,
    lastSuccess: null,
    lastError: null,
    activeKeys: vis.keys,
    denyByKey: vis.denyByKey,
  }
  const common = {
    accVersion: ACC_VERSION,
    dshVersion: readDshVersion(),
    nodeVersion: process.version,
  }
  if (!root) {
    return { root: null, ...common, safeModeOn: false, blacklist: [], threshold: null, trajectories: [], skills: [], restrict }
  }
  const cfg = loadSerenityConfig(root, configPaths)
  return {
    root,
    ...common,
    safeModeOn: isSafeModeOn(root),
    blacklist: readBlacklist(root, configPaths),
    threshold: cfg.sessionKeeper?.threshold ?? null,
    // 🔴 面板数据源：**复用**轨迹层的判据（含 `_` 跳过），不在这里自己扫目录
    // 2026-12-13：`alive` 探针只在调用方给了才传 —— 缺省时 carrierAlive 全 null（未知），
    // ⛔ 不是 false。见 listActiveTrajectories 头注。
    trajectories: listActiveTrajectories(root, alive === undefined ? undefined : (id) => alive(id, root)),
    skills: listSkillSummaries(root),
    restrict,
  }
}

/**
 * 技能清单（面板用；owner 2026-10-18 要求 skills 单独占一个 panel）。
 *
 * 只取**两个可文件系统验证的事实**：名字（目录名）＋ 是否已建模（`skill.ttl` 存在）。
 * 为什么"是否建模"值得进面板：它是 skill 形态的**唯一二值区别**（有 `skill.ttl` = 增强型，
 * 无 = 普通 skill），而后者**完全正常** —— 所以面板把它呈现为**信息**，不是缺陷标记。
 *
 * ⚠️ 单目录读失败**不抛**（`loadOpencodeSkill` 返回 null 时照旧收入名字）：
 * 面板是只读状态面，一个坏目录不该让整块面板消失。
 */
function listSkillSummaries(root: string): SkillSummary[] {
  const out: SkillSummary[] = []
  for (const dir of listOpencodeSkillDirs(root)) {
    const name = basename(dir)
    // 已建模判据 = 同目录下存在 `skill.ttl`（与 serenity-skill-creator 的判据**同一个**）
    out.push({ name, modeled: existsSync(join(dir, 'skill.ttl')) })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

/** 切换安全模式（写/删标记文件）；返回实际生效状态 */
export function setSafeMode(root: string, on: boolean): { on: boolean } {
  const marker = resolve(root, SAFE_MODE_MARKER)
  if (on) {
    if (!existsSync(marker)) writeFileSync(marker, isoLocal() + '\n', 'utf-8')
  } else {
    rmSync(marker, { force: true })
  }
  return { on: isSafeModeOn(root) }
}
