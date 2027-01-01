/**
 * serenity-ui-merge.test.ts — Serenity-UI 合并后的接线判据（源码形态，client 无 DOM 测试环境）。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const clientDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'client')
const read = (...parts: string[]) => readFileSync(join(clientDir, ...parts), 'utf8')
const panel = read('serenity-ui', 'SerenityPanel.tsx')
const wrapper = read('SafeModePanel.tsx')
const adapter = read('serenity-ui', 'EnvironmentAdapter.tsx')
const rows = read('serenity-ui', 'EnvironmentRows.tsx')
const index = read('index.ts')

describe('SerenityPanel 与 SafeModePanel 的分工', () => {
  it('展示层不重算数据：不按日期分组、不重排轨迹列表', () => {
    expect(panel).not.toContain('dayGroup')
    expect(panel).not.toContain('createdGroup')
    expect(panel).not.toMatch(/trajectories[\s\S]{0,200}\.sort\(/)
    expect(panel).toContain("Preserve the server's order (recent first); no client-side date grouping.")
  })

  it('数据层保留既有真相源与写通道', () => {
    expect(wrapper).toContain('const API = \'/serenity/status\'')
    expect(wrapper).toContain('const SUBSCRIPTIONS_API = \'/serenity/subscriptions\'')
    expect(wrapper).toMatch(/headers:\s*\{\s*'content-type': 'application\/json', 'x-serenity-ui': '1'\s*\}/)
    expect(wrapper).toContain('fetchSubscriptions(subsRoot)')
    expect(wrapper).toContain('useHostDarkTheme()')
    expect(wrapper).toContain('themeParamFor(hostDark)')
    expect(wrapper).toMatch(/createPortal\s*\(/)
    expect(wrapper).toContain('props.openSession(t.carrierSessionId)')
    expect(wrapper).toContain('<SubscriptionsView')
  })

  it('轨迹条目与会话一对一：显示层回调来自 carrierSessionId', () => {
    expect(wrapper).toContain('carrierSessionId: t.carrierSessionId ?? null')
    expect(panel).toContain('onSelectTrajectory?.(item)')
  })
})

describe('环境卡片接线（宿主已有槽位，直接注册）', () => {
  it('client 注册 environment.row 槽与 header 会话跳转注入', () => {
    expect(index).toContain("conversation.session.panel.environment.row")
    expect(index).toContain('EnvironmentAdapter')
    expect(index).toContain('openSession')
    expect(index).toMatch(/slots\.inject\('conversation\.session\.panel\.environment\.row'/)
  })

  it('适配组件走宿主投影与 dsp 同源只读路由', () => {
    expect(adapter).toContain("readProjection('workingDirectory')")
    expect(adapter).toContain("readProjection('timeline')")
    expect(adapter).toContain('/serenity/status?sessionId=')
    expect(adapter).toContain('/serenity/session-worktrees?')
    expect(adapter).toContain("'x-serenity-ui': '1'")
    expect(adapter).toContain('carrierSessionId === sessionId')
  })

  it('环境卡片与面板的轨迹显示名走服务端 name（name.md 优先）', () => {
    expect(adapter).toContain('entry.name ?? displayNameOf(entry.dirName)')
    expect(wrapper).toContain('t.name ?? displayNameOf(t.dirName, code)')
  })

  it('服务端路由由 http.ts 注册，且带 WebUI 闸门', () => {
    const http = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'surface', 'http.ts'), 'utf8')
    expect(http).toContain('environmentRoute(')
    expect(http).toContain('/serenity/session-worktrees')
    expect(http).toContain("requireWebUi(req, res, '环境信息仅限 WebUI（client 专用）')")
  })
})

describe('会议记录入口挂在会话面板环境区', () => {
  it('环境区渲染会议记录区块，拿到绑定的轨迹与 CCC 根', () => {
    expect(rows).toContain("from '../meeting/MeetingControl.js'")
    expect(rows).toContain('data-environment="meeting"')
    expect(rows).toContain('key={`${root}:${bound.dirName}`} root={root} dirName={bound.dirName} code={bound.code} />')
    expect(adapter).toContain('root={status?.root ?? null}')
  })

  it('Serenity 面板的轨迹展开区不再持有会议记录入口', () => {
    expect(panel).not.toContain('MeetingControl')
    expect(wrapper).not.toContain('root={status.root}')
  })
})
