import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { makeTempCcc, type TempDir } from '../../helpers/temp-dir.js'
import {
  GLOB_CAPABILITY,
  GREP_CAPABILITY,
  READ_CAPABILITY,
  READ_IMAGE_CAPABILITY,
  WEB_FETCH_CAPABILITY,
  WEB_SEARCH_CAPABILITY,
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
    await expect(READ_CAPABILITY.run({ path: 'docs/nope.md' }, env())).rejects.toThrow(/file not found/)
    tc.mkdir('docs/dir')
    await expect(READ_CAPABILITY.run({ path: 'docs/dir' }, env())).rejects.toThrow(/is a directory/)
    tc.write('docs/bin.dat', 'abc')
    writeFileSync(join(root, 'docs', 'bin.dat'), Buffer.from([0, 1, 2, 3]))
    await expect(READ_CAPABILITY.run({ path: 'docs/bin.dat' }, env())).rejects.toThrow(/binary/)
    await expect(READ_CAPABILITY.run({ path: '../outside.md' }, env())).rejects.toThrow(/Path escape blocked/)
    tc.write('docs/a.md', 'x\n')
    await expect(READ_CAPABILITY.run({ path: 'docs/a.md', offset: 0 }, env())).rejects.toThrow(/offset/)
    await expect(READ_CAPABILITY.run({ path: 'docs/a.md', limit: 99999 }, env())).rejects.toThrow(/limit/)
  })
})

describe('grep 原生命令（收编宿主 grep）', () => {
  beforeEach(() => {
    tc.write('docs/a.ts', 'const alpha = 1\nconst Beta = 2\n')
    tc.write('docs/b.md', 'alpha in md\n')
    tc.write('node_modules/x.ts', 'alpha dep\n')
    writeFileSync(join(root, 'docs', 'bin.dat'), Buffer.from('alpha\u0000binary', 'utf-8'))
  })

  it('正则 + 路径：`path:line: text`；默认跳过 node_modules 与二进制；无命中给出 (no matches) + 退出码 1', async () => {
    const out = (await GREP_CAPABILITY.run({ pattern: 'alpha', path: 'docs' }, env()) as { __exit: number; text: string }).text
    expect(out).toContain('docs/a.ts:1: const alpha = 1')
    expect(out).toContain('docs/b.md:1: alpha in md')
    expect(out).not.toContain('bin.dat')
    const rootOut = (await GREP_CAPABILITY.run({ pattern: 'alpha' }, env()) as { __exit: number; text: string }).text
    expect(rootOut).not.toContain('node_modules')
    expect(await GREP_CAPABILITY.run({ pattern: 'zzz-no-match' }, env())).toEqual({ __exit: 1, text: '(no matches)' })
  })

  it('--all / --include / --ignore-case / --max 都生效', async () => {
    const all = (await GREP_CAPABILITY.run({ pattern: 'alpha', all: true }, env()) as { __exit: number; text: string }).text
    expect(all).toContain('node_modules/x.ts:1: alpha dep')
    const tsOnly = (await GREP_CAPABILITY.run({ pattern: 'alpha', include: '*.ts' }, env()) as { __exit: number; text: string }).text
    expect(tsOnly).toContain('docs/a.ts')
    expect(tsOnly).not.toContain('docs/b.md')
    const ci = (await GREP_CAPABILITY.run({ pattern: 'beta', ignoreCase: true }, env()) as { __exit: number; text: string }).text
    expect(ci).toContain('docs/a.ts:2: const Beta = 2')
    const capped = (await GREP_CAPABILITY.run({ pattern: 'alpha', max: 1 }, env()) as { __exit: number; text: string }).text
    expect(capped).toContain('stopped at --max 1')
  })

  it('非法正则 / 路径缺失 响亮报错', async () => {
    await expect(GREP_CAPABILITY.run({ pattern: '[' }, env())).rejects.toThrow(/invalid regex/)
    await expect(GREP_CAPABILITY.run({ pattern: 'x', path: 'docs/nope' }, env())).rejects.toThrow(/path not found/)
  })

  it('原生 grep 选项：反转/计数/文件名列表/only-matching/word/line/fixed/-e 多模式/-m/上下文/-h/-q', async () => {
    tc.write('docs/lines.txt', 'one\nalpha two\nthree alpha four\nfive alpha six\nend\n')
    const run = async (args: Record<string, unknown>) => await GREP_CAPABILITY.run(args, env()) as { __exit: number; text: string }

    const inv = await run({ pattern: 'alpha', path: 'docs/lines.txt', invertMatch: true })
    expect(inv.__exit).toBe(0)
    expect(inv.text).toContain('docs/lines.txt:1: one')
    expect(inv.text).not.toContain('alpha two')

    const counted = await run({ pattern: 'alpha', path: 'docs/lines.txt', count: true })
    expect(counted.text).toBe('docs/lines.txt:3')

    const files = await run({ pattern: 'Beta', path: 'docs', filesWithMatches: true })
    expect(files.text).toBe('docs/a.ts')

    const without = await run({ pattern: 'Beta', path: 'docs', filesWithoutMatch: true })
    expect(without.text).toContain('docs/b.md')
    expect(without.text).toContain('docs/lines.txt')
    expect(without.text).not.toContain('docs/a.ts')

    const only = await run({ pattern: 'al\\w+', path: 'docs/lines.txt', onlyMatching: true })
    expect(only.text.split('\n')).toEqual([
      'docs/lines.txt:2: alpha',
      'docs/lines.txt:3: alpha',
      'docs/lines.txt:4: alpha',
    ])

    const word = await run({ pattern: 'alph', path: 'docs/lines.txt', word: true })
    expect(word.__exit).toBe(1)

    const lineRe = await run({ pattern: 'one', path: 'docs/lines.txt', lineRegexp: true })
    expect(lineRe.text).toBe('docs/lines.txt:1: one')

    tc.write('docs/fixed.txt', 'a.b here\naxb here\n')
    const fixed = await run({ pattern: 'a.b', path: 'docs/fixed.txt', fixed: true })
    expect(fixed.text).toContain('a.b here')
    expect(fixed.text).not.toContain('axb')

    const multi = await run({ patterns: ['one', 'five'], path: 'docs/lines.txt' })
    expect(multi.text).toContain('docs/lines.txt:1: one')
    expect(multi.text).toContain('docs/lines.txt:4: five alpha six')

    const capped = await run({ pattern: 'alpha', path: 'docs/lines.txt', maxCount: 1 })
    expect(capped.text).toBe('docs/lines.txt:2: alpha two')

    const ctxOut = await run({ pattern: 'five', path: 'docs/lines.txt', beforeContext: 1, afterContext: 1 })
    expect(ctxOut.text.split('\n')).toEqual([
      'docs/lines.txt-3- three alpha four',
      'docs/lines.txt:4: five alpha six',
      'docs/lines.txt-5- end',
    ])

    const noFn = await run({ pattern: 'one', path: 'docs/lines.txt', noFilename: true })
    expect(noFn.text).toBe('1: one')

    const quiet = await run({ pattern: 'alpha', path: 'docs/lines.txt', quiet: true })
    expect(quiet).toEqual({ __exit: 0, text: '' })
    const quietNone = await run({ pattern: 'zzz', path: 'docs/lines.txt', quiet: true })
    expect(quietNone).toEqual({ __exit: 1, text: '' })
  })

  it('--exclude / --exclude-dir 生效；多路径可搜', async () => {
    tc.write('docs/skip/x.ts', 'alpha skip dir\n')
    const run = async (args: Record<string, unknown>) => await GREP_CAPABILITY.run(args, env()) as { __exit: number; text: string }
    const ex = await run({ pattern: 'alpha', path: 'docs', excludeDir: ['skip'] })
    expect(ex.text).not.toContain('skip/x.ts')
    const exFile = await run({ pattern: 'alpha', path: 'docs', exclude: ['b.md'] })
    expect(exFile.text).not.toContain('docs/b.md')
    const multi = await run({ pattern: 'alpha', paths: ['docs/a.ts', 'docs/b.md'] })
    expect(multi.text).toContain('docs/a.ts:1: const alpha = 1')
    expect(multi.text).toContain('docs/b.md:1: alpha in md')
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

describe('glob 原生命令（收编宿主 glob）', () => {
  beforeEach(() => {
    tc.write('docs/a.ts', 'a')
    tc.write('docs/sub/b.ts', 'b')
    tc.write('src/c.md', 'c')
    tc.write('.git/config', 'git')
    tc.write('.hidden/secret.ts', 'h')
    const now = Date.now() / 1000
    utimesSync(join(root, 'docs', 'a.ts'), now - 300, now - 300)
    utimesSync(join(root, 'docs', 'sub', 'b.ts'), now - 100, now - 100)
    utimesSync(join(root, 'src', 'c.md'), now - 200, now - 200)
    utimesSync(join(root, '.hidden', 'secret.ts'), now - 400, now - 400)
  })

  it('**/ 任意深度、不含 / 匹配 basename、排除 VCS 目录、隐藏文件照收', async () => {
    const all = await GLOB_CAPABILITY.run({ pattern: '**/*.ts' }, env()) as string
    expect(all).toContain('docs/a.ts')
    expect(all).toContain('docs/sub/b.ts')
    expect(all).toContain('.hidden/secret.ts')
    expect(all).not.toContain('.git/config')
    const base = await GLOB_CAPABILITY.run({ pattern: '*.ts' }, env()) as string
    expect(base).toContain('docs/a.ts')
    expect(base).toContain('docs/sub/b.ts')
    const anchored = await GLOB_CAPABILITY.run({ pattern: 'docs/*.ts' }, env()) as string
    expect(anchored).toContain('docs/a.ts')
    expect(anchored).not.toContain('docs/sub/b.ts')
  })

  it('mtime 倒序（新的在前）；path 子目录；无匹配 (no matches)', async () => {
    const out = await GLOB_CAPABILITY.run({ pattern: '**/*.ts' }, env()) as string
    expect(out.split('\n')).toEqual(['docs/sub/b.ts', 'docs/a.ts', '.hidden/secret.ts'])
    const sub = await GLOB_CAPABILITY.run({ pattern: '*.ts', path: 'docs' }, env()) as string
    expect(sub.split('\n')).toEqual(['docs/sub/b.ts', 'docs/a.ts'])
    expect(await GLOB_CAPABILITY.run({ pattern: '**/*.nope' }, env())).toBe('(no matches)')
  })

  it('缺 pattern / 路径不存在 / 非目录 / 越界 都响亮报错', async () => {
    await expect(GLOB_CAPABILITY.run({}, env())).rejects.toThrow(/pattern/)
    await expect(GLOB_CAPABILITY.run({ pattern: '*', path: 'nope' }, env())).rejects.toThrow(/path not found/)
    tc.write('docs/file.txt', 'x')
    await expect(GLOB_CAPABILITY.run({ pattern: '*', path: 'docs/file.txt' }, env())).rejects.toThrow(/not a directory/)
    await expect(GLOB_CAPABILITY.run({ pattern: '*', path: '../outside' }, env())).rejects.toThrow(/Path escape blocked/)
  })

  it('不跟随符号链接目录（Windows junction 同判）：循环链接不会递归', async () => {
    const linkType = process.platform === 'win32' ? 'junction' : 'dir'
    symlinkSync(join(root, 'docs'), join(root, 'docs', 'loop'), linkType)
    const out = await GLOB_CAPABILITY.run({ pattern: '**/*.ts' }, env()) as string
    expect(out).toContain('docs/a.ts')
    expect(out).not.toContain('loop')
  })
})

describe('web_search 原生命令（收编宿主 web_search）', () => {
  it('调用 ctx.web.search 并格式化答案与来源（含 snippet/date/截断提示）', async () => {
    const calls: Array<{ req: unknown; signal?: AbortSignal }> = []
    const web = {
      search: async (req: unknown, signal?: AbortSignal) => {
        calls.push({ req, signal })
        return {
          content: 'deep answer',
          sources: [
            { url: 'https://a.test/x', title: 'Alpha', snippet: 'snip', publishedAt: '2026-01-01' },
            { url: 'https://b.test/y' },
          ],
          truncated: true,
        }
      },
    }
    const ctx = { get: (n: string) => (n === 'web' ? web : undefined) }
    const out = await WEB_SEARCH_CAPABILITY.run({ query: '  what?  ' }, env(ctx)) as string
    expect(out).toContain('deep answer')
    expect(out).toContain('Sources:')
    expect(out).toContain('- [Alpha](https://a.test/x) — snip (2026-01-01)')
    expect(out).toContain('- [b.test](https://b.test/y)')
    expect(out).toContain('Showing the first 2 sources')
    expect(out).toContain('Cite the relevant URLs')
    expect(calls).toHaveLength(1)
    expect(calls[0]!.req).toEqual({ query: 'what?', maxResults: 8 })
  })

  it('无结果 → No results found；空白 query / web 服务缺失 ⇒ 响亮报错', async () => {
    const ctx = { get: (n: string) => (n === 'web' ? { search: async () => ({ sources: [], truncated: false }) } : undefined) }
    const out = await WEB_SEARCH_CAPABILITY.run({ query: 'nothing' }, env(ctx)) as string
    expect(out).toContain('No results found.')
    await expect(WEB_SEARCH_CAPABILITY.run({ query: '   ' }, env(ctx))).rejects.toThrow(/query/)
    await expect(WEB_SEARCH_CAPABILITY.run({ query: 'x' }, env({}))).rejects.toThrow(/web service unavailable/)
  })
})
