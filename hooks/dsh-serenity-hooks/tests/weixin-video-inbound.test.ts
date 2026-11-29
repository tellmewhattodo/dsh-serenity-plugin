/*
 * weixin-video-inbound.test.ts — 视频入站（2026-11-29 owner 报「发你视频收不到」）
 *
 * ## 这个缺口为什么必须被机械守住
 *
 * 真因：`extractWeixinMedia()` 只有 type 2（图）／type 4（文件）两个分支，
 *      **视频（type 5）没有分支** ⇒ 视频消息在 `for` 里一个条件都不命中 ⇒ **静默跳过**
 *      ⇒ 主流程当"纯文本无媒体" ⇒ 日志里连痕迹都不留。
 *
 * 🔴 而 `MessageItemType.VIDEO = 5` 与 `WeixinMessageItem.video_item` 的类型**早就写好了** ——
 *    **定义了，却从没有任何读取点**。所以"类型里有"给了人一种"已经支持"的错觉。
 *
 * ⇒ 本文件钉三件事：
 *   V1 识别：type 5 + video_item.media ⇒ kind 'video'（且无 media 时**过滤**，与图/文件同规则）
 *   V2 边界：**无 media 的视频不许被当成媒体**（否则会去下载一个没有地址的东西 ⇒ 走到降级但不是因为缺 media）
 *   V3 一致性（集合型）：**所有按 kind 分派的地方都必须知道 video**
 *      —— 这条是防"加了 kind 但漏了某一处分派"（本轮实测漏了三处，全靠 typecheck 抓）
 *
 * ⚠️ 不用真浏览器/真网络：`extractWeixinMedia` 是纯函数；分派点用**源码形状**断言
 *    （承 `browser-slot-dialog-auto.test.ts` 同款纪律：替身证明不了协议，但形状能钉住遗漏）。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { extractWeixinMedia } from '../src/im/route.js'
import { sniffVideoExt } from '../src/im/ilink.js'

const SRC = join(import.meta.dirname, '..', 'src')
const route = readFileSync(join(SRC, 'im', 'route.ts'), 'utf8')
const bridge = readFileSync(join(SRC, 'im', 'bridge.ts'), 'utf8')
const inboundEvent = readFileSync(join(SRC, 'im', 'inbound-event.ts'), 'utf8')
const hook = readFileSync(join(SRC, 'im', 'hook.ts'), 'utf8')
const ilink = readFileSync(join(SRC, 'im', 'ilink.ts'), 'utf8')

describe('V1 视频识别（type 5）', () => {
  it('V1a 🔴 type 5 + video_item.media ⇒ kind=video（这是 owner 那条视频原来被丢掉的地方）', () => {
    const refs = extractWeixinMedia({
      item_list: [
        { type: 5, video_item: { media: { encrypt_query_param: 'vq', aes_key: 'k' }, video_size: 123 } },
      ],
    })
    expect(refs, '视频没有被识别成媒体 ⇒ 主流程会当"纯文本"处理，日志无痕').toHaveLength(1)
    expect(refs[0]!.kind).toBe('video')
  })

  it('V1b 三种媒体同时出现 ⇒ 三条都在，且 kind 各自正确（⛔ 不许互相遮蔽）', () => {
    const refs = extractWeixinMedia({
      item_list: [
        { type: 2, image_item: { media: { encrypt_query_param: 'i' }, aeskey: 'ki' } },
        { type: 4, file_item: { media: { full_url: 'https://f' }, file_name: 'a.pdf' } },
        { type: 5, video_item: { media: { encrypt_query_param: 'v' } } },
        { type: 1, text_item: { text: '文字不参与' } },
      ],
    })
    expect(refs.map((r) => r.kind)).toEqual(['image', 'file', 'video'])
  })

  it('V2 🔴 无 media 的视频 ⇒ **过滤**（与图/文件同规则；⛔ 不许造一条无法下载的媒体）', () => {
    const refs = extractWeixinMedia({
      item_list: [
        { type: 5, video_item: {} }, // 没有 media
        { type: 5 }, // 连 video_item 都没有
      ],
    })
    expect(refs).toEqual([])
  })
})

describe('V3 集合型：所有按 kind 分派的地方都必须知道 video', () => {
  it('V3a 正控：四个源文件都读到了内容（⛔ 否则下面全是空集上的绿）', () => {
    for (const [name, src] of Object.entries({ route, bridge, inboundEvent, hook })) {
      expect(src.length, `${name} 读空了`).toBeGreaterThan(500)
    }
  })

  it('V3b 🔴 `extractWeixinMedia` 必须有 type===5 分支', () => {
    expect(route).toContain('item.type === 5')
    expect(route).toContain("kind: 'video'")
  })

  it('V3c 🔴 `bridge.ts` 的 mediaType 映射必须**三值**（原来二元 ⇒ 视频会被当 file_item 读）', () => {
    // 取数域：mediaType 那一行附近
    const i = bridge.indexOf('mediaType:')
    expect(i, '找不到 mediaType 映射 —— 结构变了，本判据要跟着改').toBeGreaterThan(-1)
    const seg = bridge.slice(i, i + 300)
    expect(seg, 'video 没有映射到 video_item ⇒ 会拿 file_item 去读，读不到且静默').toContain("'video_item'")
    expect(seg).toMatch(/kind === 'video'/)
  })

  it('V3d 🔴 三处 kind 联合类型都必须含 video（少一处就有一类调用点编译不过/行为错）', () => {
    const decls: Array<[string, string]> = [
      ['ilink/WeixinMediaRef', ilink],
      ['inbound-event/ImMediaItem', inboundEvent],
      ['hook/WeixinHookMediaRef', hook],
    ]
    for (const [name, src] of decls) {
      // 声明形态允许换行/夹注释，故用「kind: ... 'image' ... 'file' ...」的宽松窗口
      const i = src.indexOf('kind:')
      expect(i, `${name} 里找不到 kind 声明 —— 取数域失效`).toBeGreaterThan(-1)
      const seg = src.slice(i, i + 400)
      expect(seg, `${name} 的 kind 仍是二值 ⇒ 视频类型上进不来`).toContain("'video'")
    }
  })
})

describe('V4 视频扩展名嗅探（⛔ 不假装是 mp4）', () => {
  it('V4a ISO-BMFF：ftyp+isom ⇒ mp4；ftyp+qt ⇒ mov；ftyp+3gp ⇒ 3gp', () => {
    const mk = (brand: string): Buffer => {
      const b = Buffer.alloc(16)
      b.write('ftyp', 4, 'ascii')
      b.write(brand.slice(0, 4).padEnd(4, ' '), 8, 'ascii')
      return b
    }
    expect(sniffVideoExt(mk('isom'))).toBe('mp4')
    expect(sniffVideoExt(mk('qt  '))).toBe('mov')
    expect(sniffVideoExt(mk('3gp4'))).toBe('3gp')
  })

  it('V4b EBML：webm / matroska 分开；裸 EBML 头 ⇒ mkv', () => {
    const ebml = (docType: string): Buffer => {
      const b = Buffer.alloc(48)
      b[0] = 0x1a; b[1] = 0x45; b[2] = 0xdf; b[3] = 0xa3
      b.write(docType, 16, 'latin1')
      return b
    }
    expect(sniffVideoExt(ebml('webm'))).toBe('webm')
    expect(sniffVideoExt(ebml('matroska'))).toBe('mkv')
    expect(sniffVideoExt(ebml(''))).toBe('mkv')
  })

  it('V4c 🔴 猜不出 ⇒ `bin`，⛔ **绝不默认 mp4**（按错容器解析比诚实标 .bin 更坏）', () => {
    expect(sniffVideoExt(Buffer.from('not a video at all'))).toBe('bin')
    expect(sniffVideoExt(Buffer.alloc(0))).toBe('bin')
  })

  it('V4d 🔴 全仓只有**一份** sniffVideoExt 实现（⛔ 不许各写一份，那会漂）', () => {
    // 判据：定义点恰好一处（`export function sniffVideoExt`），且它就是我们要测的那个
    expect(typeof sniffVideoExt).toBe('function')
    const defs = [route, bridge, inboundEvent, hook, ilink].filter((s) =>
      s.includes('function sniffVideoExt'),
    )
    expect(defs, 'sniffVideoExt 有多份实现 ⇒ 两份必然漂开').toHaveLength(1)
    expect(defs[0], '实现不在 ilink.ts').toBe(ilink)
    // 正控：确认取数确实扫到了 ilink（否则"只有一份"是空集上的绿）
    expect(ilink.includes('export function sniffVideoExt')).toBe(true)
  })
})
