/**
 * email-bridge — serenity_bash 的 `email-bridge` 原生命令能力壳。
 *
 * 只做能力壳：文档（`help email-bridge` 用）＋ 调 `runEmailBridge`。
 * 本会话 CCC 由 env.root 决定；非邮件接线轨迹由 service.ts 预检拒绝（COMMAND_DENIED）。
 */

import type { SerenityCapability } from './serenity-bash/capability.js'
import { EMAIL_BRIDGE_ACTIONS, runEmailBridge, type EmailBridgeRequest } from '../email/bridge.js'

function sessionIdOf(exec: unknown): string | undefined {
  const e = exec as { agent?: { session?: { id?: unknown } } }
  const id = e?.agent?.session?.id
  return typeof id === 'string' && id !== '' ? id : undefined
}

export const EMAIL_BRIDGE_CAPABILITY: SerenityCapability = {
  get doc() {
    return {
      details:
        'Standard email (IMAP/SMTP) for THIS container through the ACC-global email accounts. '
        + 'Usage: `email-bridge <action> [--account <id>] [flags...]`. '
        + `Actions: ${EMAIL_BRIDGE_ACTIONS.join(' / ')}. `
        + 'send (--to/--cc/--bcc/--subject/--body/--attach/--in-reply-to/--references) / '
        + 'list (--folder/--limit/--since/--from/--subject/--unread/--json) / '
        + 'read <uid> (--folder/--full/--save-attachments/--json) / '
        + 'search "<query>" (--folder) / folders / '
        + 'status (account health, bindings/routes with targetExists, cursors, lastError) / '
        + 'contacts (peers from journal, unrouted / orphanRoutes / sources). '
        + 'Only trajectories declaring `email.account` in trajectory.yaml (legacy `email-account` binding file still read, or named in legacy `.opencode/serenity.json` `email.routes[].trajectory`) may run this command. '
        + 'From is always the account address; attachments must be inside this container (relative path). '
        + 'Docs: admin config docs email-bridge. Failures return a stable code plus a remediation hint.',
      parameters: {
        action: { type: 'string', enum: [...EMAIL_BRIDGE_ACTIONS], required: true, description: 'send / list / read / search / folders / status / contacts' },
        account: { type: 'string', description: 'Global email account id (default: first enabled account allowed for this CCC)' },
        to: { type: 'string', description: 'Recipient address (send; repeatable or comma-separated)' },
        cc: { type: 'string', description: 'Cc address (send; repeatable or comma-separated)' },
        bcc: { type: 'string', description: 'Bcc address (send; repeatable or comma-separated)' },
        subject: { type: 'string', description: 'Subject (send; default "(无主题)"; list filter)' },
        body: { type: 'string', description: 'Plain-text body (send; required)' },
        attach: { type: 'string', description: 'Attachment path inside this container (send; repeatable)' },
        inReplyTo: { type: 'string', description: 'Message-ID this message replies to (send)' },
        references: { type: 'string', description: 'Space/comma-separated Message-IDs (send)' },
        folder: { type: 'string', description: 'Mail folder (default INBOX)' },
        limit: { type: 'number', description: 'Max messages to list (default 20)' },
        since: { type: 'string', description: 'ISO date lower bound for list (IMAP SINCE)' },
        from: { type: 'string', description: 'From filter for list' },
        unread: { type: 'boolean', description: 'Only unseen messages (list)' },
        uid: { type: 'number', description: 'Message UID (read)' },
        full: { type: 'boolean', description: 'Return full body text (read)' },
        saveAttachments: { type: 'string', description: 'Directory inside this container to save attachments (read)' },
        query: { type: 'string', description: 'Raw IMAP SEARCH query (search)' },
      },
    }
  },
  async run(args, env) {
    const r = await runEmailBridge(env.root, args as EmailBridgeRequest, { sessionId: sessionIdOf(env.exec) })
    if (!r.ok) {
      throw new Error(`${r.code}: ${r.error}${r.remediation === undefined ? '' : ` — ${r.remediation}`}`)
    }
    return r
  },
}
