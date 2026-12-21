import { describe, expect, it } from 'vitest'
import { commandLinesOfInput, splitCommandLines } from '../../../src/tools/serenity-bash/commands-input.js'

describe('serenity-bash commands 字符串拆分', () => {
  it('单行返回一条（两端空白 trim）', () => {
    expect(splitCommandLines('  ls  ')).toEqual(['ls'])
  })

  it('换行拆多条；空行与空白行忽略；CRLF/CR 归一', () => {
    expect(splitCommandLines('ls\n\ninfo a.md\n  \n')).toEqual(['ls', 'info a.md'])
    expect(splitCommandLines('ls\r\ntree')).toEqual(['ls', 'tree'])
    expect(splitCommandLines('ls\rtree')).toEqual(['ls', 'tree'])
  })

  it('空串/全空白 ⇒ []', () => {
    expect(splitCommandLines('')).toEqual([])
    expect(splitCommandLines(' \n\t\n ')).toEqual([])
  })

  it('引号内空格不拆（一行即一条命令）', () => {
    expect(splitCommandLines('read "a b.md"\ngrep \'a b\' x')).toEqual(['read "a b.md"', "grep 'a b' x"])
  })

  it('commandLinesOfInput：string 与旧数组都接受；其它 ⇒ []', () => {
    expect(commandLinesOfInput('ls\ntree')).toEqual(['ls', 'tree'])
    expect(commandLinesOfInput(['ls', ' tree '])).toEqual(['ls', 'tree'])
    expect(commandLinesOfInput(undefined)).toEqual([])
    expect(commandLinesOfInput(42)).toEqual([])
  })
})
