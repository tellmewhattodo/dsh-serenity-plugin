/**
 * im-bridge — serenity_bash 的 `im-bridge` 原生命令（2026-12-21 收编：原独立工具并入原生命令）。
 *
 * 只做能力壳：文档（`help im-bridge` 用）＋ 调 `runImBridge`。本会话 CCC 由 env.root 决定，
 * 不接受目标 CCC 参数；非 IM 接线轨迹由 `service.ts` 的预检拒绝（COMMAND_DENIED）。
 */
import type { SerenityCapability } from './serenity-bash/capability.js'
import { runImBridge, imChannelIds, IM_BRIDGE_ACTIONS } from '../im/channels.js'

export const IM_BRIDGE_CAPABILITY: SerenityCapability = {
  get doc() {
    return {
      details:
        'Send messages to family members through an IM channel configured for THIS container. '
        + 'Usage: `im-bridge <channel> <action> [--user U] [--text T] [--text-file F] [--file F] [--caption C] [--account A] [--plain] [--limit N]`. '
        + 'This command only acts on the current container (no target container parameter). '
        + `Channels: ${imChannelIds().join(', ') || '(none registered)'}. `
        + `Actions: ${IM_BRIDGE_ACTIONS.join(' / ')}. `
        + 'send (text) / send-file (a file inside this container) / users (configured aliases) / '
        + 'status (channel health, accounts + current routes) / '
        + 'contacts (people this container has exchanged messages with — use this to find the '
        + '`user` id when adding a route, since that id exists only in the chat logs). '
        + 'recent (QQ group conversations only: recent group messages captured from the official QQ gateway event stream; '
        + 'official platform has no history API. Requires the group to allow receiving all messages for non-@ messages; '
        + 'pass user "group:<group_openid>" and optional limit (default 20, 1..100)). '
        + 'Not every channel supports every action (e.g. send-file may return ACTION_UNSUPPORTED). '
        + 'user accepts a configured alias or a raw channel user id. '
        + 'For send, text accepts a string; text-file (path inside this container, UTF-8) is mutually exclusive with text '
        + 'and avoids shell quoting for long or multi-line text. '
        + 'Reply form is channel-specific: WeChat renders neither Markdown nor line breaks — the bridge strips Markdown '
        + 'and joins line breaks with spaces, so reply in one line of plain text; '
        + 'QQ renders Markdown and line breaks: headings, bold/italic/underline/strikethrough, links, images, '
        + 'ordered/unordered lists (blank line before a list after plain text; 4-space nested indent), blockquotes, '
        + 'horizontal rules; pass --plain to force plain text. If QQ rejects invalid Markdown, rewrite it or use --plain. '
        + 'Only trajectories listed in the IM routes are allowed to run this command. '
        + 'Docs: admin config docs im-bridge (how to add a route, where the other party\'s id comes from). '
        + 'Failures return a stable code plus a remediation hint.',
      parameters: {
        channel: { type: 'string', required: true, description: `IM channel id (e.g. "weixin" / "qq"); available: ${imChannelIds().join(', ') || '(none)'}` },
        action: { type: 'string', enum: [...IM_BRIDGE_ACTIONS], required: true, description: 'send / send-file / users / status / contacts / recent' },
        user: { type: 'string', description: 'Recipient: configured alias (user-a, user-b) or raw channel user id (send / send-file)' },
        text: { type: 'string', description: 'Message text (send). Per-channel form: WeChat takes plain text only (one line; Markdown stripped and line breaks joined with spaces); QQ renders Markdown and line breaks as-is. For long/multiline text use textFile' },
        textFile: { type: 'string', description: 'Path inside this container to a UTF-8 file whose contents are the message text (send; mutually exclusive with text)' },
        plain: { type: 'boolean', description: 'Force plain text (send; QQ skips Markdown rendering)' },
        file: { type: 'string', description: 'File path inside this container, relative to the container root (send-file)' },
        caption: { type: 'string', description: 'Optional caption sent as a separate message (send-file)' },
        account: { type: 'string', description: 'Channel account id (default: the first enabled, bound account)' },
        limit: { type: 'number', description: 'recent: maximum number of recent messages to return (default 20, 1..100)' },
      },
    }
  },
  async run(args, env) {
    const r = await runImBridge(env.root, args)
    if (!r.ok) {
      throw new Error(`${r.code}: ${r.error}${r.remediation === undefined ? '' : ` — ${r.remediation}`}`)
    }
    return r
  },
}
