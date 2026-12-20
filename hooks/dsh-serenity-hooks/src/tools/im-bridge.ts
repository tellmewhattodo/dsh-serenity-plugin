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
        + 'Usage: `im-bridge <channel> <action> [--user U] [--text T] [--file F] [--caption C] [--account A]`. '
        + 'This command only acts on the current container (no target container parameter). '
        + `Channels: ${imChannelIds().join(', ') || '(none registered)'}. `
        + `Actions: ${IM_BRIDGE_ACTIONS.join(' / ')}. `
        + 'send (text) / send-file (a file inside this container) / users (configured aliases) / '
        + 'status (channel health, accounts + current routes) / '
        + 'contacts (people this container has exchanged messages with — use this to find the '
        + '`user` id when adding a route, since that id exists only in the chat logs). '
        + 'Not every channel supports every action (e.g. send-file may return ACTION_UNSUPPORTED). '
        + 'user accepts a configured alias or a raw channel user id. '
        + 'Only trajectories listed in the IM routes are allowed to run this command. '
        + 'Docs: admin config docs im-bridge (how to add a route, where the other party\'s id comes from). '
        + 'Failures return a stable code plus a remediation hint.',
      parameters: {
        channel: { type: 'string', required: true, description: `IM channel id (e.g. "weixin" / "qq"); available: ${imChannelIds().join(', ') || '(none)'}` },
        action: { type: 'string', enum: [...IM_BRIDGE_ACTIONS], required: true, description: 'send / send-file / users / status / contacts' },
        user: { type: 'string', description: 'Recipient: configured alias (user-a, user-b) or raw channel user id (send / send-file)' },
        text: { type: 'string', description: 'Message text (send). QQ renders Markdown as-is; WeChat converts Markdown to plain text' },
        file: { type: 'string', description: 'File path inside this container, relative to the container root (send-file)' },
        caption: { type: 'string', description: 'Optional caption sent as a separate message (send-file)' },
        account: { type: 'string', description: 'Channel account id (default: the first enabled, bound account)' },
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
