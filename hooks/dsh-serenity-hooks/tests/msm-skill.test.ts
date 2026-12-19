/*
 * msm-skill.test.ts — MSM × Skill 绑定的纯判定层（2026-12-01，owner 令）
 *
 * 判据来源：proposals/2026-12-01T0030-a3f1-msm-skill-executable-spec.md §6（C1~C11）
 *
 * 🔴 本文件存在的理由：这件事的失效形态全都**没有信号** ——
 *   提醒多一句、少一句、去重错、面 A 截断了描述，界面上都看不出来。
 *   ⇒ 判别点必须在这里钉死，且每条都要能被"故意弄坏"验出红。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  MSM_INDEX_HEADING,
  MSM_SKILL_NOTICE_HEADING,
  hasSkillNotice,
  isRenderableName,
  msmIndexSection,
  msmSkillNotice,
  msmsOfSkill,
  skillMsmNotice,
  skillNoticeMarker,
  type TextCarrier,
} from '../src/trajectory/msm-skill.js'
import type { MsmEntry } from '../src/tools/msm/service.js'

const SRC = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'src', 'trajectory', 'msm-skill.ts')

const e = (name: string, skill?: string, extra: Partial<MsmEntry> = {}): MsmEntry => ({
  name,
  path: `.opencode/skills/${skill ?? 'x'}/scripts/${name}.ts`,
  skill,
  category: 'mech',
  description: `${name} 的完整描述（注册表原文，很长很长，用来验证"不许摘要化"这一格）`,
  ...extra,
})

/** 造一条"含某段文本"的上下文消息（模拟 deriveMessages() 的形状） */
const msg = (text: string): TextCarrier => ({ content: [{ type: 'text', text }] })

describe('msmsOfSkill：按 skill 取，且**稳定排序**（C11 / S↑）', () => {
  const entries = [e('zeta', 'home-network'), e('alpha', 'home-network'), e('other', 'home-media')]

  it('C11 只取该 skill 的，且按名字排序（⛔ 依赖 Map 迭代序）', () => {
    expect(msmsOfSkill(entries, 'home-network').map((x) => x.name)).toEqual(['alpha', 'zeta'])
  })

  it('C11b 同输入两次调用逐字相同（顺序不随调用次数漂移）', () => {
    const a = msmsOfSkill(entries, 'home-network').map((x) => x.name).join(',')
    const b = msmsOfSkill([...entries].reverse(), 'home-network').map((x) => x.name).join(',')
    expect(a).toBe(b)
  })

  it('无该 skill ⇒ 空数组（不是 undefined）', () => {
    expect(msmsOfSkill(entries, 'nope')).toEqual([])
  })
})

describe('面 B：msmSkillNotice —— 三种不该追加的情形', () => {
  const always = ['home-serenity']

  it('正常：非 always-loaded 的 skill ⇒ 出现领域关系标题 ＋ 标记', () => {
    const s = msmSkillNotice(e('ssh-connect', 'home-network'), always)
    expect(s).toContain(MSM_SKILL_NOTICE_HEADING)
    expect(s).toContain('home-network')
    expect(s).toContain(skillNoticeMarker('home-network'))
  })

  it('C2 🔴 always-loaded 的 skill ⇒ 不追加（面 A 已给全描述，再提醒是重复同一事实）', () => {
    expect(msmSkillNotice(e('housekeeper', 'home-serenity'), always)).toBe('')
  })

  it('C6 `skill` 为空 ⇒ 不追加（未绑定 skill 的 MSM）', () => {
    expect(msmSkillNotice(e('loose', undefined), always)).toBe('')
    expect(msmSkillNotice(e('blank', '   '), always)).toBe('')
  })

  it('skill 名含换行/控制字符 ⇒ 不追加（防伪造结构）', () => {
    expect(msmSkillNotice(e('x', 'bad\nskill'), always)).toBe('')
    expect(msmSkillNotice(e('x', 'a b'), always)).toBe('')
  })
})

describe('🔴 面 B 去重判定：只读上下文（INV-1），且两个方向都要验', () => {
  const skill = 'home-network'

  it('C4 正控：上下文里**没有**标记 ⇒ hasSkillNotice = false（⇒ 调用方会追加）', () => {
    expect(hasSkillNotice([msg('随便一段别的话')], skill)).toBe(false)
  })

  it('C4 负控：上下文里**有**标记 ⇒ true（⇒ 调用方不再追加）', () => {
    expect(hasSkillNotice([msg(`前面的话\n${skillNoticeMarker(skill)}`)], skill)).toBe(true)
  })

  it('C4b 标记在**任意一条消息**里都算（不是只看最后一条）', () => {
    const ctx = [msg('第一轮'), msg(skillNoticeMarker(skill)), msg('第三轮')]
    expect(hasSkillNotice(ctx, skill)).toBe(true)
  })

  it('C4c 别的 skill 的标记**不**能顶替（标记必须按 skill 精确匹配）', () => {
    expect(hasSkillNotice([msg(skillNoticeMarker('home-media'))], skill)).toBe(false)
  })

  it('空上下文 ⇒ false（不抛）', () => {
    expect(hasSkillNotice([], skill)).toBe(false)
    expect(hasSkillNotice([{ content: [] }], skill)).toBe(false)
    expect(hasSkillNotice([{}], skill)).toBe(false)
  })
})

describe('面 C：skillMsmNotice —— 不去重（C5）', () => {
  const entries = [e('a-msm', 'sk'), e('b-msm', 'sk')]

  it('列名字 ＋ 一行摘要 ＋ 总数', () => {
    const s = skillMsmNotice(entries, 'sk')
    expect(s).toContain('a-msm')
    expect(s).toContain('b-msm')
    expect(s).toContain('共 2 个')
  })

  it('🔴 用法提示指向当前 serenity_bash 命令（禁止旧 msm(...inspect=true) 写法）', () => {
    const s = skillMsmNotice(entries, 'sk')
    expect(s).toContain('serenity_bash')
    expect(s).toContain('msm --help <name>')
    expect(s).not.toContain('inspect=true')
    expect(s).not.toContain('msm("<name>"')
  })

  it('C5 连续调用两次，两次都非空（**没有去重**）', () => {
    expect(skillMsmNotice(entries, 'sk')).not.toBe('')
    expect(skillMsmNotice(entries, 'sk')).not.toBe('')
  })

  it('⚠️ 文案必须自己站得住：⛔ 不写"如上表所示"这类依赖紧邻性的措辞', () => {
    const s = skillMsmNotice(entries, 'sk')
    for (const bad of ['如上', '上表', '上述清单', 'following table', 'above']) {
      expect(s).not.toContain(bad)
    }
  })

  it('该 skill 无 MSM ⇒ 空串', () => {
    expect(skillMsmNotice(entries, 'nope')).toBe('')
  })
})

describe('🔴 面 A：msmIndexSection —— 全描述（R10），且不许被摘要化（C9）', () => {
  const long = '这是一条非常长的注册表描述。'.repeat(20)
  const entries = [
    e('ssh-connect', 'home-serenity', { description: long, flags: [{ name: 'json', type: 'boolean' } as never] }),
    e('net-msm', 'home-network', { description: '不该出现在 A 面' }),
    e('picked', 'home-serenity', { description: '第二个 always-loaded 条目' }),
  ]
  const always = ['home-serenity']

  it('C9a **只**渲染 always-loaded 的条目（非 always 的一条都不许出现）', () => {
    const s = msmIndexSection(entries, always)
    expect(s).toContain('ssh-connect')
    expect(s).toContain('picked')
    expect(s).not.toContain('net-msm')
    expect(s).not.toContain('不该出现在 A 面')
  })

  it('C9b 🔴 `description` **逐字相等**（摘要化 ⇒ 红）— 它代替 list，截短就替代不了', () => {
    const s = msmIndexSection(entries, always)
    expect(s).toContain(long)
  })

  it('C9c 块标题在场，且标出每个 skill 的 MSM 数（R9 的治理读数）', () => {
    const s = msmIndexSection(entries, always)
    expect(s).toContain(MSM_INDEX_HEADING)
    expect(s).toContain('[home-serenity]  2 MSM')
  })

  it('C9d 集合相等 ＋ **数量哨兵**（防"两边同时抽空也是绿"）', () => {
    const s = msmIndexSection(entries, always)
    const names = ['ssh-connect', 'picked'].filter((n) => s.includes(n))
    expect(names.length).toBe(2)
    expect(entries.length).toBeGreaterThan(0)
  })

  it('alwaysLoaded 为空 ⇒ 空串（不渲染空标题）', () => {
    expect(msmIndexSection(entries, [])).toBe('')
  })

  it('alwaysLoaded 里的 skill 一个 MSM 都没有 ⇒ 空串（不渲染空块）', () => {
    expect(msmIndexSection(entries, ['no-such-skill'])).toBe('')
  })
})

describe('🔴 C7 / C10：源码级的**反向钉**（这两条挡的是"以后有人加回来"）', () => {
  const src = readFileSync(SRC, 'utf-8')

  it('C7 纯判定层**不许**有可变容器状态（去重只能有一个入口）', () => {
    // 允许出现在注释里（本文件的注释大量讨论"为什么不许缓存"）⇒ 只看**代码行**
    const code = src
      .split('\n')
      .filter((l) => {
        const t = l.trim()
        return !(t.startsWith('*') || t.startsWith('//') || t.startsWith('/*'))
      })
      .join('\n')
    for (const banned of ['new Set(', 'new Map(', 'let cached', 'let memo']) {
      expect(code, `纯判定层出现了状态：${banned}`).not.toContain(banned)
    }
  })

  it('C10 面 A **不 spawn**：本文件不 import 任何 runMsm*', () => {
    expect(src).not.toMatch(/runMsm/)
    expect(src).not.toMatch(/child_process|execFile|spawn\(/)
  })
})

/**
 * 🔴 C7 的**第二个靶子**：面 C 的缝（`seams/msm-skill-notice.ts`）。
 *
 * 只看 `msm-skill.ts` 是不够的 —— 面 C 的"不去重"是在**缝**里实现的，
 * 而想去重的人最可能改的地方正是那里（"第二次就别再说了吧"听起来像个优化）。
 * ⇒ 同一个判据必须扫两个文件；否则这道反向钉只挡住了半个入口。
 */
describe('🔴 C7 扩展到面 C 的缝（同一个坑的另一个入口）', () => {
  // ⚠️ 必须用 `fileURLToPath`（与上方 `SRC` 同款）—— 用 `URL.pathname` 在含非 ASCII
  //    或需要转义的路径上会给出错误的串，而 `readFileSync` 失败会被 catch 成"读到空串"⇒ 判据恒绿。
  const seamPath = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'src', 'seams', 'msm-skill-notice.ts')
  const seamSrc = readFileSync(seamPath, 'utf-8')
  // 自证：真的读到了那个文件（判据 ⑮：零命中的绿不算证据）
  if (seamSrc.length < 1000) throw new Error(`没读到 seam 源码（len=${seamSrc.length}）⇒ 判据会在空集上空转`)
  it('自证：读到的确实是面 C 的缝（路径 + 关键词）', () => {
    expect(seamPath).toContain('msm-skill-notice.ts')
    expect(seamSrc).toContain('registerSkillMsmNotice')
    expect(seamSrc).toContain('skillMsmNotice')
  })
  /**
   * 剥掉**注释行及其行尾注释**（本文件的注释大量讨论"为什么不去重"）。
   *
   * 🔴 第一版只按"行首是否 `*`／`//`"整行丢弃 —— 那会把
   *    `const noticed = new Map() // 说明` 这种**带行尾注释的真代码整行剜掉**，
   *    于是变异检验下它照样绿（实测撞到：塞了 `new Map()` 仍 42 绿）。
   *    ⇒ 判据：剥注释必须**按位置剔**，⛔ 不能按行首字符整行丢。
   */
  const codeOnly = (s: string): string => s
    .split('\n')
    // 整行注释 / 块注释续行 ⇒ 丢整行
    .filter((l) => {
      const t = l.trim()
      return !(t.startsWith('*') || t.startsWith('//') || t.startsWith('/*'))
    })
    // 行尾注释 ⇒ 只剔掉 `//` 之后的部分（保留它前面的真代码）
    .map((l) => l.replace(/\s\/\/.*$/, ''))
    .join('\n')

  it('面 C 的缝**不许**持有可变容器状态（去重只能有一个入口，且不在面 C）', () => {
    const code = codeOnly(seamSrc)
    // 🔴 **必须用正则、⛔ 不能用字面量 `'new Map('`**：带类型参数的写法 `new Map<string, true>()`
    //    不含那个子串（实测：变异塞进真代码里而判据仍绿 —— 判据形态比坑窄，就被绕过了）。
    for (const banned of [/new\s+(Set|Map)\s*[<(]/, /\blet\s+(cached|memo|seen)\b/]) {
      expect(banned.test(code), `面 C 的缝出现了状态：${banned}`).toBe(false)
    }
  })

  it('面 C 的缝**不许**判"提醒过没有"（那是面 B 的机制，面 C 刻意不用）', () => {
    expect(codeOnly(seamSrc)).not.toMatch(/hasSkillNotice|skillNoticeMarker/)
  })
})

describe('isRenderableName：名字进正文前的守门', () => {
  it('常规 skill 名通过', () => {
    expect(isRenderableName('home-network')).toBe(true)
    expect(isRenderableName('photo-person')).toBe(true)
  })

  it('空／超长／含空格／含换行／含中文一律拒绝（⛔ 会伪造结构）', () => {
    for (const bad of ['', 'a'.repeat(200), 'a b', 'a\nb', '网络', '../etc']) {
      expect(isRenderableName(bad), `"${bad}" 不该通过`).toBe(false)
    }
  })
})
