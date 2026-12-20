import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeTempCcc, type TempDir } from '../../helpers/temp-dir.js'
import {
  GREP_CAPABILITY,
  READ_CAPABILITY,
  READ_IMAGE_CAPABILITY,
  WEB_FETCH_CAPABILITY,
} from '../../../src/tools/serenity-bash/host-commands.js'

let tc: TempDir
let root: string

beforeEach(() => {
  tc = makeTempCcc('host-commands-', 'home-serenity\n')
  root = tc.path
})

afterEach(() => {
  tc.cleanup()
  vi.unstubAllGlobals()
})

function env(ctx: unknown = {}) {
  return { root, exec: {}, ctx } as never
}

function imageEnv(c: ReturnType<typeof imageCtx>) {
  return { root, exec: c.exec, ctx: c.ctx } as never
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function imageCtx(input: { mediaTypes?: string[]; omitAttachments?: boolean } = {}) {
  const calls: Array<{ mediaType: string; name?: string }> = []
  const services: Record<string, unknown> = {
    attachments: {
      imageLimits: { mediaTypes: input.mediaTypes ?? ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] },
      saveImage: async (a: { mediaType: string; name?: string }) => {
        calls.push({ mediaType: a.mediaType, name: a.name })
        return { attachmentId: 'att-1', mediaType: a.mediaType, bytes: PNG.length, width: 1, height: 1, name: a.name }
      },
    },
    llm: { resolveModelInfo: async () => ({ inputModalities: ['text', 'image'] }) },
  }
  if (input.omitAttachments === true) delete services['attachments']
  return {
    calls,
    ctx: { get: (name: string) => services[name] },
    exec: { agent: { session: { requestHeader: () => ({ config: { provider: 'fake', model: 'fake' } }) }, options: {} } },
  }
}

describe('read 原生命令（收编宿主 read）', () => {
  it('带行号读文件；offset/limit 截取并提示继续', async () => {
    tc.write('docs/a.md', 'line1\nline2\nline3\n')
    const out = await READ_CAPABILITY.run({ path: 'docs/a.md' }, env()) as string
    expect(out).toContain('docs/a.md (lines 1-3 of 3)')
    expect(out).toContain('1\tline1')
    expect(out).toContain('3\tline3')
    const part = await READ_CAPABILITY.run({ path: 'docs/a.md', offset: 2, limit: 1 }, env()) as string
    expect(part).toContain('docs/a.md (lines 2-2 of 3)')
    expect(part).toContain('2\tline2')
    expect(part).toContain('more lines; use --offset 3')
  })

  it('空文件 / 缺文件 / 目录 / 二进制 / 越界 / 非法参数 都响亮拒绝或如实说明', async () => {
    tc.write('docs/empty.txt', '')
    expect(await READ_CAPABILITY.run({ path: 'docs/empty.txt' }, env())).toBe('docs/empty.txt (empty file)')
    expect(() => READ_CAPABILITY.run({ path: 'docs/nope.md' }, env())).toThrow(/file not found/)
    tc.mkdir('docs/dir')
    expect(() => READ_CAPABILITY.run({ path: 'docs/dir' }, env())).toThrow(/is a directory/)
    tc.write('docs/bin.dat', 'abc')
    writeFileSync(join(root, 'docs', 'bin.dat'), Buffer.from([0, 1, 2, 3]))
    expect(() => READ_CAPABILITY.run({ path: 'docs/bin.dat' }, env())).toThrow(/binary/)
    expect(() => READ_CAPABILITY.run({ path: '../outside.md' }, env())).toThrow(/Path escape blocked/)
    tc.write('docs/a.md', 'x\n')
    expect(() => READ_CAPABILITY.run({ path: 'docs/a.md', offset: 0 }, env())).toThrow(/offset/)
    expect(() => READ_CAPABILITY.run({ path: 'docs/a.md', limit: 99999 }, env())).toThrow(/limit/)
  })
})

describe('grep 原生命令（收编宿主 grep）', () => {
  beforeEach(() => {
    tc.write('docs/a.ts', 'const alpha = 1\nconst Beta = 2\n')
    tc.write('docs/b.md', 'alpha in md\n')
    tc.write('node_modules/x.ts', 'alpha dep\n')
    writeFileSync(join(root, 'docs', 'bin.dat'), Buffer.from('alpha\u0000binary', 'utf-8'))
  })

  it('正则 + 路径：`path:line: text`；默认跳过 node_modules 与二进制；无命中给出 (no matches)', async () => {
    const out = await GREP_CAPABILITY.run({ pattern: 'alpha', path: 'docs' }, env()) as string
    expect(out).toContain('docs/a.ts:1: const alpha = 1')
    expect(out).toContain('docs/b.md:1: alpha in md')
    expect(out).not.toContain('bin.dat')
    const rootOut = await GREP_CAPABILITY.run({ pattern: 'alpha' }, env()) as string
    expect(rootOut).not.toContain('node_modules')
    expect(await GREP_CAPABILITY.run({ pattern: 'zzz-no-match' }, env())).toBe('(no matches)')
  })

  it('--all / --include / --ignore-case / --max 都生效', async () => {
    const all = await GREP_CAPABILITY.run({ pattern: 'alpha', all: true }, env()) as string
    expect(all).toContain('node_modules/x.ts:1: alpha dep')
    const tsOnly = await GREP_CAPABILITY.run({ pattern: 'alpha', include: '*.ts' }, env()) as string
    expect(tsOnly).toContain('docs/a.ts')
    expect(tsOnly).not.toContain('docs/b.md')
    const ci = await GREP_CAPABILITY.run({ pattern: 'beta', ignoreCase: true }, env()) as string
    expect(ci).toContain('docs/a.ts:2: const Beta = 2')
    const capped = await GREP_CAPABILITY.run({ pattern: 'alpha', max: 1 }, env()) as string
    expect(capped).toContain('stopped at --max 1')
  })

  it('非法正则 / 路径缺失 响亮报错', async () => {
    expect(() => GREP_CAPABILITY.run({ pattern: '[' }, env())).toThrow(/invalid regex/)
    expect(() => GREP_CAPABILITY.run({ pattern: 'x', path: 'docs/nope' }, env())).toThrow(/path not found/)
  })
})

describe('read_image 原生命令（收编宿主 read_image）', () => {
  it('按扩展名识别媒体类型并保存附件（jpeg 也走新泛化路径）', async () => {
    writeFileSync(join(root, 'a.png'), PNG)
    const c = imageCtx()
    const out = await READ_IMAGE_CAPABILITY.run({ path: 'a.png' }, imageEnv(c)) as { __media: string; text: string; image: { mediaType: string } | null }
    expect(out.__media).toBe('image')
    expect(out.image?.mediaType).toBe('image/png')
    expect(out.text).toContain('read_image a.png')
    expect(c.calls[0]!.mediaType).toBe('image/png')

    writeFileSync(join(root, 'b.jpg'), PNG)
    const c2 = imageCtx()
    await READ_IMAGE_CAPABILITY.run({ path: 'b.jpg' }, imageEnv(c2))
    expect(c2.calls[0]!.mediaType).toBe('image/jpeg')
  })

  it('附件服务缺失 ⇒ 不抛错，文字如实说明未附上', async () => {
    writeFileSync(join(root, 'a.png'), PNG)
    const c = imageCtx({ omitAttachments: true })
    const out = await READ_IMAGE_CAPABILITY.run({ path: 'a.png' }, imageEnv(c)) as { image: unknown; text: string }
    expect(out.image).toBeNull()
    expect(out.text).toContain('image not attached')
    expect(out.text).toContain('附件服务未挂载')
  })

  it('不支持的扩展名 / 缺文件 / 非文件 响亮报错', async () => {
    writeFileSync(join(root, 'a.bmp'), PNG)
    const c = imageCtx()
    await expect(READ_IMAGE_CAPABILITY.run({ path: 'a.bmp' }, imageEnv(c))).rejects.toThrow(/unsupported image type/)
    await expect(READ_IMAGE_CAPABILITY.run({ path: 'nope.png' }, imageEnv(c))).rejects.toThrow(/file not found/)
    tc.mkdir('imgs')
    await expect(READ_IMAGE_CAPABILITY.run({ path: 'imgs' }, imageEnv(c))).rejects.toThrow(/unsupported image type|is not a file/)
  })
})

describe('web_fetch 原生命令（收编宿主 web_fetch）', () => {
  it('返回 url / status / content-type / 正文', async () => {
    vi.stubGlobal('fetch', async () => new Response('hello world', {
      status: 200, statusText: 'OK', headers: { 'content-type': 'text/plain' },
    }))
    const out = await WEB_FETCH_CAPABILITY.run({ url: 'https://example.com' }, env()) as string
    expect(out).toContain('url: https://example.com')
    expect(out).toContain('status: 200 OK')
    expect(out).toContain('content-type: text/plain')
    expect(out).toContain('hello world')
  })

  it('超 100k 字符截断并附说明；非法 URL / 非 http(s) / 超时越界 都拒绝', async () => {
    vi.stubGlobal('fetch', async () => new Response('x'.repeat(100_005), { status: 200 }))
    const out = await WEB_FETCH_CAPABILITY.run({ url: 'http://example.com' }, env()) as string
    expect(out).toContain('[truncated at 100000 characters]')
    await expect(WEB_FETCH_CAPABILITY.run({ url: 'not a url' }, env())).rejects.toThrow(/invalid URL/)
    await expect(WEB_FETCH_CAPABILITY.run({ url: 'ftp://example.com/a' }, env())).rejects.toThrow(/only http\/https/)
    await expect(WEB_FETCH_CAPABILITY.run({ url: 'https://example.com', maxTime: 99 }, env())).rejects.toThrow(/maxTime/)
  })
})
