/**
 * tools/attachment-image.ts —— 把一张 PNG 变成**可进对话的图片块**（`diagram` 与 `browser_slot shot` 共用）
 *
 * ## 为什么抽出来（R↓）
 *
 * `diagram` 自 2026-09-29 起就在这条通路上跑，且它踩过两条宿主契约（本文件头部注 ① ② 与
 * `tools/diagram.ts` 的那两条是同一对）：`output.render` **同步**投影 ＋ 图片块带**附件服务的
 * durable 引用**。`browser_slot shot` 要同一条路（owner 2026-12-15：「改进 shot 让它支持
 * 直接返回图片，省去多一次的读取」）⇒ **⛔ 不复制第二份**（同一件事只该有一个实现，判据 ⑮ 同族）。
 *
 * ## 两条宿主契约
 *
 * ① **`output.render` 是「同步投影」，宿主不 await 它**（`@deepseek-ai/dsh-tools` 的
 *    `createSuccessResult()` 直接 `rendered = tool.output.render(args, value)`，紧接着
 *    `snapshotJsonValue(rendered)` —— 返回 Promise 会被判「非 lossless JSON」⇒ **整条工具调用失败**）。
 * ② **图片块带的 `attachment` 必须是附件服务的 durable 引用**（`ImageAttachmentRef`），
 *    而存字节是 async ⇒ **只能分两段**：`execute` 里 `saveImage`（async，把引用拼进**纯 JSON** 的返回值），
 *    `render` 里**同步**装配 `{ type: 'image', attachment: … }`。
 *
 * ⚠️ 因此 render 里那个 `as unknown as ContentBlock` 是**必要的**（本包不引 `@deepseek-ai/dsh-attachment`，
 * 它不是 peerDep ⇒ 拿不到 `AttachmentId` 的 brand），而它**同时让类型检查对字段名变瞎**（判据 ㉜）⇒
 * 字段名由 `tests/diagram-tool.test.ts` 逐字钉住。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type { Context } from 'cordis'

/**
 * 图片元信息 —— **纯 JSON**（要过宿主的 lossless-JSON 快照 ＋ `output.schema` 校验）。
 * 字段集**逐字对应** `ImageAttachmentRef`（本包不引 `dsh-attachment` ⇒ 结构性声明）。
 *
 * ⚠️ 必须是 **type 别名**（不是 interface）：interface 没有隐式索引签名，
 * 值就不满足宿主的 `JsonValue`（`defineTool` 的 `execute` 返回值要求）——
 * 2026-09-29 实测：用 interface 直接 `TS2322`。且**所有字段都得是 JSON 标量**
 * （`name?: string` 那种可选会带出 `undefined` ⇒ 同样不满足 `JsonValue`）⇒ `name` 定死为 `string`。
 */
export type AttachmentImage = {
  attachmentId: string
  mediaType: string
  bytes: number
  width: number
  height: number
  name: string
}

/** 附件服务的**结构性**视图（只有这里用到的两件：限额 ＋ saveImage） */
interface AttachmentsLike {
  imageLimits: { mediaTypes: readonly string[] }
  saveImage(input: { data: Uint8Array; mediaType: string; name?: string }): Promise<Omit<AttachmentImage, 'name'> & { name?: string }>
}

/** 模型路由解析服务（判"当前路由收不收图"——同 `read_image` 的门） */
interface LlmLike {
  resolveModelInfo(provider: string, model: string, signal?: unknown): Promise<{ inputModalities?: readonly string[] }>
}

/** 调用方 agent 的最小形状（`exec.agent`；同 `read_image` 的取法） */
interface CallerAgent {
  session?: { requestHeader?: () => { config?: { provider?: string; model?: string } } | undefined }
  options?: { provider?: string; model?: string }
}

/**
 * 当前模型路由是否**明确声明**收图像输入（正判据 —— 与 `read_image` 同一道门）。
 *
 * 🔴 为什么这道门必须过（而不是"先附上试试"）：图片块进的是**工具结果内容**，
 * 若路由不收图，最坏情形是**整轮请求**被装配层拒掉 —— 比"没图"坏得多。
 * ⚠️ 与 `read_image` 唯一的差别：**这里不抛错**（改走"降级落盘 ＋ 如实说明"）。
 */
async function routeDeclaresImage(ctx: Context, exec: unknown): Promise<boolean> {
  const agent = (exec as { agent?: CallerAgent }).agent
  const routed = agent?.session?.requestHeader?.()?.config
  const provider = routed?.provider ?? agent?.options?.provider
  const model = routed?.model ?? agent?.options?.model
  const llm = (ctx as unknown as { get?: (name: string) => unknown }).get?.('llm') as LlmLike | undefined
  if (provider === undefined || model === undefined || llm?.resolveModelInfo === undefined) return false
  const signal = (exec as { signal?: unknown }).signal
  const info = await llm.resolveModelInfo(provider, model, signal)
  const modes = info?.inputModalities
  return Array.isArray(modes) && modes.includes('image')
}

/**
 * 把 PNG 落成**可进对话的图片块**所需的 durable 引用（async 段 —— 见文件头契约 ①）。
 *
 * 四条降级**都不抛错**（图的价值不允许"附不上图"把整条回执一起带走），且都**如实带回原因**：
 *  ① 附件服务不在（未挂载） ② 部署不收 `image/png` ③ 当前路由未声明图像输入 ④ `saveImage` 自身报错。
 *
 * @param bytes    要贴的图片字节
 * @param name     附件名（也用于降级落盘的文件名）
 * @param opts.fallbackDir  降级时 PNG 落到 `<CCC 根>/<fallbackDir>/`（`diagram` 用 `_tmp/diagram`；
 *                          `browser_slot shot` 自己已经落了一份，传 `null` 表示**不再落一次**）
 * @param opts.resolveRoot  取 CCC 根（降级落盘才需要）
 * @param opts.mediaType    图片媒体类型（缺省 `image/png`；read_image 用 jpeg/webp/gif）
 */
export async function resolveAttachmentImage(
  ctx: Context,
  exec: unknown,
  bytes: Uint8Array,
  name: string,
  opts: { fallbackDir: string | null; resolveRoot: (exec: unknown) => string | null; mediaType?: string },
): Promise<{ image: AttachmentImage | null; imageSkip: string | null; fallbackRel: string | null }> {
  const mediaType = opts.mediaType ?? 'image/png'
  const saveFallback = (): string | null => {
    if (opts.fallbackDir === null) return null
    const root = opts.resolveRoot(exec)
    if (root === null) return null
    try {
      const dir = join(root, opts.fallbackDir)
      mkdirSync(dir, { recursive: true })
      const fileName = /\.[a-z0-9]+$/i.test(name) ? name : `${name}.png`
      writeFileSync(join(dir, fileName), bytes)
      return join(opts.fallbackDir, fileName)
    } catch {
      return null
    }
  }
  const skip = (reason: string) => ({ image: null, imageSkip: reason, fallbackRel: saveFallback() })
  const attachments = (ctx as unknown as { get?: (name: string) => unknown }).get?.('attachments') as AttachmentsLike | undefined
  if (attachments === undefined || typeof attachments.saveImage !== 'function') {
    return skip('附件服务未挂载（ctx.attachments 不在）')
  }
  if (!attachments.imageLimits.mediaTypes.includes(mediaType)) {
    return skip(`本部署不收 ${mediaType}`)
  }
  try {
    if (!(await routeDeclaresImage(ctx, exec))) {
      return skip('当前模型路由未声明图像输入（同 read_image 的门）')
    }
  } catch (err) {
    return skip(`模型路由未能解析：${String((err as Error)?.message ?? err)}`)
  }
  try {
    const ref = await attachments.saveImage({ data: bytes, mediaType, name })
    return {
      image: {
        attachmentId: ref.attachmentId,
        mediaType: ref.mediaType,
        bytes: ref.bytes,
        width: ref.width,
        height: ref.height,
        // 服务可能把 name 归一化／省略 ⇒ 省略时回落到**我们自己递进去的那个名字**（当时最准的事实）
        name: ref.name ?? name,
      },
      imageSkip: null,
      fallbackRel: null,
    }
  } catch (err) {
    return skip(`附件服务拒收：${String((err as Error)?.message ?? err)}`)
  }
}

/**
 * 把元信息**同步**装配成内容块（`render` 里调 —— 契约 ① 要求同步）。
 *
 * `text` 在前、`image` 在后：与 `diagram` 的既成形态一致（图片块跟在文字回执之后）。
 */
export function renderImageBlocks(text: string, images: readonly AttachmentImage[]): ContentBlock[] {
  const blocks: ContentBlock[] = [{ type: 'text', text }]
  for (const image of images) {
    // 字段集 = `ImageAttachmentRef`（见文件头说明：这里的 cast 是必要的，名字由测试钉住）
    blocks.push({ type: 'image', attachment: { ...image } } as unknown as ContentBlock)
  }
  return blocks
}

export function renderImageBlock(text: string, image: AttachmentImage | null): ContentBlock[] {
  return renderImageBlocks(text, image === null ? [] : [image])
}
