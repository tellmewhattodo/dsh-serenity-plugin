/**
 * LifecycleEditor.tsx — Serenity 设置页「轨迹生命周期」编辑器（按 CCC 设定阈值；owner 2026-12-19）
 *
 * 数据：props.value = host Config 的 `cccLifecycle`（键 = CCC 名 =.serenity 首行），
 * 写回 = props.set('cccLifecycle', 整张表)；CCC 列表沿用 `GET /serenity/cccs`（同 IM 桥选择器）。
 * 缺省语义：本 CCC 没设 `rebuildThresholdK` ⇒ 回落全局重建阈值（上方「超限重建」行）；
 * quiet rebuild 开关缺省关（实验性）。
 */
import { useEffect, useState } from 'react'
import type { CccLifecycleWire } from './SettingsSection.js'

/** CCC 选择器条目（`/serenity/cccs` wire） */
interface CccEntry {
  root: string
  name: string
  cccName?: string
}

export interface LifecycleEditorProps {
  /** 当前 host Config 的 cccLifecycle（可能为空） */
  value: Record<string, CccLifecycleWire> | undefined
  /** 全局重建阈值（K token）—— CCC 未设时的兜底，占位展示 */
  globalRebuildThresholdK: number
  /** 写回 cccLifecycle 整张表（经 configForms） */
  set: (field: 'cccLifecycle', value: Record<string, CccLifecycleWire>) => void
}

const DEFAULT_QUIET_THRESHOLD_K = 200

/** 数字输入解析：空/非法 ⇒ undefined */
function parseNum(raw: string): number | undefined {
  const n = Number(raw)
  return Number.isFinite(n) ? n : undefined
}

/**
 * 轨迹生命周期编辑器（CCC 选择器 + 三个字段 + 保存）。
 * @param props 见 LifecycleEditorProps
 */
export function LifecycleEditor(props: LifecycleEditorProps): React.JSX.Element {
  const { value, globalRebuildThresholdK, set } = props
  const [cccs, setCccs] = useState<CccEntry[]>([])
  const [selectedRoot, setSelectedRoot] = useState('')
  const [rebuildDraft, setRebuildDraft] = useState('')
  const [quietEnabled, setQuietEnabled] = useState(false)
  const [quietThresholdDraft, setQuietThresholdDraft] = useState(String(DEFAULT_QUIET_THRESHOLD_K))
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const res = await fetch('/serenity/cccs', { headers: { accept: 'application/json' } })
        if (!res.ok) return
        const body = (await res.json()) as { cccs?: CccEntry[] }
        if (!alive || !Array.isArray(body.cccs)) return
        setCccs(body.cccs)
        if (body.cccs.length > 0) setSelectedRoot((prev) => prev || body.cccs![0]!.root)
      } catch {
        /* 拉取失败静默 */
      }
    })()
    return () => { alive = false }
  }, [])

  const selected = cccs.find((c) => c.root === selectedRoot)
  const selectedKey = selected ? (selected.cccName ?? selected.name) : ''

  // 选中 CCC / 已存值变化 → 重填草稿
  useEffect(() => {
    if (selectedKey === '') return
    const stored = value?.[selectedKey]
    setRebuildDraft(stored?.rebuildThresholdK !== undefined ? String(stored.rebuildThresholdK) : '')
    setQuietEnabled(stored?.quietRebuild?.enabled === true)
    setQuietThresholdDraft(String(stored?.quietRebuild?.thresholdK ?? DEFAULT_QUIET_THRESHOLD_K))
    setNotice(null)
  }, [selectedKey, value])

  const save = (): void => {
    if (selectedKey === '') return
    const rebuild = parseNum(rebuildDraft)
    const quietThreshold = parseNum(quietThresholdDraft)
    if (rebuildDraft.trim() !== '' && rebuild === undefined) {
      setNotice('重建阈值必须是数字（K token，50~4000）')
      return
    }
    if (quietThreshold === undefined || quietThreshold < 10 || quietThreshold > 2000) {
      setNotice('quiet rebuild 阈值必须是数字（K token，10~2000）')
      return
    }
    if (rebuild !== undefined && (rebuild < 50 || rebuild > 4000)) {
      setNotice('重建阈值必须在 50~4000 之间')
      return
    }
    const next: Record<string, CccLifecycleWire> = { ...(value ?? {}) }
    next[selectedKey] = {
      ...(rebuild !== undefined ? { rebuildThresholdK: rebuild } : {}),
      quietRebuild: { enabled: quietEnabled, thresholdK: quietThreshold },
    }
    set('cccLifecycle', next)
    setNotice('已保存')
  }

  return (
    <ul className="ss-rows">
      <li>
        <div className="ss-rowCard">
          <div className="ss-rowText">
            <span className="ss-rowName">目标 CCC</span>
            <span className="ss-rowDesc">每个 CCC 分别设定；键 = CCC 名（.serenity 首行）</span>
            <span className="ss-help">
              <button type="button" className="ss-helpMark" aria-label="目标 CCC 帮助">?</button>
              <span className="ss-helpTip">{'轨迹生命周期按 CCC 分别配置：\n' +
                '· 一个 dsh 进程可挂多个 CCC，各自的阈值互不影响\n' +
                '· 在这里显式选择目标；切换后自动加载该 CCC 的当前值\n' +
                '· CCC 未设置重建阈值时回落到全局重建阈值'}
              </span>
            </span>
          </div>
          <div className="ss-rowControl">
            <select
              className="ss-select"
              value={selectedRoot}
              onChange={(e) => setSelectedRoot(e.target.value)}
            >
              {cccs.length === 0 && <option value="">加载中…</option>}
              {cccs.map((c) => (
                <option key={c.root} value={c.root}>{c.name}</option>
              ))}
            </select>
          </div>
        </div>
      </li>

      <li>
        <div className="ss-rowCard">
          <div className="ss-rowText">
            <span className="ss-rowName">重建阈值（K token）</span>
            <span className="ss-rowDesc">
              上下文占用到该值（K token）时提示重建；留空 ⇒ 回落全局值 {globalRebuildThresholdK}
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
              title="重建阈值（K token）；留空使用全局值"
              onChange={(e) => setRebuildDraft(e.target.value)}
            />
          </div>
        </div>
      </li>

      <li>
        <div className="ss-rowCard">
          <div className="ss-rowText">
            <span className="ss-rowName">quiet rebuild（空闲重建，实验性）</span>
            <span className="ss-rowDesc">空闲 27 分钟且上下文超过下方阈值时，自动注入一次提示去做静默重建</span>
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
            <span className="ss-rowName">quiet rebuild 阈值（K token）</span>
            <span className="ss-rowDesc">上下文投影超过该值（默认 200 = 200k tokens）才触发空闲重建</span>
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
            <button type="button" className="ss-removeBtn" onClick={save}>保存</button>
          </div>
        </div>
      </li>
    </ul>
  )
}
