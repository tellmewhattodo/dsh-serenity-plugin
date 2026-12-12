/**
 * host-call-sites.test.ts — **宿主调用面**的机械对账（2026-12-11，工程化补丁）
 *
 * ## 它回答的那个问题
 *
 * 「**我们到底依赖了宿主什么？**」
 *
 * ## 为什么需要它（0.3.0-alpha.1 调研轮的真实代价）
 *
 * 宿主把 `sessionProjections.snapshot` 标 `@deprecated`，而 `probeHostContract`
 * **一个字都不报** —— 它只查"成员存在且是函数"，成员确实还在。
 * 最后是我用 78 行 grep 手工拼出调用面才敢下结论，而 grep 是本仓
 * **最不可靠**的证据形式（D-10：递归 grep 默认跳过隐藏目录，曾让 4 个 MSM 静默失效）。
 *
 * ⇒ 把调用面变成**可机械判定**的三条：
 *   ① **用了但没登记** ⇒ 红（"偷偷用了没声明的宿主能力"）
 *   ② **登记了但没用** ⇒ 红（`agentLoop` 那种陈旧声明）
 *   ③ **登记了不存在的路径** ⇒ 红（改名后本栏悄悄过期）
 *
 * ## 扫描域（🔴 判据的核心，别改窄）
 *
 * `src/**` 全树（含 `.tsx`）。⛔ **不跳过隐藏目录**（D-10 的直接教训）。
 * 排除：`src/host/contract.ts` 自己（它是登记表，不是调用者）。
 *
 * ## 它认什么形态（⛔ 这是"检测器"的判别力所在）
 *
 * | 形态 | 例子 | 计入 |
 * |---|---|---|
 * | 直接属性访问 | `ctx.agents.create(…)` | ✅ |
 * | 可选链 | `ctx.agents?.get(id)` | ✅ |
 * | 类型化读取器 | `hostAgents(ctx)?.create(…)` | ✅（按**服务名**计） |
 * | 通用读取 | `hostService(ctx, 'webServer')` | ✅ |
 * | 注释里的提及 | `// ctx.agents.get(…)` | ❌ **必须排除**（否则记录本身成假阳性源） |
 *
 * ⚠️ 最后一行是本仓付过代价的形态：「**记录删除**与**断言存在**共用扫描域时，
 * 记录本身成假阳性源」（v1.139.26 回填闸那一轮）。
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { HOST_SERVICES } from '../src/host/contract.js'

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src')

/** 递归收集 `.ts` / `.tsx`（**不跳隐藏目录** —— D-10） */
function collect(): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name)
      if (e.isDirectory()) walk(p)
      else if (/\.tsx?$/.test(e.name)) out.push(p)
    }
  }
  walk(SRC)
  return out
}

/**
 * 剥掉注释，只留代码。
 *
 * 🔴 **必需**：契约里自己就大量引用 `ctx.agents.get(…)` 作为说明文字。
 * 不剥 ⇒ 登记表把自己算成调用点 ⇒ 每条都"用了但没登记"的假红。
 * （同族先例：v1.139.26 回填闸第一版把注释里引用的旧版本号判成违规。）
 */
function stripComments(src: string): string {
  // 块注释 → 空；行注释 → 空。字符串里的 `//` 会被误伤，但本项目的 URL/路径都不含 `ctx.`，
  // 且误伤的方向是"少算调用点"（会红，不会假绿）⇒ 可接受，且被下面的正控兜住。
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')
}

/** `hostXxx(ctx)` 读取器 → 服务名（access.ts 的导出名与服务名的映射） */
const READER_TO_SERVICE: Record<string, string> = {
  hostSessions: 'sessions',
  hostAgents: 'agents',
  hostWebServer: 'webServer',
  hostSettings: 'settings',
  hostWeb: 'web',
  hostAgentDefaultModel: 'agentDefaultModel',
  hostSessionCwds: 'sessions',
}

interface Hit {
  file: string
  service: string
  /** 命中的源码片段（用于报告，⛔ 不参与判定） */
  snippet: string
}

/** 扫一份源码，找出所有宿主调用 */
function scanSource(file: string, raw: string): Hit[] {
  const code = stripComments(raw)
  const hits: Hit[] = []
  const push = (service: string, snippet: string): void => {
    hits.push({ file: relative(SRC, file).replace(/\.tsx?$/, ''), service, snippet })
  }

  /**
   * 🔴 **cordis 自己的上下文方法不是宿主服务**（2026-12-11 首跑即抓到的假阳性）。
   *
   * `ctx.inject(['slots', …], cb)` 是 cordis 的**依赖声明 API**，`ctx.get` / `ctx.on` /
   * `ctx.effect` / `ctx.plugin` 同理。把它们当成"用了名为 inject 的宿主服务"，
   * 会让本测试报一条**永远修不掉的假红**——那比不报更糟（人会开始无视它）。
   *
   * ⚠️ 判据不是"遇到不认识的就去白名单"（那是把检测器阉了），而是：
   *   **cordis 框架自带的成员**才进这个集合，宿主业务服务一律照扫。
   */
  const CORDIS_METHODS = new Set(['get', 'on', 'effect', 'plugin', 'inject', 'emit', 'waterfall', 'set'])

  // ① 直接属性访问：ctx.<service> / agent.ctx.<service> / 任意 .ctx.<service>
  for (const m of code.matchAll(/\bctx\s*\??\.\s*([a-zA-Z_$][\w$]*)/g)) {
    const svc = m[1]!
    if (CORDIS_METHODS.has(svc)) continue
    push(svc, m[0]!)
  }

  // ② 类型化读取器：hostXxx(ctx)
  for (const m of code.matchAll(/\b(host[A-Z][\w$]*)\s*\(/g)) {
    const svc = READER_TO_SERVICE[m[1]!]
    if (svc !== undefined) push(svc, m[0]!)
  }

  // ③ 通用读取：hostService(ctx, '<name>') / hostInjected(ctx, '<name>')
  //
  // 🔴 **首版正则在这里出了假阴性**（2026-12-11 首跑后自纠）：
  // 原写法 `host(?:Service|Injected)\s*(?:<[^>]*>)?\s*\(` 会被**泛型里含 `>`** 的形态打穿 ——
  // 实际代码大量写 `hostService<{ list?: () => Promise<…> }>(ctx, 'sessionPersistence')`，
  // 泛型参数里带 `=>` ⇒ `<[^>]*>` 在第一个 `>` 处收尾失败 ⇒ **整条匹配不上**。
  // 后果：`sessionPersistence` / `tokenMeter` / `connection` / `subagents` / `sessionProjections`
  // **明明在用却被报"零调用"** —— 正是判据 ⑮ 那个方向（绿/红都因为它没读到）。
  //
  // ⇒ 修法：**不解析泛型**，直接找 `hostService` / `hostInjected` 后面第一个字符串字面量参数。
  //
  // 🔴 **2026-12-13 第二次自纠：服务名允许 `.`**（v1.141.2 首跑即抓到）。
  // 原字符类是 `[\w$]+`，而宿主真有**带点**的服务名：`connection.authentication`
  // （`client-connection` 里 `new ConnectionAuthentication(ctx)` 单独 provide 的子服务，
  //  `inject: ['connection', 'connection.authentication', 'credentials']` 逐字如此）。
  // 后果：契约登记了它、代码也真在 `hostService(ctx, 'connection.authentication')` 调它，
  // 判定器却报「登记了但零调用」——**这是检测器读数错误，⛔ 不是陈旧声明**。
  // ⚠️ 处置方向必须记牢：**修检测器，⛔ 不要给这个服务加白名单**（那是把判别力阉掉）。
  // 这与判据 ⑮/D338 同族：扫描域不覆盖缺陷域时，它红起来的样子和真缺陷一模一样。
  for (const m of code.matchAll(/\bhost(?:Service|Injected)\b[\s\S]{0,400}?\(\s*[^,()]+,\s*['"]([\w$.]+)['"]/g)) {
    push(m[1]!, m[0]!)
  }

  return hits
}

/** 全部命中（去重到 文件×服务） */
function allHits(): Hit[] {
  const out: Hit[] = []
  for (const f of collect()) {
    if (f.endsWith(join('host', 'contract.ts'))) continue // 登记表自己不是调用者
    out.push(...scanSource(f, readFileSync(f, 'utf-8')))
  }
  return out
}

const registered = new Set(HOST_SERVICES.map((s) => s.name))

describe('宿主调用面：契约 ⇄ 代码 双向对账', () => {
  it('正控：扫描确实读到了东西（⛔ 防空集空转成绿）', () => {
    // 「零结果」型断言（下面两条）**必须**配正控 —— 否则扫描域一失效就全绿。
    // 本仓判据 ⑮：抽取式判据的取数域失效 ⇒ 断言在空集上空转 ⇒ 绿，且无信号。
    const hits = allHits()
    expect(hits.length).toBeGreaterThan(30)
    const services = new Set(hits.map((h) => h.service))
    expect(services.size).toBeGreaterThan(5)
  })

  it('① 代码用了的宿主服务，必须在 HOST_SERVICES 里登记', () => {
    const unregistered = new Map<string, string[]>()
    for (const h of allHits()) {
      if (registered.has(h.service)) continue
      const list = unregistered.get(h.service) ?? []
      if (!list.includes(h.file)) list.push(h.file)
      unregistered.set(h.service, list)
    }
    const report = [...unregistered.entries()]
      .map(([svc, files]) => `  · ${svc}  ← ${files.join(', ')}`)
      .join('\n')
    expect(
      unregistered.size,
      `以下宿主服务被代码使用但未在 host/contract.ts 的 HOST_SERVICES 登记：\n${report}\n` +
        '处置：① 若是真依赖 ⇒ 补登记（含 members/impact/required）② 若是误扫 ⇒ 修检测器（⛔ 不要靠加白名单）',
    ).toBe(0)
  })

  it('② HOST_SERVICES 登记的每项，必须真的被用到（挡住陈旧声明）', () => {
    const used = new Set(allHits().map((h) => h.service))
    const stale = HOST_SERVICES.filter((s) => !used.has(s.name)).map((s) => `${s.id}(${s.name})`)
    expect(
      stale,
      `以下服务在契约里登记但代码**零调用**（陈旧声明 ⇒ 应删除，否则 inject 会要求一个不需要的服务）：\n` +
        stale.map((s) => `  · ${s}`).join('\n'),
    ).toEqual([])
  })

  it('③ 登记的 callSites 路径必须真实存在（挡住改名后悄悄过期）', () => {
    const missing: string[] = []
    for (const svc of HOST_SERVICES) {
      for (const site of svc.callSites ?? []) {
        const bare = site.split('#')[0]!
        const abs = join(SRC, bare)
        let ok = false
        try {
          ok = statSync(abs + '.ts').isFile()
        } catch {
          try {
            ok = statSync(abs + '.tsx').isFile()
          } catch {
            ok = false
          }
        }
        if (!ok) missing.push(`${svc.id} → ${site}`)
      }
    }
    expect(missing, `以下 callSites 指向的文件不存在（本条防"改名后契约悄悄过期"）：\n${missing.join('\n')}`).toEqual([])
  })
})
