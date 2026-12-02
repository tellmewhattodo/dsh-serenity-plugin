/**
 * browser/route-match.ts —— **URL 路径通配匹配**（纯函数，零 I/O，零依赖）
 *
 * owner 令（2026-12-02）：「这个机制强化下 —— 除了按站，还支持按站里的 url 支持通配」
 *
 * ## 为什么要这一层（⛔ 别在这里重新发明）
 *
 * 站点级 `BROWSER/<domain>/SKILL.md` 解决「这个站有什么坑」；
 * 但同一个站里**不同功能页面的坑完全不同**（页面设计器的坑 ≠ 工单列表的坑）。
 * 把它们的经验都堆进一份 SKILL.md ⇒ 打开任何页面都注入全部，8 KB 立刻见底，
 * 且读者要在无关内容里找自己那一段。
 *
 * ## 三条设计裁决（都有代价，别只看结论）
 *
 * 1. **只支持两种通配**：`*`（匹配**一段**，不含 `/`）与 `**`（匹配**零到多段**）。
 *    ⛔ **不做正则**：`routes.json` 是人写的配置数据，把正则放进去等于让人在配置里
 *    写可执行逻辑 —— 那是一个没人审的注入面。两种通配能表达的分层已经够用。
 *
 * 2. **必须全串匹配**（⛔ 不是子串包含）。`/a/b` 不能命中 `pattern: /a`。
 *    子串语义会让 `/api` 意外吃掉 `/api-v2-evil` —— 那种错**不会报错**，只会静默注入错的经验。
 *
 * 3. **`**` 可以出现在中段**（`/x/**\/y`）。这是唯一需要回溯的情形，
 *    用逐段 DP 而不是递归回溯：路径段数是有限的（通常 < 20），DP 不会退化。
 *
 * ## 失败方向
 *
 * 非法 pattern（语法坏）⇒ 返回 `false` 并**不抛错**。调用方逐条独立判定，
 * 一条坏 pattern ⛔ 不许带走其余路由（与 ledger「一条坏记录不带整份台账」同口径）。
 */

/**
 * 把 URL 路径切成段（去掉首尾 `/`，忽略空段）。
 *
 * 🔴 查询串与 hash **不参与匹配**：`?id=1` 天天变，而经验描述的是"页面"不是"某一次请求"。
 *    本函数只接受 `pathname`；调用方负责先 `new URL(u).pathname`。
 */
export function splitPath(pathname: string): string[] {
  if (typeof pathname !== 'string' || pathname === '') return []
  return pathname.split('/').filter((s) => s !== '')
}

/**
 * 一维通配匹配：`pattern` 与 `value` 都是**单段**（不含 `/`）。
 *
 * 只支持 `*`（任意长度，含空）。`?` 与字符类刻意不支持 —— 见文件头裁决 1。
 */
function matchSegment(pattern: string, value: string): boolean {
  // 常见的无通配情形走快路径（绝大多数 pattern 是字面量）
  if (!pattern.includes('*')) return pattern === value
  // 逐段做经典的通配 DP（避免递归回溯在最坏情形下指数爆炸）
  const p = pattern
  const v = value
  // dp[j] = p 的前 i 个字符能否匹配 v 的前 j 个字符
  let prev: boolean[] = new Array<boolean>(v.length + 1).fill(false)
  prev[0] = true
  for (let i = 1; i <= p.length; i++) {
    const cur: boolean[] = new Array<boolean>(v.length + 1).fill(false)
    const ch = p.charAt(i - 1)
    if (ch === '*') {
      // `*` 可以吃掉零个也可以吃掉一个（然后继续吃）
      cur[0] = prev[0] === true
      for (let j = 1; j <= v.length; j++) cur[j] = prev[j] === true || cur[j - 1] === true
    } else {
      for (let j = 1; j <= v.length; j++) cur[j] = prev[j - 1] === true && ch === v.charAt(j - 1)
    }
    prev = cur
  }
  return prev[v.length] === true
}

/**
 * 路径通配匹配（**全串**，见裁决 2）。
 *
 * @param pattern 形如 `/tgpd/page-designer/*` 或 `/tgpd/**`；必须以 `/` 开头（否则视为非法）
 * @param pathname URL 的 pathname（形如 `/tgpd/page-designer/lin_xuqiu_header/2940122`）
 * @returns 是否命中；非法 pattern 一律 `false`（⛔ 不抛错）
 */
export function matchUrlPattern(pattern: string, pathname: string): boolean {
  if (typeof pattern !== 'string' || typeof pathname !== 'string') return false
  // 裁决 1 的守卫：只认以 `/` 开头的绝对路径 pattern。
  // ⛔ 放行相对 pattern 会让"这条规则匹配哪些页"变成要靠猜的问题。
  if (!pattern.startsWith('/')) return false

  const pat = splitPath(pattern)
  const val = splitPath(pathname)

  // 段级 DP：dp[i][j] = pat 前 i 段能匹配 val 前 j 段
  // `**` 是唯一需要跨段转移的记号，故用二维表而不是一维。
  const dp: boolean[][] = Array.from({ length: pat.length + 1 }, () =>
    new Array<boolean>(val.length + 1).fill(false),
  )
  dp[0]![0] = true
  for (let i = 1; i <= pat.length; i++) {
    const seg = pat[i - 1] ?? ''
    const row = dp[i] as boolean[]
    const above = dp[i - 1] as boolean[]
    if (seg === '**') {
      // `**` 的两条转移，**别把它们的职责记混**（我第一版注释就写错了，实测推翻）：
      //   · `dp[i][0] = dp[i-1][0]` —— 只决定「pattern 已消费完、而 path 一段都不剩」这一列。
      //     它**唯一**被读到的时候是基准情形（val 为空），例：`/**` 匹配 `/`。
      //   · `dp[i][j] = dp[i-1][j] || dp[i][j-1]` —— 真正的"吃掉 0..n 段"：
      //     取上一行同列（吃掉零段）或本行左一格（再吃一段）。
      //     例：`/a/**` 匹配 `/a` 走的是 `j=1` 那格，**不经过 dp[i][0]**。
      // ⇒ 变异 `dp[i][0]=false` 只会让 `/**` vs `/` 红；要抓"`**` 不吃零段"必须变异**这一行**。
      row[0] = above[0] === true
      for (let j = 1; j <= val.length; j++) row[j] = above[j] === true || row[j - 1] === true
    } else {
      for (let j = 1; j <= val.length; j++) {
        row[j] = above[j - 1] === true && matchSegment(seg, val[j - 1] ?? '')
      }
    }
  }
  return dp[pat.length]?.[val.length] === true
}
