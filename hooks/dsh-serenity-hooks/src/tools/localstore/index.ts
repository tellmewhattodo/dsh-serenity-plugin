/**
 * localstore.ts — serenity_bash 的 `localstore` 命令（v1.158.0 起为原生命令）
 *
 * ACC 标准本地凭据/配置存储（S133 设计，S134 重设计：CCC 根 localstore.json）。
 * 零 DSH 依赖逻辑在 tools/localstore/service.ts（可单测）；
 * 本文件只把「文档 ＋ 运行」装成 serenity_bash 可分发的能力（见 `serenity-bash/capability.ts`）。
 */

import type { SerenityCapability } from '../serenity-bash/capability.js'
import { runLocalStore, LOCALSTORE_SCOPES } from './service.js'

export const LOCALSTORE_CAPABILITY: SerenityCapability = {
  doc: {
    details:
      'ACC standard local credential/config storage: one command manages two namespaces — credential (credentials) and config (local preferences). ' +
      'Stored in localstore.json at the CCC root (JSON format, directly readable by MSMs). ' +
      'Git policy: .opencode/serenity.json localstore.gitTrack (allow commits / deny commits, default deny; .dsh fallback) — when deny, writes ensure .gitignore contains this file (physical guarantee), `serenity_bash git commit` checks and refuses. ' +
      'Subcommands: list (list keys, credentials never return values) / get <name> (read value) / set <name> <value> (write) / unset <name> (delete) / show <name> (metadata, credentials never print values) / doc (output the storage spec — path/format/key conventions/git policy; agents may operate the file directly with read/write per the spec). ' +
      'Default scope=credential; config requires --scope config (path is section.key, e.g. my-feature.someKey).',
    parameters: {
      action: { type: 'string', enum: ['list', 'get', 'set', 'unset', 'show', 'doc'], required: true, description: 'Subcommand: list/get/set/unset/show/doc' },
      name: { type: 'string', description: 'Entry name (credentials: UPPER_SNAKE; config: section.key)' },
      value: { type: 'string', description: 'set value' },
      scope: { type: 'string', enum: [...LOCALSTORE_SCOPES], description: 'Namespace credential|config (default credential)' },
    },
  },
  run: (args, env) => runLocalStore(env.root, args as Parameters<typeof runLocalStore>[1]),
}
