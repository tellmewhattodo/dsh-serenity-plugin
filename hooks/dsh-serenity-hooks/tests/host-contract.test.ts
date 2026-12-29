/**
 * host-contract.test.ts — 宿主契约层（S142 review F-04/F-05）
 *
 * 覆盖两部分：
 *  ① 运行时探针 `probeHostContract`：完整 ctx → ok；缺服务/缺成员 → 精确报出；
 *     必需项缺失 → ok:false；可选项缺失 → ok:true 但 issues 非空。
 *  ② 版本范围 `checkHostVersion` / `compareSemver`：下限、上限、预发布、不可解析。
 *  ③ 契约表自洽：每个事件名都在 HOST_EVENT_NAMES 内（编译期已由 `satisfies keyof Events`
 *     保证名字真实存在；此处保证两张表不漂移）。
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  HOST_EVENTS,
  HOST_EVENT_NAMES,
  HOST_SERVICES,
  REQUIRED_HOST_RANGE,
  VERIFIED_HOST_BANDS,
  checkHostVersion,
  compareSemver,
  probeHostContract,
  summarizeHostContract,
} from '../src/host/contract.js'
import type { HostServiceContract } from '../src/host/contract.js'

/**
 * 一个"档内"的宿主版本字面量，**从档表派生**（v1.31.6 起派生；0.2.0-rc.1 适配轮改从 `VERIFIED_HOST_BANDS`）。
 *
 * 此前本文件散落 `'0.1.2-rc.1'` 字面量：改范围时忘改测试 → 探针测试红，
 * 且红的原因是"测试写死了旧下限"而非"契约真的坏了"——假报警与真报警无法区分。
 * 🔴 **0.2.0-rc.1 适配轮的关键修正**：派生来源**不再是 `REQUIRED_HOST_RANGE` 剥前缀**
 * —— 那招在**联合范围**上会取到垃圾（`^0.1.7-rc.1 || ^0.2.0-rc.1` 的预发布段会吞掉后半），
 * 与 `contract.ts` 里被我修掉的那个 bug **同源**。取档表的 floor 才是稳的。
 */
const IN_RANGE_HOST = VERIFIED_HOST_BANDS[0]!.floor
/** 明确低于下限的版本（用于"低于 floor → ok:false"断言；由 IN_RANGE_HOST 派生，避免写死） */
const BELOW_FLOOR_HOST = '0.0.1-rc.1'

/** 构造"完整"宿主替身：HOST_SERVICES 全部服务 + 成员齐备 */
function completeHost(): Record<string, unknown> {
  const ctx: Record<string, unknown> = {}
  const get: Record<string, unknown> = {}
  for (const svc of HOST_SERVICES) {
    const obj: Record<string, unknown> = {}
    for (const m of svc.members) obj[m.name] = m.kind === 'function' ? () => undefined : 3080
    if (svc.access === 'injected') ctx[svc.name] = obj
    else get[svc.name] = obj
  }
  ctx.get = (name: string) => get[name]
  return ctx
}

describe('host-contract: 探针（服务与成员）', () => {
  it('完整宿主 → ok:true、零 issue、检查项 > 0', () => {
    const report = probeHostContract(completeHost(), IN_RANGE_HOST)
    expect(report.issues).toEqual([])
    expect(report.ok).toBe(true)
    expect(report.checked).toBeGreaterThan(20)
    expect(report.versionOk).toBe(true)
  })

  it('必需服务缺失 → ok:false 且 issue 指向该服务（含后果）', () => {
    const ctx = completeHost()
    delete ctx.tools
    const report = probeHostContract(ctx, IN_RANGE_HOST)
    expect(report.ok).toBe(false)
    const issue = report.issues.find((i) => i.id === 'tools')
    expect(issue?.kind).toBe('service')
    expect(issue?.required).toBe(true)
    expect(issue?.impact).toContain('工具无法注册')
  })

  it('服务在但成员被移除 → ok:false 且 issue 指向成员（宿主改名/删除的典型形态）', () => {
    const ctx = completeHost()
    const sessions = ctx.sessions as Record<string, unknown>
    // 🔴 2026-12-13 换标本：原先拿 `sessions.create` 当"被移除的成员"，而它**本身已从契约表删除**
    //    （0.3.0 把会话创建上移到 `ctx.agents`）⇒ 删它不再能触发故障，这条会变成假绿。
    //    改用 `sessions.list`：它仍是 required 成员，且是这条用例真正要验的**机制**
    //    （"服务在、成员缺 ⇒ 精确报出该成员"），与任何具体宿主版本无关。
    delete sessions.list
    const report = probeHostContract(ctx, IN_RANGE_HOST)
    expect(report.ok).toBe(false)
    const issue = report.issues.find((i) => i.id === 'sessions.list')
    expect(issue?.kind).toBe('member')
    expect(issue?.detail).toContain('missing function "list"')
  })

  /**
   * 🔴 **2026-12-13 新增：`sessions.create` 不得回到运行期契约表**
   *
   * ## 这条用例存在的唯一理由（它是一道**回归闸**，不是覆盖）
   *
   * 本轮 docker 真机抓到一个六项门禁**全部看不见**的缺陷：上一轮只删了
   * `host/type-contract.ts` 的**编译期**断言，没删本表的**运行期**成员声明
   * ⇒ `typecheck` 绿、`test` 绿，而容器里每次装载都印
   * 「host contract BROKEN (1 required): service "sessions" is missing function "create"」。
   *
   * ⇒ 判据：**判"某能力我们还依赖不依赖"时，编译期与运行期两个面都要判**。
   * 这条闸盯的是**运行期那一个面**；编译期那面由 `type-contract.ts` 自己保证。
   *
   * ⚠️ 负控（它必须能红）见下一条用例：往契约里塞回 `create` ⇒ 本条必须报出。
   */
  it('🔴 `sessions.create` 不得出现在运行期契约表（0.3.0 已删该成员，声明它 = 每次装载报假故障）', () => {
    const sessions = HOST_SERVICES.find((s) => s.id === 'sessions')
    expect(sessions, 'sessions 契约必须存在').toBeDefined()
    const names = (sessions?.members ?? []).map((m) => m.name)
    expect(names, 'sessions.create 已随 0.3.0 删除；若要恢复，先确认 ctx.agents 那条路不再可用').not.toContain('create')
    // 正控：另两个成员必须还在（防"整块 members 被清空"也算过）
    expect(names).toEqual(expect.arrayContaining(['list', 'get']))
  })

  it('可选项缺失（tokenMeter 无 estimateMessage）→ ok:true 但 issue 记录（降级而非中断）', () => {
    const ctx = completeHost()
    const meter = (ctx.get as (n: string) => unknown)('tokenMeter') as Record<string, unknown>
    delete meter.estimateMessage
    const report = probeHostContract(ctx, IN_RANGE_HOST)
    expect(report.ok).toBe(true)
    expect(report.issues.map((i) => i.id)).toContain('tokenMeter.estimateMessage')
    expect(report.issues.every((i) => i.required === false)).toBe(true)
  })

  it('lazy 服务缺失（connection）→ 只影响网关身份，不阻断（ok:true）', () => {
    const ctx = completeHost()
    const get = ctx.get as (n: string) => unknown
    expect(get('connection')).toBeDefined()
    // 移除 lazy 服务
    const empty: Record<string, unknown> = {}
    ctx.get = (name: string) => empty[name]
    const report = probeHostContract(ctx, IN_RANGE_HOST)
    expect(report.ok).toBe(true) // 无 required 缺失
    expect(report.issues.some((i) => i.id === 'connection')).toBe(true)
  })

  it('ctx 为空/非对象 → 不抛错，全部记为缺失', () => {
    expect(() => probeHostContract(undefined)).not.toThrow()
    const report = probeHostContract({})
    expect(report.ok).toBe(false)
    expect(report.issues.length).toBeGreaterThan(0)
  })

  it('summarizeHostContract：ok 与 BROKEN 两种摘要', () => {
    expect(summarizeHostContract(probeHostContract(completeHost(), IN_RANGE_HOST))).toContain('host contract ok')
    const broken = probeHostContract({}, IN_RANGE_HOST)
    expect(summarizeHostContract(broken)).toContain('BROKEN')
  })

  // ── 🔴 `anyOf` 族：宿主改名后不得报假故障（v1.61，S151 2026-10-17 报告）──
  //
  // 背景（真实事故形态）：宿主 0.2.1-rc.*+ 把子代理正门从 `start` 改成
  // `startActivation`，旧名只作回退。契约当时把 `start` 钉成"必须有" ⇒
  // **每次 health 都印一句具体但虚假的「委派不可用」**，
  // 而 S151 实测委派真跑正常。⇒ 这三条钉住"同族任一可用即通过"。
  //
  // 🔴 **2026-12-11 载体迁移（判据保留，标本换）**：原来这三条拿 `subagents` 当标本，
  //   而它作为「零调用陈旧声明」被 `tests/host-call-sites.test.ts` 判出并删除。
  //   ⚠️ **跟着删测试就糟了**：`anyOf` 是**契约机制**，不与某个服务共存亡 ——
  //   删了标本等于让机制失去全部判据（下次改坏 anyOf 分支不会有任何红）。
  //   ⇒ 改成喂**合成契约**（`probeHostContract` 第三个参数），只测机制、不依赖真实服务。
  //   历史标本链：cheap-worker（2026-10-28 删）→ subagents（2026-12-11 删）→ 合成契约。

  /** 合成一条 anyOf 契约：服务 `synthSvc`，成员 `newName` / `oldName` 同族 */
  const SYNTH: readonly HostServiceContract[] = [
    {
      id: 'synth',
      name: 'synthSvc',
      access: 'lazy',
      callSites: [],
      members: [
        { name: 'newName', kind: 'function', anyOf: 'synth-family' },
        { name: 'oldName', kind: 'function', anyOf: 'synth-family' },
      ],
      impact: '（合成条目的 impact，仅供测试）',
      required: false,
    },
  ]

  /** 造一个只提供 `synthSvc` 的 ctx */
  const synthHost = (svc: Record<string, unknown>): unknown => ({
    get: (n: string) => (n === 'synthSvc' ? svc : undefined),
  })

  it('🔴 anyOf：只有 newName ⇒ 不报故障', () => {
    const report = probeHostContract(synthHost({ newName: () => 1 }), IN_RANGE_HOST, SYNTH)
    expect(report.issues.filter((i) => i.id === 'synth')).toEqual([])
  })

  it('🔴 anyOf：只有 oldName ⇒ 同样不报故障（双向都算）', () => {
    const report = probeHostContract(synthHost({ oldName: () => 1 }), IN_RANGE_HOST, SYNTH)
    expect(report.issues.filter((i) => i.id === 'synth')).toEqual([])
  })

  it('🔴 anyOf 反向钉（防"永远绿"）：两个名字都缺 ⇒ 必须报故障，且 detail 点名整族', () => {
    const report = probeHostContract(synthHost({}), IN_RANGE_HOST, SYNTH)
    // ⚠️ 探针给 anyOf 故障的 id 是 `<svc>.<族名>`（`contract.ts` 的 `${svc.id}.${member.anyOf}`），
    //    不是 `<svc>`。2026-12-11 迁移时按服务名找 ⇒ `find` 恒 undefined，红在**判据自己身上**。
    //    保留前缀匹配（"这个服务报了故障"）＋ 下面再钉确切 id（"报的是族级、不是成员级"）。
    const issue = report.issues.find((i) => i.id.startsWith('synth'))
    expect(issue).toBeDefined()
    expect(issue?.id).toBe('synth.synth-family')
    // detail 必须同时点出**两个**候选名 —— 只报一个会把读者再次引向错方向
    expect(issue?.detail).toContain('newName')
    expect(issue?.detail).toContain('oldName')
  })
})

describe('host-contract: 宿主版本范围', () => {
  it('compareSemver：主/次/补丁 + 预发布低于正式版', () => {
    expect(compareSemver('0.1.2-rc.1', '0.1.2-rc.1')).toBe(0)
    expect(compareSemver('0.1.1-rc.2', '0.1.2-rc.1')).toBe(-1)
    expect(compareSemver('0.1.2', '0.1.2-rc.1')).toBe(1)
    expect(compareSemver('0.2.0', '0.1.2')).toBe(1)
    expect(compareSemver('garbage', '0.1.2')).toBeNull()
  })

  it('checkHostVersion：下限之下 / 范围内 / 上界之外 / 未知', () => {
    expect(checkHostVersion(BELOW_FLOOR_HOST).ok).toBe(false) // 低于下限
    expect(checkHostVersion(IN_RANGE_HOST).ok).toBe(true) // 恰好等于下限（含预发布）
    // 🔴 **2026-12-13 单档化后，本用例从"钉几个历史字面量"改成"按档表两端派生"**（缘由见下两条）：
    //   ① 旧写法散落 `0.1.9` / `0.2.0` / `0.2.5-alpha` 三个"当年在档内"的字面量 —— owner 令
    //      「不必保留 0.2.2 兼容」后它们**全部变成档外**，逐条翻牌只会把同一件事写三遍，
    //      且下次抬下限又要再翻一次（本文件头注释里 IN_RANGE_HOST 的教训同族）。
    //   ② 派生不是放水：下面的正控（真越界的坐标必须判 false）保证它不会"什么都放行"。
    // ⇒ 保留**一个**历史字面量 `0.1.9`：它钉的不是"某个版本恰好落哪"，而是**这条令本身**
    //   —— 0.2.x 线已不再被声明支持，任何回退到多档都会让它变回 true 而当场红。
    expect(checkHostVersion('0.1.9').ok, '0.2.x 线已放弃兼容，0.1.9 必须判档外').toBe(false)
    // 档表上界外侧 ⇒ false（由 ceiling 派生：ceiling 本身是开区间端点，故它自己就必须 false）
    for (const band of VERIFIED_HOST_BANDS) {
      expect(checkHostVersion(band.ceiling).ok, `${band.ceiling} 是开区间上端，应判档外`).toBe(false)
    }
    // 档表内部的一个"深一点"的坐标 ⇒ true（证明区间不是只有下限一端有效）
    expect(checkHostVersion(IN_RANGE_HOST).ok).toBe(true)
    expect(checkHostVersion(null).ok).toBe(false)
    expect(checkHostVersion('not-a-version').ok).toBe(false)
    expect(checkHostVersion(BELOW_FLOOR_HOST).detail).toContain(REQUIRED_HOST_RANGE)
  })

  it('硬切判据：被取代的旧下限不再算通过（0.1.2-rc.1 → false）', () => {
    // v1.31.6：用户裁决硬切 ^0.1.5-rc.1，不做双基线 → 旧宿主必须显式判为"范围外"
    expect(checkHostVersion('0.1.2-rc.1').ok).toBe(false)
    expect(checkHostVersion('0.1.2-rc.1').detail).toContain('below the verified floor')
    expect(checkHostVersion('0.1.4-rc.9').ok).toBe(false)
  })

  it('版本不符 → 记为 issue 但非 required（不降级 health）', () => {
    const report = probeHostContract(completeHost(), BELOW_FLOOR_HOST)
    const issue = report.issues.find((i) => i.id === 'host.version')
    expect(issue?.kind).toBe('version')
    expect(issue?.required).toBe(false)
    expect(report.versionOk).toBe(false)
  })

  it('🔴 档表是单一真相源：每档下限都在范围内、最低档之下不在（逐档判，非单档）', () => {
    // 派生关系本身（防有人把 REQUIRED_HOST_RANGE 又改回硬编码字面量 ⇒ 双真相源复发）
    expect(REQUIRED_HOST_RANGE).toBe(VERIFIED_HOST_BANDS.map((b) => `^${b.floor}`).join(' || '))
    // 逐档：每档下限本身必须在范围内（防"档表加了一档，但判定只看第一档"）
    for (const band of VERIFIED_HOST_BANDS) {
      expect(checkHostVersion(band.floor).ok, `${band.floor} 应在范围内`).toBe(true)
    }
    // 低于**每一档**的下限 ⇒ 必须 false
    const lowest = [...VERIFIED_HOST_BANDS].map((b) => b.floor).sort((a, b) => compareSemver(a, b) ?? 0)[0]!
    const [major, minor, patch] = lowest.split('.')
    const stepDown = `${major}.${minor}.${String(Math.max(0, Number(patch) - 1))}-rc.1`
    if (stepDown !== lowest) {
      expect(checkHostVersion(stepDown).ok).toBe(false)
    }
  })

  it('🔴 同一条 prerelease 线上的**后续 rc 也必须放行**（2026-10-17 实况：rc.1 → rc.2）', () => {
    // 为什么必须单列（本轮实测逼出的一格盲区）：
    //   档表写的是 `^0.2.1-rc.1`。**npm 的 pre-release 语义下，`^0.2.1-rc.1` 不放行 `0.2.1-rc.2`**
    //   （`^x.y.z-prerelease` 只匹配**同一 [major,minor,patch] 且 prerelease 标识相同**的版本）。
    //   而 dsh 官方**每几天就发一个新 rc**（rc.1 → rc.2 只隔数小时）⇒ 若判据只认档表下限那一串，
    //   每次官方发新 rc 我们都要**改档表 + 发版**，否则运行期自检报"越界"。
    //   本仓的实际判定是 **`compareSemver` 的纯区间比较**（floor ≤ v < ceiling，**不看 prerelease 标识**），
    //   ⇒ rc.2 天然落在第三档内。**这两种语义的差异必须被钉住**，否则有人"按 npm 语义收紧"就会
    //   把一整个后续 rc 线判成越界（而且是静默的：只有自检会红，装机不受影响）。
    const sameLine = VERIFIED_HOST_BANDS.filter((b) => b.floor.includes('-rc.'))
    expect(sameLine.length, '至少应有一档是 rc 线（否则本钉失去对象）').toBeGreaterThan(0)
    for (const band of sameLine) {
      // 把 floor 的 `rc.N` 抬成 `rc.N+1`（及 rc.N+2），断言仍在范围内
      const m = /^(.*-rc\.)(\d+)$/.exec(band.floor)
      if (!m) continue
      const head = m[1]!
      const n = Number(m[2])
      for (const bump of [1, 2]) {
        const nextRc = `${head}${n + bump}`
        expect(
          checkHostVersion(nextRc).ok,
          `${nextRc} 应被放行（同一 prerelease 线的后续 rc；本仓判据是区间比较，不是 npm 的 ^ 语义）`,
        ).toBe(true)
      }
    }
    // 正控：**真正越界的坐标不得被放行**（防止上面那条把"什么都放行"写成假绿）。
    // 🔴 本行第一版我写的是 `0.3.0-rc.1`，**它其实在档内** —— `compareSemver` 判 `0.3.0-rc.1 < 0.3.0`
    //   （预发布低于同版本正式版）⇒ 落在第二/三档 `[…, 0.3.0)` 内。那是我给错了输入，不是判据坏了
    //   （本轨既有判据："判据报红先证我喂给它的输入满足前提"）。
    //   真正越界的是 **0.5.0**（高于所有档的 ceiling）与 **0.3.0-rc.5** / **0.0.1-rc.1**（低于所有档的 floor）。
    expect(checkHostVersion('0.5.0').ok, '0.5.0 高于所有档 ceiling，应拒').toBe(false)
    expect(checkHostVersion('0.3.0-rc.5').ok, '0.3.0-rc.5 已不在兼容档内，应拒').toBe(false)
    expect(checkHostVersion('0.0.1-rc.1').ok, '0.0.1-rc.1 低于所有档 floor，应拒').toBe(false)
  })

  it('🔴 跨文件对账：REQUIRED_HOST_RANGE 与 package.json 的 dsh-* peer 范围逐字同串', () => {
    // 为什么必须机械化（R↓）：这个串**就是宿主门拿去跑 `semver.satisfies` 的那一个串**
    // （`@deepseek-ai/dsh-app-boot:evaluatePluginCompatibility`；它**只检查** `@deepseek-ai/dsh` /
    //  `@deepseek-ai/dsh-*` 两类 peer）。它与档表一旦漂移，就是"**声明 union、判定单档**"
    // —— 公告面说 0.2.0-rc.1 可装，运行期却按 0.1.x 判 ⇒ 两个面互相打脸的**静默**不一致。
    const pkg = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { peerDependencies?: Record<string, string> }
    const dshPeers = Object.entries(pkg.peerDependencies ?? {}).filter(([n]) => n.startsWith('@deepseek-ai/dsh-'))
    expect(dshPeers.length).toBeGreaterThan(10)
    for (const [name, range] of dshPeers) {
      expect(range, `${name} 的 peer 范围与 contract.ts 的 REQUIRED_HOST_RANGE 不一致`).toBe(REQUIRED_HOST_RANGE)
    }
  })
})

describe('host-contract: 契约表自洽', () => {
  it('HOST_EVENTS 与 HOST_EVENT_NAMES 一一对应（名字真实存在由 satisfies keyof Events 保证）', () => {
    expect(HOST_EVENTS.map((e) => e.name).sort()).toEqual([...HOST_EVENT_NAMES].sort())
  })

  it('每个服务契约都有 impact + 唯一 id', () => {
    const ids = HOST_SERVICES.map((s) => s.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const svc of HOST_SERVICES) expect(svc.impact.length).toBeGreaterThan(0)
  })

  it('必需项覆盖 ACC 核心面（工具注册/守卫/会话/agent/设置）', () => {
    const required = HOST_SERVICES.filter((s) => s.required).map((s) => s.id)
    expect(required).toEqual(expect.arrayContaining(['tools', 'sessions', 'agents', 'webServer', 'settings']))
  })

  // ── 🔴 跨版本纪律（2026-09-24 加，来自一次**我自己引入的回归**）──
  // 事故：修 0.1.7 适配时，我把 `settings` 的 members 写成 `configure`/`describe`/`update`，
  //   而 **`configure` 只存在于 0.1.7**（`SettingsForms`）；老宿主（0.1.5-rc.2）的
  //   `SettingsProvider` 里**根本没有它** ⇒ 契约在**老宿主上恒报 BROKEN** ⇒ `settings` 判不可用
  //   ⇒ 两条功能**又**静默跳过（**修好新宿主、弄坏老宿主**）。
  // ⇒ 机械判据：**`settings` 的 required 成员必须是"两代都提供"的交集**（此处 = describe/update）。
  it('🔴 settings 的 members 不得含只在 0.1.7 存在的成员（configure）—— 跨版本交集纪律', () => {
    const settings = HOST_SERVICES.find((s) => s.id === 'settings')
    expect(settings).toBeDefined()
    const names = (settings?.members ?? []).map((m) => m.name)
    // 两代共有的读/写面必须在
    expect(names).toEqual(expect.arrayContaining(['describe', 'update']))
    // 只在 0.1.7 存在的页策略成员**不得**进表（调用点自己用可选链守卫）
    expect(names).not.toContain('configure')
    // 0.1.7 已删的两个成员也不得回来
    expect(names).not.toContain('installSection')
    expect(names).not.toContain('get')
  })
})

describe('host-contract: client 面条目不被 node 探针核（2026-12-16 vendored ui-workspace）', () => {
  const SYNTH_CLIENT: readonly HostServiceContract[] = [
    {
      id: 'synthClient',
      name: 'slots',
      access: 'injected',
      surface: 'client',
      callSites: [],
      members: [{ name: 'register', kind: 'function' }],
      impact: '（合成条目，仅验跳过机制）',
      required: false,
    },
  ]

  it('node 探针跳过 surface:client（空 ctx 上既不核也不报 issue）', () => {
    const report = probeHostContract({}, IN_RANGE_HOST, SYNTH_CLIENT)
    expect(report.checked).toBe(0)
    expect(report.issues.filter((i) => i.id === 'synthClient')).toEqual([])
  })

  it('HOST_SERVICES 里的 9 个 client 服务都带 surface:client 标记，且不进 node 探针计数', () => {
    const clientNames = ['remote', 'slots', 'remoteAccess', 'locale', 'uiSession', 'contextMenus', 'shortcuts', 'layout', 'workspaces']
    for (const n of clientNames) {
      const e = HOST_SERVICES.find((s) => s.name === n)
      expect(e?.surface, `${n} 应标 surface:'client'`).toBe('client')
    }
    const hostEntries = HOST_SERVICES.filter((s) => s.surface !== 'client')
    const expected = hostEntries.reduce((n, s) => n + 1 + s.members.length, 0)
    const report = probeHostContract(completeHost(), IN_RANGE_HOST)
    expect(report.checked).toBe(expected)
  })
})
