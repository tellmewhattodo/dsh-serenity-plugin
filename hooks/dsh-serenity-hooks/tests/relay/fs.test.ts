import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { withTempDir } from '../helpers/temp-dir.js'
import { atomicWrite, readJson } from '../../src/relay/fs.js'

describe('relay/fs：共享文件原语', () => {
  it('atomicWrite 建父目录并写入（rename 生效），readJson 读回对象', async () => {
    await withTempDir('relay-fs-', async (t) => {
      const file = t.join('a/b/data.json')
      atomicWrite(file, JSON.stringify({ ok: 1 }), t.path)
      expect(readFileSync(file, 'utf-8')).toBe('{"ok":1}')
      expect(readJson(file)).toEqual({ ok: 1 })
    })
  })

  it('readJson：缺失 / 坏 JSON / 非对象 ⇒ null（不抛）', async () => {
    await withTempDir('relay-fs-', async (t) => {
      expect(readJson(t.join('nope.json'))).toBeNull()
      t.write('bad.json', '{oops')
      expect(readJson(t.join('bad.json'))).toBeNull()
      t.write('arr.json', '[1,2]')
      expect(readJson(t.join('arr.json'))).toBeNull()
    })
  })
})
