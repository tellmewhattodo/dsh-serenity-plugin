/**
 * SettingsSection.tsx — dsh 原生设置面板的 serenity-hooks 配置页
 *
 * 归属原则（D23）：**plugin 是全局的，CCC 是具体的** —— 账号/开关/阈值/工作区白名单都是
 * plugin 级配置，统一在本页设定；CCC 状态栏面板（SafeModePanel）只展示状态。
 *
 * 页面结构（官方 settings 设计语言：section > title + intro + 分组 + 行卡）：
 *  - 宁静号外部访问：双端口网关（展开 → 监听/账号/白名单/TOTP）
 *  - 外部能力：CRO（展开 → 说明）
 *  - 折叠块：彩蛋模式 ／ 轨迹生命周期（含全局「超限重建」行）／ **IM 桥**（微信 ＋ 飞书，原「微信桥」）／ 会话清理
 * 行卡可展开：点整行 → 行内详设（开关与详设合一）；重型编辑器挂所属开关行下。
 *
 * ⛔ 2026-10-19：原「轨迹约束调试」行已删（3099 调试面整条退役，owner 令）。
 *
 * 数据通道（双层）：
 *  - 简单配置：`ctx.configForms.get('serenity-hooks')` —— 0.1.7 起设置页由「profile 条目
 *    Config」投影成表单，命名空间 = 条目 id；旧 `settingsScope.bind` 通道已随 0.1.7 移除。
 *  - 复杂配置（账号/白名单）：同源 HTTP /serenity/config（accounts-api.ts，服务端 scrypt hash）
 *
 * 降级守卫由 host 侧承担：`configForms.whileServed([ns], …)` 只在宿主 serve 该命名空间时
 * 注册本页（没 serve 就整页不出现）⇒ 本组件没有 `status === 'unavailable'` 分支。
 */

import type {} from '@deepseek-ai/dsh-client-ui-settings'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { InjectFace } from '@deepseek-ai/dsh-client-ui-slots'
import type { ConfigForm, ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import { useState } from 'react'
import { AccountsEditor } from './AccountsEditor.js'
import { PersonaEditor } from './PersonaEditor.js'
import { ImBridgeEditor } from './ImBridgeEditor.js'
import { LifecycleEditor } from './LifecycleEditor.js'
import type { CccLifecycleWire } from './lifecycle-model.js'
import './SettingsSection.css'

/** 一个 CCC 的生命周期配置（host Config `cccLifecycle` 的一行；与 settings.ts 同形） */
export type { CccLifecycleWire } from './lifecycle-model.js'

/** serenity-hooks 简单配置 wire 形态（= 插件 Config 的**面板层**扁平键；host 侧同名） */
export interface SerenitySimpleWire {
  gatewayEnabled?: boolean
  // 🔴 v1.49.0：`rebuildEnabled` 已砍掉（超限重建恒开、无总闸；owner 2026-09-26 裁决）
  rebuildThresholdK?: number
  // ⛔ 2026-10-19：`轨迹约束Enabled` / `轨迹约束DebugPort` 面板键已删（轨迹约束调试面 3099 退役）。
  /** CRO（轨迹自编程唤起）总闸（缺省开；只关 CRO 阶段，投递照常） */
  croEnabled?: boolean
  /** 按 CCC 的生命周期配置（结构化表；CCC 名 → 阈值/quiet 开关） */
  cccLifecycle?: Record<string, CccLifecycleWire>
  // ⚠️ `acpFaceEnabled` / `acpFacePort` **已删除**（owner 2026-10-19 裁整面移除 ACP）。
}

/** 本 section 的注入面（apply 闭包提供表单源与写回调；组件不含任何订阅机制） */
export interface SettingsSectionInjected {
  /** 表单快照源（渲染器绑成 `useSerenitySettings` 选择器 hook） */
  hooks: { serenitySettings: ConfigForm<SerenitySimpleWire> }
  /** 写一个面板层字段（宿主校验 + 落 profile 文档） */
  set: (field: keyof SerenitySimpleWire, value: unknown) => Promise<boolean>
}

type SettingsSectionProps = PropsRuntime<'settings.section'> & InjectFace<SettingsSectionInjected>

/** 开关（官方 settings 语言：label 右置 toggle，--dsw-alias-* token） */
function Toggle(props: { checked: boolean; disabled?: boolean; onChange: (on: boolean) => void }): React.JSX.Element {
  const { checked, disabled, onChange } = props
  return (
    <label className="ss-switch">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="ss-switchTrack" />
    </label>
  )
}

/** 一个配置行卡（官方 rowCard：标题+一行说明 左列 / 控件右置）
 *  文案规范（EAP）：标题=名词，desc=一句话（做什么/生效后怎样），只有控件再展开 detail；
 *  同一条事实只写一处 —— desc 说过的，detail 与控件标签不重述。
 *  expandable：可选——整行点击展开 detail 内联详设（开关与详设合一）。
 *    点击行（标题/desc 区）toggle 展开态；detail 渲染在行内下方（含该功能全部配置项/重型编辑器）。
 *    展开态由标题右侧 ▸/▾ 指示。 */
function RowCard(props: {
  title: string
  desc: string
  /** 右置控件；**可选** —— 有"恒开、无开关"的行（如超限重建） */
  control?: React.ReactNode
  expandable?: boolean
  /** 受控展开态（外部持有 state 时）；缺省内部自管理 */
  open?: boolean
  onToggle?: (open: boolean) => void
  /** 展开后渲染的内联详设——只放控件 */
  detail?: React.ReactNode
}): React.JSX.Element {
  const { title, desc, control, expandable, detail } = props
  const isControlled = props.open !== undefined
  const [selfOpen, setSelfOpen] = useState(false)
  const open = isControlled ? !!props.open : selfOpen

  const toggle = (): void => {
    if (!expandable) return
    if (isControlled) props.onToggle?.(!open)
    else setSelfOpen(!open)
  }

  return (
    <div className={`ss-rowCard${expandable ? ' ss-expandable' : ''}${expandable && open ? ' ss-expanded' : ''}`}>
      <div className="ss-rowText" role={expandable ? 'button' : undefined} tabIndex={expandable ? 0 : undefined}
        onClick={toggle}
        onKeyDown={(e) => { if (expandable && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggle() } }}>
        <span className="ss-rowName">
          {title}
          {/* 方向只由 CSS 旋转给出（.ss-expanded 里 rotate 90°）——
              字符本身固定 ▸，否则"▾ ＋ 再转 90°"会转成指右的怪符号 */}
          {expandable && <span className="ss-expandMark" aria-hidden>▸</span>}
        </span>
        {/* desc 最多显示两行（紧凑）；截断时靠 title 给出全文，否则用户看不到后半句 */}
        <span className="ss-rowDesc" title={desc}>{desc}</span>
      </div>
      {control !== undefined && <div className="ss-rowControl">{control}</div>}
      {expandable && open && detail !== undefined && (
        <div className="ss-rowDetail">{detail}</div>
      )}
    </div>
  )
}

/** 分组（多级标题：分组标题 + 一组行卡） */
function Group(props: {
  title: string
  children: React.ReactNode
}): React.JSX.Element {
  const { title, children } = props
  return (
    <div className="ss-group">
      <h3 className="ss-groupTitle">{title}</h3>
      <ul className="ss-rows">{children}</ul>
    </div>
  )
}

/** 折叠组（details/summary：默认收起，点开展开——v1.27.5 紧凑化） */
function Collapse(props: {
  title: string
  desc?: string
  open?: boolean
  children: React.ReactNode
}): React.JSX.Element {
  const { title, desc, open, children } = props
  return (
    <details className="ss-collapse" open={open}>
      <summary className="ss-collapseHead">
        <span className="ss-collapseTitle">{title}</span>
        {desc && <span className="ss-collapseDesc">{desc}</span>}
      </summary>
      <div className="ss-collapseBody">{children}</div>
    </details>
  )
}

/** dsh 原生设置面板：serenity-hooks 配置页（官方 settings 设计语言，多级标题） */
export function SettingsSection(props: SettingsSectionProps): React.JSX.Element {
  const { set, useSerenitySettings } = props
  // 数据只经注入面的选择器 hook 到达（组件内**不做**任何订阅机制：见 client AGENTS 纪律）。
  // 选择器入参显式标注：渲染器的 hook 面在跨包解析时会给不出上下文类型（否则 TS7006）。
  const snapshot = useSerenitySettings((s: ConfigFormSnapshot<SerenitySimpleWire>) => s)
  const value = snapshot.value
  const userLifecycle = (snapshot.user as { cccLifecycle?: Record<string, CccLifecycleWire> } | undefined)?.cccLifecycle

  const toggle = (field: keyof SerenitySimpleWire, on: boolean): void => {
    set(field, on)
  }
  const setThreshold = (v: number): void => {
    // 需求①：K 数值（默认 400K；范围 50~4000，纯绝对无窗口比例保护）
    set('rebuildThresholdK', Math.min(4000, Math.max(50, Math.round(v))))
  }

  const gatewayOn = value?.gatewayEnabled ?? false
  // v1.49.0：`rebuildOn` 已随总开关一起砍掉（超限重建恒开，面板不再有该 Toggle）
  const thresholdK = value?.rebuildThresholdK ?? 400
  const croOn = value?.croEnabled ?? true // 缺省开（与 schema 一致）

  // 需求②：可展开行受控状态（默认网关/重建/问答页展开——首个详设可见引导用户理解）
  const [openGateway, setOpenGateway] = useState(false)
  const [openRebuild, setOpenRebuild] = useState(false)
  const [openCro, setOpenCro] = useState(false)

  return (
    <div className="ss-section">
      <h2 className="ss-title">Serenity</h2>
      <p className="ss-intro">
        插件级配置；点行展开，改动即保存。轨迹生命周期按 CCC 分别设置。
      </p>

      <Group title="宁静号外部访问">
        <li>
          <RowCard
            title="双端口网关"
            desc="3081 端口另开一个登录入口，外部可访问 Web UI"
            expandable
            open={openGateway}
            onToggle={setOpenGateway}
            control={<Toggle checked={gatewayOn} onChange={(on) => toggle('gatewayEnabled', on)} />}
            detail={
              <div className="ss-detailStack">
                <AccountsEditor gatewayOn={gatewayOn} />
              </div>
            }
          />
        </li>
      </Group>

      {/* 🔴 v1.63.3：原「无人值守」整组已删除（owner 2026-10-18 裁「砍掉无人值守功能，
          整个砍掉，已经证实没意义了」）。该组只有一行「无人值守代理回复」，机制已整条退役。 */}

      <Group title="外部能力">
        <li>
          <RowCard
            title="CRO（轨迹自编程唤起）"
            desc="由轨迹目录的 cro-rule.ts 决定何时唤起（默认开）"
            expandable
            open={openCro}
            onToggle={setOpenCro}
            control={<Toggle checked={croOn} onChange={(on) => toggle('croEnabled', on)} />}
            detail={
              <div className="ss-detailStack">
                <p className="ss-detailIntro">{'每 5 分钟评估一次；没有 cro-rule.ts 的轨迹不参与。\n' +
                  '关闭只停 CRO 阶段，定时唤醒与即时投递照常。'}
                </p>
              </div>
            }
          />
        </li>
      </Group>

      <Collapse title="彩蛋模式" desc="替换输出风格（默认关闭）">
        <PersonaEditor />
      </Collapse>

      <Collapse title="轨迹生命周期" desc="重建阈值与空闲重建，按 CCC 设置">
        <ul className="ss-rows">
          <li>
            <RowCard
              title="超限重建"
              desc="上下文达到阈值时提示 trajectory rebuild 原地重建"
              expandable
              open={openRebuild}
              onToggle={setOpenRebuild}
              detail={
                <div className="ss-detailStack">
                  <p className="ss-detailIntro">{'模型调用 trajectory rebuild：丢弃当前会话 → 新建 → 注入「继续原 SESSION 的工作」；SESSION.md 不动，轨迹延续。恒开、无总闸。'}
                  </p>
                  <RowCard
                    title="重建阈值"
                    desc="上下文达到该值（K token，50~4000，全局默认 400）时提示重建"
                    control={
                      <input
                        className="ss-portInput"
                        type="number"
                        min={50}
                        max={4000}
                        step={50}
                        value={thresholdK}
                        title="重建阈值（K token，默认 400）"
                        onChange={(e) => setThreshold(Number(e.target.value))}
                      />
                    }
                  />
                </div>
              }
            />
          </li>
        </ul>
        <LifecycleEditor
          value={value?.cccLifecycle}
          userValue={userLifecycle}
          globalRebuildThresholdK={thresholdK}
          set={set}
        />
      </Collapse>

      {/* IM 桥（原「微信桥」，2026-10-19 泛化）：CCC 级配置——无顶层 plugin 开关
          （CCC 级 enabled），保留独立折叠块；内部行已用可展开详设。
          🔴 泛化理由：P2 起「微信」与「飞书」是**并列的账号实现**（`account.channel` 分发），
          而面板属于"设定账号"这一层 ⇒ 标题若仍叫微信，第二家 IM 一接上就开始说谎。 */}
      <Collapse title="IM 桥" desc="绑定 IM 账号并路由到轨迹（按 CCC 设置）">
        <ImBridgeEditor />
      </Collapse>

      {/* 旧会话清理（v1.29 需求③）：DSH 平台会话（对话历史）手动清理——lastActive 基准 + 物理删 */}
      <Collapse title="会话清理" desc="删除 N 天前无活动的 DSH 会话（不可恢复）">
        <SessionCleanupBlock />
      </Collapse>

      {/* 🔴 「轨迹订阅」块**已于 v1.110.0 搬走**（owner 2026-11-01：
          「轨迹订阅应该显示在CCC的面板而不是ACC的，不然你数据怎么拿呢」）。
          新落点 = `SafeModePanel.tsx` 的「订阅」tab —— 那是**每个 CCC 自己的面板**，
          天然知道自己在显示哪个 CCC（`status.root`），不需要外部传 workspace。
          ⛔ **不要把它搬回这里**：本页是**跨 CCC 的全局设置页**，它拿不到实例身份；
          实测过不传 workspace 时该端点回 `{"root":"","subscriptions":[]}` ——
          **静默空表且不报错**，看起来就像"没配订阅"。
          🔒 落点由测试 `tests/subscriptions-panel-placement.test.ts` 钉住（三条判据）。 */}
    </div>
  )
}

/** /serenity/session-cleanup 清理预览 wire（与 api.ts 对齐） */
interface CleanupPreview {
  root: string
  olderThanDays: number
  count: number
  candidates: Array<{ id: string; project: string; lastActive: string }>
}

/** 清理执行结果 wire */
interface CleanupDone {
  deleted: string[]
  errors: Array<{ id: string; reason: string }>
}

/** 「会话清理」块（v1.29 需求③，S142 用户拍板：lastActive + 手动按钮 + 直接物理删）：
 *  天数输入 → GET 预览（dryRun 列表）→ 确认 → POST 执行。live 会话由服务端保护跳过。 */
function SessionCleanupBlock(): React.JSX.Element {
  const [days, setDays] = useState(30)
  const [preview, setPreview] = useState<CleanupPreview | null>(null)
  const [done, setDone] = useState<CleanupDone | null>(null)
  const [busy, setBusy] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const previewNow = async (): Promise<void> => {
    setBusy(true); setError(null); setDone(null)
    try {
      const res = await fetch(`/serenity/session-cleanup?olderThanDays=${days}`, { headers: { accept: 'application/json', 'x-serenity-ui': '1' } })
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null
        setError(body?.error ?? `HTTP ${res.status}`)
        return
      }
      setPreview((await res.json()) as CleanupPreview)
      setConfirming(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const execute = async (): Promise<void> => {
    if (!confirming) { setConfirming(true); return } // 第一击 → 确认态
    setBusy(true); setError(null)
    try {
      const res = await fetch(`/serenity/session-cleanup?olderThanDays=${days}`, {
        method: 'POST',
        headers: { accept: 'application/json', 'x-serenity-ui': '1' },
      })
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null
        setError(body?.error ?? `HTTP ${res.status}`)
        return
      }
      setDone((await res.json()) as CleanupDone)
      setPreview(null)
      setConfirming(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="ss-detailStack">
      <RowCard
        title="删除前无活动天数"
        desc="删除最后活动早于该天数的会话（默认 30）"
        control={
          <input
            className="ss-portInput"
            type="number"
            min={1}
            max={3650}
            step={1}
            value={days}
            title="删除前无活动天数（默认 30）"
            onChange={(e) => { setDays(Math.min(3650, Math.max(1, Math.round(Number(e.target.value) || 30)))); setPreview(null); setDone(null); setConfirming(false) }}
          />
        }
      />
      {error && <p className="ss-error">{error}</p>}
      {preview && (
        <div className="ss-detailIntro">
          {preview.count === 0
            ? `无早于 ${preview.olderThanDays} 天前无活动的会话可清理（root: ${preview.root}）`
            : `将删除 ${preview.count} 个会话（root: ${preview.root}）：\n` + preview.candidates.map((c) => `  · ${c.id}（${c.project}，最后活动 ${new Date(c.lastActive).toLocaleDateString()}）`).join('\n')}
        </div>
      )}
      {done && (
        <div className="ss-detailIntro">
          {`已删除 ${done.deleted.length} 个会话${done.errors.length > 0 ? `；${done.errors.length} 个失败（${done.errors.map((e) => `${e.id}: ${e.reason}`).join('; ')}）` : ''}`}
        </div>
      )}
      <div className="ss-switchRow">
        <button type="button" className="ss-wakeBtn" disabled={busy} onClick={() => void previewNow()}>
          {busy ? '处理中…' : preview ? '刷新预览' : '预览'}
        </button>
        {preview && preview.count > 0 && (
          <button type="button" className="ss-removeBtn" disabled={busy} onClick={() => void execute()}>
            {confirming ? '确认删除（不可恢复）' : '执行删除'}
          </button>
        )}
        {done && <button type="button" className="ss-wakeBtn" onClick={() => { setPreview(null); setDone(null) }}>完成</button>}
      </div>
    </div>
  )
}
