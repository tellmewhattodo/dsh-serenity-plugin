/**
 * dsh-serenity-hooks — client half 入口（浏览器 bundle）
 *
 * 注册 UI 面：
 *  - conversation.session.header.actions — 头部状态徽章（绿点 + safe-mode 开关），
 *    点击徽章展开详情卡（CCC/守卫 + 大开关）。
 *  - conversation.input.dock — 非图片文件粘贴自动落盘（v1.24.1）：非图片文件粘贴 →
 *    _tmp/files_from_user/ + draft 追加路径提示（随发送进消息），agent 经 CCC MSM 处理。
 *    图片不拦、不落盘，走 DSH 原生图片链路（owner 2026-12-18 令）。
 *  - settings.section — dsh 原生设置面板的 serenity-hooks 简单配置页（v1.21 分层：
 *    开关/阈值走 DSH settings；账号列表走宁静号高级面板）。
 * Export 纪律：只暴露 cordis apply 面。
 */

import type {} from '@deepseek-ai/dsh-client-ui-conversation'
import type {} from '@deepseek-ai/dsh-client-ui-settings'
// v1.31.6 适配 0.1.5-rc.1：session 作用域类型面被抽成独立包。
//  - `SessionStandardProps.sessionId`（session-scope slot props 的标准套件）：ui-conversation → ui-session
//  - `Context.sessions`（client 面 ISessions）：ui-session 自己 import 了 api-session-controller/client
// 故本行**一个空类型 import 同时修好两条**（缺它则 props.sessionId / ctx.sessions 在 client 半编译不过）。
// 纯类型导入 → transform 期擦除，不触 client bundle purity 插件，PLATFORM_MODULES 无需改动。
import type {} from '@deepseek-ai/dsh-client-ui-session'
// v1.28.0 适配 0.1.2-rc.1（A1 补充）：官方 feature 插件经 ui-renderer/client 类型 import
// 获得 Context.slots 等 client 面声明合并（原 dsh-client-runtime 包提供；rc.1 已删）。
import type {} from '@deepseek-ai/dsh-client-ui-renderer'
// 🆕 v1.51.2：`tool.call.toolview` 这个 SlotMap 条目**由宿主包 ui-tool 声明**（模块增强）
// ⇒ 必须**真的把它 import 进来**。🔴 只加 devDependency ＋ `paths` 条目**不够**：
//    `paths` 只是一张映射表，**没有任何 import 时那个 `.d.ts` 根本不进本程序**
//    ⇒ 增强不生效、`slots.register({name:'tool.call.toolview'})` 被判"不在 SlotMap"
//    （2026-09-29 实测：TS2344 ＋ TS2769，槽名被列进一串它不认识的名字里 —— 这条错误正是
//      "接了真契约"才暴露出来的；本地 `declare module` 那版会把这个事实**盖住**）。
// 走**公开包入口**（`/client`），不是宿主内部实现路径（§2.4-1 禁止后者）。
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
// 🆕 v1.51.3：`conversation.chat.turnTail` 这个槽条目**由宿主包 ui-chat 声明**（同一个道理 ——
// 没有 import 就没有模块增强）。写在**注册点**，是为了让这一行自足：
// 即便哪天 `diagram-tail.ts` 不再 import 该包，槽名在这里仍解析得到。
import type {} from '@deepseek-ai/dsh-client-ui-chat/client'
// v1.28.0 适配 0.1.2-rc.1（A1）：dsh-client-runtime 包已删 →
// ClientContext 用官方同款 `Context as ClientContext` from '@deepseek-ai/cordis'。
// 🔴 v1.47 适配 0.1.7-rc.1：`SettingsScope`/`SettingsScopeSpec` 与 `settingsScope` 服务**已从
//    `dsh-client-ui-settings` 移除**（实测：该包 client 面只导出 ConfigForms / ConfigForm /
//    SettingsSchemaService / SettingsDescribe*）⇒ 设置页数据改走 `ctx.configForms`
//    （按 profile 条目 Config 投影的表单），注册面改走 `configForms.whileServed`。
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { SafeModePanel, type SerenityHeaderInjected } from './SafeModePanel.js'
import { EnvironmentAdapter } from './serenity-ui/EnvironmentAdapter.js'
import type {} from '@deepseek-ai/dsh-client-ui-session-panel/client'
import { FileFallbackDock, FileFallbackInjected } from './FileFallbackDock.js'
import { uploadFile } from './file-fallback-api.js'
import { SettingsSection, SettingsSectionInjected, SerenitySimpleWire } from './SettingsSection.js'
import { DiagramToolView } from './DiagramToolView.js'
import { SerenityBashToolView } from './SerenityBashToolView.js'
import { SERENITY_BASH_TOOL_NAME } from './serenity-bash-result.js'
import { DiagramImageTail, diagramTailInjected } from './DiagramImageTail.js'
import { apply as applyWorkspace, inject as workspaceInject } from './workspace/index.ts'
import { createReplaceReloader, isInitialBoot } from './hmr-reload.js'

// v1.51.3 加 `uiConversation`：轮尾图行要用宿主的 Chat 快照（`binding().target('chat')`）
// 与宿主的会话授权图片 URL 缓存（`imageUrl` / `peekImageUrl`）—— 两者都在这个服务上。
// 🔴 2026-12-16 v1.151.1 修复真机 boot 死锁：本插件同时承担 ui-workspace 的 client 半并
// 注入 `conversation` / `uiConversation` —— 而那两个服务所在的插件（ui-conversation）
// 自己在等 `uiWorkspace`（由本插件 applyWorkspace 提供）⇒ 顶层 inject 里只要留着它们，
// 两插件互相等待、web boot 起不来（v1.151.0 实测：web boot: 2 required entries did not
// activate）。顶层只留 workspace 那套（+ configForms）；`conversation` / `uiConversation`
// 改由 apply 里的嵌套 ctx.inject 等 ui-workspace 就位后再注册。
export const inject = [
  ...new Set([
    'configForms',
    ...workspaceInject,
  ]),
]

/** 设置页命名空间 = profile 条目 id（与 host 侧 `SERENITY_SETTINGS_NS` 同值；单一真相源在 host 侧常量，此处只作字面量引用） */
const SERENITY_SETTINGS_NS = 'serenity-hooks'

/**
 * ui-workspace 的 recentViewLimit：v1 不接宿主同步配置（本插件 Config 无该 volatile 字段），
 * 用官方缺省值 10 —— 只实现 RecentSessionViews 用到的 ObservableSnapshot 两面。
 */
const WORKSPACE_CONFIG = {
  recentViewLimit: { getSnapshot: () => 10, subscribe: () => () => {} },
}

export function apply(ctx: ClientContext): void {
  // HMR 换入本插件新客户端包时会拆本插件 fiber；本插件提供 uiWorkspace（宿主 ui-conversation/ui-chat/ui-sidebar 注入它），
  // 级联重启后 composer 解析不到 conversation 服务而崩（输入框消失）⇒ 非页面卸载时直接刷新整页。
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const win = window as Window & { __serenityReloadRequested?: boolean }
    if (!isInitialBoot(document)) {
      if (win.__serenityReloadRequested !== true) window.location.reload()
      return
    }
    const reloadOnReplace = createReplaceReloader(window)
    ctx.effect(() => () => { reloadOnReplace() }, 'serenity: full reload on client plugin replacement')
  }
  // 左侧会话列表 / 工作区浏览：官方 ui-workspace 的 fork（官方行已在 cordis.patch.yml 里 disabled）。
  // 必须先于下面的嵌套 inject 调用：UiWorkspaceService 的构造就提供 `uiWorkspace` 服务，
  // 那是 ui-sidebar / ui-conversation 等插件等的东西（它们就绪后才会有 conversation / uiConversation）。
  applyWorkspace(ctx, WORKSPACE_CONFIG as never)
  // v1.22.4 定稿：container_trajectory rebuild 复用旧会话原地清空（turn 结束 surface replace），
  // 无新会话创建 → 无需 client 自动切换（同会话 id、同工作区天然保持）。
  ctx.inject(['slots', 'conversation', 'sessions', 'configForms', 'uiConversation'], (scope: ClientContext) => {
    scope.effect(
      () =>
        scope.slots.register(
          {
            name: 'conversation.session.header.actions',
            id: 'serenity-safe',
            order: 10,
            inject: (): SerenityHeaderInjected => ({
              openSession: (sessionId: string) => {
                const uiWorkspace = scope.get('uiWorkspace') as
                  { openSession?: (target: unknown) => void } | undefined
                uiWorkspace?.openSession?.(sessionId)
              },
            }),
          },
          SafeModePanel,
        ),
      'serenity: header status badge',
    )

    // Session 面板 Environment 段：轨迹/容器/工作树/时间线（宿主 ui-session-panel 槽位）。
    scope.effect(
      () =>
        scope.slots.inject('conversation.session.panel.environment.row', () =>
          scope.slots.register(
            { name: 'conversation.session.panel.environment.row', id: 'serenity-environment', order: 10 },
            EnvironmentAdapter,
          )),
      'serenity: session environment row',
    )

    // 任意文件粘贴自动落盘（v1.24.1）：input.dock 条目——非图片文件粘贴 →
    // _tmp/files_from_user/ + draft 追加路径提示（随发送进消息，不自动发送）；无 UI
    scope.effect(
      () =>
        scope.slots.register(
          {
            name: 'conversation.input.dock',
            id: 'serenity-file-fallback',
            order: 110,
            inject: (): FileFallbackInjected => ({
              uploadFile: (file, sessionId) => uploadFile(file, sessionId),
            }),
          },
          FileFallbackDock,
        ),
      'serenity: file fallback dock',
    )

    // v1.21 分层：简单配置 → dsh 原生设置面板（settings.section）。
    // v1.47（0.1.7-rc.1 A 案）：数据面 = `configForms.get(条目 id)`（条目 Config 投影的表单）；
    // 注册面 = `configForms.whileServed`——**宿主没在 serve 这个命名空间就不注册**，
    // 这正是旧版 `snapshot.status === 'unavailable'` 降级提示的官方替代（页面自动出现/消失）。
    const serenityForm = scope.configForms.get<SerenitySimpleWire>(SERENITY_SETTINGS_NS)
    scope.effect(
      () =>
        scope.configForms.whileServed([SERENITY_SETTINGS_NS], () =>
          scope.slots.inject('settings.section', () =>
            scope.slots.register(
              {
                name: 'settings.section',
                id: SERENITY_SETTINGS_NS,
                order: 90,
                label: () => 'Serenity',
                inject: (): SettingsSectionInjected => ({
                  hooks: { serenitySettings: serenityForm },
                  set: (field, value) => serenityForm.set(field, value),
                }),
              },
              SettingsSection,
            ),
          ),
        ),
      'serenity: simple settings section',
    )

    // v1.51.2 diagram 图片行（Chat 视图）：`diagram` 的结果是 `[text 信封, image 图块]`，
    // 但宿主只有内建 `read_image` 声明了 durable 图片画廊（子槽 `tool.call.images`），
    // 未注册的 Tool 名落通用行 ⇒ 只 flatten 成文字、**图不出现**。
    // 🔴 **本条目刻意不声明任何子槽**：子槽「恰好一个条目声明」——再声明一个 `tool.call.images`
    //    **加载即抛**（宿主 `dsh-client-ui-tool` 槽契约原话）。故本行自己用 owner 交来的
    //    `loadImage` 取图渲染（见 `DiagramToolView.tsx` 文件头）。
    // `slots.inject` 而非直接 register：该槽归宿主 `ui-tool` 所有，可能后于本插件装上。
    scope.effect(
      () =>
        scope.slots.inject('tool.call.toolview', () =>
          scope.slots.register({ name: 'tool.call.toolview', key: 'diagram' }, DiagramToolView),
        ),
      'serenity: diagram tool view',
    )

    // serenity_bash 的专用工具卡：逐条命令 + 输出 + 退出码 + 图片（取代通用行的 JSON 输入/平铺输出）。
    scope.effect(
      () =>
        scope.slots.inject('tool.call.toolview', () =>
          scope.slots.register(
            { name: 'tool.call.toolview', key: SERENITY_BASH_TOOL_NAME },
            SerenityBashToolView,
          ),
        ),
      'serenity: serenity_bash tool view',
    )

    // v1.51.3 轮尾图行（Chat 视图）：工具卡**可折叠** ⇒ 折起来图就没了。owner 的诉求是
    // "图要出现在回答区域、且仍不落盘" —— 走宿主给的正路：`conversation.chat.turnTail`
    // 这个**list 槽**（官方 `ui-deliverables` 就是这么挂交付物的），在图归属我们的前提下
    // 自己渲染。数据与 URL 都取自宿主既有设施（Chat 快照 ＋ 会话授权图片 URL 缓存），
    // **不新建 HTTP 路由、不落工作区文件、不常驻内存**（见 `DiagramImageTail.tsx` 文件头）。
    // 🔴 该槽**要求** `inject` 面（实测 0.1.7-rc.1 契约：缺它 tsc 直接报 "Property 'inject' is missing"）
    // ⇒ 按官方同款（`ui-deliverables`）把客户端 ctx 包成注入面交给组件。
    scope.effect(
      () =>
        scope.slots.inject('conversation.chat.turnTail', () =>
          scope.slots.register(
            {
              name: 'conversation.chat.turnTail',
              id: 'serenity-diagram-tail',
              inject: () => diagramTailInjected(scope),
            },
            DiagramImageTail,
          ),
        ),
      'serenity: diagram image tail',
    )
  })
}
