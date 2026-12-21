/**
 * EmailAccountsEditor.tsx — 设置面板「邮箱桥」全局账号区块（ACC 全局，一份，所有 CCC 共用）。
 *
 * 数据 = host Config 的 `email`（SettingsSection 经 configForms 快照传入）；写回 = set('email', …)。
 * owner 2026-12-21 令：全局账号直接在 Serenity 面板配置（不再手改 plugin Config 文件）。
 * 本 CCC 的 email.enabled / routes / hook 仍在「按 CCC 设置 → 邮箱桥」（EmailBridgeEditor）。
 */

import { useEffect, useState } from 'react'
import { accountBound } from '../email/accounts.js'
import {
  draftFromAccount,
  emailSettingsWire,
  emptyAccountDraft,
  planAccountSave,
  planBasicSave,
  removeAccount,
  type EmailAccountDraft,
  type EmailSettings,
} from './email-accounts-model.js'

export interface EmailAccountsEditorProps {
  /** 当前生效的全局 email（host Config 投影；未设置时 undefined） */
  emailValue?: Partial<EmailSettings>
  /** 写回整个 email 段（经 configForms set('email', …)） */
  setEmail: (value: EmailSettings) => Promise<boolean>
}

interface EditingState {
  /** 正在编辑的旧账号 ID；null = 新建 */
  editingId: string | null
  draft: EmailAccountDraft
}

export function EmailAccountsEditor({ emailValue, setEmail }: EmailAccountsEditorProps): React.JSX.Element {
  const current = emailSettingsWire(emailValue)
  const [pollDraft, setPollDraft] = useState(String(current.pollIntervalSec))
  const [editing, setEditing] = useState<EditingState | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    setPollDraft(String(emailSettingsWire(emailValue).pollIntervalSec))
  }, [emailValue])

  const write = async (next: EmailSettings, okNotice?: string): Promise<boolean> => {
    setBusy(true)
    try {
      const ok = await setEmail(next)
      setNotice(ok ? (okNotice ?? null) : '保存失败：宿主拒绝了这次写入（字段可能不是 volatile 或校验未过）')
      return ok
    } catch (err) {
      setNotice(`保存失败：${err instanceof Error ? err.message : String(err)}`)
      return false
    } finally {
      setBusy(false)
    }
  }

  const toggleEnabled = async (on: boolean): Promise<void> => {
    await write({ ...current, enabled: on }, on ? '已启用 ACC 邮箱桥' : '已停用 ACC 邮箱桥')
  }

  const saveBasic = async (): Promise<void> => {
    const plan = planBasicSave(current.enabled, pollDraft)
    if (!plan.ok) {
      setNotice(plan.notice)
      return
    }
    await write({ ...current, ...plan.value }, '已保存轮询间隔')
  }

  const startNew = (): void => {
    setNotice(null)
    setEditing({ editingId: null, draft: emptyAccountDraft() })
  }

  const startEdit = (accountId: string): void => {
    const account = current.accounts.find((a) => a.accountId === accountId)
    if (!account) return
    setNotice(null)
    setEditing({ editingId: accountId, draft: draftFromAccount(account) })
  }

  const patchDraft = (patch: Partial<EmailAccountDraft>): void => {
    setEditing((prev) => (prev === null ? prev : { ...prev, draft: { ...prev.draft, ...patch } }))
  }

  const saveAccount = async (): Promise<void> => {
    if (editing === null) return
    const plan = planAccountSave(editing.draft, current.accounts, editing.editingId)
    if (!plan.ok) {
      setNotice(plan.notice)
      return
    }
    const ok = await write({ ...current, accounts: plan.accounts }, plan.notice)
    if (ok) setEditing(null)
  }

  const deleteAccount = async (accountId: string): Promise<void> => {
    const ok = await write(
      { ...current, accounts: removeAccount(current.accounts, accountId) },
      `已删除账号 ${accountId}`,
    )
    if (ok && editing?.editingId === accountId) setEditing(null)
  }

  const draft = editing?.draft

  return (
    <>
      <li>
        <div className="ss-rowCard">
          <div className="ss-rowText">
            <span className="ss-rowName">ACC 邮箱桥总开关</span>
            <span className="ss-rowDesc">ACC 按账号轮询 IMAP 并把邮件按路由投递到各 CCC（缺省关）</span>
          </div>
          <div className="ss-rowControl">
            <label className="ss-switch">
              <input
                type="checkbox"
                checked={current.enabled}
                disabled={busy}
                onChange={(e) => void toggleEnabled(e.target.checked)}
              />
              <span className="ss-switchTrack" />
            </label>
          </div>
        </div>
      </li>
      <li>
        <div className="ss-rowCard">
          <div className="ss-rowText">
            <span className="ss-rowName">轮询间隔（秒）</span>
            <span className="ss-rowDesc">最小 15 秒；收件只读 BODY.PEEK，不改已读</span>
          </div>
          <div className="ss-rowControl">
            <input
              className="ss-portInput"
              type="number"
              min={15}
              step={5}
              value={pollDraft}
              onChange={(e) => setPollDraft(e.target.value)}
            />
            <button type="button" className="ss-loginBtn" disabled={busy} onClick={() => void saveBasic()}>保存</button>
          </div>
        </div>
      </li>
      <li>
        <div className="ss-rowCard">
          <div className="ss-rowText">
            <span className="ss-rowName">全局邮箱账号</span>
            <span className="ss-rowDesc">
              所有 CCC 共用；凭据只在 ACC 全局配置（allowCccs 控制哪些 CCC 可用，* = 全部）
            </span>
          </div>
          <div className="ss-rowControl">
            <button type="button" className="ss-loginBtn" disabled={busy} onClick={startNew}>新建账号</button>
          </div>
        </div>
      </li>
      {current.accounts.map((a) => (
        <li key={a.accountId}>
          <div className="ss-rowCard">
            <div className="ss-rowText">
              <span className="ss-rowName">{a.accountId} · {a.address}</span>
              <span className="ss-rowDesc">
                {a.enabled === false ? '停用' : '启用'} · {accountBound(a) ? '已绑定凭据' : '未绑定凭据'}
                {' · '}allowCccs: {(a.allowCccs ?? ['*']).join(', ')}
              </span>
            </div>
            <div className="ss-rowControl">
              <button type="button" className="ss-loginBtn" disabled={busy} onClick={() => startEdit(a.accountId)}>编辑</button>
              <button type="button" className="ss-removeBtn" disabled={busy} onClick={() => void deleteAccount(a.accountId)}>删除</button>
            </div>
          </div>
        </li>
      ))}
      {editing !== null && draft !== undefined && (
        <li>
          <div className="ss-channelBody ss-channelBodyCol">
            <div className="ss-rowText">
              <span className="ss-rowName">{editing.editingId === null ? '新建邮箱账号' : `编辑账号 ${editing.editingId}`}</span>
              <span className="ss-rowDesc">QQ 邮箱示例：imap.qq.com:993 / smtp.qq.com:465（tls）/ 16 位授权码</span>
            </div>
            <div className="ss-emailForm">
              <input
                className="ss-input"
                type="text"
                placeholder="账号 ID（如 qq-main）"
                value={draft.accountId}
                onChange={(e) => patchDraft({ accountId: e.target.value })}
              />
              <input
                className="ss-input"
                type="text"
                placeholder="邮箱地址（如 604516675@qq.com）"
                value={draft.address}
                onChange={(e) => patchDraft({ address: e.target.value })}
              />
              <input
                className="ss-input"
                type="text"
                placeholder="显示名（可选，如 宁静号）"
                value={draft.name}
                onChange={(e) => patchDraft({ name: e.target.value })}
              />
              <div className="ss-emailRow">
                <input
                  className="ss-input"
                  type="text"
                  placeholder="IMAP 主机（imap.qq.com）"
                  value={draft.imapHost}
                  onChange={(e) => patchDraft({ imapHost: e.target.value })}
                />
                <input
                  className="ss-input ss-emailPort"
                  type="number"
                  min={1}
                  max={65535}
                  placeholder="端口"
                  value={draft.imapPort}
                  onChange={(e) => patchDraft({ imapPort: e.target.value })}
                />
                <select
                  className="ss-input ss-emailSecurity"
                  value={draft.imapSecurity}
                  onChange={(e) => patchDraft({ imapSecurity: e.target.value as EmailAccountDraft['imapSecurity'] })}
                >
                  <option value="tls">tls</option>
                  <option value="starttls">starttls</option>
                  <option value="none">none</option>
                </select>
              </div>
              <div className="ss-emailRow">
                <input
                  className="ss-input"
                  type="text"
                  placeholder="SMTP 主机（smtp.qq.com）"
                  value={draft.smtpHost}
                  onChange={(e) => patchDraft({ smtpHost: e.target.value })}
                />
                <input
                  className="ss-input ss-emailPort"
                  type="number"
                  min={1}
                  max={65535}
                  placeholder="端口"
                  value={draft.smtpPort}
                  onChange={(e) => patchDraft({ smtpPort: e.target.value })}
                />
                <select
                  className="ss-input ss-emailSecurity"
                  value={draft.smtpSecurity}
                  onChange={(e) => patchDraft({ smtpSecurity: e.target.value as EmailAccountDraft['smtpSecurity'] })}
                >
                  <option value="tls">tls</option>
                  <option value="starttls">starttls</option>
                  <option value="none">none</option>
                </select>
              </div>
              <div className="ss-emailRow">
                <select
                  className="ss-input ss-emailSecurity"
                  value={draft.authKind}
                  onChange={(e) => patchDraft({ authKind: e.target.value as EmailAccountDraft['authKind'] })}
                >
                  <option value="password">password（授权码）</option>
                  <option value="oauth2">oauth2</option>
                </select>
                <input
                  className="ss-input"
                  type="text"
                  placeholder="认证用户名（通常 = 邮箱地址）"
                  value={draft.authUsername}
                  onChange={(e) => patchDraft({ authUsername: e.target.value })}
                />
              </div>
              {draft.authKind === 'password' ? (
                <input
                  className="ss-input"
                  type="password"
                  placeholder="密码 / 授权码（QQ 邮箱填 16 位授权码）"
                  value={draft.authPassword}
                  onChange={(e) => patchDraft({ authPassword: e.target.value })}
                />
              ) : (
                <>
                  <input
                    className="ss-input"
                    type="text"
                    placeholder="OAuth2 clientId"
                    value={draft.oauthClientId}
                    onChange={(e) => patchDraft({ oauthClientId: e.target.value })}
                  />
                  <input
                    className="ss-input"
                    type="password"
                    placeholder="OAuth2 refreshToken"
                    value={draft.oauthRefreshToken}
                    onChange={(e) => patchDraft({ oauthRefreshToken: e.target.value })}
                  />
                  <input
                    className="ss-input"
                    type="text"
                    placeholder="OAuth2 tokenEndpoint（可选）"
                    value={draft.oauthTokenEndpoint}
                    onChange={(e) => patchDraft({ oauthTokenEndpoint: e.target.value })}
                  />
                  <input
                    className="ss-input"
                    type="text"
                    placeholder="OAuth2 scope（可选）"
                    value={draft.oauthScope}
                    onChange={(e) => patchDraft({ oauthScope: e.target.value })}
                  />
                </>
              )}
              <input
                className="ss-input"
                type="text"
                placeholder="允许的 CCC（逗号分隔；* = 全部 CCC）"
                value={draft.allowCccsText}
                onChange={(e) => patchDraft({ allowCccsText: e.target.value })}
              />
              <input
                className="ss-input"
                type="text"
                placeholder="收件文件夹（逗号分隔；缺省 INBOX）"
                value={draft.foldersText}
                onChange={(e) => patchDraft({ foldersText: e.target.value })}
              />
              <input
                className="ss-input"
                type="number"
                min={1}
                placeholder="附件上限 MB（可选；空 = 用内建缺省）"
                value={draft.maxAttachmentMB}
                onChange={(e) => patchDraft({ maxAttachmentMB: e.target.value })}
              />
              <label className="ss-emailCheck">
                <input
                  type="checkbox"
                  checked={draft.markRead}
                  onChange={(e) => patchDraft({ markRead: e.target.checked })}
                />
                <span className="ss-rowDesc">收件后标记已读（markRead；缺省关，只读 BODY.PEEK）</span>
              </label>
              <label className="ss-emailCheck">
                <input
                  type="checkbox"
                  checked={draft.enabled}
                  onChange={(e) => patchDraft({ enabled: e.target.checked })}
                />
                <span className="ss-rowDesc">账号启用</span>
              </label>
            </div>
            <div className="ss-channelActions">
              <button type="button" className="ss-loginBtn" disabled={busy} onClick={() => void saveAccount()}>保存账号</button>
              <button
                type="button"
                className="ss-loginBtn"
                disabled={busy}
                onClick={() => { setEditing(null); setNotice(null) }}
              >
                取消
              </button>
            </div>
          </div>
        </li>
      )}
      {notice !== null && (
        <li>
          <div className="ss-rowCard">
            <div className="ss-rowText">
              <span className="ss-rowDesc">{notice}</span>
            </div>
            <div className="ss-rowControl" />
          </div>
        </li>
      )}
    </>
  )
}
