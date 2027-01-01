/** surface/routes/meeting.ts — `/serenity/meeting/*`：轨迹语音记录（启停/分片/心跳/探针）。 */

import type { Context } from 'cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isCccRoot, MAX_CHUNK_BYTES, MeetingManager } from '../../meeting/manager.js'
import { MeetingError } from '../../meeting/types.js'
import { sendJson } from '../http-io.js'
import { readBody, requireCcc, requireWebUi, type RouteTable } from '../shared-read.js'

const MEETING_PREFIX = '/serenity/meeting'
const MAX_CHUNK_BODY = MAX_CHUNK_BYTES + 1024

function readBinaryBody(req: IncomingMessage, maxBytes: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    req.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > maxBytes) {
        reject(new MeetingError(`chunk too large: ${total} bytes`, 413))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(new Uint8Array(Buffer.concat(chunks))))
    req.on('error', reject)
  })
}

function pathSegments(url: URL): string[] {
  const rest = url.pathname.startsWith(MEETING_PREFIX)
    ? url.pathname.slice(MEETING_PREFIX.length)
    : ''
  return rest.split('/').filter((s) => s !== '').map((s) => decodeURIComponent(s))
}

function fail(res: ServerResponse, err: unknown): void {
  if (err instanceof MeetingError) {
    sendJson(res, err.status, { error: err.message })
    return
  }
  sendJson(res, 400, { error: err instanceof Error ? err.message : String(err) })
}

export function registerMeetingRoute(webServer: RouteTable, _ctx: Context, manager: MeetingManager): void {
  webServer.register({
    kind: 'prefix',
    path: MEETING_PREFIX,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      try {
        if (!requireWebUi(req, res, '语音记录仅限 WebUI（client 专用）')) return
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        const seg = pathSegments(url)
        const method = req.method ?? 'GET'

        if (seg.length === 1 && seg[0] === 'start') {
          if (method !== 'POST') { sendJson(res, 405, { error: 'method not allowed' }); return }
          const raw = await readBody(req, 64 * 1024)
          const body = JSON.parse(raw) as { root?: unknown; dirName?: unknown; code?: unknown }
          if (typeof body.root !== 'string' || body.root.trim() === '') {
            throw new MeetingError('missing root')
          }
          if (typeof body.dirName !== 'string' || body.dirName.trim() === '') {
            throw new MeetingError('missing dirName')
          }
          const ccc = requireCcc(body.root)
          if (!ccc.ok) throw new MeetingError(ccc.error)
          if (!isCccRoot(ccc.root)) throw new MeetingError(`not a CCC root: ${ccc.root}`)
          const code = typeof body.code === 'string' ? body.code : undefined
          const out = await manager.start(ccc.root, body.dirName.trim(), code)
          sendJson(res, 200, out)
          return
        }

        if (seg.length === 1 && seg[0] === 'active') {
          if (method !== 'GET') { sendJson(res, 405, { error: 'method not allowed' }); return }
          const rootParam = url.searchParams.get('root') ?? ''
          const ccc = requireCcc(rootParam)
          if (!ccc.ok) throw new MeetingError(ccc.error)
          sendJson(res, 200, await manager.active(ccc.root))
          return
        }

        if (seg.length === 1 && seg[0] === 'probe') {
          if (method !== 'GET') { sendJson(res, 405, { error: 'method not allowed' }); return }
          sendJson(res, 200, manager.probe())
          return
        }

        if (seg.length === 2) {
          const [id, action] = seg
          if (action !== 'chunk' && action !== 'heartbeat' && action !== 'stop') {
            sendJson(res, 404, { error: 'unknown meeting route' })
            return
          }
          if (method !== 'POST') { sendJson(res, 405, { error: 'method not allowed' }); return }
          if (action === 'chunk') {
            const seqText = url.searchParams.get('seq') ?? ''
            const seq = Number(seqText)
            if (seqText === '' || !Number.isInteger(seq) || seq < 0) throw new MeetingError('invalid seq')
            const msText = url.searchParams.get('ms')
            const durText = url.searchParams.get('dur')
            const ms = msText !== null && msText !== '' ? Number(msText) : undefined
            const dur = durText !== null && durText !== '' ? Number(durText) : undefined
            const wav = await readBinaryBody(req, MAX_CHUNK_BODY)
            const out = await manager.chunk(id!, seq, wav, { startMs: ms, durationMs: dur })
            sendJson(res, 200, out)
            return
          }
          if (action === 'heartbeat') {
            sendJson(res, 200, await manager.heartbeat(id!))
            return
          }
          if (action === 'stop') {
            sendJson(res, 200, await manager.stop(id!))
            return
          }
        }
        sendJson(res, 404, { error: 'unknown meeting route' })
      } catch (err) {
        fail(res, err)
      }
    },
  })
}
