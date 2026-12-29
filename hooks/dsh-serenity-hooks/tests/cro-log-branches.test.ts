/**
 * cro-log-branches.test.ts — `src/cro/log.ts` 的**只读语义**与常量契约
 *
 * 2026-12-30 减法：旧档 `cro-wake-log.json` 的 JSON 并读分支（含 `asEntry` / `parseCroLogJson` /
 * `croWakeLogLegacyPath` / `CRO_LOG_LEGACY_FILENAMES`）已删，本文件原先钉住它们的对照组随之下线。
 * 保留的是不依赖旧档的两条判据：读操作绝不建文件、常量契约（主档名与程序侧 `cro-state.json` 不撞名）。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { CRO_LOG_FILENAME, croWakeLogPath, loadCroWakeLog } from '../src/cro/log.js'

const DIR = '2026-09-13--S185--相机沉淀与语音输入'

let root = ''

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cro-log-br-'))
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

describe('cro-log 容错面：**只读**语义（`loadCroWakeLog` 绝不建文件）', () => {
  it('🔴 读一份**不存在**的档 ⇒ 空档且**不建文件**（正控：连父目录都不建）', () => {
    const p = croWakeLogPath(root, DIR)
    expect(existsSync(p)).toBe(false)
    expect(loadCroWakeLog(root, DIR)).toEqual({ log: { version: 1, entries: [] }, error: null })
    expect(existsSync(p), '读操作绝不得成为"建档"的副作用').toBe(false)
    expect(existsSync(join(root, 'AGENT_SESSIONS')), '连父目录都不该被读操作建出来').toBe(false)
  })

  it('🔴 反复读同一份坏主档 ⇒ 结果稳定（不因读次数改变盘上内容）', () => {
    const p = croWakeLogPath(root, DIR)
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, '半行乱码，纯文本也照样不炸\n', 'utf-8')
    const before = readFileSync(p, 'utf-8')
    const a = loadCroWakeLog(root, DIR)
    const b = loadCroWakeLog(root, DIR)
    expect(a).toEqual(b)
    expect(readFileSync(p, 'utf-8'), '读绝不改盘上内容').toBe(before)
  })
})

describe('cro-log 常量契约（下游依赖面）', () => {
  it('🔴 固定主档名 = `cro-wake-log.log`（owner Q1）', () => {
    expect(CRO_LOG_FILENAME).toBe('cro-wake-log.log')
    // 🔴 判据不是"名字好看"，而是**不得与程序那侧撞名**（撞名 ⇒ 两个主语写同一份 ⇒ 互相覆盖）
    expect(CRO_LOG_FILENAME).not.toBe('cro-state.json')
    expect(croWakeLogPath('/ccc', DIR)).toBe(join('/ccc', 'AGENT_SESSIONS', DIR, CRO_LOG_FILENAME))
  })
})
