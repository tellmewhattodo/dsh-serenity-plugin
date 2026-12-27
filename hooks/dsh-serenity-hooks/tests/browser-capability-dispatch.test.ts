import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { BROWSER_CAPABILITY } from '../src/tools/browser-slot/index.js'
import { SLOTS_DIR_ENV } from '../src/browser/home.js'
import { withTempCcc } from './helpers/temp-dir.js'

/**
 * browser 能力的分派面（`BROWSER_CAPABILITY.run`）在**不启动 Chrome** 时的分支：
 * 槽位层空台账回执、缺参拒绝、页面层缺 --slot / 缺 target 的报错。
 * 真实浏览器链路在 `browser-slot-LIVE.test.ts`（默认 skip）。
 */
function env(root: string, cwd = root): never {
  return {
    root,
    ctx: {},
    exec: { agent: { session: { id: 's1', header: { cwd } } } },
  } as never
}

describe('browser capability dispatch（不碰 Chrome 的分支）', () => {
  it('list / status：空 CCC 上的槽位层回执', async () => {
    await withTempCcc(async (t) => {
      const prev = process.env[SLOTS_DIR_ENV]
      process.env[SLOTS_DIR_ENV] = t.mkdir('slots-home')
      try {
        const e = env(t.path, join(t.path, 'AGENT_SESSIONS', '2026-01-01--S1--demo'))
        const list = String(await BROWSER_CAPABILITY.run({ action: 'list' }, e))
        expect(list).toContain('slots 20')
        expect(list).toContain('(all free)')
        const status = String(await BROWSER_CAPABILITY.run({ action: 'status', slot: 'b1' }, e))
        expect(status).toMatch(/b1/)
        const bad = String(await BROWSER_CAPABILITY.run({ action: 'status', slot: 'nope' }, e))
        expect(bad).toContain('invalid slot')
      } finally {
        if (prev === undefined) delete process.env[SLOTS_DIR_ENV]
        else process.env[SLOTS_DIR_ENV] = prev
      }
    })
  })

  it('缺参分支：release / reap / hold / open / goto / ext 给出明确拒绝（不接触浏览器）', async () => {
    await withTempCcc(async (t) => {
      const e = env(t.path)
      expect(String(await BROWSER_CAPABILITY.run({ action: 'release' }, e))).toContain('release needs --slot')
      expect(String(await BROWSER_CAPABILITY.run({ action: 'reap' }, e))).toContain('reap needs --slot')
      expect(String(await BROWSER_CAPABILITY.run({ action: 'hold' }, e))).toContain('hold needs --slot')
      expect(String(await BROWSER_CAPABILITY.run({ action: 'hold', slot: 'b1' }, e))).toContain('hold needs --hold-for')
      expect(String(await BROWSER_CAPABILITY.run({ action: 'open', slot: 'b1' }, e))).toContain('needs --url')
      const goto = String(await BROWSER_CAPABILITY.run({ action: 'goto', slot: 'b1' }, e))
      expect(goto).toContain('goto missing')
      expect(goto).toContain('--url')
      expect(String(await BROWSER_CAPABILITY.run({ action: 'ext', slot: 'b1' }, e))).toContain('needs --name')
      const extList = String(await BROWSER_CAPABILITY.run({ action: 'ext-list' }, e))
      expect(extList).toContain('No browser extensions')
    })
  })

  it('页面层动作缺 --slot ⇒ needSlot 抛出（不猜槽位）', async () => {
    await withTempCcc(async (t) => {
      const e = env(t.path)
      const pageActions = [
        'targets', 'open', 'click', 'ax', 'eval', 'text', 'html', 'shot', 'reload',
        'press', 'type', 'fill', 'scroll', 'wait', 'drag', 'upload', 'downloads', 'zoom', 'dialog', 'close', 'ext',
      ]
      for (const action of pageActions) {
        await expect(BROWSER_CAPABILITY.run({ action }, e), action).rejects.toThrow(/needs --slot/)
      }
      // 有 slot 但缺 target/match ⇒ needTarget 抛出（不解析、不猜）
      await expect(BROWSER_CAPABILITY.run({ action: 'text', slot: 'b1' }, e)).rejects.toThrow(/needs --target=/)
    })
  })

  it('help browser 说明显示后端：有头 / 无显示拒绝（不回退 --headless）/ 在哪里读后端', () => {
    const d = String(BROWSER_CAPABILITY.doc.details)
    expect(d).toContain('DISPLAY BACKEND')
    expect(d).toContain('never falls back to --headless')
    expect(d).toContain('backend=')
  })
})
