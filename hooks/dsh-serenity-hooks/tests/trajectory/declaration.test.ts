/**
 * trajectory/declaration.test.ts — trajectory.yaml 声明（方案 B §4.7 校验判据）
 *
 * 覆盖：yaml↔json 归一相等（含三态与 prompt.replace）／坏 YAML 与 schema 问题逐条报／
 * 双写（yaml 正本＋旧镜像）／drift（改 json 不改 yaml：validate 报、读仍取 yaml）／
 * migrate（丢弃退役键、吸收单值文件、默认拦截、幂等、dry-run）／读取优先级（name/im/email/cro.host）。
 */
import { describe, it, expect } from 'vitest'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { withTempCcc, withTempDir } from '../helpers/temp-dir.js'
import {
  DECLARATION_YAML_FILENAME,
  parseDeclarationText,
  readDeclaration,
  validateDeclaration,
  writeDeclaration,
} from '../../src/trajectory/declaration.js'
import {
  migrateTrajectoryDeclaration,
  validateTrajectoryDeclarations,
} from '../../src/trajectory/declaration-ops.js'
import { readTrajectoryConstraintAt, readTrajectoryConstraintAtAsync, type TrajectoryConstraint } from '../../src/trajectory/policy/profile.js'
import { readTrajectoryName, writeTrajectoryName } from '../../src/trajectory/core.js'
import { readAccountBindings } from '../../src/trajectory/account-binding.js'
import { resolveCroHostBinding } from '../../src/trajectory/cro-host.js'
import { addPeer, readBindingPeers, unbindPeer, writeBinding } from '../../src/relay/peers.js'
import { TRAJECTORY_CAPABILITY } from '../../src/tools/cognitive-trajectory.js'

const DIR_A = '2026-01-01--S901--yaml'
const DIR_B = '2026-01-01--S902--json'
const dirAbs = (root: string, dir: string): string => join(root, 'AGENT_SESSIONS', dir)

/** 去掉按目录/路径不同的字段，只比约束面内容 */
function faceOf(p: TrajectoryConstraint | null): Record<string, unknown> | null {
  if (p === null) return null
  const { dirName: _d, code: _c, path: _p, ...rest } = p
  return rest as Record<string, unknown>
}

describe('yaml 与 json 同内容声明 ⇒ 归一结果逐字段相等', () => {
  const cases: Array<{ name: string; data: Record<string, unknown> }> = [
    {
      name: '全字段 + prompt.replace',
      data: {
        tools: ['read', 'write'],
        msms: ['anysearch'],
        commands: ['ls', 'read'],
        writes: ['AGENT_SESSIONS/demo/', '_tmp/'],
        resident: { serves: '演示' },
        prompt: { injection: 'replace', replaces: ['metaphor', 'cce'] },
        systemPrompt: '章程',
      },
    },
    { name: '三态：缺省（不收窄）', data: { resident: { serves: 'x' } } },
    { name: '三态：显式空数组', data: { tools: [], msms: [], writes: [], commands: [] } },
  ]
  for (const c of cases) {
    it(c.name, async () => {
      await withTempDir('decl-pair-', async (t) => {
        t.mkdir(`AGENT_SESSIONS/${DIR_A}`)
        t.mkdir(`AGENT_SESSIONS/${DIR_B}`)
        writeDeclaration(dirAbs(t.path, DIR_A), c.data, { root: t.path, mirrors: false })
        writeFileSync(join(dirAbs(t.path, DIR_B), 'trajectory.json'), JSON.stringify(c.data), 'utf-8')
        const fromYaml = readTrajectoryConstraintAt(dirAbs(t.path, DIR_A), t.path)
        const fromJson = readTrajectoryConstraintAt(dirAbs(t.path, DIR_B), t.path)
        expect(fromYaml).not.toBeNull()
        expect(faceOf(fromYaml)).toEqual(faceOf(fromJson))
        const fromYamlAsync = await readTrajectoryConstraintAtAsync(dirAbs(t.path, DIR_A), t.path)
        expect(faceOf(fromYamlAsync)).toEqual(faceOf(fromJson))
      })
    })
  }

  it('三态分辨力：缺省 undefined ≠ 显式 []', async () => {
    await withTempDir('decl-tristate-', async (t) => {
      t.mkdir(`AGENT_SESSIONS/${DIR_A}`)
      t.mkdir(`AGENT_SESSIONS/${DIR_B}`)
      writeDeclaration(dirAbs(t.path, DIR_A), { tools: [] }, { root: t.path, mirrors: false })
      writeDeclaration(dirAbs(t.path, DIR_B), { msms: ['x'] }, { root: t.path, mirrors: false })
      const empty = readTrajectoryConstraintAt(dirAbs(t.path, DIR_A), t.path)
      const unset = readTrajectoryConstraintAt(dirAbs(t.path, DIR_B), t.path)
      expect(empty?.tools).toEqual([])
      expect(unset?.tools).toBeUndefined()
    })
  })
})

describe('坏 YAML / schema 问题逐条报', () => {
  it('YAML 语法错 / 顶层数组 ⇒ parseError 且 data=null', () => {
    const bad = parseDeclarationText('tools: [a', 'yaml')
    expect(bad.data).toBeNull()
    expect(bad.error).toContain('YAML 解析失败')
    const arr = parseDeclarationText('- a\n- b\n', 'yaml')
    expect(arr.data).toBeNull()
    expect(arr.error).toContain('顶层不是对象')
  })

  it('未知键 / 退役键 / 类型错 / 越界 writes / 非法 prompt 取值 ⇒ 逐条 issue', () => {
    const issues = validateDeclaration(
      {
        noodle: 1,
        model: 'p/m',
        cognitiveTrajectory: { session: true },
        tools: 'read',
        writes: ['/etc/passwd'],
        prompt: { injection: 'bogus', replaces: ['identity'], extra: 1 },
      },
      { root: '/tmp/ccc' },
    )
    expect(issues.some((i) => i.includes('未知键 "noodle"'))).toBe(true)
    expect(issues.some((i) => i.includes('"model"') && i.includes('退役'))).toBe(true)
    expect(issues.some((i) => i.includes('"cognitiveTrajectory"') && i.includes('退役'))).toBe(true)
    expect(issues.some((i) => i.includes('"tools" 必须是字符串数组'))).toBe(true)
    expect(issues.some((i) => i.includes('"writes[0]"') && i.includes('不在 CCC 根内'))).toBe(true)
    expect(issues.some((i) => i.includes('"prompt.injection"'))).toBe(true)
    expect(issues.some((i) => i.includes('"prompt.replaces[0]"'))).toBe(true)
    expect(issues.some((i) => i.includes('"prompt.extra"'))).toBe(true)
  })

  it('坏 yaml 落盘 ⇒ readDeclaration 报 parseError、readTrajectoryConstraintAt 返 null（按普通轨迹）', async () => {
    await withTempDir('decl-bad-', async (t) => {
      t.mkdir(`AGENT_SESSIONS/${DIR_A}`)
      t.write(`AGENT_SESSIONS/${DIR_A}/${DECLARATION_YAML_FILENAME}`, 'tools: [read\n')
      const decl = readDeclaration(dirAbs(t.path, DIR_A), { root: t.path })
      expect(decl.parseError).toContain('YAML 解析失败')
      expect(decl.data).toBeNull()
      expect(readTrajectoryConstraintAt(dirAbs(t.path, DIR_A), t.path)).toBeNull()
    })
  })
})

describe('双写：yaml 正本 ＋ 旧文件镜像', () => {
  it('writeTrajectoryName：有声明 ⇒ 写 yaml + name.md + trajectory.json（去掉退役键与 name）', async () => {
    await withTempDir('decl-name-', async (t) => {
      t.mkdir(`AGENT_SESSIONS/${DIR_A}`)
      const dir = dirAbs(t.path, DIR_A)
      writeFileSync(join(dir, 'trajectory.json'), JSON.stringify({
        tools: ['read'],
        model: '',
        cognitiveTrajectory: { session: true, keeper: true, rebuild: true },
      }), 'utf-8')
      writeTrajectoryName(t.path, DIR_A, '新名字')
      expect(readFileSync(join(dir, 'name.md'), 'utf-8').trim()).toBe('新名字')
      const yaml = readDeclaration(dir, { root: t.path })
      expect(yaml.format).toBe('yaml')
      expect(yaml.data?.name).toBe('新名字')
      expect(yaml.data?.tools).toEqual(['read'])
      expect('model' in (yaml.data ?? {})).toBe(false)
      expect('cognitiveTrajectory' in (yaml.data ?? {})).toBe(false)
      const mirror = JSON.parse(readFileSync(join(dir, 'trajectory.json'), 'utf-8')) as Record<string, unknown>
      expect(mirror).toEqual({ tools: ['read'] })
      expect(readTrajectoryName(t.path, DIR_A)).toBe('新名字')
    })
  })

  it('普通轨迹（无声明文件）改名只写 name.md，不新建 yaml（不扩「声明=约束」判据）', async () => {
    await withTempDir('decl-name-plain-', async (t) => {
      t.mkdir(`AGENT_SESSIONS/${DIR_A}`)
      writeTrajectoryName(t.path, DIR_A, '纯名字')
      const dir = dirAbs(t.path, DIR_A)
      expect(existsSync(join(dir, 'name.md'))).toBe(true)
      expect(existsSync(join(dir, DECLARATION_YAML_FILENAME))).toBe(false)
      expect(existsSync(join(dir, 'trajectory.json'))).toBe(false)
      expect(readTrajectoryName(t.path, DIR_A)).toBe('纯名字')
    })
  })

  it('relay writeBinding / unbindPeer：yaml 正本与 json 镜像同步、保留其它键', async () => {
    await withTempCcc(async (t) => {
      addPeer(t.path, { peerId: 'card-1' })
      t.write(`AGENT_SESSIONS/${DIR_A}/SESSION.md`, '# x\n')
      t.write(`AGENT_SESSIONS/${DIR_A}/trajectory.json`, JSON.stringify({ cro: { host: 'h' } }))
      const r = writeBinding(t.path, 'card-1', DIR_A)
      expect(r).toMatchObject({ ok: true, dir: DIR_A, peers: ['card-1'] })
      const dir = dirAbs(t.path, DIR_A)
      const yaml = readDeclaration(dir, { root: t.path })
      expect(yaml.format).toBe('yaml')
      expect(yaml.data?.cro).toEqual({ host: 'h' })
      expect((yaml.data?.relay as { peers: string[] }).peers).toEqual(['card-1'])
      const mirror = JSON.parse(readFileSync(join(dir, 'trajectory.json'), 'utf-8')) as Record<string, unknown>
      expect(mirror).toEqual({ cro: { host: 'h' }, relay: { peers: ['card-1'] } })
      expect(readBindingPeers(t.path, DIR_A)).toEqual(['card-1'])
      expect(unbindPeer(t.path, 'card-1', DIR_A)).toMatchObject({ ok: true, peers: [] })
      expect(readBindingPeers(t.path, DIR_A)).toEqual([])
    })
  })
})

describe('drift：改 json 不改 yaml ⇒ validate 报，读仍取 yaml', () => {
  it('一致时不报；手改 json 报 drift 且点名字段；读 yaml', async () => {
    await withTempDir('decl-drift-', async (t) => {
      t.mkdir(`AGENT_SESSIONS/${DIR_A}`)
      const dir = dirAbs(t.path, DIR_A)
      writeDeclaration(dir, { name: 'A', tools: ['read'] }, { root: t.path })
      const okReport = validateTrajectoryDeclarations(t.path, DIR_A)
      expect(okReport.issues).toEqual([])

      writeFileSync(join(dir, 'trajectory.json'), JSON.stringify({ tools: ['write'] }), 'utf-8')
      const report = validateTrajectoryDeclarations(t.path, DIR_A)
      expect(report.issues).toHaveLength(1)
      expect(report.issues[0]!.problems.some((p) => p.includes('drift') && p.includes('tools'))).toBe(true)
      // 读仍按 yaml
      expect(readTrajectoryConstraintAt(dir, t.path)?.tools).toEqual(['read'])

      // name.md 漂移也被点名
      writeFileSync(join(dir, 'trajectory.json'), JSON.stringify({ tools: ['read'] }), 'utf-8')
      writeFileSync(join(dir, 'name.md'), 'B名\n', 'utf-8')
      const nameReport = validateTrajectoryDeclarations(t.path, DIR_A)
      expect(nameReport.issues[0]!.problems.some((p) => p.includes('drift') && p.includes('name.md'))).toBe(true)
    })
  })
})

describe('migrate：旧 JSON → trajectory.yaml（迁移即验证 / 幂等 / dry-run / 拦截）', () => {
  it('丢弃退役键、吸收 name.md/im-account/cro-host-binding，迁移后 validate 0 issue 且归一相等', async () => {
    await withTempDir('decl-mig-', async (t) => {
      t.mkdir(`AGENT_SESSIONS/${DIR_A}`)
      const dir = dirAbs(t.path, DIR_A)
      writeFileSync(join(dir, 'trajectory.json'), JSON.stringify({
        tools: ['read'],
        msms: [],
        resident: { serves: '演示' },
        model: '',
        cognitiveTrajectory: { session: true, keeper: true, rebuild: true },
        prompt: { injection: 'replace', replaces: ['metaphor'] },
      }), 'utf-8')
      writeFileSync(join(dir, 'name.md'), '旧名\n', 'utf-8')
      writeFileSync(join(dir, 'im-account'), 'wechat-1\n', 'utf-8')
      writeFileSync(join(dir, 'cro-host-binding'), 'host-a\n', 'utf-8')

      const before = faceOf(readTrajectoryConstraintAt(dir, t.path))
      const dry = migrateTrajectoryDeclaration(t.path, DIR_A, { dryRun: true })
      expect(dry.status).toBe('would-migrate')
      expect(dry.notes.some((n) => n.includes('cognitiveTrajectory'))).toBe(true)
      expect(dry.notes.some((n) => n.includes('name.md'))).toBe(true)
      expect(existsSync(join(dir, DECLARATION_YAML_FILENAME))).toBe(false)

      const real = migrateTrajectoryDeclaration(t.path, DIR_A)
      expect(real.status).toBe('migrated')
      expect(real.issues).toEqual([])
      const yaml = readDeclaration(dir, { root: t.path })
      expect(yaml.format).toBe('yaml')
      expect(yaml.data?.name).toBe('旧名')
      expect(yaml.data?.im).toEqual({ account: 'wechat-1' })
      expect(yaml.data?.cro).toEqual({ host: 'host-a' })
      expect('model' in (yaml.data ?? {})).toBe(false)
      expect('cognitiveTrajectory' in (yaml.data ?? {})).toBe(false)
      expect(faceOf(readTrajectoryConstraintAt(dir, t.path))).toEqual(before)
      const report = validateTrajectoryDeclarations(t.path, DIR_A)
      expect(report.issues).toEqual([])
      // 幂等
      expect(migrateTrajectoryDeclaration(t.path, DIR_A).status).toBe('already-yaml')
    })
  })

  it('拦截：非空 model / cognitiveTrajectory 含 false / 未知键 / 无声明文件', async () => {
    await withTempDir('decl-mig-block-', async (t) => {
      const mk = (dir: string, data: Record<string, unknown>): string => {
        t.mkdir(`AGENT_SESSIONS/${dir}`)
        const abs = dirAbs(t.path, dir)
        if (Object.keys(data).length > 0) writeFileSync(join(abs, 'trajectory.json'), JSON.stringify(data), 'utf-8')
        return abs
      }
      const m1 = mk('2026-01-01--S911--m', { model: 'p/m' })
      const r1 = migrateTrajectoryDeclaration(t.path, '2026-01-01--S911--m')
      expect(r1.status).toBe('blocked')
      expect(r1.issues.some((i) => i.includes('model'))).toBe(true)
      expect(existsSync(join(m1, DECLARATION_YAML_FILENAME))).toBe(false)

      const r2 = migrateTrajectoryDeclaration(
        t.path,
        (() => { mk('2026-01-01--S912--ct', { cognitiveTrajectory: { keeper: false } }); return '2026-01-01--S912--ct' })(),
      )
      expect(r2.status).toBe('blocked')
      expect(r2.issues.some((i) => i.includes('cognitiveTrajectory') && i.includes('false'))).toBe(true)

      mk('2026-01-01--S913--unk', { noodle: 1 })
      const r3 = migrateTrajectoryDeclaration(t.path, '2026-01-01--S913--unk')
      expect(r3.status).toBe('blocked')
      expect(r3.issues.some((i) => i.includes('未知键'))).toBe(true)

      mk('2026-01-01--S914--none', {})
      expect(migrateTrajectoryDeclaration(t.path, '2026-01-01--S914--none').status).toBe('no-declaration')
    })
  })
})

describe('读取优先级：yaml 覆盖旧文件', () => {
  it('name / im.account / email.account / cro.host 均 yaml 优先', async () => {
    await withTempDir('decl-prio-', async (t) => {
      t.mkdir(`AGENT_SESSIONS/${DIR_A}`)
      const dir = dirAbs(t.path, DIR_A)
      writeDeclaration(dir, {
        name: 'YAML 名',
        im: { account: 'wechat-9' },
        email: { account: 'mail-9' },
        cro: { host: 'host-y' },
      }, { root: t.path, mirrors: false })
      writeFileSync(join(dir, 'name.md'), '旧名\n', 'utf-8')
      writeFileSync(join(dir, 'im-account'), 'wechat-1\n', 'utf-8')
      writeFileSync(join(dir, 'email-account'), 'mail-1\n', 'utf-8')
      writeFileSync(join(dir, 'cro-host-binding'), 'host-old\n', 'utf-8')

      expect(readTrajectoryName(t.path, DIR_A)).toBe('YAML 名')
      expect(readAccountBindings(t.path, 'im').bindings.find((b) => b.dirName === DIR_A)?.accountId).toBe('wechat-9')
      expect(readAccountBindings(t.path, 'email').bindings.find((b) => b.dirName === DIR_A)?.accountId).toBe('mail-9')
      expect(resolveCroHostBinding(t.path, DIR_A, 'host-y')).toMatchObject({ allowed: true, code: 'bound-to-self' })
      expect(resolveCroHostBinding(t.path, DIR_A, 'host-old')).toMatchObject({ allowed: false, code: 'bound-to-other' })
    })
  })
})

describe('TRAJECTORY_CAPABILITY：validate / migrate 动作', () => {
  it('validate 报问题；migrate --all 迁完再 validate 转绿；--all 与目标互斥', async () => {
    await withTempDir('decl-cmd-', async (t) => {
      t.mkdir(`AGENT_SESSIONS/${DIR_A}`)
      t.write(`AGENT_SESSIONS/${DIR_A}/trajectory.json`, JSON.stringify({ tools: ['read'], model: '', cognitiveTrajectory: { session: true, keeper: true, rebuild: true } }))
      const env = { root: t.path, exec: {} as never, ctx: {} as never }

      const before = (await TRAJECTORY_CAPABILITY.run({ action: 'validate' }, env)) as Record<string, unknown>
      expect(before.ok).toBe(false)
      expect(String(before.output)).toContain('退役')

      const badBoth = await TRAJECTORY_CAPABILITY.run({ action: 'migrate', name: DIR_A, all: true }, env).catch((e: unknown) => e)
      expect(badBoth).toBeInstanceOf(Error)

      const mig = (await TRAJECTORY_CAPABILITY.run({ action: 'migrate', all: true }, env)) as Record<string, unknown>
      expect(mig.ok).toBe(true)
      const after = (await TRAJECTORY_CAPABILITY.run({ action: 'validate' }, env)) as Record<string, unknown>
      expect(after.ok).toBe(true)
      expect(String(after.output)).toContain('全部声明合规')
    })
  })
})
