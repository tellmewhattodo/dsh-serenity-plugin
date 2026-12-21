import { describe, it, expect } from 'vitest'
import { execFileAsync } from '../../src/browser/exec-async.js'

describe('browser/exec-async：execFile 的 Promise 包装（永不 reject）', () => {
  it('成功 → code 0 / stdout / stderr / error null', async () => {
    const r = await execFileAsync(process.execPath, ['-e', 'process.stdout.write("hi"); process.stderr.write("err")'])
    expect(r.code).toBe(0)
    expect(r.stdout).toBe('hi')
    expect(r.stderr).toBe('err')
    expect(r.error).toBeNull()
  })

  it('非零退出 → 数值 code ＋ stderr ＋ error', async () => {
    const r = await execFileAsync(process.execPath, ['-e', 'process.stderr.write("bad"); process.exit(3)'])
    expect(r.code).toBe(3)
    expect(r.stderr).toContain('bad')
    expect(r.error).not.toBeNull()
  })

  it('命令不存在 → code null ＋ error', async () => {
    const r = await execFileAsync('definitely-not-a-real-command-xyz', [])
    expect(r.code).toBeNull()
    expect(r.error).not.toBeNull()
  })

  it('超时 → code null ＋ error', async () => {
    const r = await execFileAsync(process.execPath, ['-e', 'setTimeout(() => {}, 2000)'], { timeout: 50 })
    expect(r.code).toBeNull()
    expect(r.error).not.toBeNull()
  })

  it('maxBuffer / windowsHide 选项可传（不改变结果语义）', async () => {
    const r = await execFileAsync(process.execPath, ['-e', 'process.stdout.write("ok")'], { maxBuffer: 1024, windowsHide: true })
    expect(r.code).toBe(0)
    expect(r.stdout).toBe('ok')
  })
})
