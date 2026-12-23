import { join } from 'node:path'
import { check, localFile } from './local.js'
import type { Issue, OnlineOptions } from './types.js'

export function prefixRules(values?: readonly string[]): string[] {
  if (!Array.isArray(values)) return []
  return [...new Set(values.filter(s => typeof s === 'string' && s.length <= 64 &&
    /^[A-Za-z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)*$/.test(s)))]
}

/** An explicit prefix, a dash, and decimal digits. No substring/fuzzy matching. */
export function issueOf(branch: string, prefixes: readonly string[]) {
  const matches = new Set<string>()
  for (const candidate of [branch, branch.replace(/^(?:feature|bugfix)-/, '')]) {
    if (candidate.length > 100) continue
    const match = /^(.+)-[0-9]+$/.exec(candidate)
    if (match?.[1] && prefixes.includes(match[1])) matches.add(candidate)
  }
  return matches.size === 1 ? [...matches][0] : undefined
}

function field(value: unknown, limit: number): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= limit && !/[\x00-\x1f\x7f]/.test(value)
}

export async function snapshotAt(dir: string, number: string): Promise<Issue | undefined> {
  check(/^[A-Za-z][A-Za-z0-9-]*-[0-9]+$/.test(number))
  for (const suffix of ['-full.md', '.md']) {
    try {
      const { text, at } = await localFile(join(dir, 'issue-' + number + suffix), 8192, true)
      const lines = text.split(/\r?\n/)
      const heading = lines[0]?.match(/^#\s+(\S+)\s+-\s+(.{1,256})$/)
      const start = lines.findIndex(line => /^##\s+基础信息\s*$/.test(line))
      if (heading?.[1] !== number || !field(heading[2], 256) || start < 1) continue
      const fields = new Map<string, string>()
      for (const line of lines.slice(start + 1)) {
        if (!line.trim()) continue
        if (!line.startsWith('|')) break
        const row = line.match(/^\|\s*(编号|状态)\s*\|\s*([^|]{1,72})\|\s*$/)
        if (row?.[1] && row[2]) {
          check(!fields.has(row[1]))
          fields.set(row[1], row[2].trim())
        }
      }
      const status = fields.get('状态')
      if (fields.get('编号') === number && field(status, 72)) {
        return { number, title: heading[2].trim(), status, at, source: 'snapshot' }
      }
    } catch { /* A missing or invalid snapshot cannot establish issue status. */ }
  }
  return undefined
}

export function canLookup(online: OnlineOptions | undefined, root: string, number: string) {
  if (!online || online.root !== root || typeof online.getToken !== 'function' ||
      typeof online.origin !== 'string' || typeof online.prefix !== 'string' ||
      online.prefix !== number.slice(0, number.lastIndexOf('-'))) return false
  for (const id of [online.organizationId, online.projectId]) {
    if (typeof id !== 'string' || !/^[0-9]{1,32}$/.test(id)) return false
  }
  try {
    const url = new URL(online.origin)
    return url.protocol === 'https:' &&
      (url.origin === online.origin || url.origin + '/' === online.origin)
  } catch { return false }
}

export async function lookup(online: OnlineOptions, number: string, token: string,
  parent: AbortSignal): Promise<Issue> {
  check(typeof token === 'string' && /^[a-zA-Z0-9._~+/=-]{1,16384}$/.test(token))
  const { projectId, organizationId, origin } = online
  const endpoint = new URL('/agile/v2/projects/' + projectId + '/issues/work_list', origin)
  endpoint.search = new URLSearchParams({ organizationId, page: '0', size: '10' }).toString()
  const signal = AbortSignal.any([parent, AbortSignal.timeout(5500)])
  signal.throwIfAborted()
  const response = await fetch(endpoint.href, {
    method: 'POST', redirect: 'error', signal, credentials: 'omit',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      conditions: [{ field: { fieldCode: 'content', fieldType: 'input', name: 'issueNum', predefined: true },
        relationship: 'AND', operation: 'LIKE', value: { valueStr: number } }],
      emptyCondition: { predefinedFieldCode: [], customFieldIds: [] }, treeFlag: false, withSubIssues: true, page: 0, size: 10,
    }),
  })
  check(response.body)
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    check(response.ok && !response.redirected)
    for (;;) {
      signal.throwIfAborted()
      const { value, done } = await reader.read()
      if (done) break
      total += value.byteLength
      check(total <= 512 * 1024)
      chunks.push(value)
    }
  } finally { void reader.cancel().catch(() => {}) }
  signal.throwIfAborted()
  // Parse numeric project IDs from their JSON lexeme, never their rounded Number.
  const json = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))
  const data = JSON.parse(json, (key: string, value: unknown, context?: { source?: string }) =>
    key === 'projectId' && typeof value === 'number' ? context?.source ?? null : value)
  check(Array.isArray(data?.content) && data.content.length <= 10)
  const exact = data.content.filter((row: { issueNum?: unknown }) => row?.issueNum === number)
  check(exact.length === 1 && exact[0].projectId === projectId)
  const row = exact[0]
  const title = row.summary, status = row.statusVO?.name ?? row.statusName
  check(field(title, 512) && field(status, 72))
  return { number, title: title.trim(), status: status.trim(), at: Date.now(), source: 'online' }
}
