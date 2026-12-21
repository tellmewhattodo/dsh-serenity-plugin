/**
 * tools-execute-face.test.ts — 工具面的 `execute` 通路（2026-12-21：工具面只剩 1 个，
 * ACC 能力全是 `serenity_bash` 的原生命令 ⇒ 本件钉「无 CCC 的政策」与「CCC 内真执行」两条承重线）。
 *
 * 🔴 与 v1.155.0 前的差别（R↓）：旧版并排钉 6 个工具各自的 execute（那时 ACC 有 14 个工具、
 * 其中 10 个是「被隐藏的旧工具」）。v1.158.0（owner 2026-12-16 19:28 令）起那些工具**不存在** ——
 * 所以本件改成从**唯一入口** `serenity_bash` 走：原生命令（dashboard / git / localstore / ls）真执行，
 * 且 root 解析失败时只有 `serenity_bash` 自己抛错（能力拿到的是已解析的 root，不再各自解析）。
 *
 * 🔴 夹具纪律不变：只用"真值形态"的 `exec`（`agent.session.header.cwd` 指向临时 CCC），
 * 不造"看着像 ctx 的假 ctx"去做本可用真路径做的断言（`ctx` 是空壳，且本件每个 execute 都在解引用它之前返回）。
 *
 * 🔴 未用 `vi.mock('@deepseek-ai/dsh-tools')`（identity 桩）—— 走**真的 `defineTool`**，
 * 于是 C 组能机械证明参数校验先于执行体。
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { ToolArgsError } from '@deepseek-ai/dsh-tools'

import { NO_CCC_FROM_AGENT_CWD } from '../src/kernel/ccc-roots.js'
import { runKit } from '../src/tools/kit/service.js'
import { createSerenityBashTool } from '../src/tools/serenity-bash/index.js'
import { makeTempCcc, makeTempDir, type TempDir } from './helpers/temp-dir.js'

/** 工厂形工具的 ctx 形参类型（不额外 import `cordis` 的类型） */
type Ctx = Parameters<typeof createSerenityBashTool>[0]
/**
 * 🔴 **空壳 ctx 的正当性**：本件驱动的每个 `execute` 都在**进入需要宿主服务的分支之前**就返回或抛错
 * ⇒ 没有任何一条用例走到会解引用 `ctx` 服务的那行。
 * ⚠️ 若哪天某用例走到那里，**它必须响亮失败**（而不是"假绿"）—— 这正是下面要钉的。
 */
const ctx = {} as Ctx

/** `execute` 的最小结构视图 */
type ExecutableTool = {
  name: string
  execute: (args: unknown, exec: unknown) => Promise<unknown>
}

function execOf(tool: unknown, label: string): ExecutableTool {
  const t = tool as { execute?: unknown }
  if (typeof t.execute !== 'function') {
    throw new Error(`不可达：${label} 没有暴露 execute（defineTool 的返回形状变了？）`)
  }
  return tool as ExecutableTool
}

/** 真值形态的 `exec`：`cccRootForExec` 读 `agent.session.header.cwd`（见 `agentCwdFor`） */
function execIn(cwd: string): unknown {
  return { agent: { session: { header: { cwd } } } }
}

let tc: TempDir       // ccc：有 `.serenity` ＋ `.opencode/serenity.json`
let to: TempDir       // outside：无 `.serenity`
let tg: TempDir       // gitCcc：有 `.serenity` ＋ 真 git init
let ccc = ''
let outside = ''
let gitCcc = ''

beforeEach(() => {
  tc = makeTempCcc('tools-exec-ccc-', 'home-serenity\n')
  ccc = tc.path
  tc.writeJSON(join('.opencode', 'serenity.json'), { sessionKeeper: { threshold: 100 } })

  to = makeTempDir('tools-exec-out-')
  outside = to.path

  tg = makeTempCcc('tools-exec-git-', 'home-serenity\n')
  gitCcc = tg.path
  writeFileSync(join(gitCcc, 'keep.txt'), 'probe\n', 'utf-8')
  execFileSync('git', ['init', '-q'], { cwd: gitCcc })
})

afterEach(() => {
  tc.cleanup()
  to.cleanup()
  tg.cleanup()
})

/** 本件覆盖的工具面（2026-12-21：注册面只剩 serenity_bash 一个） */
const ALL: Array<{ label: string; make: () => unknown }> = [
  { label: 'serenity_bash', make: () => createSerenityBashTool(ctx) },
]

describe('tools/*：`execute` 通路（v1.158.0 重写）', () => {
  it('🔴 可达性自证：1 个工具对象真的暴露 execute（本件全部断言的前提）', () => {
    // ⚠️ 扫描域自证：先钉"靶确实是 2 个"，否则"零个不合格"会永远绿
    expect(ALL).toHaveLength(1)
    const unreachable = ALL.filter((t) => {
      try {
        execOf(t.make(), t.label)
        return false
      } catch {
        return true
      }
    })
    expect(unreachable.map((t) => t.label)).toEqual([])
  })

  // ───────────────────────────────────────────────────────────────────────────
  // A. 「无 CCC」的政策（serenity_bash 抛）
  // ───────────────────────────────────────────────────────────────────────────

  describe('A · 无 CCC 时的政策', () => {
    it('政策①：serenity_bash ⇒ **抛** NO_CCC_FROM_AGENT_CWD', async () => {
      await expect(
        execOf(createSerenityBashTool(ctx), 'serenity_bash').execute({ commands: ['ls'] }, execIn(outside)),
      ).rejects.toThrow(NO_CCC_FROM_AGENT_CWD)
    })

    it('dashboard 的 degraded 报告仍可达（`runKit(null, …)` —— 根的缺失它自己处理，不抛）', async () => {
      const res = (await runKit(null, { action: 'health' }, ctx)) as {
        status: string
        principles: Record<string, { pass: boolean }>
      }
      expect(res.status).toBe('degraded')
      // 判别性：**不能**只断言 status——否则"任何原因导致的 degraded"都会让它绿
      expect(res.principles.P1_rooted!.pass, '根不存在 ⇒ P1 必须为假').toBe(false)
    })
  })

  // ───────────────────────────────────────────────────────────────────────────
  // B. 在临时 CCC 内的正常面（真根解析 → 原生命令真执行 → 真返回值）
  // ───────────────────────────────────────────────────────────────────────────

  describe('B · CCC 内：根解析真的落到那个 CCC，原生命令真的执行', () => {
    const bash = (): ExecutableTool => execOf(createSerenityBashTool(ctx), 'serenity_bash')

    it('serenity_bash `ls` ⇒ 走真 CCC 根，outcome 形状 {stdout,stderr,exitCode} 且列出根条目', async () => {
      const res = await bash().execute({ commands: ['ls'] }, execIn(ccc)) as { stdout: string; stderr: string; exitCode: number }
      expect(res.exitCode).toBe(0)
      expect(res.stderr).toBe('')
      // 夹具根里必有这两个（makeTempCcc 造）：断言的是**真执行**而不是空结果
      expect(res.stdout.split('\n')).toEqual(expect.arrayContaining(['.serenity', '.opencode']))
    })

    it('serenity_bash `container_git status` ⇒ 走真仓库，如实报告未跟踪文件（真 git ＋ 真解析）', async () => {
      const res = await bash().execute({ commands: ['container_git status'] }, execIn(gitCcc)) as { stdout: string }
      expect(res.stdout).toContain('keep.txt')
      const short = await bash().execute({ commands: ['container_git status --short'] }, execIn(gitCcc)) as { stdout: string }
      expect(short.stdout).toContain('?? keep.txt')
    })

    it('serenity_bash `dashboard time` ⇒ 三个时间读数，且 epoch_ms 就是**现在**', async () => {
      const before = Date.now()
      const res = await bash().execute({ commands: ['dashboard time'] }, execIn(ccc)) as { stdout: string }
      const parsed = JSON.parse(res.stdout) as { now_iso: string; now_local: string; epoch_ms: number }
      // 正控式断言：一个**常量**返回值也能让"字段存在"变绿 ⇒ 这里钉"它真的是当下"
      expect(typeof parsed.epoch_ms).toBe('number')
      expect(parsed.epoch_ms).toBeGreaterThanOrEqual(before)
      expect(Math.abs(Date.now() - parsed.epoch_ms)).toBeLessThan(5_000)
      expect(parsed.now_iso.length).toBeGreaterThan(0)
      expect(parsed.now_local.length).toBeGreaterThan(0)
    })

    it('serenity_bash `localstore list` ⇒ 缺省 scope=credential、空库返回空键表', async () => {
      const res = await bash().execute({ commands: ['localstore list'] }, execIn(ccc)) as { stdout: string }
      // 空库是**真实初态**（临时 CCC 里没有 localstore.json）
      expect(JSON.parse(res.stdout)).toEqual({ scope: 'credential', keys: [] })
    })

    it('规划错误（im-bridge 未知动作）经工具面回到 outcome（不是抛异常）', async () => {
      const res = await bash().execute({ commands: ['im-bridge weixin nope'] }, execIn(ccc)) as {
        exitCode: number; stderr: string
      }
      expect(res.exitCode).toBe(2)
      expect(res.stderr).toContain('INVALID_ARGS')
      expect(res.stderr).toContain('unknown action')
    })

    it('commands 是数组：多条按序执行，结果带 results', async () => {
      const res = await bash().execute({ commands: ['ls', 'localstore list'] }, execIn(ccc)) as {
        stdout: string; exitCode: number; results?: Array<{ command: string; stdout: string; exitCode: number }>
      }
      expect(res.exitCode).toBe(0)
      expect(res.results).toHaveLength(2)
      expect(res.results!.map((r) => r.command)).toEqual(['ls', 'localstore list'])
      expect(res.results![0]!.stdout).toContain('.serenity')
      expect(res.stdout).toBe('')
    })
  })

  // ───────────────────────────────────────────────────────────────────────────
  // C. wrapper 的参数校验**先于**函数体（工具面契约）
  // ───────────────────────────────────────────────────────────────────────────

  describe('C · 参数校验先于执行（`defineTool` 包装的契约）', () => {
    it('缺 `commands` ⇒ 抛 ToolArgsError（正控：同工具合法 commands 在 B 组真的进到了体内）', async () => {
      // 这条同时是"本件用真 wrapper 而非 identity 桩"的**回报**：桩掉 defineTool 就没有这层校验
      await expect(
        execOf(createSerenityBashTool(ctx), 'serenity_bash').execute({}, execIn(ccc)),
      ).rejects.toBeInstanceOf(ToolArgsError)
    })

    it('空数组 / 空字符串条目 ⇒ 抛 ToolArgsError', async () => {
      await expect(
        execOf(createSerenityBashTool(ctx), 'serenity_bash').execute({ commands: [] }, execIn(ccc)),
      ).rejects.toBeInstanceOf(ToolArgsError)
      await expect(
        execOf(createSerenityBashTool(ctx), 'serenity_bash').execute({ commands: ['  '] }, execIn(ccc)),
      ).rejects.toBeInstanceOf(ToolArgsError)
    })
  })

  describe('D · 参数 schema（owner 2026-12-21：改回 JSON 数组，非换行字符串）', () => {
    it('commands 的 schema 是 array of string', () => {
      const tool = createSerenityBashTool(ctx) as unknown as {
        parameters: { properties?: { commands?: { type?: string; items?: unknown } } }
      }
      expect(tool.parameters.properties?.commands?.type).toBe('array')
      expect(tool.parameters.properties?.commands?.items).toEqual({ type: 'string' })
    })
  })
})
