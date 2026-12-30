/**
 * api-ccc-detail.test.ts — `/serenity/ccc-detail`（工作区右键「查看 CCC 详情」的数据源）
 *
 * 判据：
 *  ① 路由已注册；
 *  ② CCC 工作区 ⇒ 200：root / cccName / trajectories / roles / skills / safeModeOn / 版本都在；
 *  ③ 非 CCC 工作区 ⇒ 404（不猜一个 CCC 顶替）；
 *  ④ 非 GET ⇒ 405。
 */
import { describe, it, expect } from 'vitest'
import { createServer, request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http'
import { registerStatusApi } from '../src/surface/http.js'
import { makeTrajectory } from './helpers/trajectory-constraint-fixture.js'
import { makeTempCcc, withTempDir, type TempDir } from './helpers/temp-dir.js'

type Handler = (req: IncomingMessage, res: ServerResponse) => unknown

interface Booted {
  port: number
  routes: string[]
  close: () => Promise<void>
}

async function bootApi(): Promise<Booted> {
  const handlers = new Map<string, Handler>()
  const routes: string[] = []
  const ctx = {
    webServer: {
      register: (r: { path: string; handler: Handler }) => {
        handlers.set(r.path, r.handler)
        routes.push(r.path)
      },
    },
    get: () => undefined,
  }
  registerStatusApi(ctx as never)
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname
    const handler = handlers.get(path)
    if (handler === undefined) {
      res.writeHead(404, { 'content-type': 'text/plain' })
      res.end('no such route')
      return
    }
    void Promise.resolve(handler(req, res)).catch(() => {
      try { res.writeHead(500); res.end() } catch { /* 已结束 */ }
    })
  })
  const port = await new Promise<number>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address()
      resolve(typeof addr === 'object' && addr !== null ? addr.port : 0)
    })
  })
  return {
    port,
    routes,
    close: async () => {
      server.closeAllConnections()
      await new Promise<void>((resolve) => { server.close(() => resolve()); setTimeout(resolve, 1000) })
    },
  }
}

interface RawRes { status: number; body: string }

function raw(opts: { port: number; method: string; path: string; body?: string }): Promise<RawRes> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      { host: '127.0.0.1', port: opts.port, method: opts.method, path: opts.path },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (c: Buffer) => chunks.push(c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf-8') }))
      },
    )
    req.on('error', reject)
    req.end(opts.body)
  })
}

function demoCcc(): TempDir {
  return makeTempCcc('hooks-ccc-detail-', 'demo-ccc')
}

describe('/serenity/ccc-detail', () => {
  it('路由已注册', async () => {
    const api = await bootApi()
    try {
      expect(api.routes).toContain('/serenity/ccc-detail')
    } finally {
      await api.close()
    }
  })

  it('CCC 工作区 ⇒ 200，字段齐备（CCC 名 / 轨迹 / 轨迹约束 / 技能 / 版本）', async () => {
    const t = demoCcc()
    try {
      makeTrajectory(t.path, 'qa', { resident: { serves: '测试' } }, '演示')
      makeTrajectory(t.path, 'ops', null, '运营')
      const api = await bootApi()
      try {
        const res = await raw({ port: api.port, method: 'GET', path: `/serenity/ccc-detail?workspace=${encodeURIComponent(t.path)}` })
        expect(res.status).toBe(200)
        const body = JSON.parse(res.body) as {
          root: string
          cccName: string | null
          safeModeOn: boolean
          accVersion: string
          roles: string[]
          trajectories: Array<{ code: string; name: string; resident: boolean }>
          skills: Array<{ name: string; modeled: boolean }>
        }
        expect(body.root).toBe(t.path)
        expect(body.cccName).toBe('demo-ccc')
        expect(body.safeModeOn).toBe(false)
        expect(typeof body.accVersion).toBe('string')
        expect(body.roles).toContain('qa')
        const codes = body.trajectories.map((x) => x.code)
        expect(codes).toContain('qa')
        expect(codes).toContain('ops')
        const qa = body.trajectories.find((x) => x.code === 'qa')!
        expect(qa.resident).toBe(true)
        expect(Array.isArray(body.skills)).toBe(true)
      } finally {
        await api.close()
      }
    } finally {
      t.cleanup()
    }
  })

  it('非 CCC 工作区 ⇒ 404', async () => {
    await withTempDir('hooks-ccc-detail-plain-', async (plain) => {
      const api = await bootApi()
      try {
        const res = await raw({ port: api.port, method: 'GET', path: `/serenity/ccc-detail?workspace=${encodeURIComponent(plain.path)}` })
        expect(res.status).toBe(404)
      } finally {
        await api.close()
      }
    })
  })

  it('非 GET ⇒ 405', async () => {
    const t = demoCcc()
    try {
      const api = await bootApi()
      try {
        const res = await raw({ port: api.port, method: 'POST', path: `/serenity/ccc-detail?workspace=${encodeURIComponent(t.path)}` })
        expect(res.status).toBe(405)
      } finally {
        await api.close()
      }
    } finally {
      t.cleanup()
    }
  })
})
