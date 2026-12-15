import { describe, it, expect } from 'vitest'
import { claimPasteEvent, collectNonImageFiles, fileNoteTemplate, planPaste, type PasteEventLike } from '../src/client/file-fallback-api.js'

/** 构造剪贴板 item 桩（kind/type/getAsFile） */
function item(kind: string, type: string, file?: File): { kind: string; type: string; getAsFile: () => File | null } {
  return { kind, type, getAsFile: () => file ?? null }
}

function file(name: string, type: string): File {
  return new File(['x'], name, { type })
}

describe('file-fallback-api: collectNonImageFiles（非图片文件筛选）', () => {
  it('只收集非图片文件（图片留给 DSH 原生 rail）', () => {
    const files = collectNonImageFiles([
      item('file', 'image/png', file('a.png', 'image/png')),
      item('file', 'application/pdf', file('b.pdf', 'application/pdf')),
      item('file', '', file('c.md', '')),
      item('string', 'text/plain'),
    ])
    expect(files.map((f) => f.name)).toEqual(['b.pdf', 'c.md'])
  })

  it('空剪贴板 / 无文件 → 空数组', () => {
    expect(collectNonImageFiles([])).toEqual([])
    expect(collectNonImageFiles([item('string', 'text/plain')])).toEqual([])
  })

  it('getAsFile 返回 null 的 item 跳过（不可读文件）', () => {
    expect(collectNonImageFiles([item('file', 'application/pdf', undefined)])).toEqual([])
  })
})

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

describe('file-fallback-api: planPaste（CCC 内图片主动拦截；非 CCC 交还 DSH）', () => {
  const img = file('a.png', 'image/png')
  const pdf = file('b.pdf', 'application/pdf')

  it('CCC + 图片 → 拦截、只落图片、不送 chat', () => {
    const plan = planPaste([item('file', 'image/png', img)], '', true)
    expect(plan).toEqual({ preventDefault: true, images: [img], files: [], text: '' })
  })

  it('CCC + 图片 + 文本 → 拦截并把文本一并写入（preventDefault 会挡掉原生文本插入）', () => {
    const plan = planPaste([item('file', 'image/png', img)], '看这个', true)
    expect(plan).toEqual({ preventDefault: true, images: [img], files: [], text: '看这个' })
  })

  it('CCC + 图片 + 非图片文件 → 两类文件一并落盘、拦截', () => {
    const plan = planPaste([item('file', 'image/png', img), item('file', 'application/pdf', pdf)], '', true)
    expect(plan).toEqual({ preventDefault: true, images: [img], files: [pdf], text: '' })
  })

  it('非 CCC + 图片 → 不拦截、不落图片（交还 DSH 原生 rail）', () => {
    const plan = planPaste([item('file', 'image/png', img)], '', false)
    expect(plan).toEqual({ preventDefault: false, images: [], files: [], text: '' })
    const mixed = planPaste([item('file', 'image/png', img)], 'hi', false)
    expect(mixed).toEqual({ preventDefault: false, images: [], files: [], text: '' })
  })

  it('非图片纯文件 → 旧行为：preventDefault（阻止 DSH toast）并落文件', () => {
    const plan = planPaste([item('file', 'application/pdf', pdf)], '', true)
    expect(plan).toEqual({ preventDefault: true, images: [], files: [pdf], text: '' })
  })

  it('非图片文件 + 文本 → 不拦截（旧行为，DSH 正常插入文本）', () => {
    const plan = planPaste([item('file', 'application/pdf', pdf)], 'hi', true)
    expect(plan).toEqual({ preventDefault: false, images: [], files: [pdf], text: '' })
  })

  it('空剪贴板 / 纯文本 / 不可读 item → 无动作', () => {
    expect(planPaste([], '', true)).toEqual({ preventDefault: false, images: [], files: [], text: '' })
    expect(planPaste([{ kind: 'string', type: 'text/plain' }], 'hi', true)).toEqual({
      preventDefault: false, images: [], files: [], text: '',
    })
    expect(planPaste([item('file', 'image/png', undefined)], '', true)).toEqual({
      preventDefault: false, images: [], files: [], text: '',
    })
  })

  it('item.type 为空时用 file.type 判图片', () => {
    const plan = planPaste([item('file', '', img)], '', true)
    expect(plan.images).toEqual([img])
    expect(plan.preventDefault).toBe(true)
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

  it('🔴 CCC + 图片 ⇒ preventDefault 与 stopPropagation 都发生（宿主 Lexical 不检查 defaultPrevented）', () => {
    const e = ev([item('file', 'image/png', file('a.png', 'image/png'))])
    const plan = claimPasteEvent(e, true)
    expect(plan?.images).toHaveLength(1)
    expect(e.prevented).toBe(1)
    expect(e.stopped).toBe(1)
  })

  it('非 CCC 图片 ⇒ 不接管（不拦、不传播阻断）', () => {
    const e = ev([item('file', 'image/png', file('a.png', 'image/png'))])
    expect(claimPasteEvent(e, false)).toBeNull()
    expect(e.prevented).toBe(0)
    expect(e.stopped).toBe(0)
  })

  it('纯文本 / 无文件 ⇒ 不接管', () => {
    const e = ev([], 'hello')
    expect(claimPasteEvent(e, true)).toBeNull()
    expect(e.prevented).toBe(0)
    expect(e.stopped).toBe(0)
  })
})
