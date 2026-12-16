/**
 * ontology-tool.test.ts — `ontology` 工具（本体工程**引擎**，v1.52 D121）的工具面
 *
 * 覆盖三件（引擎内部逻辑由随引擎搬来的 `ontology-engine.test.ts` 覆盖，此处只管**壳**）：
 *   ① **参数 → argv 的翻译**：六个子命令 ＋ level/template/format/skills 各自的适用面与取值拦截；
 *   ② 🔴 **路径守卫**（P3）：`path` / `skills` 逃出容器必须被拒 —— 引擎以 `cwd`（= CCC 根）为**解析基准**
 *      且 `init` 写文件，少了这道守卫就等于绕过 CCC 边界；
 *   ③ **退出码随回执返回**（搬迁改写 ②）：`code !== 0` **不抛异常**，而是 `ok:false` ＋ 引擎原文，
 *      让调用方能读到校验报告（`check` 失败时 stdout 里才有 ERR 明细）。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

vi.mock('@deepseek-ai/dsh-tools', () => ({ defineTool: (o: unknown) => o }))

import { ONTOLOGY_CAPABILITY } from '../src/tools/ontology-eng.js'
import { cccRootForExec } from '../src/kernel/ccc-roots.js'

interface ExecutableTool {
  name: string
  execute: (args: unknown, exec: unknown) => Promise<unknown>
}

/** 真值形态的 `exec`：`cccRootForExec` 读 `agent.session.header.cwd` */
function execIn(cwd: string): unknown {
  return { agent: { session: { header: { cwd } } } }
}

/** v1.158.0：`ontology` 是 serenity_bash 的原生命令（`ontology` 工具已不注册）；root 仍按工具面口径从 exec 解析 */
const tool: ExecutableTool = {
  name: 'ontology',
  execute: (args, exec) =>
    Promise.resolve(
      ONTOLOGY_CAPABILITY.run(args as Record<string, unknown>, {
        root: cccRootForExec(exec as never)!,
        exec: exec as never,
        ctx: {} as never,
      }),
    ),
}

const GOOD_TTL = `@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .
@prefix owl: <http://www.w3.org/2002/07/owl#> .
@prefix sr: <http://home-serenity/ontology#> .
@prefix : <http://example.org/onto#> .

:onto a owl:Ontology ;
    sr:name "probe" ;
    owl:versionInfo "0.0.1" .

:Thing a owl:Class ;
    rdfs:label "A thing" ;
    sr:rigidity "rigid" ;
    sr:identity :thingName ;
    sr:property [
      sr:name "thingName" ;
      sr:propType "string" ;
      sr:cardinality "exactly 1"
    ] .
`

/** 一个必然触发 M8 的规则（`exists` 是保留字，不能当属性名 —— 见 praxis ontology §10 的实测陷阱表） */
const BAD_TTL = GOOD_TTL + `
:onto sr:axiom [
    sr:axiomId "AX-PROBE-KEYWORD" ;
    sr:description "reserved word used as a property" ;
    sr:rule "Thing.exists == true" ;
    sr:axiomType "state" ;
    sr:rationale "probe"
  ] .
`

let ccc = ''
let outside = ''

beforeEach(() => {
  ccc = mkdtempSync(join(tmpdir(), 'onto-tool-ccc-'))
  writeFileSync(join(ccc, '.serenity'), 'home-serenity\n', 'utf-8')
  writeFileSync(join(ccc, 'good.ttl'), GOOD_TTL, 'utf-8')
  writeFileSync(join(ccc, 'bad.ttl'), BAD_TTL, 'utf-8')
  mkdirSync(join(ccc, '.opencode', 'skills'), { recursive: true })

  outside = mkdtempSync(join(tmpdir(), 'onto-tool-out-'))
  writeFileSync(join(outside, 'evil.ttl'), GOOD_TTL, 'utf-8')
})

afterEach(() => {
  rmSync(ccc, { recursive: true, force: true })
  rmSync(outside, { recursive: true, force: true })
})

describe('ontology 工具：参数面', () => {
  it('可达性自证：工具对象真的暴露 execute（本件全部断言的前提）', () => {
    expect(typeof tool.execute).toBe('function')
    expect(tool.name).toBe('ontology')
  })

  it('缺 command / command 非法 ⇒ 抛错（且错误里列出合法取值）', async () => {
    await expect(tool.execute({ path: 'good.ttl' }, execIn(ccc))).rejects.toThrow(/`command` must be one of/)
    await expect(tool.execute({ command: 'nope', path: 'good.ttl' }, execIn(ccc))).rejects.toThrow(/`command` must be one of/)
  })

  it('缺 path ⇒ 抛错', async () => {
    await expect(tool.execute({ command: 'check' }, execIn(ccc))).rejects.toThrow(/`path` is required/)
  })

  it('level 只适用于 check/verify/review，且取值按子命令分流', async () => {
    await expect(tool.execute({ command: 'explain', path: 'good.ttl', level: 'strict' }, execIn(ccc)))
      .rejects.toThrow(/`level` does not apply to `explain`/)
    await expect(tool.execute({ command: 'check', path: 'good.ttl', level: 'onto-clean' }, execIn(ccc)))
      .rejects.toThrow(/level "onto-clean" is not valid for `check`/)
  })

  it('template / format / skills 各自的适用面被拦住', async () => {
    await expect(tool.execute({ command: 'check', path: 'good.ttl', template: 'full' }, execIn(ccc)))
      .rejects.toThrow(/`template` applies to `init` only/)
    await expect(tool.execute({ command: 'check', path: 'good.ttl', format: 'json' }, execIn(ccc)))
      .rejects.toThrow(/`format` applies to review \/ compliance only/)
    await expect(tool.execute({ command: 'check', path: 'good.ttl', skills: '.opencode/skills' }, execIn(ccc)))
      .rejects.toThrow(/`skills` applies to `compliance` only/)
  })

  it('🔴 路径守卫：path / skills 逃出容器 ⇒ 抛错（引擎按 cwd 解析相对路径，且 init 会写文件）', async () => {
    await expect(tool.execute({ command: 'check', path: join(outside, 'evil.ttl') }, execIn(ccc)))
      .rejects.toThrow(/escape|escapes/i)
    await expect(tool.execute({ command: 'check', path: '../evil.ttl' }, execIn(ccc)))
      .rejects.toThrow(/escape|escapes/i)
    await expect(tool.execute({ command: 'compliance', path: 'good.ttl', skills: outside }, execIn(ccc)))
      .rejects.toThrow(/escape|escapes/i)
  })

  it('cwd 不在任何 CCC 内 ⇒ 抛错（不造假根）', async () => {
    await expect(tool.execute({ command: 'check', path: 'good.ttl' }, execIn(outside)))
      .rejects.toThrow()
  })
})

describe('ontology 工具：执行面（退出码随回执返回）', () => {
  it('check 合法本体 ⇒ 回执首行 ✓ exit 0，正文含引擎原文', async () => {
    const r = (await tool.execute({ command: 'check', path: 'good.ttl' }, execIn(ccc))) as string
    expect(r).toContain('[ontology check] ✓ exit 0 — good.ttl') // 回执给**容器内相对路径**
    expect(r).toContain('All checks passed')
  })

  it('🔴 check 非法本体 ⇒ ✗ exit 1，且**不抛异常**（ERR 明细必须能被读到）', async () => {
    const r = (await tool.execute({ command: 'check', path: 'bad.ttl' }, execIn(ccc))) as string
    expect(r).toContain('[ontology check] ✗ exit 1')
    expect(r).toContain('[M8]')
    expect(r).toContain('Errors: 1')
    expect(r).toContain('exit 1 = 参数或校验失败') // 退出码含义随回执给出
  })

  it('explain ⇒ ✓ exit 0，且输出是人类可读摘要（标题带本体名）', async () => {
    const r = (await tool.execute({ command: 'explain', path: 'good.ttl' }, execIn(ccc))) as string
    expect(r).toContain('✓ exit 0')
    expect(r).toContain('## Ontology: probe')
    expect(r).toContain('### Types (')
  })

  it('init ⇒ 真在容器内写出模板文件（引擎唯一的写路径）', async () => {
    const r = (await tool.execute({ command: 'init', path: 'fresh.ttl' }, execIn(ccc))) as string
    expect(r).toContain('✓ exit 0')
    expect(existsSync(join(ccc, 'fresh.ttl'))).toBe(true)
  })

  it('文件不存在 ⇒ ✗ exit 2（system 档），且 stderr 是引擎原文', async () => {
    const r = (await tool.execute({ command: 'check', path: 'nope.ttl' }, execIn(ccc))) as string
    expect(r).toContain('✗ exit 2')
    expect(r).toContain('ONTO_FILE_NOT_FOUND')
    expect(r).toContain('exit 2 = 文件缺失')
  })
})

/**
 * viz 是**唯一产出文件**的子命令 ⇒ 它的产物命名是**工具契约的一部分**，不是实现细节。
 * 🔴 本组用例的靶 = 2026-10-13 实测缺陷：产物名只取 `basename` 时，两份**都叫 `skill.ttl`** 的
 * 本体（`skill.ttl` 是本容器的**约定文件名**，撞名是常态而非巧合）互相覆盖，**而两次回执都报成功**。
 * ⚠️ 因此这组**必须跑两份不同来源** —— 只跑一份时该缺陷**在结构上不可观测**（这正是它逃过既有用例的原因）。
 */
describe('ontology 工具：viz 产物命名（🔴 两份同名来源不得互相覆盖）', () => {
  const MAIL = '.opencode/skills/home-mail/skill.ttl'
  const DSP = '.opencode/skills/dsh-serenity-plugin-development/skill.ttl'
  const OUT = ['_tmp', 'ontology-viz']

  function seed(name: string, ontoName: string): void {
    const dir = join(ccc, '.opencode', 'skills', name)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'skill.ttl'), GOOD_TTL.replace('"probe"', `"${ontoName}"`), 'utf-8')
  }

  it('可达性自证：单份 viz 真产出 HTML（下面那条断言的前提）', async () => {
    seed('home-mail', 'mail')
    const r = (await tool.execute({ command: 'viz', path: MAIL }, execIn(ccc))) as string
    expect(r).toContain('[ontology viz] ✓')
    expect(existsSync(join(ccc, ...OUT, '.opencode__skills__home-mail__skill.html'))).toBe(true)
  })

  it('🔴 两份同名 `skill.ttl` 各跑一次 ⇒ 产物**两个不同文件名**，且第一份**仍在**', async () => {
    seed('home-mail', 'mail')
    seed('dsh-serenity-plugin-development', 'dsp')

    const r1 = (await tool.execute({ command: 'viz', path: MAIL }, execIn(ccc))) as string
    const r2 = (await tool.execute({ command: 'viz', path: DSP }, execIn(ccc))) as string

    // 回执报出的路径 = 各自来源（不是同一个名字）
    expect(r1).toContain('.opencode__skills__home-mail__skill.html')
    expect(r2).toContain('.opencode__skills__dsh-serenity-plugin-development__skill.html')

    // 两份产物**同时存在**（第二跑没有把第一份覆盖掉 —— 这才是缺陷本身）
    expect(existsSync(join(ccc, ...OUT, '.opencode__skills__home-mail__skill.html'))).toBe(true)
    expect(existsSync(join(ccc, ...OUT, '.opencode__skills__dsh-serenity-plugin-development__skill.html'))).toBe(true)

    // 🔴 负控：旧写法（只取 basename）的落点**必须不存在** —— 回退到 basename 时本条立刻变红
    expect(existsSync(join(ccc, ...OUT, 'skill.html'))).toBe(false)
  })

  it('产物名含来源路径 ⇒ 同名文件在不同目录下也互不相同（判据是路径形状，不是个数）', async () => {
    seed('home-mail', 'mail')
    seed('dsh-serenity-plugin-development', 'dsp')
    await tool.execute({ command: 'viz', path: MAIL }, execIn(ccc))
    await tool.execute({ command: 'viz', path: DSP }, execIn(ccc))
    const { readdirSync } = await import('node:fs')
    const htmls = readdirSync(join(ccc, ...OUT)).filter((f) => f.endsWith('.html'))
    expect(htmls.length).toBe(2)
    expect(new Set(htmls).size).toBe(2)
  })
})
