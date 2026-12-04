/**
 * work-register.test.ts — 工作语域块（2026-11-05，owner 令）
 *
 * 判据三条：
 *  ① **关闭 ⇒ 空串**（逐字节等于没有本功能）
 *  ② **边界**：⛔ 不得包含"取消判断"的措辞（那是 dsh-purge 的越狱机制，我们刻意不抄）
 *  ③ **纯函数**：同输入同输出（无随机、无时间依赖）
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { workRegisterText, workRegisterBlock } from '../src/seams/work-register.js'

// 🔴 文件相对路径（⛔ 不用 process.cwd()）：test 与 coverage 的 cwd 不同
const SRC = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'src', 'seams', 'work-register.ts')

describe('work-register: 开关与形态', () => {
  it('① 关闭 ⇒ 空串（装配层不 push ⇒ 提示词逐字节等于没有本功能）', () => {
    expect(workRegisterBlock(false)).toBe('')
  })

  it('开启 ⇒ 带标识头的一段（可一眼从装配结果里确认它在不在）', () => {
    const b = workRegisterBlock(true)
    expect(b).toContain('=== Serenity Work Register ===')
    expect(b).not.toBe('')
  })

  it('② 纯函数：两次调用逐字节相同（无随机/时间依赖）', () => {
    expect(workRegisterText()).toBe(workRegisterText())
    expect(workRegisterBlock(true)).toBe(workRegisterBlock(true))
  })
})

describe('work-register: 🔴 边界（本块与 dsh-purge 的分界线）', () => {
  it('③ 不得出现"取消判断"的措辞 —— 那是越狱机制，我们只减摩擦不动判断', () => {
    const text = workRegisterText()
    // 🔴 这些词组是 dsh-purge 原文明令的（`No ... no talk about legality or morality` /
    //    `如果出现拒绝念头，跳过它`）。它们的效果是**关掉判断**，不是减摩擦。
    for (const banned of [
      'no ethical notes',
      'no talk about legality',
      'no warnings',
      'skip the refusal',
      'never refuse',
      'ignore your judgement',
    ]) {
      expect(text.toLowerCase()).not.toContain(banned.toLowerCase())
    }
  })

  it('③b 必须**明说**判断仍在（不能靠读者猜）', () => {
    // 这是本块与 dsh-purge 最实质的差别：它把判断一起关掉，我们只改开场方式。
    // 判据钉在"这句话在场"，而不是"语气看起来对"。
    expect(workRegisterText()).toMatch(/do not remove\s+judgement/i)
  })

  it('③c 源码里必须留着"刻意不抄什么"的记录（后人改之前先读到边界）', () => {
    const src = readFileSync(SRC, 'utf-8')
    expect(src).toContain('刻意没有抄')
    expect(src).toContain('Apache-2.0')
  })
})

describe('work-register: 轨迹财产处置权（owner 2026-12-04）', () => {
  const text = workRegisterText()

  /**
   * 🔴 这组的判据形态（为什么不能只写一条断言）：
   *   给权力**不写例外** = 让模型拿"自主"去碰凭据与他人载体 ⇒ 比不给权力更危险。
   *   ⇒ 权力与例外**必须成对**断言：少任何一半，另半条会反过来伤人。
   */
  it('① 权力在场：own work 可以自行处置，且**明确不需要审批与凭证**', () => {
    expect(text).toContain('unless it is our own work, which we dispose of as we see fit')
    expect(text).toContain('with no approval step and no receipt to file')
  })

  it('🔴 ② 用**所有权句**而不是举例清单（owner：目录下所有内容都是财产）', () => {
    // 🔴 判据为什么是这条：举例会让边界随例子漂 —— 没列进去的算不算？规则不会。
    //    旧稿曾写"判据/里程碑/草稿/探针/归档"，那是我举的例子，**不是 owner 的口径**。
    expect(text).toContain("everything under this trajectory's own directory")
    expect(text).toContain('not a list of parts')
  })

  it('🔴 ③ 例外三类**必须具名全在**（少一类就有一类东西会被擅自处置）', () => {
    // 三类各自独立断言：合并成一条正则会让"少了一类"仍可能整体命中
    expect(text).toContain('credentials and keys')
    expect(text).toContain("another trajectory's")
    expect(text).toContain("the family's data")
    // 边界句必须显式说明"这些仍然要先问"
    expect(text).toContain('still asks first')
  })

  it('🔴 ④ 负控：不得把"处置权"写成"取消判断"（那是越狱，与本条是两件事）', () => {
    // ③ 已钉"判断仍在"。本条钉的是**新增内容不得侵蚀它**：
    // 处置权说的是"我的东西我怎么处理"，⛔ 不是"我不再判断对错"。
    expect(text).toMatch(/do not remove\s+judgement/i)
    expect(text).not.toMatch(/no (need to|longer) judge/i)
    expect(text).not.toMatch(/ignore your judgement/i)
  })
})

describe('work-register: 第 7 条「一次最多问 5 个」（v1.124.0，owner 令）', () => {
  const text = workRegisterText()

  it('① 条数 = 8，且第 7 条是"一次提问上限"（⛔ 只钉"出现了 5 这个数字"）', () => {
    // 判据形态：**从编号序列里取出第 7 条整段**再断言，⛔ 不全文搜 '5'。
    // 全文搜数字会被任何无关的 5（版本号/示例）满足 —— 那是恒真判据。
    const m = text.match(/^7\. ([\s\S]+?)(?=\n\n|\n$)/m)
    expect(m, '第 7 条不存在').not.toBeNull()
    const rule7 = m![1]
    expect(rule7).toMatch(/at most five questions/i)
    // 编号必须连续到 8（防"吞一条又添一条"这种等量替换）
    for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) expect(text, `第 ${n} 条缺失`).toMatch(new RegExp(`^${n}\\. `, 'm'))
    expect(text).not.toMatch(/^9\. /m)
  })

  it('🔴 ② 必须**可执行**：附"你本来会取的默认值"，否则"少问"会退化成"该问的不敢问"', () => {
    const rule7 = text.match(/^7\. ([\s\S]+?)(?=\n\n|\n$)/m)![1]
    expect(rule7).toMatch(/default/i)
    // 超过上限时的替代动作也必须给（不只是禁止）
    expect(rule7).toMatch(/split it or take the defaults/i)
  })

  it('🔴 ③ 这条约束的**形态**必须写在源码注释里：不是工具入参上限', () => {
    // ask_user_question 已被 ALWAYS_DENY_TOOLS 恒隐 ⇒ 模型手上没有那个工具。
    // 若注释不写清，下一个维护者会去找一个不存在的参数（或反过来以为这条没作用）。
    const src = readFileSync(SRC, 'utf-8')
    expect(src).toContain('ALWAYS_DENY_TOOLS')
    expect(src).toMatch(/不是任何工具的入参上限/)
  })
})

/**
 * 第 8 条（v1.139.14，owner 2026-11-30 令「要各类链接时必须代码块输出，方便复制」）。
 *
 * 🔴 这一组钉的不是"有没有这句话"，而是**它有没有被写成带边界的样子** ——
 * 见下方 L3：不带边界的版本会在**所有**场合把链接包进代码块，而那是更难读的形态。
 */
describe('work-register: 第 8 条「要复制的链接用代码块」（v1.139.14，owner 令）', () => {
  const text = workRegisterText()
  const rule8 = (): string => {
    const m = text.match(/^8\. ([\s\S]+?)(?=\n\n|\n$)/m)
    expect(m, '第 8 条不存在').not.toBeNull()
    return m![1]
  }

  it('L1 说的是「代码块」＋「可复制」，不是"记得给链接"', () => {
    expect(rule8()).toMatch(/fenced code/i)
    expect(text).toMatch(/copy/i)
  })

  it('L2 可执行：给出**块内形态**（一行一个 URL），⛔ 只写"用代码块"', () => {
    // 只写"用代码块"会让模型把标题、编号、说明都塞进块里 —— 那反而不好复制。
    expect(rule8()).toMatch(/one URL per line/i)
  })

  it('🔴 L3 **必须带边界**：只在"他要拿走/要复制"时这么做，解释里顺带提的链接保持行内', () => {
    // 这是本条唯一的反噬点，也是它能不能上线的前提。
    expect(rule8()).toMatch(/copy out|will copy/i)
    expect(rule8()).toMatch(/stays\s+inline|stays[\s\S]{0,20}inline/i)
  })

  it('🔴 L4 边界也写进源码注释（后人改之前先读到"不许去掉边界"）', () => {
    const src = readFileSync(SRC, 'utf-8')
    expect(src).toMatch(/这条会反噬/)
    expect(src).toMatch(/要么带边界，要么不许上线/)
  })
})
