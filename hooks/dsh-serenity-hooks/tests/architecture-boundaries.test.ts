/**
 * architecture-boundaries.test.ts — 架构护栏（2026-12-30 拍 3 分层重组固化）
 *
 * 判据与 `docs/01-architecture.md` §3 对齐，只钉「能被机器判定」的四条：
 *  ① 基座：`kernel/` 与 `host/` 运行期只互相依赖（不 import 任何业务域）。
 *  ② 轨迹域（L1）：`trajectory/` 运行期只依赖 `trajectory/`、`kernel/`、`host/`
 *     与两个已声明的纯 fs 叶（`skills/discovery.ts`、`skills/resource-index.ts`）。
 *  ③ 无模块级运行期循环依赖（文件级 SCC 长度 > 1 即红）。
 *  ④ 装配根唯一：除 `index.ts` 外不得有 src 文件 import `src/index.ts`；
 *     `client/` 运行期只依赖 `client/` 与两个 server/client 共享纯叶
 *     （`email/accounts.ts`、`tools/serenity-bash/commands-input.ts`）。
 *
 * 边界（诚实）：
 *  · 只判**运行期** import（`import type` / 纯类型再导出不算 —— 类型被擦除，无运行时耦合）。
 *  · 不判「宿主服务访问必须经 host/access」——那是 `tests/host-call-sites.test.ts` 的判据。
 *  · 不判目录级无环：2026-12-30 实测 `surface↔tools∧seams∧wake` 等目录互指仍存在
 *    （文件级无环），目录级分层只对 L0/L1 成立，写进 `docs/01-architecture.md` §3。
 */
import { describe, it, expect } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const SRC_DIR = resolve(fileURLToPath(new URL('../src', import.meta.url)))

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e)
    if (statSync(p).isDirectory()) walk(p, out)
    else if (/\.(ts|tsx)$/.test(e) && !e.endsWith('.d.ts')) out.push(p)
  }
  return out
}

/** 运行期相对 import 描述符（静态 import / export…from / 动态 import()）；排除 `import type` 与括号内全 `type` 的具名导入 */
export function runtimeSpecifiers(text: string): string[] {
  const out: string[] = []
  const stat = /^[ \t]*(?:import|export)\s+(type\s+)?([^;]*?)\s+from\s+['"]([^'"]+)['"]/gm
  for (const m of text.matchAll(stat)) {
    if (m[1]?.trim() === 'type') continue
    const clause = m[2] ?? ''
    const named = clause.match(/^\{[\s\S]*\}$/)
    if (named && /^\{\s*(?:type\s+[^,}]+\s*,?\s*)+\}$/.test(named[0].trim())) continue
    if (m[3] && m[3].startsWith('.')) out.push(m[3])
  }
  const side = /^[ \t]*import\s+['"]([^'"]+)['"]/gm
  for (const m of text.matchAll(side)) {
    if (m[1] && m[1].startsWith('.')) out.push(m[1])
  }
  const dyn = /(?:^|[^.\w])import\s*\(\s*['"]([^'"]+)['"]\s*\)/g
  for (const m of text.matchAll(dyn)) {
    if (m[1] && m[1].startsWith('.')) out.push(m[1])
  }
  return out
}

/** 相对描述符 → src 内相对 .ts/.tsx 路径；解析不到（外部/不存在）返回 null */
export function resolveSrcFile(fromRel: string, spec: string, srcSet: Set<string>): string | null {
  const raw = posix.normalize(posix.join(posix.dirname(fromRel), spec))
  const cands = [raw, raw.replace(/\.js$/, '.ts'), `${raw}.ts`, `${raw}.tsx`, `${raw}/index.ts`, `${raw}/index.tsx`]
  for (const c of cands) if (srcSet.has(c)) return c
  return null
}

export interface SrcGraph {
  files: string[]
  /** fromRel → 运行期依赖的 src 内相对路径集合 */
  deps: Map<string, string[]>
}

export function buildGraph(srcDir: string): SrcGraph {
  const files = walk(srcDir).map((f) => relative(srcDir, f).split('\\').join('/'))
  const srcSet = new Set(files)
  const deps = new Map<string, string[]>()
  for (const rel of files) {
    const text = readFileSync(join(srcDir, rel), 'utf-8')
    const targets = new Set<string>()
    for (const s of runtimeSpecifiers(text)) {
      const t = resolveSrcFile(rel, s, srcSet)
      if (t !== null) targets.add(t)
    }
    deps.set(rel, [...targets].sort())
  }
  return { files, deps }
}

const graph = buildGraph(SRC_DIR)

const ALLOWED: Record<string, (rel: string) => boolean> = {
  kernel: (t) => t.startsWith('kernel/') || t.startsWith('host/'),
  host: (t) => t.startsWith('host/') || t.startsWith('kernel/'),
  trajectory: (t) =>
    t.startsWith('trajectory/') || t.startsWith('kernel/') || t.startsWith('host/')
    || t === 'skills/discovery.ts' || t === 'skills/resource-index.ts',
}

describe('架构护栏：基座与轨迹域的依赖方向（运行期 import）', () => {
  for (const [domain, allowed] of Object.entries(ALLOWED)) {
    it(`${domain}/ 只可依赖 ${domain === 'trajectory' ? 'trajectory|kernel|host + 2 个纯 fs 叶' : 'kernel|host 基座'}`, () => {
      const violations: string[] = []
      for (const rel of graph.files) {
        if (!rel.startsWith(`${domain}/`)) continue
        for (const t of graph.deps.get(rel) ?? []) {
          if (!allowed(t)) violations.push(`${rel} -> ${t}`)
        }
      }
      for (const v of violations) expect(v).toBe('')
      expect(violations).toEqual([])
    })
  }

  it('判据自证：确实扫到了三个域的源文件（空扫描域 = 假绿）', () => {
    for (const domain of ['kernel/', 'host/', 'trajectory/']) {
      expect(graph.files.some((f) => f.startsWith(domain))).toBe(true)
    }
  })

  it('正控：违规边会被判出（kernel → trajectory 被拒）', () => {
    expect(ALLOWED.kernel!('trajectory/core.ts')).toBe(false)
    expect(ALLOWED.trajectory!('surface/http.ts')).toBe(false)
    expect(ALLOWED.trajectory!('wake/scheduler.ts')).toBe(false)
    expect(ALLOWED.trajectory!('kernel/ccc.ts')).toBe(true)
  })
})

describe('架构护栏：无模块级运行期循环依赖', () => {
  it('文件级 SCC 长度 > 1 = 环', () => {
    const idx = new Map<string, number>()
    const low = new Map<string, number>()
    const on = new Set<string>()
    const st: string[] = []
    let counter = 0
    const cycles: string[][] = []
    const strong = (v: string): void => {
      idx.set(v, counter); low.set(v, counter); counter++
      st.push(v); on.add(v)
      for (const w of graph.deps.get(v) ?? []) {
        if (!idx.has(w)) { strong(w); low.set(v, Math.min(low.get(v)!, low.get(w)!)) }
        else if (on.has(w)) low.set(v, Math.min(low.get(v)!, idx.get(w)!))
      }
      if (low.get(v) === idx.get(v)) {
        const comp: string[] = []
        for (;;) { const w = st.pop()!; on.delete(w); comp.push(w); if (w === v) break }
        if (comp.length > 1) cycles.push(comp.sort())
      }
    }
    for (const v of graph.files) if (!idx.has(v)) strong(v)
    for (const c of cycles) expect(c.join(' , ')).toBe('')
    expect(cycles).toEqual([])
  })
})

describe('架构护栏：装配根唯一与 client 面依赖', () => {
  it('除 index.ts 外不得有 src 文件 import src/index.ts', () => {
    const bad = graph.files.filter((rel) => rel !== 'index.ts' && (graph.deps.get(rel) ?? []).includes('index.ts'))
    expect(bad).toEqual([])
  })

  it('client/ 运行期只依赖 client/ 与两个共享纯叶（email/accounts.ts、tools/serenity-bash/commands-input.ts）', () => {
    const shared = new Set(['email/accounts.ts', 'tools/serenity-bash/commands-input.ts'])
    const violations: string[] = []
    for (const rel of graph.files) {
      if (!rel.startsWith('client/')) continue
      for (const t of graph.deps.get(rel) ?? []) {
        if (!t.startsWith('client/') && !shared.has(t)) violations.push(`${rel} -> ${t}`)
      }
    }
    for (const v of violations) expect(v).toBe('')
    expect(violations).toEqual([])
  })

  it('共享纯叶自身不依赖业务域（否则「纯叶」名不符实）', () => {
    for (const leaf of ['email/accounts.ts', 'skills/discovery.ts', 'skills/resource-index.ts']) {
      for (const t of graph.deps.get(leaf) ?? []) {
        expect(t, `${leaf} -> ${t}`).toMatch(/^(email\/config-types\.ts|kernel\/.*)$/)
      }
    }
  })
})

describe('解析器自证（正控 / 负控）', () => {
  it('运行期 import 被收；type-only 被排除', () => {
    expect(runtimeSpecifiers(`import { a } from './x.js'\nimport type { B } from './y.js'\nimport { type C } from './z.js'\nimport './side.js'`))
      .toEqual(['./x.js', './side.js'])
    expect(runtimeSpecifiers(`export type { D } from './d.js'\nexport { e } from './e.js'`)).toEqual(['./e.js'])
  })

  it('resolveSrcFile：.js 说明符映射到 .ts；未知返回 null', () => {
    const set = new Set(['a/b.ts', 'c/index.ts'])
    expect(resolveSrcFile('x.ts', './a/b.js', set)).toBe('a/b.ts')
    expect(resolveSrcFile('x.ts', './c/index.js', set)).toBe('c/index.ts')
    expect(resolveSrcFile('x.ts', './nope.js', set)).toBeNull()
  })
})
