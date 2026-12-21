/**
 * tools/git/gates.ts — ACC-native pre-commit gate: pom/deploy version lines must not change.
 *
 * Port of the container-side git-gates check so every CCC gets the same guard without
 * importing container libraries. The gate compares the version lines against the merge-base
 * of the branch base (origin/develop) so "restoring a mistaken edit" is allowed; when the
 * base is unavailable it falls back to HEAD (fail-closed, no relaxation).
 */

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { git } from './run.js'

export type GateVerdict =
  | { status: 'pass'; detail: string }
  | { status: 'reject'; code: string; detail: string; fix: string; offenders?: string[] }
  | { status: 'unknown'; detail: string }

function parentVersionOf(xml: string): string | null {
  const parentBlock = xml.replace(/<!--[\s\S]*?-->/g, '').match(/<parent\b[^>]*>([\s\S]*?)<\/parent>/)
  if (!parentBlock) return null
  const version = parentBlock[1]!.match(/<version>\s*([^<]+?)\s*<\/version>/)
  return version ? version[1]! : null
}

function directChildText(xml: string, child: string): string | null {
  const root = xml.match(/<project\b[^>]*>/)
  if (!root || root.index === undefined) return null
  const endIdx = xml.lastIndexOf('</project>')
  if (endIdx < 0) return null
  let depth = 1
  let i = root.index + root[0].length
  while (i < endIdx) {
    const lt = xml.indexOf('<', i)
    if (lt < 0 || lt >= endIdx) break
    if (xml.startsWith('<!--', lt)) {
      const end = xml.indexOf('-->', lt + 4)
      i = end < 0 ? xml.length : end + 3
      continue
    }
    const gt = xml.indexOf('>', lt)
    if (gt < 0) break
    const tag = xml.slice(lt + 1, gt).trim()
    const closing = tag.startsWith('/')
    const selfClosing = tag.endsWith('/')
    const name = (tag.match(/^\/?\s*([\w:.-]+)/) || [])[1] || ''
    if (!closing && !selfClosing) {
      if (depth === 1 && name === child) {
        const closeTag = `</${child}>`
        const closeIdx = xml.indexOf(closeTag, gt + 1)
        if (closeIdx < 0) return null
        return xml.slice(gt + 1, closeIdx).trim() || null
      }
      depth++
    } else if (closing) {
      depth--
    }
    i = gt + 1
  }
  return null
}

function projectVersionOf(xml: string): string | null {
  const cleaned = xml.replace(/<!--[\s\S]*?-->/g, '')
  return directChildText(cleaned, 'version')
}

function versionLineFiles(changed: string[]): string[] {
  return changed.filter((p) => {
    const base = p.split('/').pop() || ''
    return base === 'pom.xml' || base === 'deploy.xml'
  })
}

export function isTempFixBranch(branch: string): boolean {
  return /^fix-[A-Za-z0-9._-]+-from-(develop|test)(?:$|[-_].*)/.test(branch)
}

/** Changed paths from porcelain (raw output, leading status space preserved). */
export async function changedPaths(root: string): Promise<string[]> {
  const r = await git(root, ['-c', 'core.quotePath=false', 'status', '--porcelain', '--untracked-files=all'])
  if (!r.ok) return []
  return r.stdout
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      let p = line.slice(3)
      const arrow = p.indexOf(' -> ')
      if (arrow >= 0) p = p.slice(arrow + 4)
      return p.trim()
    })
    .filter(Boolean)
}

export async function checkPomVersionLineUnchanged(root: string, baseRef = 'origin/develop'): Promise<GateVerdict> {
  const branch = (await git(root, ['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim()
  if (isTempFixBranch(branch)) {
    return { status: 'pass', detail: `临时修复分支 ${branch} 允许还原目标分支的 pom/deploy 版本行` }
  }
  const files = versionLineFiles(await changedPaths(root))
  if (files.length === 0) return { status: 'pass', detail: '本次未改动 pom.xml/deploy.xml' }

  const base = (await git(root, ['merge-base', baseRef, 'HEAD'])).stdout.trim()
  const offenders: string[] = []
  const lines: string[] = []
  for (const rel of files) {
    const abs = join(root, rel)
    if (!existsSync(abs)) continue
    const afterXml = readFileSync(abs, 'utf-8')
    const after = { parent: parentVersionOf(afterXml), project: projectVersionOf(afterXml) }
    if (base) {
      const baseXml = await git(root, ['show', `${base}:${rel}`])
      if (baseXml.ok) {
        const baseLine = { parent: parentVersionOf(baseXml.stdout), project: projectVersionOf(baseXml.stdout) }
        if (after.parent === baseLine.parent && after.project === baseLine.project) continue
        offenders.push(rel)
        lines.push(
          `  · ${rel} 基线(${base.slice(0, 8)}) parent=${baseLine.parent ?? '(无)'} version=${baseLine.project ?? '(无)'}` +
            ` → 工作区 parent=${after.parent ?? '(无)'} version=${after.project ?? '(无)'}`,
        )
        continue
      }
    }
    const beforeXml = await git(root, ['show', `HEAD:${rel}`])
    if (!beforeXml.ok) continue
    const before = { parent: parentVersionOf(beforeXml.stdout), project: projectVersionOf(beforeXml.stdout) }
    if (before.parent !== after.parent) {
      offenders.push(rel)
      lines.push(`  · ${rel} parent: ${before.parent ?? '(无)'} → ${after.parent ?? '(无)'}`)
    }
    if (before.project !== after.project) {
      offenders.push(rel)
      lines.push(`  · ${rel} version: ${before.project ?? '(无)'} → ${after.project ?? '(无)'}`)
    }
  }
  if (offenders.length === 0) {
    return { status: 'pass', detail: `${files.length} 个 pom/deploy 的版本行未变动` }
  }
  return {
    status: 'reject',
    code: 'POM_VERSION_LINE_CHANGED',
    offenders: [...new Set(offenders)],
    detail:
      `以下文件改动了 pom/deploy 的版本行：\n` +
      lines.join('\n') +
      `\n版本行是分支线标记，改错会在发布合并时触发 CI 的 Illegal version! 硬闸。`,
    fix:
      `版本行不得随业务提交变动：\n` +
      `  ① 还原该行（把误改的版本行改回基线值）后重做非版本行改动；\n` +
      `  ② 版本线调整走发布平台/人工流程，不要混进本提交。`,
  }
}
