/**
 * msm-skill-notice.test.ts — 面 C：加载 skill 后列出它持有的 MSM（2026-12-01）
 *
 * 🔴 本文件钉的是**四道拒绝**与**一条"不去重"**：
 *   ① 只认 `skill` 工具（其它工具零干预）
 *   ② skill 名取不到 ⇒ 不追加（⛔ 不印空标题）
 *   ③ skill 没有 MSM ⇒ 不追加
 *   ④ 注册表读不到（**取数域死掉**）⇒ 不追加 —— 这一条是防"在空集上空转"（判据 ⑮）
 *   ⑤ 🔴 **C5：连续两次加载同 skill，两次都必须追加**（⛔ 去重即红）
 *
 * ⚠️ 全部走**注入**（`loadEntries` / `resolveRoot`），⛔ 不碰真实注册表 ——
 *    否则换一台机器（CI / 别的 CCC）就结构上判不了，而"判不了"会伪装成"通过"。
 */
import { describe, it, expect } from 'vitest'
import { registerSkillMsmNotice } from '../src/seams/msm-skill-notice.js'

type Entry = { name: string; skill?: string | null; description?: string | null }

/** 造一个能收注册钩子、并能手动触发它的假 ctx */
function makeCtx(): {
  ctx: unknown
  fire: (
    exec: { name?: string; arguments?: unknown },
    result: { isError?: boolean },
    downstream?: Record<string, unknown>,
  ) => Promise<unknown>
  onCalls: string[]
} {
  const onCalls: string[] = []
  let handler: ((...a: never[]) => unknown) | null = null
  const ctx = {
    on: (name: string, fn: (...a: never[]) => unknown) => {
      onCalls.push(name)
      handler = fn
    },
  }
  const fire = async (
    exec: { name?: string; arguments?: unknown },
    result: { isError?: boolean },
    downstream: Record<string, unknown> = { kind: 'result', content: [{ type: 'text', text: 'ok' }] },
  ): Promise<unknown> => {
    if (handler === null) throw new Error('钩子没注册上')
    return await (handler as unknown as (
      e: unknown, r: unknown, n: () => Promise<unknown>,
    ) => Promise<unknown>)(exec, result, async () => downstream)
  }
  return { ctx, fire, onCalls }
}

const ENTRIES: Entry[] = [
  { name: 'esp-tool', skill: 'home-esp32', description: 'ESP 机器' },
  { name: 'map-tool', skill: 'home-map', description: '地图' },
  { name: 'bare', skill: null, description: '无归属' },
]

function reg(entries: Entry[] = ENTRIES, root = '/ccc') {
  const { ctx, fire, onCalls } = makeCtx()
  registerSkillMsmNotice(ctx, {
    loadEntries: () => entries,
    resolveRoot: () => root,
  })
  return { fire, onCalls }
}

/** 从一条 additionalContext 里取出正文（**结构化消息**形态；裸字符串会被判为不合格） */
function textOf(ctx: unknown): string {
  if (typeof ctx === 'string') return ctx // 旧形态（应已不存在，保留以便报错信息可读）
  const c = (ctx as { content?: Array<{ text?: string }> }).content
  return Array.isArray(c) ? c.map((b) => b.text ?? '').join('\n') : ''
}

describe('面 C 接线：注册与工具域', () => {
  it('注册到 tools/post-execute（那是唯一能返回 additionalContexts 的钩子）', () => {
    const { onCalls } = reg()
    expect(onCalls).toEqual(['tools/post-execute'])
  })

  it('非 skill 工具 ⇒ 原样放行（⛔ 零干预）', async () => {
    const { fire } = reg()
    for (const name of ['msm', 'read', 'browser_slot', undefined]) {
      const out = await fire({ name, arguments: { name: 'home-esp32' } }, {})
      expect(out, String(name)).toEqual({ kind: 'result', content: [{ type: 'text', text: 'ok' }] })
    }
  })
})

describe('🔴 C5：不去重 —— 连续两次加载同 skill，两次都追加', () => {
  it('两次调用各得到一条清单（⛔ 第二次不因"提醒过"而消失）', async () => {
    const { fire } = reg()
    const a = (await fire({ name: 'skill', arguments: { name: 'home-esp32' } }, {})) as {
      additionalContexts?: string[]
    }
    const b = (await fire({ name: 'skill', arguments: { name: 'home-esp32' } }, {})) as {
      additionalContexts?: string[]
    }
    expect(a.additionalContexts?.length).toBe(1)
    expect(b.additionalContexts?.length).toBe(1)
    // 正文逐字相同（id 是每次新生成的，⛔ 不比较整对象）
    expect(textOf(a.additionalContexts?.[0])).toBe(textOf(b.additionalContexts?.[0]))
    // 内容确实是这个 skill 的清单
    expect(textOf(a.additionalContexts?.[0])).toContain('esp-tool')
    expect(textOf(a.additionalContexts?.[0])).not.toContain('map-tool')
  })

  /**
   * 🔴 **这一条才是真正的 C5 靶子**（上一条抓不住去重，是变异检验逼出来的）：
   *
   * 上一条两次调用各用一个**干净**的 downstream ⇒ 任何"看 downstream 里有没有"的去重
   * 都不会被触发。而真实的去重形态是**跨调用**的：第二次调用时，上下文里**已经有**
   * 第一次追加的那条。⇒ 本用例必须把第一次的产物喂回第二次的下游。
   *
   * ⚠️ 这正合 INV-1 的反面：面 C **刻意不读上下文**。若哪天有人给它加去重，
   *    他一定会在这里读到"已经有了"⇒ 本用例立刻红。
   */
  it('🔴 第二次调用时上下文里**已含**上一次的清单 ⇒ 仍须再追加一条（这条才是 C5 的真靶子）', async () => {
    const { fire } = reg()
    const first = (await fire({ name: 'skill', arguments: { name: 'home-esp32' } }, {})) as {
      additionalContexts?: string[]
    }
    const firstNotice = first.additionalContexts?.[0]
    expect(textOf(firstNotice)).toContain('esp-tool') // 自证前提：第一次真产出了东西

    // 第二次：把上一次的产物当作"当前上下文里已经有的内容"喂进去
    const out = (await fire(
      { name: 'skill', arguments: { name: 'home-esp32' } },
      {},
      { kind: 'result', content: [{ type: 'text', text: 'ok' }], additionalContexts: [firstNotice] },
    )) as { additionalContexts?: string[] }

    // ⛔ 去重会返回原样（长度 1）；正确行为是**再追加一条**（长度 2）
    expect(out.additionalContexts?.length).toBe(2)
    expect(textOf(out.additionalContexts?.[1])).toContain('esp-tool')
  })
})

describe('四道拒绝（每一道都要能单独证明）', () => {
  it('② skill 名取不到 ⇒ 不追加（⛔ 不印空标题）', async () => {
    const { fire } = reg()
    for (const args of [{}, { name: '' }, { name: '   ' }, null, 'not-an-object'] as unknown[]) {
      const out = await fire({ name: 'skill', arguments: args }, {}) as { additionalContexts?: unknown[] }
      expect(out.additionalContexts, JSON.stringify(args)).toBeUndefined()
    }
  })

  it('② 名字来自 `skill` / `skillName` 两种键（与 usage.ts 同源）', async () => {
    const { fire } = reg()
    for (const args of [{ skill: 'home-esp32' }, { skillName: 'home-esp32' }]) {
      const out = await fire({ name: 'skill', arguments: args }, {}) as { additionalContexts?: unknown[] }
      expect(out.additionalContexts?.length, JSON.stringify(args)).toBe(1)
    }
  })

  it('③ skill 没有 MSM ⇒ 不追加（清单为空时不发声）', async () => {
    const { fire } = reg()
    const out = await fire({ name: 'skill', arguments: { name: 'home-session' } }, {}) as {
      additionalContexts?: unknown[]
    }
    expect(out.additionalContexts).toBeUndefined()
  })

  it('🔴 ④ **注册表读不到（取数域死掉）** ⇒ 不追加，⛔ 不在空集上凑一条空清单', async () => {
    const { fire } = reg([]) // 空注册表 = 抽取器/路径死掉时的形态
    const out = await fire({ name: 'skill', arguments: { name: 'home-esp32' } }, {}) as {
      additionalContexts?: unknown[]
    }
    expect(out.additionalContexts).toBeUndefined()
  })

  it('④ CCC 根解析不到 ⇒ 不追加', async () => {
    const { ctx, fire } = makeCtx()
    registerSkillMsmNotice(ctx, { loadEntries: () => ENTRIES, resolveRoot: () => null })
    const out = await fire({ name: 'skill', arguments: { name: 'home-esp32' } }, {}) as {
      additionalContexts?: unknown[]
    }
    expect(out.additionalContexts).toBeUndefined()
  })

  it('skill 工具**失败** ⇒ 不追加（没加载成功就没有清单）', async () => {
    const { fire } = reg()
    const out = await fire({ name: 'skill', arguments: { name: 'home-esp32' } }, { isError: true }) as {
      additionalContexts?: unknown[]
    }
    expect(out.additionalContexts).toBeUndefined()
  })
})

describe('接法：⛔ 不覆盖 content，只追加 additionalContexts', () => {
  it('下游的 content 一字不动，且与下游已有的 additionalContexts **并存**（不顶掉别人的）', async () => {
    const { fire } = reg()
    const downstream = {
      kind: 'result',
      content: [{ type: 'text', text: '宿主原样输出' }],
      additionalContexts: ['别人的上下文'],
    }
    const out = (await fire({ name: 'skill', arguments: { name: 'home-esp32' } }, {}, downstream)) as {
      content?: unknown
      additionalContexts?: string[]
    }
    // content 逐字保留
    expect(out.content).toEqual([{ type: 'text', text: '宿主原样输出' }])
    // 别人的上下文还在，我们的追加在它后面
    expect(out.additionalContexts?.[0]).toBe('别人的上下文')
    expect(out.additionalContexts?.length).toBe(2)
    expect(textOf(out.additionalContexts?.[1])).toContain('esp-tool')
  })

  /**
   * 🔴🔴 **这一条是 2026-12-01 那次真机致命缺陷的反向钉** ——
   *
   * 第一版往 `additionalContexts` 里塞的是**裸字符串**，结果**另一个 CCC 加载 skill 后整个轮次停住**
   * （owner 截图：「加载 skill 会话直接停了」）。宿主的 `additionalContexts` 按**消息对象**解析，
   * 裸串进去那一步就坏了。
   *
   * ⇒ 判据形态：**不许只断言"里面有一句我要的话"**（裸串也能通过那种断言 —— 第一版就是这样全绿的），
   *   必须断言**它是个结构化消息**：有 `role`、有 `content[].text`、有 `source`。
   */
  it('🔴 必须是**结构化消息**，⛔ 不是裸字符串（这条防的正是"整个轮次停住"）', async () => {
    const { fire } = reg()
    const out = await fire({ name: 'skill', arguments: { name: 'home-esp32' } }, {}) as {
      additionalContexts?: unknown[]
    }
    const msg = out.additionalContexts?.[0]
    expect(typeof msg).toBe('object')
    expect(typeof msg).not.toBe('string')
    const m = msg as { role?: unknown; content?: unknown; source?: unknown }
    expect(m.role).toBe('user')
    expect(Array.isArray(m.content)).toBe(true)
    expect((m.content as Array<{ type?: string; text?: string }>)[0]?.type).toBe('text')
    expect((m.content as Array<{ text?: string }>)[0]?.text).toContain('esp-tool')
    // source 带上我们的来源，便于宿主与排障辨认
    expect((m.source as { origin?: string })?.origin).toBe('acc')
  })

  it('文案**自己站得住**（⛔ 不写"如上所示"这类依赖前文的说法）', async () => {
    const { fire } = reg()
    const out = await fire({ name: 'skill', arguments: { name: 'home-esp32' } }, {}) as {
      additionalContexts?: string[]
    }
    const text = textOf(out.additionalContexts?.[0])
    expect(text).toContain('home-esp32')
    expect(text).not.toContain('如上')
    expect(text).not.toContain('above')
  })
})

describe('🔴 永不抛（挂在每轮返回路径上）', () => {
  it('loadEntries 抛错 ⇒ 原样放行，⛔ 不把异常抛给宿主', async () => {
    const { ctx, fire } = makeCtx()
    registerSkillMsmNotice(ctx, {
      loadEntries: () => { throw new Error('boom') },
      resolveRoot: () => '/ccc',
    })
    const out = await fire({ name: 'skill', arguments: { name: 'home-esp32' } }, {})
    expect(out).toEqual({ kind: 'result', content: [{ type: 'text', text: 'ok' }] })
  })

  it('ctx 没有 on() ⇒ 静默不注册（⛔ 不抛）', () => {
    expect(() => registerSkillMsmNotice({}, {})).not.toThrow()
  })
})
