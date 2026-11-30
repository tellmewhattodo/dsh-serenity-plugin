/**
 * praxis.test.ts — praxis（v1.30：eap/neat/cce 三合一；v1.51.5：增 ontology）
 *
 * 覆盖：工具契约（name=praxis + section 参数）+ section 路由
 * （eap/neat/cce/ontology 四框架内容 + 无参目录）
 * ＋ 一条**内容纪律**回归钉：本体方法群是 ACC 层内容，**不得出现任何具体 CCC 的名字**（D23）。
 */
import { describe, it, expect, vi } from 'vitest'

vi.mock('@deepseek-ai/dsh-tools', () => ({ defineTool: (o: unknown) => o }))
vi.mock('@deepseek-ai/dsh-llm', () => ({ createUserMessage: (o: unknown) => o }))

import { praxisTool, PRAXIS_INDEX } from '../src/tools/praxis.js'
import { ONTOLOGY_CONTENT } from '../src/tools/ontology.js'

describe('praxis（v1.30：eap/neat/cce 三合一；v1.51.5 增 ontology）', () => {
  it('工具名 = praxis；参数含 section（eap/neat/cce/ontology）', () => {
    expect(praxisTool).toMatchObject({ name: 'praxis' })
    const params = (praxisTool as { parameters: Record<string, unknown> }).parameters
    expect(params.section).toBeDefined()
    expect((params.section as { enum?: string[] }).enum).toEqual(['eap', 'neat', 'cce', 'ontology'])
  })

  it('无 section → 返回目录（索引四框架入口）', async () => {
    const v = await (praxisTool as { execute: (a: unknown) => Promise<unknown> }).execute({})
    expect(String(v)).toContain('praxis')
    expect(String(v)).toContain('eap')
    expect(String(v)).toContain('neat')
    expect(String(v)).toContain('cce')
    expect(String(v)).toContain('ontology')
  })

  it('section=eap → 返回 EAP 论文全文（锚点取论文里**真实存在**的章节）', async () => {
    const v = await (praxisTool as { execute: (a: unknown) => Promise<unknown> }).execute({ section: 'eap' })
    const s = String(v)
    // 🔴 锚点判据（2026-10-15，S142 续 125）：这里钉的必须是**论文里逐字存在**的串。
    //    换全文前的旧断言钉的是 `EAP Cognitive Quality Framework` / `E↑ Explicitness` /
    //    `Pre-Output Self-Check Checklist` —— 三个都是当年写「简易说明」时**自造的**
    //    （全文 grep 0 命中）⇒ 换全文后它们当场变红。见 `tests/eap-paper.test.ts` 的保真钉。
    // 🔴 **2026-12-01 二次换全文（中文 → owner 交来的英文版）**：以下六个锚点同步改成英文章节标题。
    //    ⚠️ 这是规格 §7 那条连带警告的实例：**换全文必须同批换锚点**，否则得到的是
    //    "永远找不到这个标题"的探针 —— 它会一直红，而红的原因与论文质量无关。
    expect(s).toContain('# Explicit Abstraction Principle (EAP)')
    expect(s).toContain('## 1. Introduction: The Infinity of Pre-Abstraction')
    expect(s).toContain('### 2.4 Core Variables: Explicitness ($E$), Reconstruction Cost ($R$), and Stability ($S$)')
    expect(s).toContain('### 2.5 The EAP Principle: $E \\uparrow$, $R \\downarrow$, $S \\uparrow$')
    expect(s).toContain('## 6. Logical Proof of EAP')
    expect(s).toContain('**Explicitness Degree (**$E$**).**')
  })

  it('section=eap → 返回的是**论文全文**而非节选（首尾两章都在场）', async () => {
    const v = await (praxisTool as { execute: (a: unknown) => Promise<unknown> }).execute({ section: 'eap' })
    const s = String(v)
    // 尾章（附录）也在场 ⇒ 证明不是只截了开头的"摘要式"内容
    expect(s).toContain('## Appendix: Toward an Axiomatization of EAP (Optional)')
    // 篇幅量级判据（**按字节**）。⛔ 不写死具体字节数（那是"写下即变"的值）：
    // 只钉"远大于简易说明"这个量级 —— 当年的「简易说明」约 1.5 KB。
    expect(Buffer.byteLength(s, 'utf-8')).toBeGreaterThan(50_000)
  })

  it('🆕 第 7 章（通用技能规范：五层压缩层级）在全文里，且位于第 6 章之后、附录之前', async () => {
    const v = await (praxisTool as { execute: (a: unknown) => Promise<unknown> }).execute({ section: 'eap' })
    const s = String(v)
    // 🔴 **本章不是上游论文的一部分** —— 它是我们在 v1.58.2 按 owner 令补进来的
    //    （上游 `paper/eap-explicit-abstraction-principle.md` 只有 1~6 章 ＋ 附录）。
    //    ⇒ owner 2026-12-01 交来的 gemini 英文译本同样没有第 7 章，本章**由我们译出并保持在场**。
    //    ⚠️ 删它的后果不是"少了点内容"，而是 EAP 从"可执行规范"退回"一条正确的洞见"（见 §7.7 结尾）。
    const ch7 = '## 7. EAP as a Universal Skill Specification: The Five-Tier Compression Hierarchy and the Neat Reverse-Constraint Protocol'
    expect(s).toContain(ch7)
    expect(s).toContain('Tier 5 Surface & artifact')
    expect(s).toContain('The Law of Adjacent Layer Transitions')
    expect(s).toContain('Step 3: Structural interrogation (high-leverage questions)')
    // 次序判据：7 在 6 之后、附录之前（章序漂了 ⇒ 这里的相对位置会当场红）
    const i6 = s.indexOf('## 6. Logical Proof of EAP')
    const i7 = s.indexOf(ch7)
    const iApp = s.indexOf('## Appendix: Toward an Axiomatization of EAP (Optional)')
    expect(i6).toBeGreaterThan(-1)
    expect(i7).toBeGreaterThan(i6)
    expect(iApp).toBeGreaterThan(i7)
  })

  it('section=neat → 返回 Neat 协议内容（四铁律/五层）', async () => {
    const v = await (praxisTool as { execute: (a: unknown) => Promise<unknown> }).execute({ section: 'neat' })
    expect(String(v)).toContain('Neat Design Collaboration Protocol')
    expect(String(v)).toContain('Four Iron Rules')
  })

  it('section=cce → 返回 CCE 框架内容（5 约束/H_op）', async () => {
    const v = await (praxisTool as { execute: (a: unknown) => Promise<unknown> }).execute({ section: 'cce' })
    expect(String(v)).toContain('Cognitive Continuity Engineering')
    expect(String(v)).toContain('H_op')
  })

  it('section=ontology → 返回本体论工程方法群（四组判据 + OEPE + 公理）', async () => {
    const v = await (praxisTool as { execute: (a: unknown) => Promise<unknown> }).execute({ section: 'ontology' })
    const s = String(v)
    expect(s).toContain('Ontology Engineering — Method Family')
    // 四组判据：结构 / 语义提示 / 语义审查 / 运行时合规
    expect(s).toContain('M1–M10')
    expect(s).toContain('L1–L5')
    expect(s).toContain('D1–D8')
    expect(s).toContain('V1–V4')
    // OntoClean 六元属性 + OEPE 循环 + 通用公理 + 反模式
    expect(s).toContain('OntoClean')
    expect(s).toContain('OEPE')
    expect(s).toContain('Universal axioms')
    expect(s).toContain('Anti-patterns')
    // 与另两个框架的挂接（EAP / CCE）
    expect(s).toContain('ΔH_org')
  })

  it('🔴 公理表达式语法段必须在场，且不得把 `not in` 当运算符宣传（实测：它是死分支、静默截断）', () => {
    // EBNF 在场（写公理的人要照着它写）
    expect(ONTOLOGY_CONTENT).toContain('implication ::=')
    expect(ONTOLOGY_CONTENT).toContain('prop_access ::=')
    // 合法写法在场（正解：用 not ( ... in ... )）
    expect(ONTOLOGY_CONTENT).toContain('not (x in y)')
    // 前缀即通过这条性质必须在场（否则绿检会被当成"整条规则被读懂"）
    expect(ONTOLOGY_CONTENT).toContain('silently dropped')
    // 🔴 回归钉：引擎里那个不可达的 `not in` 分支不得再被抄回语法表 ——
    //    抄了它 = 教人写一条会被静默丢掉的规则（实测 probe：`x not in y` 无任何报错）
    expect(ONTOLOGY_CONTENT).not.toContain("in | 'not in'")
  })

  it('🔴 内容纪律：本体方法群不得出现任何具体 CCC 的名字（D23——机制与措辞归 ACC、数据归 CCC）', () => {
    for (const name of ['home-serenity', 'other-serenity', 'another-serenity', 'third-serenity', 'other-ontology', 'home-ontology']) {
      expect(ONTOLOGY_CONTENT).not.toContain(name)
    }
  })

  it('PRAXIS_INDEX 为纯文本目录常量', () => {
    expect(PRAXIS_INDEX).toContain('可实践理论注入')
    expect(PRAXIS_INDEX).toContain('eap')
    expect(PRAXIS_INDEX).toContain('praxis ontology')
  })
})
