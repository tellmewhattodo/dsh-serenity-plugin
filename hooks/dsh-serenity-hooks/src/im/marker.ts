/**
 * im/marker.ts — IM 桥机制标记（协议常量，单一真相源）。
 *
 * 2026-12-20 owner 令「im 桥不能绑死微信」：原标记名带微信字样，在 QQ 会话里也照打，
 * 看起来像渠道名。标记只表示「本轮须经 im-bridge 出站」，真正走哪条渠道写在载荷里
 * （channel=… / account=…），故改为渠道中立名。
 */
export const IM_MANUAL_OUTPUT_MARKER = '[serenity:im-manual-output]'
