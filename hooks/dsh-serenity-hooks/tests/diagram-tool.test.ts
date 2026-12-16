/**
 * diagram **能力面**用例（2026-09-29，S142 D104／v1.51.1；2026-12-16 改为 serenity_bash 原生命令）
 *
 * 本文件钉住五条"静默失效家族"（每条都对应一个真实踩过的坑）：
 *  ① 媒体返回值是**纯 JSON**（可过宿主 lossless-JSON 快照）：`{__media:'image', text, image}`。
 *  ② 图块靠 `attachment`（`ImageAttachmentRef`）—— 字段名在这里**逐字钉住**。
 *  ③ **正常路径不落文件**（owner 2026-09-29：「生成文件没有任何意义，直接给用户看就好了」）——
 *     图走附件的 durable 引用直进对话；**只有贴不进对话时才降级落盘**（否则那一次什么都没有）。
 *  ④ **附不上图不得吞掉文字回执**（四条降级路径各有一条用例：服务不在 ／ 部署不收 ／ 路由不收图 ／
 *     存字节失败），且降级时必须**给出落盘路径与原因**。
 *  ⑤ 解析不到 CCC 根**不再是错误**（正常路径不需要它）；只在降级落盘时影响"能不能给路径"。
 */
import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { DIAGRAM_CAPABILITY } from '../src/tools/diagram.js'

const SRC = [
  '<diagram width="1000" height="600" title="三层">',
  '  <rect id="A" box="100,60,400,140" label="接入层" fill="#3b6fb6"/>',
  '  <rect id="B" box="100,200,400,280" label="服务层" fill="#654321"/>',
  '  <arrow from="A.s" to="B.n"/>',
  '  <text x="500" y="320" align="center">中文标注</text>',
  '</diagram>',
].join('\n')

interface DiagramMedia {
  __media: 'image'
  text: string
  image: { attachmentId: string; mediaType: string; bytes: number; width: number; height: number; name: string } | null
}

/** 假 ctx：只提供 `get()`（服务查找）——本能力在 ctx 上只用这一件事 */
function ctxWith(services: Record<string, unknown>) {
  return { get: (name: string) => services[name] }
}

/** 假附件服务：记下每次 saveImage 的入参，并回一个真形状的引用 */
function attachmentsStub(opts: { mediaTypes?: string[]; fail?: Error } = {}) {
  const calls: Array<{ data: Uint8Array; mediaType: string; name?: string }> = []
  return {
    calls,
    store: {
      imageLimits: { mediaTypes: opts.mediaTypes ?? ['image/png'] },
      saveImage: async (input: { data: Uint8Array; mediaType: string; name?: string }) => {
        if (opts.fail !== undefined) throw opts.fail
        calls.push(input)
        return {
          attachmentId: 'att-diagram-1',
          mediaType: 'image/png',
          bytes: input.data.length,
          width: input.data.length + 1, // 假尺寸：只为断言"搬运的是服务给出的值"
          height: 42,
          ...input.name === undefined ? {} : { name: input.name },
        }
      },
    },
  }
}

/** 假模型路由：`image=true` ⇒ 声明收图（同 read_image 的那道门） */
function llmStub(image: boolean) {
  return { resolveModelInfo: async () => ({ inputModalities: image ? ['text', 'image'] : ['text'] }) }
}

/** 假 exec：`header.cwd` 决定 CCC 根，`requestHeader()` 决定当前路由 */
function execFor(cwd: string | undefined) {
  return {
    agent: {
      session: {
        ...cwd === undefined ? {} : { header: { cwd } },
        requestHeader: () => ({ config: { provider: 'fake', model: 'fake-model' } }),
      },
      options: {},
    },
  }
}

function run(args: Record<string, unknown>, ctx: unknown, root: string, cwd: string = root): Promise<DiagramMedia> {
  return DIAGRAM_CAPABILITY.run(args, { root, exec: execFor(cwd) as never, ctx: ctx as never }) as Promise<DiagramMedia>
}

let dir: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'diagram-tool-'))
  writeFileSync(join(dir, '.serenity'), 'test') // CCC 标记（同 acc-diag.test.ts 的做法）
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('diagram 原生命令：执行 → 媒体返回值', () => {
  it('① 正常路径：媒体结果带文字回执与图引用，**一份文件都不落**（owner 令）', async () => {
    const att = attachmentsStub()
    const value = await run({ source: SRC, name: '三层' }, ctxWith({ attachments: att.store, llm: llmStub(true) }), dir)

    expect(value.__media).toBe('image')
    expect(value.text).toContain('图已生成')
    expect(value.text).toContain('1200×') // 缺省宽
    // 🔴 **不落文件**：整棵 `_tmp/` 都不该出现（图走附件引用进对话）
    expect(existsSync(join(dir, '_tmp'))).toBe(false)
    // 图片引用来自附件服务（搬运而非自造）
    expect(value.image).toMatchObject({ attachmentId: 'att-diagram-1', mediaType: 'image/png', height: 42 })
    expect(att.calls).toHaveLength(1)
    expect(att.calls[0]!.mediaType).toBe('image/png')
    expect(att.calls[0]!.data.length).toBe(value.image!.bytes)
  })

  it('② 媒体返回值是**纯 JSON**（可过宿主 lossless-JSON 快照）', async () => {
    const value = await run({ source: SRC }, ctxWith({ attachments: attachmentsStub().store, llm: llmStub(true) }), dir)
    expect(JSON.parse(JSON.stringify(value))).toEqual(value)
    expect((value as unknown as { then?: unknown }).then).toBeUndefined()
  })

  it('③ 图引用的字段**逐字**等于平台 `ImageAttachmentRef`', async () => {
    const value = await run({ source: SRC }, ctxWith({ attachments: attachmentsStub().store, llm: llmStub(true) }), dir)
    expect(value.image).not.toBeNull()
    expect(Object.keys(value.image ?? {}).sort()).toEqual(['attachmentId', 'bytes', 'height', 'mediaType', 'name', 'width'])
    expect(value.image).toEqual({
      attachmentId: 'att-diagram-1',
      mediaType: 'image/png',
      bytes: expect.any(Number),
      width: expect.any(Number),
      height: 42,
      name: expect.stringMatching(/\.png$/),
    })
  })

  it('④ 降级（附件服务不在）：**降级落盘一次** ＋ 文字回执照给 ＋ 如实说明原因', async () => {
    const value = await run({ source: SRC }, ctxWith({ llm: llmStub(true) }), dir)
    expect(value.image).toBeNull()
    expect(value.text).toContain('附件服务未挂载')
    // 🔴 降级**必须留下能看的东西**（否则这一次什么都没有）：PNG 落到 CCC `_tmp/diagram/`
    expect(value.text).toContain('已降级落盘')
    expect(value.text).toContain(join('_tmp', 'diagram'))
    const files = readdirSync(join(dir, '_tmp', 'diagram'))
    expect(files.filter((f) => f.endsWith('.png'))).toHaveLength(1)
  })

  it('⑤ 降级（本部署不收 image/png）：**连 saveImage 都不调用**（不白花一次写盘）', async () => {
    const att = attachmentsStub({ mediaTypes: ['image/jpeg'] })
    const value = await run({ source: SRC }, ctxWith({ attachments: att.store, llm: llmStub(true) }), dir)
    expect(value.image).toBeNull()
    expect(value.text).toContain('不收 image/png')
    expect(att.calls).toHaveLength(0)
    expect(value.text).toContain('已降级落盘') // 仍然给了能看的东西
  })

  it('⑥ 降级（当前路由未声明图像输入）：跳过图片块并如实说明（同 read_image 的门）', async () => {
    const att = attachmentsStub()
    const value = await run({ source: SRC }, ctxWith({ attachments: att.store, llm: llmStub(false) }), dir)
    expect(value.text).toContain('未声明图像输入')
    expect(att.calls).toHaveLength(0)
    expect(value.text).toContain('已降级落盘')
  })

  it('⑦ 降级（saveImage 自身报错）：**吞不掉文字回执**，原因进文字', async () => {
    const att = attachmentsStub({ fail: new Error('IMAGE_TOO_LARGE') })
    const value = await run({ source: SRC }, ctxWith({ attachments: att.store, llm: llmStub(true) }), dir)
    expect(value.image).toBeNull()
    expect(value.text).toContain('附件服务拒收')
    expect(value.text).toContain('IMAGE_TOO_LARGE')
    expect(value.text).toContain(join('_tmp', 'diagram'))
  })

  it('⑧ 解析不到 CCC 根：**不再是错误**（正常路径不需要它）；连降级落盘也没地方落 ⇒ 如实说明', async () => {
    const bare = mkdtempSync(join(tmpdir(), 'diagram-noccc-')) // 无 .serenity 标记
    // 正常路径（图片块能拿到）⇒ 不抛错、不落盘
    const ok = await run({ source: SRC }, ctxWith({ attachments: attachmentsStub().store, llm: llmStub(true) }), bare, bare)
    expect(ok.image).not.toBeNull()
    expect(existsSync(join(bare, '_tmp'))).toBe(false)
    // 降级路径（附件服务不在）⇒ 没根可落 ⇒ 如实说明
    const bad = await run({ source: SRC }, ctxWith({}), bare, bare)
    expect(bad.image).toBeNull()
    expect(bad.text).toContain('连降级落盘也没做')
    rmSync(bare, { recursive: true, force: true })
  })

  it('⑨ 源码错误不拦图：错误逐条带出，其余图元照画（两类分档）', async () => {
    const bad = '<diagram width="1000" height="600">\n<rect box="oops" label="甲"/>\n<rect box="100,200,400,280" label="乙"/>\n</diagram>'
    const value = await run({ source: bad }, ctxWith({ attachments: attachmentsStub().store, llm: llmStub(true) }), dir)
    expect(value.text).toContain('源码错误')
    expect(value.text).toContain('[err]')
    expect(value.image).not.toBeNull() // 有错也有图
  })
})
