import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readBindDeclaration } from '../../src/trajectory/bind-file.js'
import { findTrajectoryFile, readTrajectoryFile } from '../../src/trajectory/policy/files.js'
import {
  findTrajectoryFileAsync,
  readBindDeclarationAsync,
  readTrajectoryFileAsync,
} from '../../src/trajectory/read-async.js'
import { makeTempCcc, type TempDir } from '../helpers/temp-dir.js'

let t: TempDir

beforeEach(() => {
  t = makeTempCcc('read-async-')
})

afterEach(() => {
  t.cleanup()
})

describe('trajectory/read-async: 与同步读取同判据', () => {
  it('绑定声明：完整/缺省字段归一、无文件、坏 JSON 都与同步版一致', async () => {
    const base = t.mkdir('AGENT_SESSIONS/2026-12-20--S999--demo')
    expect(await readBindDeclarationAsync(base)).toBe(readBindDeclaration(base))

    t.write('AGENT_SESSIONS/2026-12-20--S999--demo/current.dsh_session_bind', JSON.stringify({
      sessionId: 's-1', at: 1766160000000, action: 'create', note: '建载体', createdAsUser: true,
    }))
    expect(await readBindDeclarationAsync(base)).toEqual(readBindDeclaration(base))

    t.write('AGENT_SESSIONS/2026-12-20--S999--demo/current.dsh_session_bind', JSON.stringify({
      sessionId: 's-2',
    }))
    expect(await readBindDeclarationAsync(base)).toEqual(readBindDeclaration(base))

    t.write('AGENT_SESSIONS/2026-12-20--S999--demo/current.dsh_session_bind', '{ bad json')
    expect(await readBindDeclarationAsync(base)).toBeNull()
    expect(readBindDeclaration(base)).toBeNull()
  })

  it('声明文件族：命中顺序与坏 JSON 错误形状与同步版一致', async () => {
    const dir = t.mkdir('AGENT_SESSIONS/2026-12-20--S999--demo')
    expect(await findTrajectoryFileAsync(dir)).toBeNull()
    expect(findTrajectoryFile(dir)).toBeNull()
    expect(await readTrajectoryFileAsync(dir)).toBeNull()
    expect(readTrajectoryFile(dir)).toBeNull()

    t.writeJSON('AGENT_SESSIONS/2026-12-20--S999--demo/skiff.json', { model: 'old/m' })
    expect(await findTrajectoryFileAsync(dir)).toBe(findTrajectoryFile(dir))
    expect(await readTrajectoryFileAsync(dir)).toEqual(readTrajectoryFile(dir))

    t.write('AGENT_SESSIONS/2026-12-20--S999--demo/trajectory-constraint.json', '{ bad json')
    expect(await findTrajectoryFileAsync(dir)).toBe(findTrajectoryFile(dir))
    expect(await readTrajectoryFileAsync(dir)).toEqual(readTrajectoryFile(dir))

    t.writeJSON('AGENT_SESSIONS/2026-12-20--S999--demo/trajectory.json', { model: 'p/m', uid: 'S999' })
    expect(await findTrajectoryFileAsync(dir)).toBe(findTrajectoryFile(dir))
    expect(await readTrajectoryFileAsync(dir)).toEqual(readTrajectoryFile(dir))
  })
})
