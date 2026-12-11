import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  findSerenityRoot,
  findGitRoot,
  classifyPath,
  resolveInside,
  pathInside,
  loadSerenityConfig,
  isSafeModeOn,
  readBlacklist,
  matchBlacklist,
  isWriteTool,
} from '../src/kernel/ccc.js'
import { makeTempCcc, type TempDir } from './helpers/temp-dir.js'
import { writeSerenityConfig, writeLegacySerenityConfig, writeSafeModeOn } from './helpers/ccc-fixture.js'

// 🔴 2026-12-11：造世界改用共享夹具（原先是本文件手写的 mkdtemp + .serenity + rmSync 三件套）。
//    判据一个字未改 —— 换的只是"怎么造世界"。
let t: TempDir
let dir: string

beforeEach(() => {
  t = makeTempCcc('hooks-ccc-')
  dir = t.path
})

afterEach(() => {
  t.cleanup()
})

describe('ccc: P1/P2/P3', () => {
  it('findSerenityRoot 上溯', () => {
    const nested = join(dir, 'a', 'b')
    mkdirSync(nested, { recursive: true })
    expect(findSerenityRoot(nested)).toBe(dir)
    expect(findSerenityRoot('/tmp')).toBeNull()
  })

  it('findGitRoot', () => {
    expect(findGitRoot(dir)).toBeNull()
    mkdirSync(join(dir, '.git'))
    expect(findGitRoot(dir)).toBe(dir)
  })

  it('classifyPath 三分', () => {
    expect(classifyPath(join(dir, 'a.md'), dir)).toBe('inside')
    expect(classifyPath('/tmp/x', dir)).toBe('outside')
    expect(classifyPath(dir, dir)).toBe('same')
  })

  it('pathInside 前缀判定：兄弟目录不误判', () => {
    // root = /tmp/x/ccc-root，兄弟 /tmp/x/ccc-root2 必须 outside
    const rootAbs = join(tmpdir(), 'ccc-root')
    expect(pathInside(rootAbs, join(rootAbs, 'a', 'b.md'))).toBe(true)
    expect(pathInside(rootAbs, join(rootAbs, 'a.md'))).toBe(true)
    expect(pathInside(rootAbs, join(tmpdir(), 'ccc-root2', 'x.md'))).toBe(false)
    expect(pathInside(rootAbs, join(tmpdir(), 'other', 'x.md'))).toBe(false)
  })

  it('pathInside 跨盘符绝对路径逃逸被阻断（Windows 兼容审计问题 1）', () => {
    // 跨盘：root 在 D:\project\home，target 在 C:\Windows —— 前缀天然不匹配 → outside
    expect(pathInside('D:\\project\\home', 'C:\\Windows', true)).toBe(false)
    expect(pathInside('D:\\project\\home', 'C:\\Windows', false)).toBe(false)
    // 同盘正常 inside
    expect(pathInside('D:\\project\\home', 'D:\\project\\home\\AGENT_SESSIONS', true)).toBe(true)
  })

  it('pathInside Windows 大小写不敏感（caseInsensitive=true 不误拦）', () => {
    expect(pathInside('D:\\project\\home', 'D:\\PROJECT\\HOME\\x.md', true)).toBe(true)
    expect(pathInside('D:\\project\\home', 'D:\\project\\home\\x.md', false)).toBe(true)
    // 区分大小写模式（linux）下不同大小写算 outside（平台行为差异）
    expect(pathInside('D:\\project\\home', 'D:\\PROJECT\\HOME\\x.md', false)).toBe(false)
  })

  it('resolveInside 阻断跨盘绝对路径逃逸（classifyPath 修复联动）', () => {
    // 真实调用：linux 上 resolve('C:\\Windows') = 工作目录下的字面量，不构成跨盘；
    // 该用例验证 resolveInside 对"越出根之外"的统一阻断（相对 .. + 绝对路径）
    expect(() => resolveInside(dir, '../x')).toThrow(/Path escape blocked/)
    expect(() => resolveInside(dir, join(dir, '..', 'outside'))).toThrow(/Path escape blocked/)
  })
})

describe('ccc: 配置', () => {
  it('loadSerenityConfig 读取 .opencode/serenity.json（历史兼容，规范位置）', () => {
    writeSerenityConfig(t, { sessionKeeper: { threshold: 100 } })
    expect(loadSerenityConfig(dir).sessionKeeper?.threshold).toBe(100)
  })

  it('.dsh/serenity.json 仅作回退（.opencode 优先）', () => {
    writeSerenityConfig(t, { sessionKeeper: { threshold: 11 } })
    writeLegacySerenityConfig(t, { sessionKeeper: { threshold: 22 } })
    // .opencode 优先
    expect(loadSerenityConfig(dir).sessionKeeper?.threshold).toBe(11)
  })

  // 🔴 2026-10-28（cheap-worker 下线）：原两条 `readCheapWorkerConfig` 用例已**整段删除** ——
  //    读取器本身不存在了，留着这两条只能是"调一个不存在的函数"（第一版的形态）或
  //    假绿（把断言改成 `toBeUndefined()`）。两者都不如直接删。
  //    ⇒ 白名单这件事现在**没有载体**：`model` 的合法性由 `trajectory/model-runtime.ts`
  //      在运行时判（宿主报非法 ⇒ 不切 ＋ 响亮告警），它有自己的测试。

  it('无配置返回空对象', () => {
    expect(loadSerenityConfig(dir)).toEqual({})
  })
})

describe('ccc: 安全模式', () => {
  it('标记文件控制 isSafeModeOn', () => {
    expect(isSafeModeOn(dir)).toBe(false)
    writeSafeModeOn(t)
    expect(isSafeModeOn(dir)).toBe(true)
  })

  it('readBlacklist + matchBlacklist（前缀/regex）', () => {
    writeSerenityConfig(t, { safeMode: { blacklist: ['.secrets/', 'regex:\\.env$'] } })
    const rules = readBlacklist(dir)
    // 对齐 osp：匹配返回条目对象（{pattern} / {pattern, message}）
    expect(matchBlacklist('.secrets/x', rules)).toEqual({ pattern: '.secrets/' })
    expect(matchBlacklist('a/.env', rules)).toEqual({ pattern: 'regex:\\.env$' })
    expect(matchBlacklist('docs/a.md', rules)).toBeNull()
  })

  it('isWriteTool', () => {
    expect(isWriteTool('bash')).toBe(true)
    expect(isWriteTool('write')).toBe(true)
    expect(isWriteTool('read')).toBe(false)
  })
})
