/**
 * surface/routes/subscriptions.ts — `/serenity/subscriptions`：轨迹消息订阅的只读读数。
 */

import type { Context } from 'cordis'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { readTrajectorySubscriptions } from '../../kernel/ccc.js'
import { subscriptionStats, subscriptionEval } from '../../trajectory/subscriptions.js'
import { cccRootForCwd } from '../../kernel/ccc-roots.js'
import { sendJson } from '../http-io.js'
import { resolveWorkspace, trajectoryLabel, type RouteTable } from '../shared-read.js'

const SUBSCRIPTIONS_PATH = '/serenity/subscriptions'

export function registerSubscriptionsRoute(webServer: RouteTable, ctx: Context): void {
  // /serenity/subscriptions：轨迹消息订阅的**只读**读数（v1.108.0，owner 2026-11-01 P3）  //
  // 🔴 为什么必须有这个端点（而不是让面板自己读文件）：
  //    ① **投递计数只存在于插件进程内**（`trajectory/subscriptions.ts` 的模块级表），
  //       面板是浏览器里跑的，**读不到进程内存**；② `privacy-scan` 与「取数单一出口」都要求
  //       面板不自己解析 CCC 配置。⇒ 服务端取数、面板只渲染（与 `/serenity/status` 同规格）。
  //
  // ⚠️ **只读**：本端点**不接受写**。订阅表是**配置**，改了要热生效的语义尚未定义
  //    （CRO 开关那种热生效是另一套机制，⛔ 不要顺手把它当模板）⇒ 只读先上线，
  //    写面等 owner 明确要"页面里改订阅"再做（D85：一次只改一件事）。
  webServer.register({
    kind: 'exact',
    path: SUBSCRIPTIONS_PATH,
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      try {
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: 'method not allowed' })
          return
        }
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        const workspace = resolveWorkspace(ctx, {
          sessionId: url.searchParams.get('sessionId') ?? undefined,
          workspace: url.searchParams.get('workspace') ?? undefined,
        })
        const root = cccRootForCwd(workspace) ?? ''
        // 配置（**渲染成"谁盯谁"的意图**）＋ 投递读数（**实际发生了没有**）——两者必须分开给：
        // 一个配了但从未出现在读数里的订阅 = 还没触发过，⛔ 不是"在工作"。
        const { subs, problems } = root ? readTrajectorySubscriptions(root) : { subs: [], problems: [] }
        sendJson(res, 200, {
          root,
          // 🔴 每条轨迹同时给**原始名**与**展示名**（v1.111.0，owner：面板「太丑陋了…怎么让人看得懂呢」）。
          //    原始目录名形如 `2026-10-23--butler--家庭容器治理管家`（20+ 字符）⇒ 在 420px 窄栏里
          //    被 `text-overflow: ellipsis` 截成一团，**看不懂谁盯谁**。
          //    展示名 = 编码（`butler`）＋ `--` 之后的描述（`家庭容器治理管家`），日期前缀是**排序信息**，不是身份。
          //    ⚠️ 解析用 `trajectory/core.ts` 的既有函数（`parseTrajectoryCode` / `trajectoryDescOf`）——
          //    ⛔ 不在这里另写一份"剥日期"的逻辑：那会长出第二份会漂的实现（同 `resolveWorkspace` 的理由）。
          //    ⚠️ 原始名**仍然保留**：配置里写的就是它，用户要按它去 serenity.json 改。
          subscriptions: subs.map((s) => ({
            watcher: s.watcher,
            members: s.members,
            note: s.note ?? null,
            watcherLabel: trajectoryLabel(s.watcher),
            memberLabels: s.members.map((m) => trajectoryLabel(m)),
          })),
          problems,
          // 投递键是 `watcher←member`（两端都是原始名）；展示名在面板侧按同一函数解析。
          deliveries: subscriptionStats(),
          // 🔴 评估计数：回答「**这个机制到底有没有在跑**」。
          //    只有 deliveries 时，「没装配」与「装配了但从未命中」在面板上完全同形（都空）。
          eval: subscriptionEval(),
        })
      } catch (err: any) {
        sendJson(res, 400, { error: err.message ?? String(err) })
      }
    },
  })
}
