/**
 * tools/git/porcelain.ts — parsing helpers for porcelain / check-ignore output.
 *
 * Paths are always read with `core.quotePath=false` so CJK and space paths come back raw;
 * `unquoteGitPath` stays as a defensive fallback for callers that forgot the switch.
 */

import { git } from './run.js'

export interface IgnoredHit {
  /** path relative to the repo root (same shape as the --files entries) */
  file: string
  /** the .gitignore that matched (relative to repo root, or an absolute source as git prints it) */
  source: string
  lineNo: number
  pattern: string
}

/** Read `git status --porcelain` lines with path quoting off. */
export async function runGitStatusLines(root: string): Promise<string[]> {
  const r = await git(root, ['-c', 'core.quotePath=false', 'status', '--porcelain'])
  if (!r.ok) return []
  return (r.stdout || '').split('\n').map((l) => l.replace(/\r$/, '')).filter(Boolean)
}

/** Restore a C-style quoted git path: `"a\346\262\211b"` → `a<CJK>b` */
export function unquoteGitPath(p: string): string {
  if (p.length < 2 || !p.startsWith('"') || !p.endsWith('"')) return p
  const body = p.slice(1, -1)
  const SIMPLE: Record<string, number> = { n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11, '\\': 92, '"': 34 }
  // Git quotes non-ASCII paths as UTF-8 bytes in octal escapes — collect bytes, then decode UTF-8.
  const bytes: number[] = []
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i]!
    if (ch === '\\' && i + 1 < body.length) {
      const m = /^([0-7]{1,3})/.exec(body.slice(i + 1))
      if (m) {
        bytes.push(parseInt(m[1]!, 8))
        i += m[1]!.length
        continue
      }
      const esc = body[i + 1]!
      bytes.push(SIMPLE[esc] ?? esc.charCodeAt(0))
      i += 1
      continue
    }
    const code = ch.charCodeAt(0)
    if (code < 128) bytes.push(code)
    else for (const b of Buffer.from(ch, 'utf8')) bytes.push(b)
  }
  return Buffer.from(bytes).toString('utf8')
}

/** porcelain v1 line → the real file path (drop the 3-char prefix, take the rename target). */
export function porcelainPath(line: string): string {
  const rest = line.slice(3)
  const arrow = rest.indexOf(' -> ')
  const candidate = arrow >= 0 ? rest.slice(arrow + 4) : rest
  return unquoteGitPath(candidate)
}

/** Whether a porcelain path falls inside the --files list (handles trailing slash dirs). */
export function statusInFiles(filePath: string, relFiles: string[]): boolean {
  const p = filePath.replace(/\/+$/, '')
  return relFiles.some((f) => {
    const ff = f.replace(/\/+$/, '')
    return p === ff || p.startsWith(ff + '/')
  })
}

/**
 * Split the --files list into addable / ignored via one `git check-ignore -v`.
 * Exit 0 = at least one ignored; 1 = none; other = cannot decide → treat all as addable
 * so git add itself surfaces the failure.
 */
export async function checkIgnoreHits(
  relFiles: string[],
  root: string,
): Promise<{ addable: string[]; ignored: IgnoredHit[] }> {
  if (relFiles.length === 0) return { addable: [], ignored: [] }
  const r = await git(root, ['-c', 'core.quotePath=false', 'check-ignore', '-v', '--', ...relFiles])
  if (!r.ok) {
    return { addable: [...relFiles], ignored: [] }
  }
  const ignored: IgnoredHit[] = []
  for (const line of (r.stdout || '').split('\n').map((l) => l.replace(/\r$/, '')).filter(Boolean)) {
    const tab = line.indexOf('\t')
    if (tab < 0) continue
    const left = line.slice(0, tab)
    const file = unquoteGitPath(line.slice(tab + 1))
    // <source>:<lineno>:<pattern> — the pattern may contain ':' so only split the first two
    const c1 = left.indexOf(':')
    const c2 = c1 >= 0 ? left.indexOf(':', c1 + 1) : -1
    if (c1 < 0 || c2 < 0) continue
    const source = left.slice(0, c1)
    const lineNo = parseInt(left.slice(c1 + 1, c2), 10)
    const pattern = left.slice(c2 + 1)
    ignored.push({ file, source, lineNo, pattern })
  }
  const ignoredSet = new Set(ignored.map((h) => h.file))
  return {
    addable: relFiles.filter((f) => !ignoredSet.has(f)),
    ignored,
  }
}

/** Unmerged conflict paths from porcelain lines (UU/AA/DD/UD/DU/AU/UA). */
export function conflictFilesOf(statusLines: string[]): string[] {
  return statusLines
    .filter((l) => /^(UU|AA|DD|UD|DU|AU|UA)/.test(l))
    .map((l) => porcelainPath(l))
}
