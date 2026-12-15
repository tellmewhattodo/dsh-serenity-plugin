/**
 * attachment-image.test.ts — 共用图片附件通路（`tools/attachment-image.ts`）的行为级判据
 *
 * ## 为什么有它（2026-12-15，owner 令「shot 直接返回图片，省去多一次读取」）
 *
 * 这条通路原先只活在 `tools/diagram.ts` 里。为了让 `browser_slot shot` 也能把截图贴进对话，
 * 它被抽成一个共用模块 —— 抽出来的那一刻，**判据必须跟着走**（承 coverage-gate 的镜像纪律）。
 *
 * ## 钉住的六件事（每件都对应一条真实会坏的边界）
 *
 *  ① 正常路径：`saveImage` 被调一次、入参是那批 PNG 字节、返回值是附件服务给的引用（**搬运，不自造**）
 *  ② 四条降级各一条（服务不在 / 部署不收 png / 路由未声明图像输入 / saveImage 报错）：
 *     **都不抛**、都带回原因、**都不吞掉调用方的文字回执**（`imageSkip` 是独立字段）
 *  ③ 降级时**落盘一次**（`fallbackDir` 给定）并在 `fallbackRel` 给路径；⚠️ `fallbackDir: null` 时
 *     **一个文件都不落**（`browser_slot shot` 用这一支 —— 截图由 `slotShot` 落过了，⛔ 不落第二份）
 *  ④ 附件服务省略 `name` ⇒ 回落到**我们递进去的那个名字**（当时最准的事实）
 *  ⑤ `renderImageBlock` 是**同步**的、text 在前 image 在后（宿主不 await `output.render`，见模块头注 ①）
 *  ⑥ 图片块的 `attachment` 字段名**逐字**等于 `ImageAttachmentRef`（那个 cast 让类型检查变瞎 ——
 *     与 `diagram-tool.test.ts` 同一格的双保险）
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { renderImageBlock, resolveAttachmentImage, type AttachmentImage } from '../src/tools/attachment-image.js'
import { makeTempCcc } from './helpers/temp-dir.js'

interface ContentBlockLike {
  type: string
  text?: string
  attachment?: Record<string, unknown>
}

/** 假 ctx：只提供 `get()`（服务查找）——该模块在 ctx 上只用这一件事 */
function ctxWith(services: Record<string, unknown>) {
  return { get: (name: string) => services[name] }
}

/** 假附件服务：记下每次 saveImage 的入参，并回一个真形状的引用 */
function attachmentsStub(opts: { mediaTypes?: string[]; fail?: Error; omitName?: boolean } = {}) {
  const calls: Array<{ data: Uint8Array; mediaType: string; name?: string }> = []
  return {
    calls,
    store: {
      imageLimits: { mediaTypes: opts.mediaTypes ?? ['image/png'] },
      saveImage: async (input: { data: Uint8Array; mediaType: string; name?: string }) => {
        if (opts.fail !== undefined) throw opts.fail
        calls.push(input)
        return {
          attachmentId: 'att-1',
          mediaType: 'image/png',
          bytes: input.data.length,
          width: 640,
          height: 42,
          ...opts.omitName === true || input.name === undefined ? {} : { name: input.name },
        }
      },
    },
  }
}

/** 假模型路由：`image=true` ⇒ 声明收图（同 read_image 的那道门） */
function llmStub(image: boolean) {
  return { resolveModelInfo: async () => ({ inputModalities: image ? ['text', 'image'] : ['text'] }) }
}

/** 假 exec：`requestHeader()` 决定当前路由（`resolveAttachmentImage` 只从这里取 provider/model） */
function execFor() {
  return { agent: { session: { requestHeader: () => ({ config: { provider: 'fake', model: 'fake-model' } }) }, options: {} } }
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

describe('resolveAttachmentImage：正常路径（搬运而非自造）', () => {
  it('① saveImage 一次、入参就是那批字节，返回值照搬服务给的引用', async () => {
    const att = attachmentsStub()
    const r = await resolveAttachmentImage(
      ctxWith({ attachments: att.store, llm: llmStub(true) }) as never,
      execFor(),
      PNG,
      'shot-abc.png',
      { fallbackDir: null, resolveRoot: () => null },
    )
    expect(r.imageSkip).toBeNull()
    expect(r.fallbackRel).toBeNull()
    expect(r.image).toEqual({
      attachmentId: 'att-1',
      mediaType: 'image/png',
      bytes: PNG.length,
      width: 640,
      height: 42,
      name: 'shot-abc.png',
    })
    expect(att.calls).toHaveLength(1)
    expect(att.calls[0]!.mediaType).toBe('image/png')
    expect(att.calls[0]!.data.length).toBe(PNG.length)
  })

  it('② 服务省略 name ⇒ 回落到我们递进去的名字', async () => {
    const att = attachmentsStub({ omitName: true })
    const r = await resolveAttachmentImage(
      ctxWith({ attachments: att.store, llm: llmStub(true) }) as never,
      execFor(),
      PNG,
      'shot-xyz.png',
      { fallbackDir: null, resolveRoot: () => null },
    )
    expect(r.image?.name).toBe('shot-xyz.png')
  })
})

describe('resolveAttachmentImage：四条降级（都不抛、都带回原因）', () => {
  it('③ 附件服务未挂载 ⇒ 原因说清楚，不调 saveImage', async () => {
    const r = await resolveAttachmentImage(ctxWith({}) as never, execFor(), PNG, 'x.png', {
      fallbackDir: null,
      resolveRoot: () => null,
    })
    expect(r.image).toBeNull()
    expect(r.imageSkip).toContain('附件服务未挂载')
  })

  it('④ 本部署不收 image/png ⇒ **连 saveImage 都不调用**', async () => {
    const att = attachmentsStub({ mediaTypes: ['image/jpeg'] })
    const r = await resolveAttachmentImage(
      ctxWith({ attachments: att.store, llm: llmStub(true) }) as never,
      execFor(),
      PNG,
      'x.png',
      { fallbackDir: null, resolveRoot: () => null },
    )
    expect(r.image).toBeNull()
    expect(r.imageSkip).toContain('不收 image/png')
    expect(att.calls).toHaveLength(0)
  })

  it('⑤ 当前路由未声明图像输入 ⇒ 跳过图片块并如实说明（同 read_image 的门）', async () => {
    const att = attachmentsStub()
    const r = await resolveAttachmentImage(
      ctxWith({ attachments: att.store, llm: llmStub(false) }) as never,
      execFor(),
      PNG,
      'x.png',
      { fallbackDir: null, resolveRoot: () => null },
    )
    expect(r.image).toBeNull()
    expect(r.imageSkip).toContain('未声明图像输入')
    expect(att.calls).toHaveLength(0)
  })

  it('⑥ saveImage 自身报错 ⇒ 原因进 imageSkip（不抛）', async () => {
    const att = attachmentsStub({ fail: new Error('IMAGE_TOO_LARGE') })
    const r = await resolveAttachmentImage(
      ctxWith({ attachments: att.store, llm: llmStub(true) }) as never,
      execFor(),
      PNG,
      'x.png',
      { fallbackDir: null, resolveRoot: () => null },
    )
    expect(r.image).toBeNull()
    expect(r.imageSkip).toContain('附件服务拒收')
    expect(r.imageSkip).toContain('IMAGE_TOO_LARGE')
  })
})

describe('降级落盘：fallbackDir 给定才落，null 时一个文件都不落', () => {
  it('⑦ fallbackDir 给定 ⇒ 降级时落一次，fallbackRel 给出相对路径', async () => {
    const tc = makeTempCcc('attachment-image-')
    try {
      const r = await resolveAttachmentImage(ctxWith({}) as never, execFor(), PNG, 'shot-1.png', {
        fallbackDir: join('_tmp', 'diagram'),
        resolveRoot: () => tc.path,
      })
      expect(r.image).toBeNull()
      expect(r.fallbackRel).toBe(join('_tmp', 'diagram', 'shot-1.png'))
      const files = readdirSync(join(tc.path, '_tmp', 'diagram'))
      expect(files).toEqual(['shot-1.png'])
    } finally {
      tc.cleanup()
    }
  })

  it('⑧ fallbackDir=null ⇒ **不落盘**（截图已由调用方落过，⛔ 不落第二份）', async () => {
    const tc = makeTempCcc('attachment-image-')
    try {
      const r = await resolveAttachmentImage(ctxWith({}) as never, execFor(), PNG, 'shot-2.png', {
        fallbackDir: null,
        resolveRoot: () => tc.path,
      })
      expect(r.image).toBeNull()
      expect(r.fallbackRel).toBeNull()
      expect(existsSync(join(tc.path, '_tmp'))).toBe(false)
    } finally {
      tc.cleanup()
    }
  })

  it('⑨ resolveRoot 返回 null（解析不到 CCC 根）⇒ fallbackRel=null，不抛', async () => {
    const r = await resolveAttachmentImage(ctxWith({}) as never, execFor(), PNG, 'shot-3.png', {
      fallbackDir: join('_tmp', 'diagram'),
      resolveRoot: () => null,
    })
    expect(r.image).toBeNull()
    expect(r.fallbackRel).toBeNull()
    expect(r.imageSkip).toContain('附件服务未挂载')
  })
})

describe('renderImageBlock：同步投影（宿主不 await output.render）', () => {
  const image: AttachmentImage = {
    attachmentId: 'att-1',
    mediaType: 'image/png',
    bytes: 8,
    width: 640,
    height: 42,
    name: 'shot.png',
  }

  it('⑩ 返回数组且**不是 Promise**（返回 Promise 会被判「非 lossless JSON」⇒ 整条调用失败）', () => {
    const blocks = renderImageBlock('text', image) as unknown as Array<{ then?: unknown }>
    expect(Array.isArray(blocks)).toBe(true)
    expect((blocks as unknown as { then?: unknown }).then).toBeUndefined()
  })

  it('⑪ text 在前、image 在后；image=null 时只有 text 块', () => {
    const withImage = renderImageBlock('回执', image) as unknown as ContentBlockLike[]
    expect(withImage).toHaveLength(2)
    expect(withImage[0]).toEqual({ type: 'text', text: '回执' })
    expect(withImage[1]!.type).toBe('image')

    const noImage = renderImageBlock('回执', null) as unknown as ContentBlockLike[]
    expect(noImage).toHaveLength(1)
    expect(noImage[0]).toEqual({ type: 'text', text: '回执' })
  })

  it('⑫ 图片块的 attachment 字段**逐字**等于 ImageAttachmentRef（cast 让类型检查变瞎）', () => {
    const blocks = renderImageBlock('t', image) as unknown as ContentBlockLike[]
    expect(Object.keys(blocks[1]!.attachment ?? {}).sort()).toEqual([
      'attachmentId', 'bytes', 'height', 'mediaType', 'name', 'width',
    ])
    expect(blocks[1]!.attachment).toEqual(image)
  })
})
