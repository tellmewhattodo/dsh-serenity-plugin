import { describe, it, expect } from 'vitest'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { resolve, dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * src↔tests 镜像一致性门禁（P2-2，2026-09-05 可测试可验证方向——防新 src 模块无测试裸奔）。
 *
 * 规则：src/ 下每个业务模块（排除 index/constants/json 聚合壳 + client tsx/css/d.ts——
 * client 组件无 node 测试框架，由 client/tsconfig typecheck + client-css-tokens 守护）必须满足：
 *   ① tests/<同名>.test.ts 存在（镜像约定），**或**
 *   ② 被 ≥1 个测试文件 import（间接覆盖——模块可能并入其他测试，如 git-ops→ops.test）
 * 任一无测试引用的 src 业务模块 → 测试失败 → 新模块立即暴露。
 *
 * 审计实证（2026-09-05）：曾裸奔的 seams/opencode-skills.ts（funcs 0）与
 * client/image-fallback-api.ts 已补测试；本门禁固化防再犯。
 * （image-fallback-api.ts 已于 2026-12-18 随图片落盘整体删除。）
 */
const __filename = fileURLToPath(import.meta.url)
const HOOKS_DIR = resolve(dirname(__filename), '..')
const SRC_DIR = join(HOOKS_DIR, 'src')
const TESTS_DIR = join(HOOKS_DIR, 'tests')

/** 聚合壳/基础设施——不要求独立测试（index 装配经 register.test，constants/json 纯字面量） */
const SKIP_BASENAMES = new Set(['index.ts', 'constants.ts', 'json.ts', 'css-modules.d.ts'])
/** client 浏览器面：tsx/css 无 node 测试框架（typecheck + css-token 门禁守护）；api ts 已要求测试 */
const SKIP_CLIENT_SUFFIX = ['.tsx', '.css']
/**
 * 显式间接覆盖白名单（模块无测试直接 import，但经宿主模块被测试执行——覆盖率实证见 coverage 报告）：
 *  - auth / proxy（`gateway/auth.ts` / `gateway/proxy.ts`）：`gateway/server.ts` import 它们
 *    → gateway.test.ts 执行（auth 94.7% / proxy 100%）；2026-10-19 目录域化后按**新基名**登记
 *  - tools/* 薄壳（cognitive-trajectory/cce/eap/neat）：
 *    纯 defineTool 注册壳或知识内容源（cce/eap/neat 供 praxis import），逻辑在同域 service 层；
 *    存在性/注册契约由 register.test.ts 保障；praxis 有独立镜像测试。
 *    🔵 2026-10-19（S8 目录域化）：`cc-fs`/`git`/`kit`/`msm`/`localstore` 五条已**删除** ——
 *    那五个薄壳搬成了 `tools/<能力>/index.ts`，而 `index.ts` 在 {@link SKIP_BASENAMES} 里（聚合壳免测）
 *    ⇒ 白名单行不再有用。**留死行比删更坏**：它会在下次出现同名模块时静默豁免。
 *    🔵 2026-10-28：`cheap-worker.ts` 已随工具整条下线删除 ⇒ 同判据，删掉这一行。
 * 新增 src 模块一律走镜像或直接 import；需间接豁免须在此显式登记 + 注明宿主与实证
 */
const INDIRECT_COVERED = new Set([
  'auth.ts',
  'proxy.ts',
  'cognitive-trajectory.ts',
  'cce.ts',
  'eap.ts',
  'neat.ts',
  // v1.158.0：serenity_bash 原生命令的**纯类型**契约（无运行时代码；被 native.ts 与九个能力模块 import type）
  'capability.ts',
  // v1.166.1-dev.6：email 配置形状的**纯类型**模块（无运行时代码；client 面板与服务端共同 import type）
  'config-types.ts',
])

function collectSrcTs(dir: string, base: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const rel = relative(base, full).split('\\').join('/')
    if (statSync(full).isDirectory()) {
      out.push(...collectSrcTs(full, base))
    } else if (entry.endsWith('.ts') && !SKIP_BASENAMES.has(entry)) {
      out.push(rel)
    }
  }
  return out
}

function isClientBrowserFile(rel: string): boolean {
  return rel.startsWith('client/') && SKIP_CLIENT_SUFFIX.some((s) => rel.endsWith(s))
}

/** 全测试文件内容拼接（一次读，供引用检查）——**递归**：src/host/access.ts 的镜像位于
 *  tests/host/access.test.ts（v1.30.8：门禁原先只 readdir 顶层，嵌套测试目录对门禁不可见） */
function allTestsContent(): string {
  return collectTestFiles(TESTS_DIR).map((f) => readFileSync(join(TESTS_DIR, f), 'utf-8')).join('\n')
}

/** 递归收集测试文件（相对 TESTS_DIR 的路径，正斜杠） */
function collectTestFiles(dir: string, base = dir): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    if (statSync(full).isDirectory()) {
      out.push(...collectTestFiles(full, base))
    } else if (entry.endsWith('.test.ts')) {
      out.push(relative(base, full).split('\\').join('/'))
    }
  }
  return out
}

describe('src↔tests 镜像一致性门禁（P2-2，防 src 模块无测试裸奔）', () => {
  const srcModules = collectSrcTs(SRC_DIR, SRC_DIR)
    .filter((rel) => !rel.startsWith('client/') || !isClientBrowserFile(rel))
    .filter((rel) => !rel.includes('client/')) // client api 有测试但浏览器 tsx 排除——按文件粒度在循环内判
  const testFiles = collectTestFiles(TESTS_DIR)
  const testsContent = allTestsContent()

  const uncovered = srcModules.filter((rel) => {
    // 浏览器 tsx/css 排除（无 node 测试框架；typecheck + css-token 守护）
    if (rel.startsWith('client/') && /\.(tsx|css)$/.test(rel)) return false
    // 显式间接覆盖白名单（见 INDIRECT_COVERED 注释）
    if (INDIRECT_COVERED.has(rel.split('/').pop()!)) return false
    // 镜像：tests/<rel>.test.ts（含嵌套目录）或 tests/<basename>.test.ts（同目录约定）
    const base = rel.split('/').pop()!.replace(/\.ts$/, '')
    const mirrorRel = rel.replace(/\.ts$/, '.test.ts')
    const mirror = testFiles.some((f) => f === mirrorRel || f === `${base}.test.ts`)
    if (mirror) return false
    // 间接：模块的**路径尾**出现在任一测试 import 里。
    // 🔴 用路径尾、不用 basename：`tools/<能力>/service.ts` 这种**同名分居**的模块
    // （2026-10-19 S8 有 6 个）若按 basename 判，一个测试覆盖了其中一个就把其余 5 个一起"算过"
    // ⇒ 门禁粒度塌掉。路径尾（`tools/fs/service.js`）逐域唯一，判据不塌。
    const relTail = rel.replace(/\.ts$/, '.js').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const importRef = new RegExp(`['"][^'"]*${relTail}['"]`).test(testsContent)
    return !importRef
  })

  it('每个 src 业务模块都有测试覆盖（镜像文件或测试 import）', () => {
    // 逐项断言（vitest 显示每个裸奔模块）
    for (const rel of uncovered) {
      expect(`${rel} 无任何测试引用（镜像 tests/${rel.replace(/\.ts$/, '.test.ts')} 缺失或未被 import）`).toBe('covered')
    }
    expect(uncovered).toEqual([])
  })
})
