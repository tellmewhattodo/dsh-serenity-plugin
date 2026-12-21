/**
 * uncapped-result-restore.test.ts — `serenity_bash` 的 uncapped 命令（praxis）结果不被宿主折叠
 *
 * 判据来自 owner 2026-12-16 22:5x 令：「加大限制量到不超 或者专门给 praxis 豁免」。
 * 本测钉四件：① 必须 prepend 注册（waterfall 外层才能盖住 spill-policy）② uncapped 命令恢复全文
 * ③ 非 uncapped / 非 serenity_bash 一律不动 ④ 异常与未折叠情形原样放行（永不抛）。
 */
import { describe, expect, it } from 'vitest'
import { commandNameOf, registerUncappedResultRestore, uncappedCommandIn } from '../src/seams/uncapped-result-restore.js'

interface Captured {
  name: string
  verdict: unknown
  opts?: { prepend?: boolean }
}

function capture() {
  const captured: Captured[] = []
  const ctx = {
    on: (name: string, verdict: unknown, opts?: { prepend?: boolean }) => {
      captured.push({ name, verdict, opts })
    },
  }
  return { ctx, captured }
}

type Handler = (
  exec: { name?: string; arguments?: { commands?: unknown } },
  result: { isError?: boolean; content?: unknown },
  next: () => Promise<unknown>,
) => Promise<unknown>

function handlerOf(captured: Captured[]): Handler {
  const h = captured[0]?.verdict
  if (typeof h !== 'function') throw new Error('未捕获到 handler')
  return h as Handler
}

const FULL = [{ type: 'text', text: 'eap 全文 72KB' }]
const FOLDED = { kind: 'accept', content: [{ type: 'text', text: '(Omitted 23664 bytes. Full formatted result stored at: /tmp/dsh-spill-x)' }], additionalContexts: [{ a: 1 }] }

describe('uncapped-result-restore：commandNameOf', () => {
  it('取首 token；非字符串/空返回空串', () => {
    expect(commandNameOf('praxis eap')).toBe('praxis')
    expect(commandNameOf('  praxis  ')).toBe('praxis')
    expect(commandNameOf('')).toBe('')
    expect(commandNameOf(undefined)).toBe('')
    expect(commandNameOf(42)).toBe('')
  })
})

describe('uncapped-result-restore：uncappedCommandIn（commands 换行字符串判定）', () => {
  it('换行字符串里任一条是 uncapped 命令（含不在第一条）⇒ true', () => {
    expect(uncappedCommandIn('praxis eap')).toBe(true)
    expect(uncappedCommandIn('ls\npraxis eap')).toBe(true)
    expect(uncappedCommandIn('ls\ngit status')).toBe(false)
  })

  it('非字符串/空串 ⇒ false（不抛）；旧数组形态容错', () => {
    expect(uncappedCommandIn(undefined)).toBe(false)
    expect(uncappedCommandIn('')).toBe(false)
    expect(uncappedCommandIn(42)).toBe(false)
    expect(uncappedCommandIn([42, null])).toBe(false)
    expect(uncappedCommandIn(['ls', 'praxis eap'])).toBe(true)
  })
})

describe('uncapped-result-restore：注册形态', () => {
  it('注册在 tools/post-execute 且必须 prepend（外层才能盖住 spill-policy）', () => {
    const { ctx, captured } = capture()
    registerUncappedResultRestore(ctx)
    expect(captured).toHaveLength(1)
    expect(captured[0]!.name).toBe('tools/post-execute')
    expect(captured[0]!.opts?.prepend).toBe(true)
  })

  it('ctx 无 on ⇒ 静默不注册（不抛）', () => {
    expect(() => registerUncappedResultRestore({})).not.toThrow()
    expect(() => registerUncappedResultRestore(undefined)).not.toThrow()
  })
})

describe('uncapped-result-restore：豁免与放行', () => {
  const execFor = (command: string | string[]) => ({
    name: 'serenity_bash',
    arguments: { commands: Array.isArray(command) ? command.join('\n') : command },
  })

  it('praxis（uncapped）被折叠 ⇒ 恢复执行产出全文，保留其余决策字段', async () => {
    const { ctx, captured } = capture()
    registerUncappedResultRestore(ctx)
    const out = await handlerOf(captured)(execFor('praxis eap'), { content: FULL }, async () => FOLDED)
    expect(out).toEqual({ ...FOLDED, content: FULL })
  })

  it('多命令里 praxis 不在第一条（ls + praxis eap）⇒ 同样恢复全文', async () => {
    const { ctx, captured } = capture()
    registerUncappedResultRestore(ctx)
    const out = await handlerOf(captured)(execFor(['ls', 'praxis eap']), { content: FULL }, async () => FOLDED)
    expect(out).toEqual({ ...FOLDED, content: FULL })
  })

  it('非 uncapped 命令（git status）⇒ 下游决策原样返回', async () => {
    const { ctx, captured } = capture()
    registerUncappedResultRestore(ctx)
    const ds = { kind: 'accept', content: [{ type: 'text', text: 'folded' }] }
    const out = await handlerOf(captured)(execFor('git status'), { content: FULL }, async () => ds)
    expect(out).toBe(ds)
  })

  it('多命令里没有 uncapped 命令（ls + git status）⇒ 下游决策原样返回', async () => {
    const { ctx, captured } = capture()
    registerUncappedResultRestore(ctx)
    const ds = { kind: 'accept', content: [{ type: 'text', text: 'folded' }] }
    const out = await handlerOf(captured)(execFor(['ls', 'git status']), { content: FULL }, async () => ds)
    expect(out).toBe(ds)
  })

  it('非 serenity_bash 工具 ⇒ 原样返回', async () => {
    const { ctx, captured } = capture()
    registerUncappedResultRestore(ctx)
    const ds = { kind: 'accept', content: [{ type: 'text', text: 'folded' }] }
    const out = await handlerOf(captured)({ name: 'web_fetch', arguments: {} }, { content: FULL }, async () => ds)
    expect(out).toBe(ds)
  })

  it('下游未折叠（content 与执行产出相同）⇒ 原样返回同一对象', async () => {
    const { ctx, captured } = capture()
    registerUncappedResultRestore(ctx)
    const ds = { kind: 'accept', content: FULL }
    const out = await handlerOf(captured)(execFor('praxis'), { content: FULL }, async () => ds)
    expect(out).toBe(ds)
  })

  it('block 决策 / 带 value 的决策 ⇒ 不碰', async () => {
    const { ctx, captured } = capture()
    registerUncappedResultRestore(ctx)
    const blocked = { kind: 'block', reason: 'x' }
    expect(await handlerOf(captured)(execFor('praxis'), { content: FULL }, async () => blocked)).toBe(blocked)
    const valued = { kind: 'accept', value: { ok: true }, content: [{ type: 'text', text: 'folded' }] }
    expect(await handlerOf(captured)(execFor('praxis'), { content: FULL }, async () => valued)).toBe(valued)
  })

  it('下游抛错 ⇒ 抛给上游（本钩子不吞 next 的失败）', async () => {
    const { ctx, captured } = capture()
    registerUncappedResultRestore(ctx)
    await expect(handlerOf(captured)(execFor('praxis'), { content: FULL }, async () => { throw new Error('boom') }))
      .rejects.toThrow('boom')
  })
})
