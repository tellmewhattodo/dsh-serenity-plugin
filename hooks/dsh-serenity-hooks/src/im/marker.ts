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
 * 返回一条可直接写进 `serenity_bash.commands`（换行分隔字符串）的命令行；账户/用户 id 用 JSON 引号包住。
 */
export function imBridgeSendCommand(channel: string, accountId: string, userId: string): string {
  return `im-bridge ${channel} send --account ${JSON.stringify(accountId)} --user ${JSON.stringify(userId)} --text "<回复>"`
}

/** 给模型看的整行提示：带 `commands` 字符串形状（与 `serenity_bash` 参数一致，零转义负担） */
export function imBridgeCommandHint(channel: string, accountId: string, userId: string): string {
  return `serenity_bash commands: ${JSON.stringify(imBridgeSendCommand(channel, accountId, userId))}`
}
