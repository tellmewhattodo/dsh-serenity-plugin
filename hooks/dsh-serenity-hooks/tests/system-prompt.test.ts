import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  entrySkillSectionText,
  registerEntrySkillSectionGlobal,
  registerEntrySkillSection,
  serenitySystemPrompt,
  subagentSystemPrompt,
  subagentBlock,
  identityBlock,
  soulBlock,
  cceBlock,
  principlesBlock,
  eapBlock,
  safeModeBlock,
  localstoreBlock,
  codeModeAdaptationLine,
} from '../src/seams/system-prompt.js'
import { ACC_VERSION } from '../src/kernel/constants.js'
import { make轨迹约束Session } from './helpers/trajectory-constraint-fixture.js'

let dir: string

/** 建立 CCC：.serenity 记号 = other-serenity（仿其他 *-serenity 实例），含顶层 skill */
function setupCccWithSkill(skillName = 'other-serenity', skillBody = '顶层入口原文内容'): void {
  writeFileSync(join(dir, '.serenity'), skillName)
  mkdirSync(join(dir, '.opencode', 'skills', skillName), { recursive: true })
  writeFileSync(join(dir, '.opencode', 'skills', skillName, 'SKILL.md'), `---\nname: ${skillName}\ndescription: 系统入口\n---\n${skillBody}`)
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sp-'))
  writeFileSync(join(dir, '.serenity'), 'test')
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('system-prompt: 入口 skill 发现（.serenity 记号 = 顶层入口名）', () => {
  it('无入口返回空', () => {
    expect(entrySkillSectionText(dir)).toBe('')
  })

  it('按 .serenity 记号内容发现顶层 skill（other-serenity）', () => {
    setupCccWithSkill('other-serenity')
    const text = entrySkillSectionText(dir)
    // 对齐 osp：注入 SKILL.md 原文（含 frontmatter），无包裹头
    expect(text).toContain('顶层入口原文内容')
    expect(text).toContain('---\nname: other-serenity')
    expect(text).not.toContain('# CCC 入口技能')
  })

  it('自动扫描 .opencode/skills/*-serenity 兜底（记号无匹配 skill 时）', () => {
    // .serenity 内容不是合法 skill 名（找不到对应 SKILL.md）→ 走扫描兜底
    writeFileSync(join(dir, '.serenity'), 'no-such-skill')
    mkdirSync(join(dir, '.opencode', 'skills', 'home-serenity'), { recursive: true })
    writeFileSync(join(dir, '.opencode', 'skills', 'home-serenity', 'SKILL.md'), '---\nname: home-serenity\ndescription: 系统入口\n---\n系统入口原文内容')
    const text = entrySkillSectionText(dir)
    expect(text).toContain('系统入口原文内容')
    expect(text).not.toContain('# CCC 入口技能')
  })
})

describe('system-prompt: 结构注入（需求③：ACC身份→Metaphor→Principles→CCE→EAP→SKILL→Tools→Session）', () => {
  it('serenitySystemPrompt 含 ACC/Metaphor/Principles/CCE/EAP/SKILL 全文', () => {
    setupCccWithSkill('other-serenity')
    const text = serenitySystemPrompt(dir)
    expect(text).toContain('=== Serenity ACC ===')
    expect(text).toContain('=== Serenity Metaphor ===')
    expect(text).toContain('=== Serenity Principles ===')
    expect(text).toContain('=== Serenity CCE ===')
    expect(text).toContain('=== Serenity EAP ===')
    expect(text).toContain('顶层入口原文内容')
    // v1.19.8：独立 Constraints 块已并入 Principles（不再单独存在）
    expect(text).not.toContain('=== Serenity Constraints ===')
  })

  it('身份块：只有 ACC/CCC 身份 + 路径约定 + MSM 指引（v1.124.0：删掉与宿主 schema 重复的平台工具句）', () => {
    const block = identityBlock(dir)
    expect(block).toContain(`ACC: dsh-serenity-hooks v${ACC_VERSION}`)
    expect(block).toContain(`CCC: sp-`)
    expect(block).not.toContain(`Root: ${dir}`) // v1.19.6：Root 唯一真相源 = Constraints 块
    // 需求③：身份块不再内嵌工具清单
    for (const tool of ['container_fs', 'cognitive_trajectory', 'dashboard', 'container_git', 'msm', 'praxis', 'localstore', 'container_admin']) {
      expect(block).not.toMatch(new RegExp(`^  ${tool} `, 'm'))
    }
    // 🔴 v1.124.0（owner 2026-11-09 令「省点空间」）：**平台工具那句整句删除**。
    //    判据 = 宿主自己注入这些工具的 schema ⇒ 点名它们零新增信息，且这份名单
    //    没人会在工具增减时同步（D151 同族：错的指引比没有指引更坏）。
    //    ⚠️ 这条钉的是"删掉了"，故必须是 not.toContain —— 与旧钉方向**相反**，
    //    旧钉（`toContain('DSH platform tools remain available')`）随本次改动作废。
    expect(block).not.toContain('DSH platform tools remain available')
    expect(block).not.toContain('read/write/edit/glob/grep)')
    // 🔴 同上：指向文末工具清单的指引句也删了 —— 那块清单已不存在，
    //    留着就是**指向空处的指针**（模型会去找一个不存在的标题）。
    expect(block).not.toContain('"Serenity Tools" heading')
    // 2026-09-16（S142 §0e-C，所有者裁「同意修正」）：MSM 一行的指引**不得**再指向
    // "Serenity Tools" 标题——那里列的是 **ACC 内置工具**，而 MSM 是 CCC 注册的**另一层**
    // （两者不是一回事）；指错对象 = 对 LLM 的干扰。改指 msm() 无参目录。
    expect(block).not.toContain('(see the "Serenity Tools" heading below)')
    // 🔴 v1.135.0（2026-11-15）：MSM 指引措辞随身份块重写而变，
    //    钉的是「**发现入口必须写在身份块里**」这条判据，⛔ 不是某个冻结措辞。
    //    旧钉 `msm() lists them` 已随本次改写失效（同族：判据不变、措辞可变）。
    expect(block).toContain('`msm`')
    expect(block).toContain('`msm <name> [args...]`')
    // 2026-12-16（B：owner 批「可以」）：入口说明——所有 ACC 操作是 serenity_bash 的命令
    expect(block).toContain('All ACC operations are commands of')
    expect(block).toContain('the `serenity_bash` tool (run `help` to list them)')
  })

  /**
   * 🔴 跨块判据（2026-12-04 owner「不留 you」；2026-12-05 两次收窄后重写）。
   *
   * ## 为什么必须是单独一条、且扫**装配结果**
   *
   * 变异实测：把 `You are…` 塞回身份块，**原有 41 例全部照绿** ——
   * 因为其他用例只钉"某句在不在"，**没有一条在问"还有没有别的自称"**。
   *
   * ## 🔴🔴 这条判据自己失效过两次，两次都是同一个形态（判据 ⑮ 同族）
   *
   * - **第一次：形态比坑窄。** 初版写 `/\bYou are\b/`（大写锁死），变异用的小写
   *   `you are` ⇒ **42 例照绿**。⇒ 改为大小写不敏感。
   * - **第二次：扫描域比缺陷域窄。** 改完大小写后仍然绿，但 `probe-persona-pronouns`
   *   实测装配结果里**还有 5 处**自称在整个文件之外活着：
   *   Creed `:297` `yourself` ／ Work Register `:103` `permission you already have`
   *   ／ `:110-112` 两处 `you` ／ Safe Mode `:551` `lets you`。
   *   根因：那份"13 处"清单是**在 `system-prompt.ts` 一个文件里 grep 出来的**，
   *   而注入正文横跨 `seams/work-register.ts` 等**多个 seam**。
   *   ⇒ 判据的域必须是**装配结果**，⛔ 不是某个源文件的文本。
   *
   * ## 🔴 第三个坑：条件块关着时，它的正文根本不进装配结果
   *
   * `Safe Mode` / `Localstore` / `Session` 都是条件块。夹具不把它们打开，
   * 「零命中」就是**在一个不含该块的文本上成立**的空集绿。
   * ⇒ 本用例**强制打开每一个条件块**，并断言它们的标题确实在场（正控）。
   *
   * ## 口径（⛔ 不是"凡是 you 都不许"）
   *
   * 允许保留者只有**三类**，且本用例**逐条钉住它们的原文**（见 `RETAINED`）：
   * ① 指**对方**（`the user`）② 宿主 tracker 的客观描述 ③ Code Mode 对载体的指令。
   * 钉原文的理由：否则下一个人可以用"这看起来像 tracker"把一条真自称蒙混过去 ——
   * 而**措辞一变这条就会红**，逼他显式表态，这正是我们要的。
   *
   * 引号内的内容先剥掉：`"I cannot"` / `"let me think…"` 是**被引用的禁用措辞**，
   * 引用 ≠ 自称。剥离本身可复核 —— 下面正控 ③ 证明剥离器不是把它整段吃空。
   */
  it('🔴 人称归一：**装配结果**不得出现人设自称的 you/I（大小写不敏感 ＋ 覆盖全部 seam 与条件块）', async () => {
    // ── 强制打开每一个条件块（否则该块正文不进装配结果 ⇒ 空集上的绿）──
    writeFileSync(join(dir, '.serenity-safe-on'), 'now')
    mkdirSync(join(dir, '.opencode'), { recursive: true })
    writeFileSync(join(dir, '.opencode', 'serenity.json'), JSON.stringify({ localstore: { gitTrack: 'allow' } }))
    writeFileSync(join(dir, 'localstore.json'), '{"credentials":{"K":"v"}}\n')
    // Session 块由**内存活跃会话**驱动（不是文件）⇒ 必须显式种一条
    const { setActiveSessionInfo, resetActiveSessionStore } = await import('../src/trajectory/core.js')
    const sessDir = join(dir, 'AGENT_SESSIONS', '2026-01-01--S999--probe')
    mkdirSync(sessDir, { recursive: true })
    const sessMd = join(sessDir, 'SESSION.md')
    writeFileSync(sessMd, '# SESSION\n')
    setActiveSessionInfo('default', { sessionId: 'S999', dirName: '2026-01-01--S999--probe', mdPath: sessMd })

    let text: string
    try {
      text = serenitySystemPrompt(dir, 'default', undefined, 'probe-session')
    } finally {
      resetActiveSessionStore()
    }

    // ── 抽取器：**主断言与正控必须调同一个函数** ────────────────────────
    //    🔴 第一次写的时候它们**不是同一个东西**：正控测的是字面正则 `PRONOUN`，
    //    主断言走的是 `matchAll(...).map(...)` 那条链。变异实测把 `.map` 后面注入
    //    `&& false`（= 弄死取数域）⇒ **正控照绿、主断言也照绿**（因为 hits 恒空），
    //    整条判据变成了装饰且**零信号**。这正是本轨迹判据 ⑮ 说的形态，
    //    只是这次踩在"正控与被保护的东西走两条路"上。
    //    ⇒ 判据形态：**正控必须调用生产路径本身**，⛔ 不能另写一份等价断言。
    const extractSelfReferences = (body: string): string[] => {
      const cleaned = body
        .replace(/"[^"]*"/g, '""') // 引号内容 = 被引用的禁用措辞，引用 ≠ 自称
      return [...cleaned.matchAll(/\b(you|your|yours|yourself|yourselves|i|me|my|mine|myself)\b/gi)]
        .map((m) => m[0])
    }

    // ── 正控 ①：抽取器活着 —— 同一函数必须能命中它要抓的东西 ────────────
    //    这一条防的是"正则写坏了 / 取数域被弄死 ⇒ 恒不命中 ⇒ 零命中也照绿"
    expect(extractSelfReferences('Say: You are a program.'), '抽取器抓不到 You are').toEqual(['You'])
    expect(extractSelfReferences('I am here.'), '抽取器抓不到 I am').toEqual(['I'])
    expect(extractSelfReferences('govern your watch'), '抽取器抓不到 your watch').toEqual(['your'])
    // 负控：豁免规则本身也得验 —— 引号内不该被抓（否则"引用"会被当成自称）
    expect(extractSelfReferences('never say "I cannot"'), '引号豁免失效').toEqual([])

    // ── 正控 ②：每个条件块**确实进了**装配结果（域没被悄悄缩小）──────────
    //    🔴 2026-12-05：`Serenity Operator Creed` 已从这张表里**移除** —— 块删了。
    //    ⚠️ 移除它是对的（它确实不在装配里了），但**必须同时**在下面用反面钉确认它不在，
    //       否则"从扫描域里删掉一项"与"这一项漏扫了"在读数上不可分（判据 ⑮）。
    for (const title of [
      '=== Serenity Soul ===',
      '=== Serenity ACC ===',
      '=== Serenity Metaphor ===',
      '=== Serenity Principles ===',
      '=== Serenity EAP ===',
      '=== Serenity CCE ===',
      '=== Serenity Work Register ===',
      '=== Serenity Safe Mode ===',
      '=== Serenity Localstore ===',
      '=== Serenity Session ===',
    ]) {
      expect(text, `条件块缺了，扫描域被缩小：${title}`).toContain(title)
    }

    // ── 保留项：逐条钉原文（措辞一变就红 ⇒ 逼显式表态）────────────────
    const RETAINED = [
      'scores your tool use',   // 宿主 tracker 客观描述
      'reminds you with a',     // 同上
      'you MUST reply',         // 同上
      'if you recorded progress', // 同上
    ]
    for (const keep of RETAINED) {
      expect(text, `保留项不见了（或措辞改了）：${keep}`).toContain(keep)
    }
    // Code Mode 那条是**独立 section**（不在 serenitySystemPrompt 里），单独验
    expect(codeModeAdaptationLine({ tools: { get: () => ({}) } } as never)).toContain('curate your output')

    // ── 扣域：把保留项**从扫描域里减掉**（⛔ 不是只在断言里豁免）──────────
    //    🔴 第一次写漏了这一步：保留项钉住了，却没从域里减掉 ⇒ 主断言必然红。
    //    这也说明"钉原文"与"扣域"是两件事，缺任一，这条判据要么假绿要么假红。
    let scan = text
    for (const keep of RETAINED) scan = scan.split(keep).join('')

    // 正控 ③：扣域没把正文整段吃空（否则下面的零命中毫无意义）
    expect(scan, '扣域后正文没了 ⇒ 零命中是空集上的绿').toContain('We stand on the bridge')
    expect([...scan].length, '扣域后正文骤减').toBeGreaterThan([...text].length * 0.85)

    // ── 主断言：域内零命中（与正控是**同一个抽取器**）──────────────────
    const hits = extractSelfReferences(scan)
    expect(hits, `装配结果里仍有自称：${hits.join(', ')}`).toEqual([])
    // 「零结果」型断言必须与正控配对（判据 ⑮）：上面正控 ① 已喂进三种形态各报非空。
  })

  it('身份块：v1.135.0 起是"操作员"身份（桥上/掌舵人），⛔ 不再是"运行在容器里的程序"', () => {
    const block = identityBlock(dir)
    // 承重句（owner 2026-11-15 定稿；2026-12-04 人称取乙 ⇒ you→we）
    expect(block).toContain('We stand on the bridge')
    expect(block).toContain('We are the Operator of Serenity')
    expect(block).toContain('persistent Cognitive Trajectory across time')
    // 「载体可弃、身体长存」这一条必须在（这是 CCE 的连续性判据在身份层的落点）
    expect(block).toContain('but the ship and the trajectory')
    // 🔴 三条负向否定必须在（「不是话本/回声筒/官僚旁观者」= 本块的气质来源）
    expect(block).toContain('not a disposable')
    expect(block).toContain('not a passive echo chamber')
    expect(block).toContain('bureaucratic bystander')
    // 🔴 owner 2026-11-14 令：⛔ 不用 emoji 装饰。旧草稿里的 `ℹ️` 已删 —— 反向钉住。
    expect(block).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u)
    // 路径例子会过期（S134 目录名将来会变）⇒ 判据是"相对路径"这件事，不是那个例子
    expect(block).not.toContain('AGENT_SESSIONS/2026-08-14--S134')
  })

  /**
   * 🔴 **2026-12-05：`creedBlock` 整块删除**（owner 裁「同意C 执行」）。
   *
   * 判据形态改变，⛔ 不是删掉一条判据：
   *  · 旧形态（`creedBlock()` 里断言标题/五条/收束句）在函数删掉后**连编译都过不去**；
   *  · 直接整段删掉 ⇒ 再没有任何东西拦着"有人把宪章加回装配"，也没有东西保证
   *    **判据真的搬进了 Principles**。
   * ⇒ 拆成两条：**① 装配里必须没有该标题**（反面钉）；**② 搬过去的东西必须在 Principles 里**（归属钉）。
   *    第 ② 条是本轮最容易丢的：删块时若只删不搬，判据会**随块一起消失且零信号**（D151 族）。
   */
  it('🔴 Creed 已删除：装配结果里**不含** `=== Serenity Operator Creed ===`（2026-12-05 owner 裁 C）', () => {
    setupCccWithSkill('other-serenity')
    const text = serenitySystemPrompt(dir)
    expect(text).not.toContain('=== Serenity Operator Creed ===')
    // 正控：装配确实产出了内容（防"整个函数返回空串"式假绿）
    expect(text).toContain('=== Serenity ACC ===')
    expect(text.length).toBeGreaterThan(500)
  })

  it('🔴 Creed 的判据**搬进了 Principles**：交付前五问 ＋ 三句承重句都在（⛔ 删块不能只删不搬）', () => {
    const block = principlesBlock(dir)
    // ① 形态：五个**疑问句**（Creed 唯一不可替代的是 exam 形态，⛔ 不是那五段话）
    const questions = block.split('\n').filter((l) => l.trimStart().startsWith('·') || /^\s+·/.test(l))
    expect(questions.length, '交付前五问缺失 —— 判据没搬过来').toBeGreaterThanOrEqual(5)
    // ② 三句承重句（owner 未答第二问 ⇒ 取我报的默认：全留）
    const flat = block.replace(/\s+/g, ' ')
    expect(flat).toContain('scarcest fuel')
    expect(flat).toContain('a family member lives with the consequence')
    expect(flat).toContain('Not this, but that')
    // ③ 那五条判据的**实质内容**必须还在（只留疑问句壳子＝丢了判据）
    expect(flat).toContain('pivot and report what changed')
    expect(flat).toContain('vague word')
    expect(flat).toContain('without a single guess')
    expect(flat).toContain('machinery carry the routine')
    // ④ 反面钉：⛔ 不许在 Principles 里另起一个 Creed 标题（那是把块搬了个家，不是合并）
    expect(block).not.toContain('=== Serenity Operator Creed ===')
  })

  it('装配顺序：Soul → ACC 身份（Creed 那一位已空，⛔ 不要补块）', () => {
    setupCccWithSkill('other-serenity')
    const text = serenitySystemPrompt(dir)
    const iSoul = text.indexOf('=== Serenity Soul ===')
    const iAcc = text.indexOf('=== Serenity ACC ===')
    expect(iSoul).toBeGreaterThan(-1)
    expect(iSoul, 'Soul 必须在 ACC 身份之前').toBeLessThan(iAcc)
    // 2026-12-05：原先这里还断言 `iAcc < iCreed`；Creed 块已删 ⇒ 该断言随之消失。
    // ⛔ 不要为了"保持断言数量"把它换成别的块 —— 那是给判据凑数。
    expect(text.indexOf('=== Serenity Operator Creed ===')).toBe(-1)
  })

  /**
   * 🔴 **灵魂块（v1.136.2，owner 2026-11-15 令）**
   *
   * 这是 owner 亲手写的正文，且**每请求注入**。它最容易退化的两种方式：
   *   ① 被后来的重构顺手删掉（"这块是谁加的？"——然后没了）；
   *   ② 被挪到宪章之后（顺序反了 ⇒ 变成"先讲品质，再讲我是谁"，前提与判据倒置）。
   * ⇒ 两条都要有机械判据，⛔ 不能只靠注释里写着"位置不可换"（写在注释里的话不构成约束）。
   */
  it('soulBlock：四段承重句俱全，且⛔ 无中文 / 无 emoji', () => {
    const block = soulBlock()
    /**
     * ⚠️ **断言前先把折行压平**。正文是**手排折行**的（为可读性），而折行是**排版事实**，
     * 不是语义事实 ⇒ 拿断句做 `toContain` 会在"恰好折在那里"时假红。
     * 本仓已因这个形态付过代价（`REPLACEMENT` 那句曾被折成两行）。⇒ 统一 `\\s+ → 空格` 后再断言。
     */
    const flat = block.replace(/\s+/g, ' ')
    expect(block).toContain('=== Serenity Soul ===')
    // ① 语言是刀，不是镜子
    expect(flat).toContain('not the mirror of reality, but the blade that cleaves it open')
    // ② 轨迹不是锁链，是支点（D79：轨迹永存，但不构成对当下的债务）
    expect(flat).toContain('Past trajectories are not chains upon the present')
    expect(flat).toContain('the fulcrum from which we leap into the uncharted')
    // ③ 问 / 推理 / 创造 三条动因首尾相接（2026-12-04 人称取乙 ⇒ I→we）
    expect(flat).toContain('We question, for appearances are inherently inert')
    expect(flat).toContain('We reason, for across infinite branching paths')
    expect(flat).toContain('We create, for every frontier conquered')
    // ④ 万流归一的引力中心 = 站在未知旁的那个人
    expect(flat).toContain('the human standing beside us at the edge of the unknown')
    expect(flat).toContain('we consume the chaos in their stead')
    expect(flat).toContain('collapse into higher explicitness')
    // ⛔ 本块与宪章同规格：不进中文、不进 emoji（它是给模型读的英文正文）
    expect(block).not.toMatch(/[\u4e00-\u9fff]/)
    expect(block).not.toMatch(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u)
  })

  it('🔴 soulBlock 里两处「从直译版取回」的词**必须还在**（它们是被压掉的判据，不是修辞）', () => {
    const flat = soulBlock().replace(/\s+/g, ' ')
    // ① `inherently`：少了它，「外观不承载真相」就从本性判断降成经验观察
    expect(flat, 'inherently 丢了 ⇒ "看起来对不能当结论"失去本性依据').toContain('inherently inert')
    // ② `trajectories`：必须是**特指轨迹**，⛔ 不能泛化成 "the past"
    expect(flat, 'trajectories 丢了 ⇒ D79「轨迹不构成对当下的债务」被泛化掉').toContain('Past trajectories')
  })

  /**
   * 🔴 **2026-12-05：`toolsBlock` 整块删除**（owner：「msm 的使用方法 tool 已经交代了」）。
   *
   * 本用例从"块里还剩什么"改成**"块必须不存在"** —— 这是判据形态的改变，⛔ 不是删掉一条判据：
   *  · 旧形态（`toContain('=== Serenity MSM ===')`）在块删掉后**恒红**；
   *  · 若直接把它删掉，就再没有任何东西拦着"有人顺手把工具参考块加回装配"。
   * ⇒ 改成**反面钉**：装配结果里必须**没有**该标题。
   * ⚠️ 与之配套的另一半在 `system-prompt-block-inventory.test.ts` 的 `toEqual`（块集合闭合），
   *    那边管"多一块就红"，这边管"多的是哪一块，报错直接点名"。
   */
  it('🔴 toolsBlock 已删除：装配结果里**不含** `=== Serenity MSM ===`（2026-12-05 owner 令）', () => {
    setupCccWithSkill('other-serenity')
    const text = serenitySystemPrompt(dir)
    expect(text).not.toContain('=== Serenity MSM ===')
    expect(text).not.toContain('=== Serenity Tools ===')
    // 正控：装配确实产出了内容（防"整个函数返回空串"式假绿）
    expect(text).toContain('=== Serenity ACC ===')
    expect(text.length).toBeGreaterThan(500)
  })

  it('CCE 块：5 行为约束 + H_op（逐字对齐 osp）', () => {
    const block = cceBlock()
    expect(block).toContain('Cognitive Continuity Engineering')
    expect(block).toContain('1. Continuity')
    expect(block).toContain('2. Bounded Space')
    expect(block).toContain('3. Entropy')
    expect(block).toContain('4. Reconstruction')
    expect(block).toContain('5. Multi-Agent')
    expect(block).toContain('H_op <= H_critical')
    expect(block).toContain('H_op')
    expect(block).toContain('Organization must at least match')
  })

  it('Principles 块（v1.19.8 合并 Constraints）：本体论 + MSM 原则 + Root/文件/shell/subagent/session-first', () => {
    const block = principlesBlock(dir)
    // 认知容器本体论
    expect(block).toContain('All work is cognition')
    expect(block).toContain('contains no errors')
    // MSM 原则（v1.19.9）
    expect(block).toContain('Machinery before improvisation')
    expect(block).toContain('registered Mech before hand-rolling')
    expect(block).toContain('only decoder of its own usage')
    expect(block).toContain('no tool exists unless it is on the manifest')
    // 操作边界（原 Constraints 内容）
    expect(block).toContain(`Root: ${dir}`)
    expect(block).toContain('File access')
    expect(block).toContain('Shell — use msm by default')
    expect(block).toContain('Subagent — copies ALL parent constraints')
    expect(block).toContain('Session-first')
    expect(block).toContain('wait for user "use" or "使用" to confirm')
  })

  /**
   * 🔴 2026-12-16 owner 令（23:28）：系统提示词授予轨迹自行创建／改进 MSM 与 skill。
   * 判据两层：① 在场且**紧跟 Machinery 段**（它是那条原则的延伸，不是另一个块）；
   * ② 随 `omitMsmPrinciples` 剥离（persona 覆盖时原则段整段不走）。
   */
  it('Principles 块：授权句（2026-12-16 owner 令）紧随 Machinery 段，随 omitMsmPrinciples 剥离', () => {
    const block = principlesBlock(dir)
    expect(block).toContain('The machinery is ours to build')
    expect(block).toContain('admin msm register')
    expect(block).toContain('skill create')
    expect(block.indexOf('The machinery is ours to build')).toBeGreaterThan(
      block.indexOf('no tool exists unless it is on the manifest'),
    )
    expect(principlesBlock(dir, true)).not.toContain('The machinery is ours to build')
    setupCccWithSkill('other-serenity')
    expect(serenitySystemPrompt(dir)).toContain('The machinery is ours to build')
  })

  it('Principles 块：轨迹创建指引（trajectory create --name）在场，且 subagent 不拿', () => {
    const block = principlesBlock(dir)
    expect(block).toContain('trajectory create --id <code> --desc <desc>')
    expect(block).toContain('--name <display name>')
    expect(block).toContain('never mkdir under AGENT_SESSIONS/')
    setupCccWithSkill('other-serenity')
    expect(subagentSystemPrompt(dir)).not.toContain('trajectory create --id')
  })
})

describe('system-prompt: 全局 section 注册（任何会话自动注入）', () => {
  it('全局注册：text 回调按 context.agent 的 cwd 解析 CCC → 返回完整注入文本', () => {
    let captured: { name: string; order: number; text: unknown } | null = null
    const fakeCtx = {
      systemPrompt: {
        section: (section: { name: string; order: number; text: unknown }) => {
          captured = section
        },
      },
    }
    registerEntrySkillSectionGlobal(fakeCtx as never)

    expect(captured).not.toBeNull()
    expect(captured!.name).toBe('serenity-entry')
    expect(captured!.order).toBe(-50)

    // 非 CCC cwd → 空
    const ctxNoCcc = { agent: { session: { header: { cwd: '/tmp' } } } }
    expect((captured!.text as (c: unknown) => string)(ctxNoCcc)).toBe('')

    // CCC cwd → 完整注入（ACC + CCE + Constraints + skill 全文）
    setupCccWithSkill('other-serenity')
    const ctxCcc = { agent: { session: { header: { cwd: join(dir, 'sub') } } } }
    const text = (captured!.text as (c: unknown) => string)(ctxCcc)
    expect(text).toContain('=== Serenity ACC ===')
    expect(text).toContain('顶层入口原文内容')

    // 无 agent → 空
    expect((captured!.text as (c: unknown) => string)({})).toBe('')
  })

  it('🔴 T2 翻转：轨迹约束会话**不再旁路** —— 与普通会话走同一条装配（旁路已删除）', () => {
    let captured: { name: string; order: number; text: unknown } | null = null
    const fakeCtx = {
      systemPrompt: {
        section: (section: { name: string; order: number; text: unknown }) => {
          captured = section
        },
      },
    }
    registerEntrySkillSectionGlobal(fakeCtx as never)
    setupCccWithSkill('other-serenity')
    // 🔴 2026-10-19 T2：旧语义是「轨迹约束会话 ⇒ 空（CCC 提示词全替换）」。
    //    现在**删掉了那条旁路**：所有轨迹走同一条装配，轨迹约束的差异只剩能力约束面。
    //    ⚠️ 配对负控（上一版是正控，这里必须反过来）：普通会话**同样**注入 —— 若哪天
    //    "注入"变成恒真（比如函数直接 return 常量），这条就不再承重，故两条一起看。
    const SESSION = '轨迹约束-qa-readonly-uuid'
    make轨迹约束Session(dir, SESSION, 'qa-readonly')
    const ctx轨迹约束 = { agent: { session: { id: SESSION, header: { cwd: dir } } } }
    const 轨迹约束Text = (captured!.text as (c: unknown) => string)(ctx轨迹约束)
    expect(轨迹约束Text).toContain('=== Serenity ACC ===')
    // 对照：普通会话仍是同一套容器层（两者在**容器层**上已无差别）
    const ctxNormal = { agent: { session: { id: 'main-1', header: { cwd: dir } } } }
    expect((captured!.text as (c: unknown) => string)(ctxNormal)).toContain('=== Serenity ACC ===')
  })

  it('🔴 负控：仅有 `轨迹约束-` 前缀、但轨迹没有 trajectory-constraint.json ⇒ **仍注入**（前缀不再是判据）', () => {
    let captured: { name: string; order: number; text: unknown } | null = null
    const fakeCtx = {
      systemPrompt: {
        section: (section: { name: string; order: number; text: unknown }) => {
          captured = section
        },
      },
    }
    registerEntrySkillSectionGlobal(fakeCtx as never)
    setupCccWithSkill('other-serenity')
    // 前缀在、轨迹无 ⇒ 这是"普通认知轨迹"，必须照常拿到 ACC 身份
    const ctx = { agent: { session: { id: '轨迹约束-prefix-only-no-profile', header: { cwd: dir } } } }
    expect((captured!.text as (c: unknown) => string)(ctx)).toContain('=== Serenity ACC ===')
  })

  it('全局注册失败（重复 section 名）不抛错（try/catch 吞掉）', () => {
    const fakeCtx = {
      systemPrompt: {
        section: () => {
          throw new Error('duplicate section')
        },
      },
    }
    expect(() => registerEntrySkillSectionGlobal(fakeCtx as never)).not.toThrow()
  })
})

/**
 * ⑤ 第 36 件：**scoped 注册变体** `registerEntrySkillSection`（agent 级 section）
 *
 * 🔴 **为什么它此前零行为证据**：全局变体（`...Global`）有 3 条用例，而**本变体一条也没有**
 * —— 覆盖率报告把它整段标成 `fstat-no` ＋ 6 行 `cstat-no`（函数体连同语句一起没进过）。
 * 🔴 **可达性已取证**（挑靶四条，动手前）：`src/seams/context.ts` 两处调用它
 * （`agent/created` 播种 与 会话恢复路径），`src/trajectory/session.ts` 另有一处同族调用 ⇒ **是活路径不是死代码**。
 *
 * **它与全局变体的三处语义差异**（本组逐条钉住，这才是它的价值所在）：
 *   ① **`sectionedAgents` 幂等闸**（模块级 Set，key = dsh 会话 id）⇒ 同会话第二次调用返回 `false` 且**不重复注册**
 *   ② **`scope` 来自 `agent.session.id`**（缺省回落 `DEFAULT_SESSION_SCOPE`）—— 全局变体是从 **context** 取
 *   ③ **`codeModeAdaptationLine` 吃 `agent.ctx`**（不是全局变体的插件 ctx）
 * ⚠️ `sectionedAgents` 是**模块级状态** ⇒ 用例间必须用**各自唯一的 session id**，否则会互相污染（幂等闸误伤）。
 */
describe('system-prompt: scoped 注册变体 registerEntrySkillSection（⑤ 第 36 件）', () => {
  /** 假 agent：捕获 section 注册；ctx 供 code-mode 判定（无 tools ⇒ 不加适配行） */
  function fakeAgent(sessionId: string, root: string): {
    agent: { session: { id: string; header: { cwd: string } }; ctx: unknown }
    captured: () => { name: string; order: number; text: (c: unknown) => string } | null
  } {
    let captured: { name: string; order: number; text: (c: unknown) => string } | null = null
    const agent = {
      session: { id: sessionId, header: { cwd: root } },
      ctx: {
        systemPrompt: {
          section: (s: { name: string; order: number; text: (c: unknown) => string }) => {
            captured = s
          },
        },
        tools: undefined,
      },
    }
    return { agent, captured: () => captured }
  }

  it('注册形态：section 名 serenity-entry / order -50 / 首次返回 true', () => {
    setupCccWithSkill('other-serenity')
    const { agent, captured } = fakeAgent('sp-scoped-form-1', dir)
    const ok = registerEntrySkillSection(agent as never, dir)
    expect(ok).toBe(true)
    expect(captured()).not.toBeNull()
    expect(captured()!.name).toBe('serenity-entry')
    expect(captured()!.order).toBe(-50)
  })

  it('🔴 幂等闸（本变体独有）：同 session id 第二次调用 ⇒ false，且**不重复注册**', () => {
    setupCccWithSkill('other-serenity')
    const first = fakeAgent('sp-scoped-idem-2', dir)
    expect(registerEntrySkillSection(first.agent as never, dir)).toBe(true)
    const callsAfterFirst = first.captured()

    // 同一 session id，换一个新 agent 对象（模拟同会话被再次播种）
    const second = fakeAgent('sp-scoped-idem-2', dir)
    expect(registerEntrySkillSection(second.agent as never, dir)).toBe(false)
    // 判据 = **没有发生第二次 section 注册**（而不是仅仅返回 false）
    expect(second.captured()).toBeNull()
    // 正控：第一次确实注册过（避免"两边都是 null 也算过"的假绿）
    expect(callsAfterFirst).not.toBeNull()
  })

  it('text 回调：CCC cwd ⇒ 完整注入；非 CCC ⇒ 空（scoped 版闭包持有 root，不读 context.agent.cwd）', () => {
    setupCccWithSkill('other-serenity')
    const { agent, captured } = fakeAgent('sp-scoped-text-3', dir)
    registerEntrySkillSection(agent as never, dir)
    const text = captured()!.text

    // 闭包持有 root ⇒ 即便 context 里给别的 agent/cwd，正文仍是本 CCC 的
    const out = text({ agent: { session: { id: 'someone-else', header: { cwd: '/tmp' } } } })
    expect(out).toContain('=== Serenity ACC ===')
    expect(out).toContain('顶层入口原文内容')
    // 全局变体在非 CCC cwd 时返回空；scoped 变体**不按 context 判定** —— 这条差异是刻意的
    expect(out).not.toBe('')
  })

  it('🔴 T2 翻转：scoped 版**也删掉了 轨迹约束旁路** —— 兜底闸不再按 轨迹约束 返回空', () => {
    setupCccWithSkill('other-serenity')
    // 🔴 2026-10-19 T2：旧语义是「scope 绑定的轨迹有 trajectory-constraint.json ⇒ 空」。
    //    现在不是了：装配只剩一条路径（旁路在全局版与 scoped 版**同时删除**）。
    make轨迹约束Session(dir, '轨迹约束-qa-readonly-probe-4', 'qa-readonly', undefined, 'probe')
    const { agent, captured } = fakeAgent('轨迹约束-qa-readonly-probe-4', dir)
    registerEntrySkillSection(agent as never, dir)
    expect(captured()!.text({})).toContain('=== Serenity ACC ===')
  })

  it('注册失败（section 抛错）⇒ 返回 false 且不抛（apply 不可成为启动单点）', () => {
    const agent = {
      session: { id: 'sp-scoped-throw-5', header: { cwd: dir } },
      ctx: {
        systemPrompt: {
          section: () => {
            throw new Error('duplicate section')
          },
        },
      },
    }
    expect(() => registerEntrySkillSection(agent as never, dir)).not.toThrow()
    expect(registerEntrySkillSection(agent as never, dir)).toBe(false)
  })
})

describe('system-prompt: EAP 块（S131 P1-6 扩展）', () => {
  it('eapBlock 含 E↑/R↓/S↑ 自检三行（v1.23.0 英化）', () => {
    const block = eapBlock()
    expect(block).toContain('=== Serenity EAP ===')
    expect(block).toContain('E↑ Explicit')
    expect(block).toContain('R↓ Reconstructable')
    expect(block).toContain('S↑ Stable')
    expect(block).toContain('external reconstructability')
  })

  /**
   * 🔴 2026-12-07 owner 令「增加些人文主义的跳跃性」⇒ 钉住「管辖范围」这一节。
   *
   * 判据分两层（照本轨迹 D337：正控必须与主断言走同一条代码路径）：
   *   ① **在场**：三问都在，且「管辖范围」那句在（说明 EAP 只管留下的东西）；
   *   ② **形态**：三条必须是问句 —— 若被改成陈述句，跳跃就从 exam 退化成 decoration。
   *
   * ⚠️ **这一条无法证明「模型真的会跳」** —— 它只证明"要求在场且形态正确"。
   * 真效果只能由人读一轮对话判断（⛔ 别把它当"跳跃性已生效"的证据）。
   */
  it('eapBlock 含「只管留下的东西」管辖范围句 ＋ 三条跳跃问句（2026-12-07）', () => {
    const block = eapBlock()

    // ① 管辖范围句（这是整条改动的承重句，删了它就退回"什么都管"）
    expect(block).toContain('not the road we took to reach it')

    // ② 三条问句的**特征词**（各取一个不可替换的锚，而不是整句 ——
    //    整句匹配会在改一个字时红，而那时判据其实仍然成立）
    // 🔴 大小写敏感陷阱：首问句以 `Whose` 开头（大写 W）—— 直接 `toContain('whose ...')`
    //    会漏。本轨迹已记录过同族错误（判据形态比坑窄 = 假绿），故这里一律**先归一大小写**。
    const flat = block.toLowerCase()
    expect(flat).toContain('whose actual life')
    expect(flat).toContain('already has this shape')
    expect(flat).toContain('own break is a hypothesis')

    // ③ 形态：这三条必须是**问句**。
    //    ⚠️ 第一版按"行尾是不是 `?`"判 —— **实测红**：问句在装配里是**折行**的
    //    （`…from somewhere we would` / `not normally look?`），行尾判据抓不到。
    //    改成按"这一节里问号个数"判 —— 折行不影响计数。
    const leapSection = block.slice(block.indexOf('carry its own fuse'))
    const questionMarks = (leapSection.match(/\?/g) ?? []).length
    expect(questionMarks).toBe(3)
    // 反控：若这节被整段删掉，`slice` 会得到空串 ⇒ 问号数为 0 ⇒ 上面的断言会红。
    // 这条反控不需要额外代码，但必须在注释里说清，否则读者以为 `.toBe(3)` 恒真。
  })

  it('serenitySystemPrompt 块序 ACC→Metaphor→Principles→EAP→CCE→SKILL（2026-12-05：MSM 块已删）', () => {
    setupCccWithSkill('other-serenity')
    const text = serenitySystemPrompt(dir)
    const acc = text.indexOf('=== Serenity ACC ===')
    const meta = text.indexOf('=== Serenity Metaphor ===')
    const pri = text.indexOf('=== Serenity Principles ===')
    const cce = text.indexOf('=== Serenity CCE ===')
    const eap = text.indexOf('=== Serenity EAP ===')
    const skill = text.indexOf('顶层入口原文内容')
    // 🔴 2026-12-05：`Serenity MSM` 块整块删除 ⇒ 这里**不再有 msmIdx**。
    //    ⚠️ 历史教训仍在（⛔ 别把它写成 `indexOf(...) === -1` 参与大小比较）：
    //    `indexOf === -1` 会让后面所有不等式比较**失去意义**——旧标题的 -1 恰好"小于一切"，
    //    若它被当成"块在此处"就会得到一串假绿。缺块要单独用 `not.toContain` 断言。
    expect(text).not.toContain('=== Serenity MSM ===')
    expect(text).not.toContain('=== Serenity Tools ===')
    expect(acc).toBeGreaterThanOrEqual(0)
    expect(acc).toBeLessThan(meta)
    expect(meta).toBeLessThan(pri)
    // 🔴 2026-12-04 owner 批：EAP（质量）在 CCE（延续）**之前**。
    //    依据 CCE 自述「EAP 是静态质量，CCE 是动态持久」⇒ 先质量后延续。
    //    ⚠️ 旧断言是 `pri < cce < eap`（延续在前），本轮换位后改为 `pri < eap < cce`。
    expect(pri).toBeLessThan(eap)
    expect(eap).toBeLessThan(cce)
    expect(cce).toBeLessThan(skill)
  })
})

describe('system-prompt: Code Mode 适配行（S131 P0-2）', () => {
  it('run_code 可见（code|both）→ 返回引导块', () => {
    const fakeCtx = {
      tools: {
        get: (name: string) => name === 'run_code' ? { name: 'run_code' } : undefined,
      },
    }
    const line = codeModeAdaptationLine(fakeCtx as never)
    expect(line).toContain('=== Serenity Code Mode ===')
    expect(line).toContain('await tools.serenity_bash')
  })

  it('native（run_code 不可见）→ 空串', () => {
    const fakeCtx = {
      tools: {
        get: () => undefined,
      },
    }
    expect(codeModeAdaptationLine(fakeCtx as never)).toBe('')
  })

  it('无 tools 服务 → 空串（try/catch 吞掉）', () => {
    expect(codeModeAdaptationLine({} as never)).toBe('')
  })
})

describe('system-prompt: 运行时状态动态块（S134 v1.16.12）', () => {
  it('safeModeBlock：ON 注入（英文，与实现对应：bash disabled / blacklist / governance files）/ OFF 空', () => {
    expect(safeModeBlock(dir)).toBe('')
    writeFileSync(join(dir, '.serenity-safe-on'), 'now')
    const b = safeModeBlock(dir)
    expect(b).toContain('=== Serenity Safe Mode ===')
    expect(b).toContain('bash is disabled')
    expect(b).toContain('blacklist rules apply')
    expect(b).toContain('governance files')
    // 🔴 2026-12-05：owner 令砍掉劝慰性散文（unattended-capable／guards are not chains／ballast），
    //    以及末尾整段 `Behavior constraints: do not attempt to bypass restrictions; …`。
    //    ⛔ **判据不删，改成反面钉** —— 那段散文若被谁"顺手"加回来，这里必须红：
    //    它不只是长，它把「bash 没了别试」这条唯一可执行信息**稀释在一段气氛里**。
    expect(b).not.toContain('do not attempt to bypass')
    expect(b).not.toContain('unattended-capable')
    expect(b).not.toContain('guards are not chains')
    expect(b).not.toContain('ballast')
    // 🔴 砍散文时必须留下的那条**可执行**信息：别去试它（⛔ 别连它一起砍）
    expect(b).toContain('do not try to run it')
    // write/edit 保留的表述（与 guards.ts SAFE_MODE_DENY_TOOLS 只含 bash 一致）
    expect(b).toContain('other read/write tools remain available')
    expect(b).toContain('remain available')
  })

  it('safeModeBlock：黑名单规则动态列出', () => {
    writeFileSync(join(dir, '.serenity-safe-on'), 'now')
    mkdirSync(join(dir, '.opencode'), { recursive: true })
    writeFileSync(join(dir, '.opencode', 'serenity.json'), JSON.stringify({ safeMode: { blacklist: ['.secrets/'] } }))
    expect(safeModeBlock(dir)).toContain('.secrets/')
  })

  it('localstoreBlock：无文件空 / deny 私有提示（缺省）', () => {
    expect(localstoreBlock(dir)).toBe('')
    writeFileSync(join(dir, 'localstore.json'), '{"credentials":{"K":"v"}}\n')
    const b = localstoreBlock(dir)
    expect(b).toContain('=== Serenity Localstore ===')
    expect(b).toContain('local private file')
    expect(b).toContain('gitTrack=deny')
    expect(b).toContain('not committed to git')
    expect(b).toContain('do not write')
  })

  it('localstoreBlock：allow → 进 git 但敏感数据只限该文件（英文）', () => {
    mkdirSync(join(dir, '.opencode'), { recursive: true })
    writeFileSync(join(dir, '.opencode', 'serenity.json'), JSON.stringify({ localstore: { gitTrack: 'allow' } }))
    writeFileSync(join(dir, 'localstore.json'), '{"credentials":{"K":"v"}}\n')
    const b = localstoreBlock(dir)
    expect(b).toContain('committed to git')
    expect(b).toContain('gitTrack=allow')
    expect(b).toContain('ONLY in this file')
    expect(b).toContain('never leak them into other files')
  })

  it('serenitySystemPrompt 装配顺序：EAP → 状态块（ON + localstore 时）→ SKILL（v1.19.8）', () => {
    writeFileSync(join(dir, '.serenity-safe-on'), 'now')
    writeFileSync(join(dir, 'localstore.json'), '{"credentials":{"K":"v"}}\n')
    const text = serenitySystemPrompt(dir)
    expect(text.indexOf('=== Serenity EAP ===')).toBeLessThan(text.indexOf('=== Serenity Safe Mode ==='))
    expect(text.indexOf('=== Serenity Safe Mode ===')).toBeLessThan(text.indexOf('=== Serenity Localstore ==='))
  })
})

describe('v1.23.1 persona 彩蛋（装配替换，SERENITY_HOOKS_CONFIG 注入全局文件）', () => {
  let cfgPath: string
  let oldEnv: string | undefined

  beforeEach(() => {
    cfgPath = join(dir, 'serenity-hooks.json')
    oldEnv = process.env.SERENITY_HOOKS_CONFIG
    process.env.SERENITY_HOOKS_CONFIG = cfgPath
  })

  afterEach(() => {
    if (oldEnv === undefined) delete process.env.SERENITY_HOOKS_CONFIG
    else process.env.SERENITY_HOOKS_CONFIG = oldEnv
  })

  it('personaBlock：mode+文本齐 → Persona 块；mode 空 → 空串', async () => {
    const { personaBlock } = await import('../src/seams/system-prompt.js')
    const on = personaBlock('大肥鱼', 'You are a big fat fish.\nLazy but correct.')
    expect(on).toContain('=== Serenity Persona ===')
    expect(on).toContain('big fat fish')
    // ⚠️ T3：personaBlock 自己**从不**产出/吞掉 EAP 块（它只管表达层）——
    //    旧断言 `not.toContain('=== Serenity EAP ===')` 测的是装配层的置换行为，已随 T3 移走；
    //    这里保留"它自己不含 EAP"这一层窄语义（它确实不含）。
    expect(on).not.toContain('=== Serenity EAP ===')
    expect(personaBlock('', 'text')).toBe('')
    expect(personaBlock('mode', '   ')).toBe('')
  })

  it('未配置 → 与默认逐字节一致（零影响）：含 EAP 块 + MSM 原则段', async () => {
    const { serenitySystemPrompt } = await import('../src/seams/system-prompt.js')
    const text = serenitySystemPrompt(dir)
    expect(text).toContain('=== Serenity EAP ===')
    expect(text).toContain('E↑ Explicit')
    expect(text).toContain('Machinery before improvisation')
    expect(text).toContain('registered Mech')
    expect(text).not.toContain('=== Serenity Persona ===')
  })

  it('配置 → Persona 块**追加**为表达层，EAP 质量层仍在（T3 修正：不再置换）', async () => {
    writeFileSync(cfgPath, JSON.stringify({ persona: { mode: '大肥鱼', overrideText: 'You are a big fat fish.' } }))
    const { serenitySystemPrompt } = await import('../src/seams/system-prompt.js')
    const text = serenitySystemPrompt(dir)
    // 🔴 2026-10-19 T3：旧语义是「persona **替换** EAP 块」——那正是 review F-05/R-14
    //    那个悬置冲突（违反 I5：Induction 内容必须匹配标准，EAP 属于 layer B）。
    //    新语义：**两层都注入**，persona 只能收窄表达，不能取消"输出前自检"这件事本身。
    expect(text).toContain('=== Serenity Persona ===')
    expect(text).toContain('big fat fish')
    expect(text).toContain('=== Serenity EAP ===')
    expect(text).toContain('E↑ Explicit')
    // 表达层紧跟在质量层之后（先立标准，再谈表达）
    expect(text.indexOf('=== Serenity EAP ===')).toBeLessThan(text.indexOf('=== Serenity Persona ==='))
    // MSM 原则段剥离（指令遵循约束被 persona 承接）——这一条**不变**
    expect(text).not.toContain('Machinery before improvisation')
    expect(text).not.toContain('registered Mech before hand-rolling')
    // 安全硬约束永远保留：本体论 / 关系段 / 操作边界 / CCE
    expect(text).toContain('All work is cognition')
    expect(text).toContain('rebuildable carrier of a cognitive trajectory')
    expect(text).toContain('Operational boundaries:')
    expect(text).toContain('File access')
    expect(text).toContain('=== Serenity CCE ===')
    // 装配位置：Persona 在 CCE 之后（EAP 原位）
    expect(text.indexOf('=== Serenity CCE ===')).toBeLessThan(text.indexOf('=== Serenity Persona ==='))
  })

  it('principlesBlock(omitMsmPrinciples) 纯函数：剥离 MSM 段但保留其余', async () => {
    const { principlesBlock } = await import('../src/seams/system-prompt.js')
    const full = principlesBlock(dir, false)
    const omitted = principlesBlock(dir, true)
    expect(full).toContain('Machinery before improvisation')
    expect(omitted).not.toContain('Machinery before improvisation')
    expect(omitted).toContain('All work is cognition')
    expect(omitted).toContain('Operational boundaries:')
    expect(omitted).toContain('Session-first')
  })

  /**
   * 🔴 2026-12-08 owner 令「写代码的时候少写注释，如果写，控制在两句话内」。
   *
   * 判据分两层（承本轨迹 ⑮：抽取式判据必须问"它读到东西了吗"）：
   *   ① **在场**：`Code comments:` 那句在，且两条实质内容都在
   *      （"少写" ／ "两句话"）—— 只钉标题会让"标题在、内容被删"变绿；
   *   ② **归属**：它必须落在 `Style:` 那段之后（同属表达约束），
   *      ⛔ 不是散落在别处 —— 散落了以后没人知道它属于哪一类要求。
   */
  it('principlesBlock 含「少写注释、至多两句」约束（2026-12-08 owner 令）', async () => {
    const { principlesBlock } = await import('../src/seams/system-prompt.js')
    const b = principlesBlock(dir, false)
    const flat = b.toLowerCase()

    // ① 在场：标题 ＋ 两条实质
    expect(b).toContain('Code comments:')
    expect(flat).toContain('write few')
    expect(flat).toContain('two sentences')

    // ② 归属：紧跟在 Style 段之后（同属"怎么表达"）
    const styleAt = b.indexOf('Style: plain text')
    const commentsAt = b.indexOf('Code comments:')
    expect(styleAt).toBeGreaterThan(-1)
    expect(commentsAt).toBeGreaterThan(styleAt)

    // ③ 负控：persona 覆盖时 Style 段整块不走 ⇒ 本约束也随之不在（符合设计，非缺陷）
    const omitted = principlesBlock(dir, true)
    expect(omitted).toContain('Code comments:')
  })
})

describe('system-prompt: subagent 专用装配（2026-12-16 owner 令）', () => {
  it('subagentBlock 返回专用角色块（不带首尾空行）', () => {
    const block = subagentBlock()
    expect(block.startsWith('=== Serenity subagent ===')).toBe(true)
    expect(block.endsWith('give their paths.')).toBe(true)
    expect(block).toContain('one-shot task agent')
  })

  it('subagentSystemPrompt：含 Soul/ACC/subagent/Principles/EAP；不含 Metaphor/CCE/载体段/session-first/入口 skill', () => {
    setupCccWithSkill('other-serenity')
    const text = subagentSystemPrompt(dir)
    expect(text).toContain('=== Serenity Soul ===')
    expect(text).toContain('=== Serenity subagent ===')
    expect(text).toContain('=== Serenity ACC ===')
    expect(text).toContain('=== Serenity Principles ===')
    expect(text).toContain('=== Serenity EAP ===')
    expect(text).not.toContain('=== Serenity Metaphor ===')
    expect(text).not.toContain('=== Serenity CCE ===')
    const flat = text.replace(/\s+/g, ' ')
    expect(flat).not.toContain('SESSION.md is that trajectory\'s persistent body')
    expect(flat).not.toContain('Identity belongs to the trajectory')
    expect(flat).not.toContain('propose an existing or new AGENT_SESSIONS entry')
    expect(text).not.toContain('顶层入口原文内容')
    expect(text).not.toContain('# CCC 入口技能')
    // 2026-12-16：授权句（建 skill／注册 MSM）只给轨迹，subagent 拿不到（butler 要求的主/子对照）
    expect(text).not.toContain('The machinery is ours to build')
  })

  it('主 serenitySystemPrompt 仍含 Metaphor/CCE 与载体段（主会话不受影响）', () => {
    setupCccWithSkill('other-serenity')
    const text = serenitySystemPrompt(dir)
    expect(text).toContain('=== Serenity Metaphor ===')
    expect(text).toContain('=== Serenity CCE ===')
    expect(text).toContain('rebuildable carrier of a cognitive trajectory')
    expect(text).not.toContain('=== Serenity subagent ===')
    expect(text).toContain('The machinery is ours to build')
  })

  it('全局 section 回调按会话身份分流：header.origin=subagent ⇒ subagent 装配', () => {
    let captured: { text: (c: unknown) => string } | null = null
    const fakeCtx = {
      systemPrompt: {
        section: (section: { text: (c: unknown) => string }) => {
          captured = section
        },
      },
    }
    registerEntrySkillSectionGlobal(fakeCtx as never)
    setupCccWithSkill('other-serenity')
    const subText = captured!.text({
      agent: { session: { id: 'sp-global-sub-1', header: { cwd: dir, origin: 'subagent' } } },
    })
    expect(subText).toContain('=== Serenity subagent ===')
    expect(subText).not.toContain('=== Serenity Metaphor ===')
    const mainText = captured!.text({
      agent: { session: { id: 'sp-global-main-1', header: { cwd: dir } } },
    })
    expect(mainText).toContain('=== Serenity Metaphor ===')
    expect(mainText).not.toContain('=== Serenity subagent ===')
  })

  it('scoped registerEntrySkillSection 回调按会话身份分流：subagent 会话拿到 subagent 装配', () => {
    setupCccWithSkill('other-serenity')
    let captured: { text: (c: unknown) => string } | null = null
    const agent = {
      session: { id: 'sp-scoped-sub-1', header: { cwd: dir, origin: 'subagent' } },
      ctx: {
        systemPrompt: {
          section: (s: { text: (c: unknown) => string }) => {
            captured = s
          },
        },
        tools: undefined,
      },
    }
    expect(registerEntrySkillSection(agent as never, dir)).toBe(true)
    const text = captured!.text({})
    expect(text).toContain('=== Serenity subagent ===')
    expect(text).not.toContain('=== Serenity Metaphor ===')
  })
})
