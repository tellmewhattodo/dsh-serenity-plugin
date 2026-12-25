import { describe, it, expect } from 'vitest'
import { processFiles, type FileOutcome, type FileRef } from '../../../src/tools/serenity-bash/grep-js.js'
import type { GrepQuery, GrepState } from '../../../src/tools/serenity-bash/grep-types.js'

function makeQuery(): GrepQuery {
  return {
    patterns: ['alpha'], ignoreCase: false, fixed: false, word: false, lineRegexp: false,
    invert: false, count: false, filesWithMatches: false, filesWithoutMatch: false,
    onlyMatching: false, quiet: false, noFilename: false, maxCount: undefined,
    before: 0, after: 0, max: 200, text: false, binaryFiles: 'without-match', all: false,
    noMessages: false, includeRaw: [], excludeRaw: [], excludeDirRaw: [],
    include: [], exclude: [], excludeDir: [], testRegex: /alpha/, matchRegex: /alpha/g,
  }
}

function makeState(): GrepState {
  return {
    q: makeQuery(), lines: [], matchedAny: false, listedAny: false,
    truncated: false, stop: false, skippedUnreadable: 0,
  }
}

const files: readonly FileRef[] = [
  { abs: '/probe/0.txt', rel: '0.txt' },
  { abs: '/probe/1.txt', rel: '1.txt' },
]

const hit = (rel: string): FileOutcome => ({ lines: [`${rel}:1: alpha`], matched: true, listed: false, skipped: false })

describe('grep processFiles：并发 promise 从创建起就有人接收拒绝', () => {
  it('队首未落地时非队首先拒绝 ⇒ 不产生 unhandledRejection；队首结果先提交，错误在它之后抛出', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => { unhandled.push(reason) }
    process.on('unhandledRejection', onUnhandled)
    try {
      let releaseHead: (() => void) | undefined
      const headGate = new Promise<void>((resolve) => { releaseHead = resolve })
      const worker = async (file: FileRef): Promise<FileOutcome> => {
        if (file.rel === '0.txt') {
          await headGate
          return hit('0.txt')
        }
        throw new Error('boom 1.txt')
      }
      const state = makeState()
      const pending = processFiles(files, state, undefined, { worker })
      // 给未被接收的拒绝一次触发 unhandledRejection 的机会
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(unhandled).toEqual([])
      releaseHead?.()
      await expect(pending).rejects.toThrow('boom 1.txt')
      expect(unhandled).toEqual([])
      expect(state.lines).toEqual(['0.txt:1: alpha'])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('队首先拒绝 ⇒ 错误直接抛出，其余在途文件的拒绝被收口（不逃逸成 unhandledRejection）', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => { unhandled.push(reason) }
    process.on('unhandledRejection', onUnhandled)
    try {
      const worker = async (file: FileRef): Promise<FileOutcome> => {
        if (file.rel === '0.txt') throw new Error('boom 0.txt')
        await new Promise((resolve) => setTimeout(resolve, 10))
        throw new Error('late 1.txt')
      }
      await expect(processFiles(files, makeState(), undefined, { worker })).rejects.toThrow('boom 0.txt')
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })
})
