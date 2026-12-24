import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { makeTempCcc, type TempDir } from '../../helpers/temp-dir.js'
import { runGrep } from '../../../src/tools/serenity-bash/grep-command.js'
import { runGlob } from '../../../src/tools/serenity-bash/host-commands.js'
import {
  SEARCH_TIMEOUT_EXIT_CODE,
  SEARCH_TIMEOUT_MS,
  SearchTimeoutError,
  assertNotAborted,
  createDeadline,
  isSearchCommand,
  searchTimeoutNote,
  startSearchBudget,
  withSearchBudget,
  withSearchDeadline,
} from '../../../src/tools/serenity-bash/search-timeout.js'
import { serenityBashHelpFor } from '../../../src/tools/serenity-bash/registry.js'
import { runCcFs, runCcFsAsync } from '../../../src/tools/fs/service.js'
import { runSerenityBash, runSerenityBashAsync } from '../../../src/tools/serenity-bash/service.js'

let tc: TempDir
let root: string

beforeEach(() => {
  tc = makeTempCcc('serenity-search-timeout-', 'home-serenity\n')
  root = tc.path
  tc.write('docs/a.txt', 'alpha one\n')
  tc.write('docs/b.txt', 'alpha two\n')
  tc.write('docs/sub/c.txt', 'alpha three\n')
})

afterEach(() => {
  tc.cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function env(exec: Record<string, unknown> = {}) {
  return { root, exec, ctx: {} } as never
}

function bashOpts() {
  return { root, safeModeOn: false, blacklist: [], trajectoryConstraint: null }
}

describe('search-timeout：预算与错误映射（纯单元）', () => {
  it('常数与受约束命令名单：只有查找类四条', () => {
    expect(SEARCH_TIMEOUT_MS).toBe(60_000)
    expect(SEARCH_TIMEOUT_EXIT_CODE).toBe(124)
    for (const name of ['grep', 'glob', 'find', 'tree']) expect(isSearchCommand(name)).toBe(true)
    for (const name of ['read', 'ls', 'rm', 'msm']) expect(isSearchCommand(name)).toBe(false)
    expect(searchTimeoutNote()).toContain('60s')
    expect(searchTimeoutNote()).toContain('124')
  })

  it('startSearchBudget：timeoutMs 0 立即到点；caller 取消不算超时', () => {
    const immediate = startSearchBudget('grep', { timeoutMs: 0 })
    expect(immediate.expired()).toBe(true)
    expect(immediate.signal.aborted).toBe(true)
    immediate.dispose()

    const caller = new AbortController()
    const budget = startSearchBudget('glob', { caller: caller.signal })
    expect(budget.timeoutMs).toBe(SEARCH_TIMEOUT_MS)
    expect(budget.signal.aborted).toBe(false)
    expect(budget.expired()).toBe(false)
    caller.abort()
    expect(budget.signal.aborted).toBe(true)
    expect(budget.expired()).toBe(false)
    budget.dispose()
  })

  it('withSearchBudget：到点 ⇒ SearchTimeoutError；caller 取消 ⇒ <cmd>: aborted；别的错误原样透传', async () => {
    await expect(withSearchBudget('grep', { timeoutMs: 0 }, async (signal) => {
      assertNotAborted('grep', signal)
      return 'never'
    })).rejects.toThrow(/TIMEOUT: grep exceeded /)

    const caller = new AbortController()
    caller.abort()
    await expect(withSearchBudget('tree', { caller: caller.signal }, async (signal) => {
      assertNotAborted('tree', signal)
    })).rejects.toThrow('tree: aborted')

    await expect(withSearchBudget('glob', {}, async () => {
      throw new Error('glob: something else')
    })).rejects.toThrow('glob: something else')
  })

  it('withSearchDeadline：墙钟到点 ⇒ SearchTimeoutError；未到点原样返回', () => {
    expect(withSearchDeadline('find', undefined, (stop) => {
      assertNotAborted('find', stop)
      return 'ok'
    })).toBe('ok')
    expect(() => withSearchDeadline('find', -1, (stop) => {
      assertNotAborted('find', stop)
      return 'never'
    })).toThrow(SearchTimeoutError)
    expect(createDeadline(-1).aborted).toBe(true)
    expect(createDeadline(SEARCH_TIMEOUT_MS).aborted).toBe(false)
  })
})

describe('四条查找命令到点即停（timeoutMs 注入）', () => {
  it('grep：JS 引擎与 rg 引擎在到点时都抛 SearchTimeoutError', async () => {
    await expect(runGrep({ pattern: 'alpha', path: 'docs' }, env(), { rgPath: null, timeoutMs: 0 }))
      .rejects.toThrow(/TIMEOUT: grep exceeded /)
    // 到点在起子进程之前就成立：固定入口路径也能证明 rg 分支被同一预算罩住
    await expect(runGrep({ pattern: 'alpha', path: 'docs' }, env(), { rgPath: '/nonexistent/rg', timeoutMs: 0 }))
      .rejects.toThrow(/TIMEOUT: grep exceeded /)
  })

  it('glob：globWalk 检查点在到点时抛 SearchTimeoutError', async () => {
    await expect(runGlob({ pattern: '**/*.txt', path: 'docs' }, env(), { timeoutMs: 0 }))
      .rejects.toThrow(/TIMEOUT: glob exceeded /)
  })

  it('find / tree（异步）：runCcFsAsync 到点抛 SearchTimeoutError', async () => {
    await expect(runCcFsAsync(root, { action: 'find', path: 'docs', pattern: '*.txt' }, { timeoutMs: 0 }))
      .rejects.toThrow(SearchTimeoutError)
    await expect(runCcFsAsync(root, { action: 'tree', path: 'docs' }, { timeoutMs: 0 }))
      .rejects.toThrow(SearchTimeoutError)
  })

  it('find / tree（同步）：runCcFs 到点抛 SearchTimeoutError', () => {
    expect(() => runCcFs(root, { action: 'find', path: 'docs', pattern: '*.txt' }, { timeoutMs: -1 }))
      .toThrow(/TIMEOUT: find exceeded/)
    expect(() => runCcFs(root, { action: 'tree', path: 'docs' }, { timeoutMs: -1 }))
      .toThrow(/TIMEOUT: tree exceeded/)
  })
})

describe('service 映射：TIMEOUT + exit 124，不返回残缺结果', () => {
  it('原生命令：runner 抛 SearchTimeoutError ⇒ exit 124 / TIMEOUT 文案 / stdout 空', async () => {
    const out = await runSerenityBashAsync(["grep 'alpha' docs"], bashOpts(), async () => {
      throw new SearchTimeoutError('grep')
    })
    expect(out.exitCode).toBe(SEARCH_TIMEOUT_EXIT_CODE)
    expect(out.stdout).toBe('')
    expect(out.stderr).toContain('TIMEOUT: grep exceeded 60s')
  })

  it('find（同步入口）：墙钟到点 ⇒ exit 124', () => {
    let clock = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => {
      clock += 40_000
      return clock
    })
    const out = runSerenityBash(["find docs -name '*.txt'"], bashOpts())
    expect(out.exitCode).toBe(SEARCH_TIMEOUT_EXIT_CODE)
    expect(out.stdout).toBe('')
    expect(out.stderr).toContain('TIMEOUT: find exceeded 60s')
  })

  it('tree（异步工具入口）：60s 预算到点 ⇒ exit 124', async () => {
    vi.useFakeTimers()
    const pending = runSerenityBashAsync(['tree docs'], bashOpts(), async () => 'ok')
    await vi.advanceTimersByTimeAsync(SEARCH_TIMEOUT_MS)
    const out = await pending
    expect(out.exitCode).toBe(SEARCH_TIMEOUT_EXIT_CODE)
    expect(out.stdout).toBe('')
    expect(out.stderr).toContain('TIMEOUT: tree exceeded 60s')
  })
})

describe('help <command>：查找命令带 60s 超时说明', () => {
  it('四条带说明，其他命令不带', () => {
    for (const name of ['grep', 'glob', 'find', 'tree']) {
      const text = serenityBashHelpFor(name)
      expect(text).toContain('60s')
      expect(text).toContain(String(SEARCH_TIMEOUT_EXIT_CODE))
    }
    expect(serenityBashHelpFor('read')).not.toContain('60s')
    expect(serenityBashHelpFor('ls')).not.toContain('TIMEOUT')
  })
})
