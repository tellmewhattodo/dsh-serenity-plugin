/**
 * tools-render-face.test.ts — 工具面的 `output.render` 通路（v1.158.0 重写）
 *
 * 旧版钉的是 8 个 ACC 工具各自的 `renderText` 闭包（那时每个旧工具都有一份一样的复制品）。
 * v1.158.0（owner 2026-12-16 19:28 令）起旧工具不存在 —— 能力是 `serenity_bash` 的原生命令，
 * 「能力返回值 → 文本」只发生在**一处**（`serenity-bash/native.ts` 的 `renderCapabilityValue`），
 * 而工具面只有 serenity_bash 自己的 `output.render`（把 outcome 渲染成 stdout/stderr 文本）。
 * ⇒ 本件钉这两处单一通道，仍是「字符串原样透传、非字符串 JSON 缩进两格」那两条契约。
 *
 * ⚠️ 本件走真的 `defineTool`（不 mock `@deepseek-ai/dsh-tools`），测的是产线那个包装。
 */

import { describe, it, expect } from 'vitest'

import { renderCapabilityValue } from '../src/tools/serenity-bash/native.js'
import { createSerenityBashTool } from '../src/tools/serenity-bash/index.js'
import { makeTempCcc } from './helpers/temp-dir.js'

/** 单个内容块的**结构性**视图（本件只关心 `type` 与 `text`，不引宿主类型） */
type Block = { type: string; text?: string }

/**
 * `output.render` 的最小结构视图。
 * 🔴 **`args` 传什么是无所谓** —— render 闭包忽略第一个形参（`(_args, value)`）。
 */
type ToolLike = {
  name: string
  output: { render: (args: unknown, value: unknown) => Block[] }
}

function renderOf(tool: unknown, label: string): (args: unknown, value: unknown) => Block[] {
  const out = (tool as { output?: { render?: unknown } }).output
  if (out === undefined || typeof out.render !== 'function') {
    throw new Error(`不可达：${label} 没有暴露 output.render（defineTool 的返回形状变了？）`)
  }
  return out.render as (args: unknown, value: unknown) => Block[]
}

/**
 * 断言"**恰好一个 `text` 块**"这一条契约，并返回它的正文。
 * 🔴 独立读数器式写法：**先验形状、再取正文** —— 若哪天 render 改回返回多块／别的类型，本断言先红。
 */
function textOf(blocks: Block[]): string {
  expect(Array.isArray(blocks), 'render 必须返回块数组').toBe(true)
  expect(blocks, '本件覆盖的 render 恒返回单块').toHaveLength(1)
  expect(blocks[0]!.type).toBe('text')
  expect(typeof blocks[0]!.text).toBe('string')
  return blocks[0]!.text as string
}

describe('render 面（v1.158.0：单通道）', () => {
  it('能力值渲染：字符串原样透传（不二次编码）；非字符串 ⇒ JSON.stringify(value, null, 2)', () => {
    expect(renderCapabilityValue('probe-正文')).toBe('probe-正文')
    // 🔵 **判别性探针**：给一个**长得像 JSON 的字符串**。
    //    若实现被写成"先 stringify 再判断"，或两个分支接反 ⇒ 这里会得到带引号的转义串。
    expect(renderCapabilityValue('{"a":1}')).toBe('{"a":1}')
    expect(renderCapabilityValue({ a: 1 })).toBe('{\n  "a": 1\n}')
    expect(renderCapabilityValue({ 'zh': '值' })).toBe('{\n  "zh": "值"\n}')
    // 媒体结果（diagram）：给模型看的文本 = 它自己的 text（不是 JSON.stringify 整个对象，不泄露图引用）
    expect(renderCapabilityValue({ __media: 'image', text: '图已生成', image: null })).toBe('图已生成')
  })

  it('serenity_bash 的 output.render：outcome ⇒ 单块 bash 形态文本；字符串值按 JSON 归一', () => {
    const render = renderOf(createSerenityBashTool({} as never), 'serenity_bash')
    expect(textOf(render({}, { stdout: 'hi\n', stderr: '', exitCode: 0 }))).toBe('hi\n')
    expect(textOf(render({}, { stdout: '', stderr: 'oops', exitCode: 1 }))).toBe('[stderr]\noops\n[exit code: 1]')
  })

  it('serenity_bash outcome 带 image 时 render 出 text + image 两个块（diagram 原生命令真实走通）', async () => {
    const tc = makeTempCcc('render-face-diagram-', 'home-serenity\n')
    try {
      const att = {
        imageLimits: { mediaTypes: ['image/png'] },
        saveImage: async (input: { data: Uint8Array; mediaType: string; name?: string }) => ({
          attachmentId: 'att-render-1',
          mediaType: 'image/png',
          bytes: input.data.length,
          width: 200,
          height: 100,
          ...input.name === undefined ? {} : { name: input.name },
        }),
      }
      const services: Record<string, unknown> = {
        attachments: att,
        llm: { resolveModelInfo: async () => ({ inputModalities: ['text', 'image'] }) },
      }
      const ctx = { get: (name: string) => services[name] }
      const tool = createSerenityBashTool(ctx as never)
      const exec = {
        agent: {
          session: {
            header: { cwd: tc.path },
            requestHeader: () => ({ config: { provider: 'fake', model: 'fake-model' } }),
          },
          options: {},
        },
      }
      const outcome = await (tool as unknown as { execute: (a: unknown, e: unknown) => Promise<{ stdout: string; image?: unknown }> })
        .execute({ commands: [`diagram '<diagram width="200" height="100"><rect id="A" box="10,10,50,40"/></diagram>'`] }, exec)
      expect(outcome.stdout).toContain('图已生成')
      expect(outcome.image).toMatchObject({ attachmentId: 'att-render-1', mediaType: 'image/png' })

      const blocks = renderOf(tool, 'serenity_bash')({}, outcome) as Array<Block & { attachment?: Record<string, unknown> }>
      expect(blocks).toHaveLength(2)
      expect(blocks[0]!.type).toBe('text')
      expect(blocks[0]!.text).toContain('图已生成')
      expect(blocks[1]!.type).toBe('image')
      expect(blocks[1]!.attachment).toMatchObject({ attachmentId: 'att-render-1', mediaType: 'image/png' })
    } finally {
      tc.cleanup()
    }
  })

  it('多命令 outcome：一条 text 块（带段头）＋按顺序的多个 image 块；imagesOmitted 写进文本', () => {
    const render = renderOf(createSerenityBashTool({} as never), 'serenity_bash')
    const img = (id: string) => ({ attachmentId: id, mediaType: 'image/png', bytes: 1, width: 1, height: 1, name: `${id}.png` })
    const blocks = render({}, {
      stdout: '',
      stderr: '',
      exitCode: 0,
      results: [
        { command: 'diagram A', stdout: '图A\n', stderr: '', exitCode: 0 },
        { command: 'diagram B', stdout: '图B\n', stderr: '', exitCode: 0 },
      ],
      images: [img('a'), img('b')],
    }) as Array<Block & { attachment?: Record<string, unknown> }>
    expect(blocks).toHaveLength(3)
    expect(blocks[0]!.type).toBe('text')
    expect(blocks[0]!.text).toBe('$ diagram A\n图A\n$ diagram B\n图B\n')
    expect(blocks[1]!.type).toBe('image')
    expect(blocks[1]!.attachment).toMatchObject({ attachmentId: 'a' })
    expect(blocks[2]!.type).toBe('image')
    expect(blocks[2]!.attachment).toMatchObject({ attachmentId: 'b' })

    const omitted = render({}, {
      stdout: '',
      stderr: '',
      exitCode: 0,
      results: [{ command: 'diagram A', stdout: '图A\n', stderr: '', exitCode: 0 }],
      images: [img('a')],
      imagesOmitted: 2,
    }) as Block[]
    expect(omitted[0]!.text).toContain('[2 more image(s) omitted]')
  })
})
