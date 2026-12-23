/**
 * im/marker.ts — IM 桥机制标记（协议常量，单一真相源）。
 *
 * 2026-12-20 owner 令「im 桥不能绑死微信」：原标记名带微信字样，在 QQ 会话里也照打，
 * 看起来像渠道名。标记只表示「本轮须经 im-bridge 出站」，真正走哪条渠道写在载荷里
 * （channel=… / account=…），故改为渠道中立名。
 */

export const IM_MANUAL_OUTPUT_MARKER = '[serenity:im-manual-output]'

/**
 * 出站命令模板（2026-12-21 im-bridge 并入 serenity_bash 后，模型要拿到的是 command 形态）。
 * 返回一条可直接放进 `serenity_bash.commands[0]` 的命令行；账户/用户 id 用 JSON 引号包住。
 */
export function imBridgeSendCommand(channel: string, accountId: string, userId: string): string {
  return `im-bridge ${channel} send --account ${JSON.stringify(accountId)} --user ${JSON.stringify(userId)} --text "<回复>"`
}

/** 给模型看的整行提示：带 `commands` 数组形状（与 `serenity_bash` 参数一致，零转义负担） */
export function imBridgeCommandHint(channel: string, accountId: string, userId: string): string {
  return `serenity_bash commands: [${JSON.stringify(imBridgeSendCommand(channel, accountId, userId))}]`
}

/** 查看最近群消息的命令（已填好渠道 / 账号 / 群 id，可直接放进 `serenity_bash.commands`） */
export function imRecentCommand(channel: string, accountId: string, userId: string, limit = 20): string {
  return `im-bridge ${channel} recent --account ${JSON.stringify(accountId)} --user ${JSON.stringify(userId)} --limit ${limit}`
}

/**
 * QQ 群消息注入时附带的群上下文提示：告诉轨迹可以先看本群最近消息再回复。
 * 只在 `channel === 'qq'` 且 `userId` 是 `group:<group_openid>` 时由调用方插入。
 */
export function imGroupContextHint(channel: string, accountId: string, userId: string): string {
  return `（这条消息来自 QQ 群。可先查看本群最近消息了解上下文：serenity_bash commands: [${JSON.stringify(imRecentCommand(channel, accountId, userId))}]）`
}
