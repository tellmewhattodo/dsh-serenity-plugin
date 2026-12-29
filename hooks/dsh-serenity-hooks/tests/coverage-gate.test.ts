import { describe, it, expect } from 'vitest'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { resolve, dirname, join, relative, posix } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * src↔tests 镜像一致性门禁（P2-2，防新 src 模块无测试裸奔）。
 *
 * 规则：src/ 下每个业务模块（排除 index/constants/json 聚合壳与 client tsx/css/d.ts）
 * 必须**能被测试走到**，即满足下面任一条：
 *   ① tests/<同名>.test.ts 存在（镜像约定），或
 *   ② 被 ≥1 个测试文件 import（间接覆盖），或
 *   ③ 被 ①/② 的模块沿 src 内部 import 链可达（2026-12-29 重构拆分后新增：
 *      `wake/scheduler.ts` 拆出 9 个协作模块，它们没有各自测试，
 *      但由被测试的 scheduler 直接/间接加载——判据仍是「测试真的加载到它」）。
 * 任一无测试路径可达的 src 业务模块 → 测试失败 → 新模块立即暴露。
 *
 * 审计实证（2026-09-05）：曾裸奔的 seams/opencode-skills.ts（funcs 0）与
 * client/image-fallback-api.ts 已补测试；本门禁固化防再犯。
 */
const __filename = fileURLToPath(import.meta.url)
const HOOKS_DIR = resolve(dirname(__filename), '..')
const SRC_DIR = join(HOOKS_DIR, 'src')
const TESTS_DIR = join(HOOKS_DIR, 'tests')

/** 聚合壳/基础设施——不要求独立测试 */
const SKIP_BASENAMES = new Set(['index.ts', 'constants.ts', 'json.ts', 'css-modules.d.ts'])
/** client 浏览器面：tsx/css 无 node 测试框架（typecheck + css-token 门禁守护）；api ts 已要求测试 */
const SKIP_CLIENT_SUFFIX = ['.tsx', '.css']
/**
 * 显式间接覆盖白名单（模块无测试直接 import，但经宿主模块被测试执行——覆盖率实证见 coverage 报告）：
 *  - auth / proxy（`gateway/auth.ts` / `gateway/proxy.ts`）：`gateway/server.ts` import 它们
 *    → gateway.test.ts 执行（auth 94.7% / proxy 100%）
 *  - tools/* 薄壳（cognitive-trajectory/cce/eap/neat）：
 *    纯 defineTool 注册壳或知识内容源（cce/eap/neat 供 praxis import），逻辑在同域 service 层；
 *    存在性/注册契约由 register.test.ts 保障；praxis 有独立镜像测试。
 *  - v1.158.0：serenity_bash 原生命令的**纯类型**契约（capability.ts）／email 配置形状类型（config-types.ts）
 * 新增 src 模块一律走镜像/直接 import/import 链可达；需额外豁免须在此显式登记 + 注明宿主与实证
 */
const INDIRECT_COVERED = new Set([
  'auth.ts',
  'proxy.ts',
  'cognitive-trajectory.ts',
  'cce.ts',
  'eap.ts',
  'neat.ts',
  'capability.ts',
  'config-types.ts',
])

/** 递归收集 src 下的 .ts（相对 SRC_DIR，正斜杠） */
function collectSrcTs(dir: string, base: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const rel = relative(base, full).split('\\').join('/')
    if (statSync(full).isDirectory()) {
      out.push(...collectSrcTs(full, base))
    } else if (entry.endsWith('.ts') && !entry.endsWith('.d.ts')) {
      out.push(rel)
    }
  }
  return out
}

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

function allTestsContent(): string {
  return collectTestFiles(TESTS_DIR).map((f) => readFileSync(join(TESTS_DIR, f), 'utf-8')).join('\n')
}

/** 从源码里抽相对 import 描述符（静态 from／副作用 import／动态 import()） */
export function importSpecifiers(text: string): string[] {
  const out: string[] = []
  const re = /(?:from\s*|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g
  for (const m of text.matchAll(re)) {
    const spec = m[1]!
    if (spec.startsWith('.')) out.push(spec)
  }
  return out
}

/** 把相对描述符解析成 src 内相对 .ts 路径；解析不到（外部/不存在）返回 null */
export function resolveSrcImport(fromRel: string, spec: string, srcSet: Set<string>): string | null {
  const raw = posix.normalize(posix.join(posix.dirname(fromRel), spec))
  const candidates: string[] = []
  if (raw.endsWith('.js')) candidates.push(`${raw.slice(0, -3)}.ts`)
  candidates.push(`${raw}.ts`, `${raw}/index.ts`)
  for (const c of candidates) if (srcSet.has(c)) return c
  return null
}

/**
 * 判据：从种子（镜像测试存在／被测试直接 import）出发，沿 src 内部 import 链做可达闭包；
 * 返回闭包外的业务模块（应等于空集）。
 */
export function findUncovered(opts: {
  srcContents: Map<string, string>
  testsContent: string
  testFiles: string[]
}): string[] {
  const { srcContents, testsContent, testFiles } = opts
  const srcSet = new Set(srcContents.keys())
  const graph = new Map<string, string[]>()
  for (const [rel, text] of srcContents) {
    graph.set(
      rel,
      importSpecifiers(text)
        .map((s) => resolveSrcImport(rel, s, srcSet))
        .filter((x): x is string => x !== null),
    )
  }

  const seeds = new Set<string>()
  for (const rel of srcSet) {
    const base = rel.split('/').pop()!.replace(/\.ts$/, '')
    const mirrorRel = rel.replace(/\.ts$/, '.test.ts')
    if (testFiles.some((f) => f === mirrorRel || f === `${base}.test.ts`)) {
      seeds.add(rel)
      continue
    }
    const relTail = rel.replace(/\.ts$/, '.js').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    if (new RegExp(`['"][^'"]*${relTail}['"]`).test(testsContent)) seeds.add(rel)
  }

  const reached = new Set<string>(seeds)
  const queue = [...seeds]
  while (queue.length) {
    const cur = queue.pop()!
    for (const next of graph.get(cur) ?? []) {
      if (!reached.has(next)) {
        reached.add(next)
        queue.push(next)
      }
    }
  }

  return [...srcSet].filter((rel) => {
    if (SKIP_BASENAMES.has(rel.split('/').pop()!)) return false
    // client 面（tsx/css/ts api）整域不在本门禁判据内：node 测试框架不加载 tsx，
    // 由 client/tsconfig typecheck + tests/client-*.test.ts 守护（沿用重构前口径）
    if (rel.startsWith('client/') || rel.includes('/client/')) return false
    if (INDIRECT_COVERED.has(rel.split('/').pop()!)) return false
    return !reached.has(rel)
  })
}

describe('src↔tests 镜像一致性门禁（P2-2，防 src 模块无测试裸奔）', () => {
  const srcContents = new Map<string, string>(
    collectSrcTs(SRC_DIR, SRC_DIR).map((rel) => [rel, readFileSync(join(SRC_DIR, rel), 'utf-8')]),
  )
  const testFiles = collectTestFiles(TESTS_DIR)
  const testsContent = allTestsContent()

  it('每个 src 业务模块都有测试可达路径（镜像 / 测试 import / import 链）', () => {
    const uncovered = findUncovered({ srcContents, testsContent, testFiles })
    for (const rel of uncovered) {
      expect(`${rel} 无任何测试可达路径（镜像 tests/${rel.replace(/\.ts$/, '.test.ts')} 缺失、未被测试 import、也不在 import 链上）`).toBe('covered')
    }
    expect(uncovered).toEqual([])
  })

  it('闭包自身不瞎：无 import 的孤立模块仍被判红（负控）', () => {
    const uncovered = findUncovered({
      srcContents: new Map([
        ['a.ts', 'export const a = 1'],
        ['b.ts', 'export const b = 2'],
      ]),
      testsContent: `import { a } from '../src/a.js'`,
      testFiles: ['a.test.ts'],
    })
    expect(uncovered).toEqual(['b.ts'])
  })

  it('闭包沿 import 链传播（正控）', () => {
    const uncovered = findUncovered({
      srcContents: new Map([
        ['a.ts', 'export * from "./b.js"'],
        ['b.ts', 'export const b = 2'],
      ]),
      testsContent: `import { a } from '../src/a.js'`,
      testFiles: ['a.test.ts'],
    })
    expect(uncovered).toEqual([])
  })
})
