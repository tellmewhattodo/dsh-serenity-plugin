/**
 * LifecycleEditor.tsx — 「按 CCC 设置 · 轨迹生命周期」的行列表（owner 2026-12-19 重排）
 *
 * 目标 CCC 选择器在 SettingsSection 顶部共用（`selectedCcc` 传入），本组件只渲染行。
 * 数据：props.value = host Config 的 `cccLifecycle`（键 = CCC 名 = .serenity 首行），
 * 写回 = props.set('cccLifecycle', 用户层整张表)；本 CCC 没设阈值 ⇒ 回落全局阈值。
 */
import { useEffect, useState } from 'react'
import { nextLifecycleTable, planLifecycleSave, type CccLifecycleWire } from './lifecycle-model.js'

export interface LifecycleEditorProps {
  /** 按 CCC 设置区顶部的选择器选中的 CCC；null = 尚未载入 */
  selectedCcc: { root: string; name: string; cccName?: string } | null
  /** 当前 host Config 的 cccLifecycle（可能为空） */
  value: Record<string, CccLifecycleWire> | undefined
  /** 用户层原始表（保存时只覆盖当前 CCC 一行，不把继承层抄进用户层） */
  userValue: Record<string, CccLifecycleWire> | undefined
  /** 全局重建阈值（K token）—— CCC 未设时的兜底，占位展示 */
  globalRebuildThresholdK: number
  /** 写回 cccLifecycle 整张表（经 configForms） */
  set: (field: 'cccLifecycle', value: Record<string, CccLifecycleWire>) => Promise<boolean>
}

const DEFAULT_QUIET_THRESHOLD_K = 200

/**
 * 轨迹生命周期行：交接式会话重建阈值覆盖 / 空闲重建 / 空闲重建阈值 / 保存。
 * @param props 见 LifecycleEditorProps
 */
export function LifecycleEditor(props: LifecycleEditorProps): React.JSX.Element {
  const { selectedCcc, value, userValue, globalRebuildThresholdK, set } = props
  const [rebuildDraft, setRebuildDraft] = useState('')
  const [quietEnabled, setQuietEnabled] = useState(false)
  const [quietThresholdDraft, setQuietThresholdDraft] = useState(String(DEFAULT_QUIET_THRESHOLD_K))
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const selectedKey = selectedCcc ? (selectedCcc.cccName ?? selectedCcc.name) : ''

  // 选中 CCC / 已存值变化 → 重填草稿
  useEffect(() => {
    if (selectedKey === '') return
    const stored = value?.[selectedKey]
    setRebuildDraft(stored?.rebuildThresholdK !== undefined ? String(stored.rebuildThresholdK) : '')
    setQuietEnabled(stored?.quietRebuild?.enabled === true)
    setQuietThresholdDraft(String(stored?.quietRebuild?.thresholdK ?? DEFAULT_QUIET_THRESHOLD_K))
    setNotice(null)
  }, [selectedKey, value])

  const save = async (): Promise<void> => {
    if (selectedKey === '') return
    const plan = planLifecycleSave({ rebuildDraft, quietEnabled, quietThresholdDraft })
    if (!plan.ok) {
      setNotice(plan.notice)
      return
    }
    setBusy(true)
    try {
      const ok = await set('cccLifecycle', nextLifecycleTable(userValue, selectedKey, plan.value))
      setNotice(ok ? '已保存' : '保存失败：宿主拒绝了这次写入（字段可能不是 volatile 或校验未过）')
    } catch (err) {
      setNotice(`保存失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <li>
        <div className="ss-rowCard">
          <div className="ss-rowText">
            <span className="ss-rowName">交接式会话重建阈值覆盖（本 CCC，K token）</span>
            <span className="ss-rowDesc">
              留空 = 用全局值 {globalRebuildThresholdK}；范围 50~4000
            </span>
          </div>
          <div className="ss-rowControl">
            <input
              className="ss-portInput"
              type="number"
              min={50}
              max={4000}
              step={50}
              value={rebuildDraft}
              placeholder={String(globalRebuildThresholdK)}
              title="留空使用全局值"
              onChange={(e) => setRebuildDraft(e.target.value)}
            />
          </div>
        </div>
      </li>

      <li>
        <div className="ss-rowCard">
          <div className="ss-rowText">
            <span className="ss-rowName">空闲重建（quiet rebuild，实验性）</span>
            <span className="ss-rowDesc">空闲 ≥ 27 分钟且上下文 ≥ 下方阈值时，自动排队静默重建</span>
          </div>
          <div className="ss-rowControl">
            <label className="ss-switch">
              <input
                type="checkbox"
                checked={quietEnabled}
                onChange={(e) => setQuietEnabled(e.target.checked)}
              />
              <span className="ss-switchTrack" />
            </label>
          </div>
        </div>
      </li>

      <li>
        <div className="ss-rowCard">
          <div className="ss-rowText">
            <span className="ss-rowName">空闲重建阈值（K token）</span>
            <span className="ss-rowDesc">空闲重建的上下文阈值（默认 200，10~2000）</span>
          </div>
          <div className="ss-rowControl">
            <input
              className="ss-portInput"
              type="number"
              min={10}
              max={2000}
              step={10}
              value={quietThresholdDraft}
              title="quiet rebuild 阈值（K token，默认 200）"
              onChange={(e) => setQuietThresholdDraft(e.target.value)}
            />
          </div>
        </div>
      </li>

      <li>
        <div className="ss-rowCard">
          <div className="ss-rowText">
            <span className="ss-rowDesc">{notice ?? `选中：${selectedKey || '（未选择）'}`}</span>
          </div>
          <div className="ss-rowControl">
            <button type="button" className="ss-removeBtn" disabled={busy} onClick={() => { void save() }}>保存</button>
          </div>
        </div>
      </li>
    </>
  )
}
