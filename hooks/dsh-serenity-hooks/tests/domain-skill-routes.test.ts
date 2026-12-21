/**
 * domain-skill-routes.test.ts —— 路径级说明书装配的判据钉
 *
 * owner 令（2026-12-02）：「除了按站，还支持按站里的 url 支持通配」
 *
 * 本文件钉四类判据（每类都有对应的变异点，见各用例注释）：
 *   A. 通配命中（已在 route-match.test.ts 覆盖，这里只验"装配层真的用了它"）
 *   B. **预算**：站点级与路径级共用 8 KB，⛔ 不是各 8 KB
 *   C. **顺序**：路径级优先保留（具体 > 背景），被挤掉的一方**必须显式说出来**
 *   D. **未命中零噪声**（设计判据 2）；但**配置写错必须报**（两者是不同的事）
 *   E. **逃逸守卫**：`routes.json` 的 `file` 只认裸 `.md` 文件名
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  DOMAIN_SKILL_MAX_BYTES,
  ROUTES_FILENAME,
  loadSkillInjection,
  loadSkillInjectionAsync,
  readRoutes,
  readRoutesAsync,
} from '../src/browser/domain-skill.js'

const HOST = 'example.test'
const DIR = 'example.test'

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'dsp-routes-'))
  mkdirSync(join(root, 'BROWSER', DIR), { recursive: true })
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function writeSite(text: string): void {
  writeFileSync(join(root, 'BROWSER', DIR, 'SKILL.md'), text, 'utf8')
}

function writeRouteFile(name: string, text: string): void {
  writeFileSync(join(root, 'BROWSER', DIR, name), text, 'utf8')
}

function writeRoutes(routes: unknown): void {
  writeFileSync(join(root, 'BROWSER', DIR, ROUTES_FILENAME), JSON.stringify({ routes }), 'utf8')
}

describe('A 命中：装配层真的用了通配', () => {
  it('A1 命中的路径级文档被注入，且抬头点明是哪条 pattern', () => {
    writeRouteFile('pd.md', '# 页面设计器的坑\n')
    writeRoutes([{ pattern: '/tgpd/page-designer/**', file: 'pd.md' }])
    const out = loadSkillInjection(root, `https://${HOST}`, '/tgpd/page-designer/x/1')
    expect(out).toContain('# 页面设计器的坑')
    expect(out).toContain('/tgpd/page-designer/**')
    expect(out).toContain('pd.md')
  })

  it('A2 不命中的 pattern 不注入（⛔ 不做子串包含）', () => {
    writeRouteFile('pd.md', 'SECRET')
    writeRoutes([{ pattern: '/api', file: 'pd.md' }])
    const out = loadSkillInjection(root, `https://${HOST}`, '/api-v2-evil')
    expect(out).not.toContain('SECRET')
  })

  it('A3 多条同时命中 ⇒ 按清单顺序全部注入（顺序是人的意图，⛔ 不排序）', () => {
    writeRouteFile('a.md', 'AAA')
    writeRouteFile('b.md', 'BBB')
    writeRoutes([
      { pattern: '/x/**', file: 'a.md' },
      { pattern: '/x/y', file: 'b.md' },
    ])
    const out = loadSkillInjection(root, `https://${HOST}`, '/x/y')
    expect(out.indexOf('AAA')).toBeGreaterThan(-1)
    expect(out.indexOf('BBB')).toBeGreaterThan(out.indexOf('AAA'))
  })
})

describe('B/C 预算与顺序', () => {
  it('B1 站点级与路径级**共用** 8 KB（变异：各给 8 KB ⇒ 本条红）', () => {
    // 各 6 KB：若各给 8 KB，两者都会完整注入（总 12 KB）；共用则必有截断
    writeSite('S'.repeat(6 * 1024))
    writeRouteFile('pd.md', 'R'.repeat(6 * 1024))
    writeRoutes([{ pattern: '/p', file: 'pd.md' }])
    const out = loadSkillInjection(root, `https://${HOST}`, '/p')
    // 正文总量不得超过预算 + 抬头/记号等少量开销
    const bodyBytes = Buffer.byteLength(out.replace(/────[^─]*────\n/g, ''), 'utf8')
    expect(bodyBytes).toBeLessThanOrEqual(DOMAIN_SKILL_MAX_BYTES + 512)
  })

  it('C1 路径级优先：站点级被挤掉时**显式说出来**并给路径（变异：静默丢 ⇒ 本条红）', () => {
    writeSite('S'.repeat(7 * 1024))
    writeRouteFile('pd.md', 'R'.repeat(7 * 1024))
    writeRoutes([{ pattern: '/p', file: 'pd.md' }])
    const out = loadSkillInjection(root, `https://${HOST}`, '/p')
    expect(out).toContain('RRRRR') // 路径级留下了
    expect(out).toMatch(/本站说明书.*(未注入|挤掉)/)
    expect(out).toContain('SKILL.md') // 必须给得到路径
  })

  it('C2 站点级有空间时完整注入，且排在路径级之后', () => {
    writeSite('SITE-BACKGROUND')
    writeRouteFile('pd.md', 'PAGE-SPECIFIC')
    writeRoutes([{ pattern: '/p', file: 'pd.md' }])
    const out = loadSkillInjection(root, `https://${HOST}`, '/p')
    expect(out).toContain('SITE-BACKGROUND')
    expect(out).toContain('PAGE-SPECIFIC')
    expect(out.indexOf('PAGE-SPECIFIC')).toBeLessThan(out.indexOf('SITE-BACKGROUND'))
  })
})

describe('D 未命中零噪声 vs 配置错误必须报', () => {
  it('D1 站无说明书且无路由 ⇒ 空串（回执一字不变）', () => {
    expect(loadSkillInjection(root, `https://${HOST}`, '/anything')).toBe('')
  })

  it('D2 有 routes.json 但一条都没命中、也没有站点级 ⇒ 空串（⛔ 不说"有清单但没命中"）', () => {
    writeRouteFile('pd.md', 'X')
    writeRoutes([{ pattern: '/other', file: 'pd.md' }])
    expect(loadSkillInjection(root, `https://${HOST}`, '/mine')).toBe('')
  })

  it('D3 清单指向的文件不存在 ⇒ **必须报**（变异：静默跳过 ⇒ 本条红）', () => {
    writeRoutes([{ pattern: '/p', file: 'missing.md' }])
    const out = loadSkillInjection(root, `https://${HOST}`, '/p')
    expect(out).toContain('missing.md')
    expect(out).toMatch(/不存在|没有生效/)
  })

  it('D4 JSON 坏 ⇒ 报出来，⛔ 静默', () => {
    writeFileSync(join(root, 'BROWSER', DIR, ROUTES_FILENAME), '{ not json', 'utf8')
    const out = loadSkillInjection(root, `https://${HOST}`, '/p')
    expect(out).toContain('无法解析')
  })
})

describe('E 逃逸守卫与入口校验', () => {
  it('E1 file 含 .. / 路径分隔 / 非 .md ⇒ 拒绝且记 problem（变异：放行 ⇒ 本条红）', () => {
    writeRoutes([
      { pattern: '/a', file: '../../localstore.json' },
      { pattern: '/b', file: 'sub/x.md' },
      { pattern: '/c', file: 'x.txt' },
      { pattern: '/d', file: 'ok.md' },
    ])
    const { routes, problems } = readRoutes(root, `https://${HOST}`)
    expect(routes.map((r) => r.file)).toEqual(['ok.md'])
    expect(problems.length).toBe(3)
  })

  it('E2 缺 pattern / 缺 file 的条目逐条丢弃，⛔ 不带整份清单', () => {
    writeRoutes([{ file: 'a.md' }, { pattern: '/b' }, { pattern: '/c', file: 'c.md' }])
    const { routes, problems } = readRoutes(root, `https://${HOST}`)
    expect(routes.length).toBe(1)
    expect(problems.length).toBe(2)
  })
})

describe('F async 变体与同步入口同值', () => {
  it('readRoutesAsync 与 readRoutes 同值（无文件 / 命中 / 坏条目三态）', async () => {
    expect(await readRoutesAsync(root, `https://${HOST}`)).toEqual(readRoutes(root, `https://${HOST}`))
    writeRouteFile('pd.md', '# 页面设计器的坑\n')
    writeRoutes([
      { pattern: '/p', file: 'pd.md' },
      { pattern: '/bad', file: '../x.md' },
    ])
    expect(await readRoutesAsync(root, `https://${HOST}`)).toEqual(readRoutes(root, `https://${HOST}`))
  })

  it('loadSkillInjectionAsync 与 loadSkillInjection 同值（命中站点/路径、预算、诊断）', async () => {
    writeSite('# 站点级说明\n内容')
    writeRouteFile('pd.md', '# 路径级说明\n内容')
    writeRoutes([{ pattern: '/p/**', file: 'pd.md' }])
    const url = `https://${HOST}`
    expect(await loadSkillInjectionAsync(root, url, '/p/x')).toBe(loadSkillInjection(root, url, '/p/x'))
    expect(await loadSkillInjectionAsync(root, url, '/other')).toBe(loadSkillInjection(root, url, '/other'))
  })

  it('loadSkillInjectionAsync 同样报出缺失文件与坏 JSON（⛔ 静默）', async () => {
    writeRoutes([{ pattern: '/p', file: 'missing.md' }])
    const out = await loadSkillInjectionAsync(root, `https://${HOST}`, '/p')
    expect(out).toContain('missing.md')
    expect(out).toMatch(/不存在|没有生效/)
    writeFileSync(join(root, 'BROWSER', DIR, ROUTES_FILENAME), '{ not json', 'utf8')
    expect(await loadSkillInjectionAsync(root, `https://${HOST}`, '/p')).toContain('无法解析')
  })
})
