/**
 * opencode-scan.ts — opencode skill 标准扫描（纯逻辑，零 DSH 依赖）
 *
 * 兼容 opencode 的 skill 标准：`.opencode/skills/<name>/SKILL.md`
 * （frontmatter: name/description/whenToUse；结构含 references/、scripts/）。
 *
 * 🔴 同步导出与 `*Async` 变体并存：provider 的每请求路径（`seams/opencode-skills.ts`）走异步版，
 *    同步版保留给本身是同步契约的调用点（`surface/status.ts` 等）。frontmatter 解析共用一份。
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'

interface OpencodeSkillMeta {
  name: string
  description: string
  whenToUse?: string
}

interface OpencodeSkill {
  name: string
  dir: string
  meta: OpencodeSkillMeta
  content: string
  path: string
}

/** 解析 --- 分隔的 YAML frontmatter（只需 name/description/whenToUse） */
export function parseFrontmatter(raw: string): { meta: OpencodeSkillMeta; content: string } {
  // BOM 剥离（Windows 审计问题 16）：带 \uFEFF 的 SKILL.md 会使 /^---/ 检测失败 → 技能被丢弃
  const text = raw.replace(/^\uFEFF/, '')
  const m = /^---\s*\n([\s\S]*?)\n---\s*\n?/.exec(text)
  if (!m) return { meta: { name: '', description: '' }, content: text }
  const fm = m[1]!
  const body = text.slice(m[0].length)
  const grab = (key: string): string | undefined => {
    const line = fm.split('\n').find((l) => l.startsWith(`${key}:`))
    if (!line) return undefined
    return line.slice(key.length + 1).trim().replace(/^['"]|['"]$/g, '')
  }
  const meta: OpencodeSkillMeta = {
    name: grab('name') ?? '',
    description: grab('description') ?? '',
  }
  const whenToUse = grab('whenToUse')
  if (whenToUse) meta.whenToUse = whenToUse
  return { meta, content: body }
}

/** 扫描 CCC 的 .opencode/skills（一级目录 + SKILL.md 存在性） */
export function listOpencodeSkillDirs(root: string): string[] {
  const dir = join(root, '.opencode', 'skills')
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => join(dir, e.name))
    .filter((d) => existsSync(join(d, 'SKILL.md')))
}

/** `existsSync` 的 async 等价（任何 stat 失败 ⇒ false） */
async function existsAsync(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

/** `listOpencodeSkillDirs` 的 async 变体（顺序/过滤规则一致，只换 fs/promises） */
export async function listOpencodeSkillDirsAsync(root: string): Promise<string[]> {
  const dir = join(root, '.opencode', 'skills')
  if (!(await existsAsync(dir))) return []
  const entries = await readdir(dir, { withFileTypes: true })
  const out: string[] = []
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const d = join(dir, entry.name)
    if (await existsAsync(join(d, 'SKILL.md'))) out.push(d)
  }
  return out
}

/** 加载一个 opencode skill（frontmatter 解析 + 正文）；读失败（EPERM/占用等）返回 null，单目录容错 */
export function loadOpencodeSkill(skillDir: string): OpencodeSkill | null {
  let raw: string
  try {
    raw = readFileSync(join(skillDir, 'SKILL.md'), 'utf-8')
  } catch {
    return null
  }
  const { meta, content } = parseFrontmatter(raw)
  return { name: meta.name, dir: skillDir, meta, content, path: join(skillDir, 'SKILL.md') }
}

/** `loadOpencodeSkill` 的 async 变体（读失败同样返回 null，单目录容错） */
export async function loadOpencodeSkillAsync(skillDir: string): Promise<OpencodeSkill | null> {
  let raw: string
  try {
    raw = await readFile(join(skillDir, 'SKILL.md'), 'utf-8')
  } catch {
    return null
  }
  const { meta, content } = parseFrontmatter(raw)
  return { name: meta.name, dir: skillDir, meta, content, path: join(skillDir, 'SKILL.md') }
}
