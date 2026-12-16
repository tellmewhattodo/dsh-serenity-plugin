/**
 * tools/kit/index.ts — serenity_bash 的 `dashboard` 命令（v1.30：acc_kit → dashboard；v1.158.0 起为原生命令）
 *
 * 实现全在 `./service.ts` 的 `runKit`（零 DSH 依赖，可独立单测）；
 * 本文件只把「文档 ＋ 运行」装成 serenity_bash 可分发的能力（见 `serenity-bash/capability.ts`）。
 */

import type { SerenityCapability } from '../serenity-bash/capability.js'
import { runKit, KIT_ACTIONS, type KitArgs } from './service.js'

export const DASHBOARD_CAPABILITY: SerenityCapability = {
  doc: {
    details:
      'Dashboard — always-on container instruments (works any time, no side effects): ' +
      'health (CCC three-principle check P1/P2/config + MSM registry integrity + host-contract probe, healthy/degraded) / ' +
      'time (now_iso/now_local/epoch_ms) / ' +
      'diag (ACC runtime diagnosis, read-only: live sessions across all CCCs / wake scheduler clock / ' +
      'CRO-enabled trajectories / wake registry split into future vs overdue / trajectory-subscription delivery readings). ' +
      'Routine self-check before entering a CCC.',
    parameters: {
      action: { type: 'string', enum: [...KIT_ACTIONS], required: true, description: 'Subcommand' },
    },
  },
  // CCC 缺失时不抛错——health 返回 degraded 报告（对齐 osp 未激活语义；root 由调用方解析）
  run: (args, env) => runKit(env.root, args as unknown as KitArgs, env.ctx),
}
