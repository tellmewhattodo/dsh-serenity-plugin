/**
 * tests/helpers/temp-dir.ts — 临时目录夹具：**造 / 用 / 收**的唯一入口
 *
 * ## 为什么存在（实测底数，2026-12-11）
 *
 * 四个只读探针量出：267 个测试文件里，**141 个各自写了一整套**
 * 「`mkdtempSync` → 造目录结构 → `rmSync` 清理」（`mkdtempSync(join(tmpdir(), …))`
 * 在 tests/ 下实测 **213 处命中**），而引用 `helpers/` 的只有 **23 个（复用率 8.7%）**。
 * 每断言 852 B 里，钩子只占 2.3%、import 0.6%，其余大头正是这套"造世界"的散文。
 *
 * ## 它解决什么（不只是少写几行）
 *
 * 手写 `mkdtemp → rm` 有**三种真实会坏**的形态，写一次就错一次：
 *  ① **`rmSync` 写在 `afterEach` 之外** ⇒ 用例中途失败就漏清理，临时目录堆积；
 *  ② **`force: true` 漏写** ⇒ 目录已不存在时 `rmSync` 抛错，把一条通过的用例变成红；
 *  ③ **前缀没写** ⇒ 出问题时在 `/tmp` 里认不出是谁造的。
 * ⇒ 本模块把三条一起封住，调用方只表达**意图**（"给我一个临时 CCC 根"）。
 *
 * ## 🔴 诚实边界
 *
 * 本模块**不**替你隔离 `process.env`（那是 `env-isolation.ts` 的事），
 * 也**不**自动注册到任何钩子上 —— 它返回的 `TempDir` 必须显式 `cleanup()`。
 * 用 `withTempDir()` / `withTempCcc()` 则由它负责收尾（**推荐**，见下）。
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

export interface TempDir {
  /** 绝对路径（已存在） */
  readonly path: string
  /** 根下的绝对路径（不创建） */
  join: (...segments: string[]) => string
  /** 建目录（recursive）+ 返回绝对路径 */
  mkdir: (rel: string) => string
  /** 写文件（自动建父目录）+ 返回绝对路径 */
  write: (rel: string, content: string) => string
  /** 写 JSON（自动建父目录）+ 返回绝对路径 */
  writeJSON: (rel: string, value: unknown) => string
  /** 删除整棵目录。**幂等**：已不存在也不抛。 */
  cleanup: () => void
}

function makeAt(path: string): TempDir {
  const at = (...segments: string[]): string => join(path, ...segments)
  return {
    path,
    join: at,
    mkdir(rel) {
      const p = at(rel)
      mkdirSync(p, { recursive: true })
      return p
    },
    write(rel, content) {
      const p = at(rel)
      mkdirSync(join(p, '..'), { recursive: true })
      writeFileSync(p, content, 'utf-8')
      return p
    },
    writeJSON(rel, value) {
      return this.write(rel, JSON.stringify(value))
    },
    cleanup() {
      rmSync(path, { recursive: true, force: true })
    },
  }
}

/**
 * 造一个临时目录。**调用方负责 `cleanup()`** —— 除非你用 `withTempDir()`。
 *
 * @param prefix `/tmp` 里的可辨识前缀（**必填且非空**，否则出问题时认不出源头）
 */
export function makeTempDir(prefix: string): TempDir {
  if (!prefix) throw new Error('makeTempDir: prefix 不能为空（否则临时目录无法归因）')
  return makeAt(mkdtempSync(join(tmpdir(), prefix)))
}

/**
 * 在一个临时目录里跑 `fn`，**无论成功失败都清理**。
 *
 * 这是推荐形态：把"清理"从人的注意力里拿掉，`afterEach` 忘写也不会漏。
 *
 * @example
 * it('…', async () => {
 *   await withTempDir('ccc-', async (t) => {
 *     t.write('.serenity', 'x')
 *     expect(findSerenityRoot(t.path)).toBe(t.path)
 *   })
 * })
 */
export async function withTempDir<T>(prefix: string, fn: (t: TempDir) => T | Promise<T>): Promise<T> {
  const t = makeTempDir(prefix)
  try {
    return await fn(t)
  } finally {
    t.cleanup()
  }
}

/**
 * 造一个**合法的 CCC 根**：空目录 ＋ `.serenity` 标记（P1）。
 *
 * 为什么单独有一个：`findSerenityRoot()` 判的是**标记文件**是否存在，
 * 而 141 个文件里绝大多数第一步都是"`mkdtemp` 之后立刻 `writeFileSync('.serenity')`"。
 * 把这一步收进来，顺带保证**永远不会造出一个"看起来像 CCC 但不是"的目录**。
 *
 * @param prefix 前缀；缺省 `ccc-`
 * @param marker `.serenity` 的内容（多数用例不关心，缺省 `'test'`）
 */
export function makeTempCcc(prefix = 'ccc-', marker = 'test'): TempDir {
  const t = makeTempDir(prefix)
  t.write('.serenity', marker)
  return t
}

/** `makeTempCcc` 的自动清理版（推荐） */
export async function withTempCcc<T>(
  fn: (t: TempDir) => T | Promise<T>,
  prefix = 'ccc-',
  marker = 'test',
): Promise<T> {
  const t = makeTempCcc(prefix, marker)
  try {
    return await fn(t)
  } finally {
    t.cleanup()
  }
}
