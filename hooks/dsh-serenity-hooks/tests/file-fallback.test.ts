import { describe, it, expect } from 'vitest'
import { claimPasteEvent, fileNoteTemplate, planPaste, type PasteEventLike } from '../src/client/file-fallback-api.js'

/** 构造剪贴板 item 桩（kind/type/getAsFile） */
function item(kind: string, type: string, file?: File): { kind: string; type: string; getAsFile: () => File | null } {
  return { kind, type, getAsFile: () => file ?? null }
}

function file(name: string, type: string): File {
  return new File(['x'], name, { type })
}

describe('file-fallback-api: fileNoteTemplate（draft 追加模板，随发送进消息）', () => {
  it('单文件：The user provided a file (path: ...)', () => {
    expect(fileNoteTemplate(['_tmp/files_from_user/a.pdf'])).toBe(
      'The user provided a file (path: _tmp/files_from_user/a.pdf)',
    )
  })

  it('多文件：每行一条路径', () => {
    const note = fileNoteTemplate(['_tmp/files_from_user/a.pdf', '_tmp/files_from_user/b.zip'])
    expect(note).toBe('The user provided 2 files:\n- _tmp/files_from_user/a.pdf\n- _tmp/files_from_user/b.zip')
  })
})

describe('file-fallback-api: planPaste（只落非图片文件；图片走 DSH 原生）', () => {
  const img = file('a.png', 'image/png')
  const pdf = file('b.pdf', 'application/pdf')

  it('图片 → 不拦、不落盘（交还 DSH 原生图片链路）', () => {
    const plan = planPaste([item('file', 'image/png', img)], '')
    expect(plan).toEqual({ preventDefault: false, files: [] })
    const withText = planPaste([item('file', 'image/png', img)], 'hi')
    expect(withText).toEqual({ preventDefault: false, files: [] })
  })

  it('图片 + 非图片文件 → 只落非图片文件、不拦截（DSH 处理图片）', () => {
    const plan = planPaste([item('file', 'image/png', img), item('file', 'application/pdf', pdf)], '')
    expect(plan).toEqual({ preventDefault: false, files: [pdf] })
  })

  it('非图片纯文件 → preventDefault（阻止 DSH toast）并落文件', () => {
    const plan = planPaste([item('file', 'application/pdf', pdf)], '')
    expect(plan).toEqual({ preventDefault: true, files: [pdf] })
  })

  it('非图片文件 + 文本 → 不拦截（DSH 正常插入文本），文件照常落', () => {
    const plan = planPaste([item('file', 'application/pdf', pdf)], 'hi')
    expect(plan).toEqual({ preventDefault: false, files: [pdf] })
  })

  it('空剪贴板 / 纯文本 / 不可读 item → 无动作', () => {
    expect(planPaste([], '')).toEqual({ preventDefault: false, files: [] })
    expect(planPaste([{ kind: 'string', type: 'text/plain' }], 'hi')).toEqual({
      preventDefault: false, files: [],
    })
    expect(planPaste([item('file', 'image/png', undefined)], '')).toEqual({
      preventDefault: false, files: [],
    })
  })

  it('item.type 为空时用 file.type 判图片', () => {
    const plan = planPaste([item('file', '', img)], '')
    expect(plan).toEqual({ preventDefault: false, files: [] })
  })
})

describe('file-fallback-api: claimPasteEvent（接管必须同时 stopPropagation）', () => {
  function ev(items: ReturnType<typeof item>[], text = ''): PasteEventLike & { prevented: number; stopped: number } {
    const state = {
      prevented: 0,
      stopped: 0,
      clipboardData: { items, getData: () => text },
      preventDefault: () => { state.prevented += 1 },
      stopPropagation: () => { state.stopped += 1 },
    }
    return state
  }

  it('非图片纯文件 ⇒ preventDefault 与 stopPropagation 都发生（宿主 Lexical 不检查 defaultPrevented）', () => {
    const e = ev([item('file', 'application/pdf', file('a.pdf', 'application/pdf'))])
    const plan = claimPasteEvent(e)
    expect(plan?.files).toHaveLength(1)
    expect(e.prevented).toBe(1)
    expect(e.stopped).toBe(1)
  })

  it('图片 ⇒ 不接管（不拦、不传播阻断）', () => {
    const e = ev([item('file', 'image/png', file('a.png', 'image/png'))])
    expect(claimPasteEvent(e)).toBeNull()
    expect(e.prevented).toBe(0)
    expect(e.stopped).toBe(0)
  })

  it('纯文本 / 无文件 ⇒ 不接管', () => {
    const e = ev([], 'hello')
    expect(claimPasteEvent(e)).toBeNull()
    expect(e.prevented).toBe(0)
    expect(e.stopped).toBe(0)
  })
})
