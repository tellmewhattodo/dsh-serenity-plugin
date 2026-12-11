/**
 * tests/helpers/ccc-fixture.ts — **CCC 世界夹具**：造配置 / 安全模式 / 轨迹目录
 *
 * ## 为什么存在（实测底数，2026-12-11）
 *
 * 探针实测：79 个测试文件各自造"agent 轨迹目录结构"，55 个各自造版本号字面量，
 * 而全仓 `.serenity` / `.opencode/serenity.json` / `AGENT_SESSIONS/<dir>` 这三样
 * 是**同一套世界**的三个部件 —— 被各写各的，形状稍有出入就是"读到也是空"。
 *
 * ## 🔴 它防的是哪一种坏
 *
 * 本仓有过一次真实事故（`trajectory-constraint-fixture.ts` 头部记录）：
 * 配置载体从 `serenity.json` 的某段改成轨迹目录下的 JSON 文件后，**183 个用例**
 * 以"白名单不生效"的形式集体变红，而**每处红的表面原因都不一样**。
 * ⇒ 造世界的入口越少，这种"载体迁移 → 散落各处一起坏"的爆炸半径越小。
 *
 * ## 与 `trajectory-constraint-fixture.ts` 的分工
 *
 * 那个文件管**轨迹约束（profile）**这一件具体的事；本文件管**目录与世界骨架**。
 * 两者不重叠：本文件**不**写 `trajectory-constraint.json`。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TempDir } from './temp-dir.js'

/** 轨迹目录名的构造参数 */
export interface TrajectoryDirSpec {
  /** 轨迹代号（`S142` 或 `butler` 这类） */
  code: string
  /** 日期前缀，缺省 `2026-01-01` */
  date?: string
  /** 描述段，缺省 `示例` */
  desc?: string
}

/**
 * 轨迹目录名：`<date>--<code>[--<desc>]`。
 *
 * 🔴 与生产同形 —— 别在用例里手拼，那个连字符数量是**解析依赖**的。
 */
export function trajectoryDirName(spec: TrajectoryDirSpec): string {
  const date = spec.date ?? '2026-01-01'
  const desc = spec.desc ?? '示例'
  return `${date}--${spec.code}--${desc}`
}

/**
 * 在临时 CCC 根下造一条轨迹目录（含 `SESSION.md`，这是"它是一条轨迹"的最小证据）。
 *
 * @returns 目录名与绝对路径
 */
export function makeTrajectoryDir(
  t: TempDir,
  spec: TrajectoryDirSpec,
  opts: { sessionBody?: string } = {},
): { dirName: string; dir: string } {
  const dirName = trajectoryDirName(spec)
  const dir = t.mkdir(join('AGENT_SESSIONS', dirName))
  writeFileSync(join(dir, 'SESSION.md'), opts.sessionBody ?? `# SESSION: ${spec.code}\n`, 'utf-8')
  return { dirName, dir }
}

/**
 * 写 `.opencode/serenity.json`（**规范位置**，`loadSerenityConfig` 优先读这里）。
 *
 * 另一处 `.dsh/serenity.json` 只是回退 —— 要测回退优先级请用 `writeLegacySerenityConfig()`。
 */
export function writeSerenityConfig(t: TempDir, config: unknown): string {
  return t.writeJSON(join('.opencode', 'serenity.json'), config)
}

/** 写 `.dsh/serenity.json`（**回退位置**；`.opencode` 存在时不会被读到） */
export function writeLegacySerenityConfig(t: TempDir, config: unknown): string {
  return t.writeJSON(join('.dsh', 'serenity.json'), config)
}

/** 打开安全模式：造 `.serenity-safe-on` 标记 */
export function writeSafeModeOn(t: TempDir, content = 'now'): string {
  return t.write(join('.serenity-safe-on'), content)
}

/**
 * 一层 `AGENT_SESSIONS/` 骨架（不含具体轨迹）。
 *
 * 需要"目录在、但里面没有合法轨迹"这类负控时用它。
 */
export function makeAgentSessionsDir(t: TempDir): string {
  const p = join(t.path, 'AGENT_SESSIONS')
  mkdirSync(p, { recursive: true })
  return p
}
