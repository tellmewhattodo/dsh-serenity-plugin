/**
 * test-hygiene.test.ts — 测试面工程化的**机械门禁**
 *
 * ## 为什么要有这个文件（这是本轮治理的落点）
 *
 * 2026-12-11 实测：267 个测试文件里 **141 个各自手写** `mkdtemp → 造世界 → rmSync`，
 * 而 `tests/helpers/` 的复用率只有 **8.7%**。手工迁移之后若**没有机制阻止下一个人再手写一遍**，
 * 三个月后原地复活。⇒ 本文件把"新代码必须用共享夹具"变成**机械事实**。
 *
 * ## 🔴 判据形态：**基线快照**，不是手抄清单
 *
 * 第一版我把 141 个文件名手抄进源码 —— **当场被自己的门禁抓出三个错**
 * （`ost-alignment` 拼错、`weixin-send-endpoint` 根本没用 mkdtemp、`host/access` 重复登记）。
 * 那次翻车本身就证明：**手抄的豁免面一定会漂**。
 *
 * 现在改为：基线 = `tests/test-hygiene-baseline.json`（由脚本生成，⛔ 不手写）。
 * 判据三条：
 *   ① 不在基线里的文件 ⇒ **不得**手写 `mkdtempSync`（新增一律挡）；
 *   ② 基线里的文件若**已不再手写** ⇒ **红**，要求从基线删掉（清单只减不增）；
 *   ③ 基线里的文件必须真实存在（防豁免面虚胖）。
 *
 * ## ⚠️ 诚实边界
 *
 * 只看 `mkdtempSync` 这一个动作。`writeFileSync` / `mkdirSync` 这类"往世界里填东西"的散写
 * **不在此列** —— 造一个特定形状的坏文件常常正是判据本身，强行抽象是过度设计。
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const TESTS_DIR = dirname(fileURLToPath(import.meta.url))
const BASELINE_PATH = join(TESTS_DIR, 'test-hygiene-baseline.json')

/** 基线：`{ generatedAt, files: string[] }` —— 由维护脚本写入，⛔ 不手改（手改会被第 ③ 条抓） */
interface Baseline { generatedAt: string; note?: string; files: string[] }
const BASELINE: Baseline = JSON.parse(readFileSync(BASELINE_PATH, 'utf-8'))
const LEGACY = new Set(BASELINE.files)

function walk(dir: string): string[] {
  const out: string[] = []
  for (const e of readdirSync(dir)) {
    const full = join(dir, e)
    if (statSync(full).isDirectory()) out.push(...walk(full))
    else if (e.endsWith('.test.ts')) out.push(full)
  }
  return out
}

const FILES = walk(TESTS_DIR).map((f) => relative(TESTS_DIR, f).split('\\').join('/')).sort()

/** 判一个文件是否"自己造临时根"（剥注释后再判 —— 本仓有"注释也算命中"的踩坑史） */
function handRollsTempRoot(rel: string): boolean {
  const src = readFileSync(join(TESTS_DIR, rel), 'utf-8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
  return /\bmkdtempSync\s*\(/.test(src)
}

describe('测试卫生：新文件不得自己造临时根（共享夹具是唯一入口）', () => {
  it('🔴 扫描域自证（防"扫了零个文件 ⇒ 永远绿"）：真扫到了大量测试文件，且读数器有判别力', () => {
    expect(FILES.length).toBeGreaterThan(200)
    // 正控：某些文件**确实**手写（证明判据抓得住真东西）
    const handRolled = FILES.filter((f) => handRollsTempRoot(f))
    expect(handRolled.length).toBeGreaterThan(50)
    // 负控：已迁移的两个文件不再命中
    expect(handRollsTempRoot('ccc.test.ts')).toBe(false)
    expect(handRollsTempRoot('skills-discovery.test.ts')).toBe(false)
  })

  it('🔴 不在基线里的文件 ⇒ 一律不得手写 mkdtempSync（新增代码走共享夹具）', () => {
    const offences = FILES.filter((f) => !LEGACY.has(f) && handRollsTempRoot(f))
    for (const f of offences) {
      expect(`${f} 自己造临时根（请改用 tests/helpers/temp-dir.ts 的 makeTempCcc / withTempDir）`).toBe('via helpers')
    }
    expect(offences).toEqual([])
  })

  it('🔴 基线只减不增：已迁移干净的文件必须从基线里删掉（否则清单永不清）', () => {
    const stale = BASELINE.files.filter((f) => FILES.includes(f) && !handRollsTempRoot(f))
    for (const f of stale) {
      expect(`${f} 已不再手写 mkdtemp，请从 test-hygiene-baseline.json 里删掉它`).toBe('removed')
    }
    expect(stale).toEqual([])
  })

  it('基线里的文件都真实存在（防豁免面虚胖）', () => {
    const missing = BASELINE.files.filter((f) => !FILES.includes(f))
    for (const f of missing) {
      expect(`基线里的 ${f} 不存在（基线已漂）`).toBe('real file')
    }
    expect(missing).toEqual([])
  })

  it('基线规模单调可见：当前还剩多少个待迁', () => {
    // 这条不是判据而是一个**读数**（写成断言是为了让它出现在每一轮 CI 输出里）
    expect(BASELINE.files.length).toBeLessThanOrEqual(200)
  })
})
