/**
 * tools/relay.ts — `serenity_bash relay` 原生命令能力壳。
 *
 * 动作：status / peers / inbox / send / peer add|revoke|rotate|list / bind / unbind / guide。
 * 主处理器是轨迹自己的 sidecar（`channel.onRelay` / `channel.relaySend` / `channel.onStream`）；
 * 本命令是会话/脚本的便捷与只读查看入口；回执永不回显 key 值。
 */

import { existsSync, readFileSync, statSync } from 'node:fs'
import { resolveInside } from '../kernel/ccc.js'
import { readAdvancedSettings } from '../kernel/config.js'
import { readLastBound } from '../trajectory/bound.js'
import { RELAY_GUIDE } from '../relay/guide.js'
import {
  addPeer,
  listPeers,
  readBindings,
  revokePeer,
  rotatePeer,
  unbindPeer,
  writeBinding,
} from '../relay/peers.js'
import { enqueueOutbound, listInbox, moveUnboundToInbox } from '../relay/store.js'
import { relayStatusOf } from '../relay/server.js'
import { relayStreamClosePeer } from '../relay/stream.js'
import { validatePeerId, validateTrajectoryDir } from '../relay/paths.js'
import { RELAY_ACTIONS } from '../relay/types.js'
import type { SerenityCapability } from './serenity-bash/capability.js'

export const RELAY_TASK_ACTIONS = RELAY_ACTIONS

function boundDirNameOf(exec: unknown): string | null {
  const e = exec as { agent?: { session?: unknown } } | undefined
  const session = e?.agent?.session
  if (!session) return null
  try {
    return readLastBound(session)?.dirName ?? null
  } catch {
    return null
  }
}

function parseJsonMeta(raw: unknown): unknown {
  if (raw === undefined || raw === '') return undefined
  if (typeof raw !== 'string') return raw
  try {
    return JSON.parse(raw) as unknown
  } catch {
    throw new Error(`RELAY_BAD_META: --meta must be valid JSON (got: ${raw})`)
  }
}

function peerSummary(root: string) {
  const bindings = readBindings(root)
  return listPeers(root).map((p) => {
    const dirs = bindings.get(p.peer_id) ?? []
    return {
      peer_id: p.peer_id,
      display_name: p.display_name,
      ...(p.owner === undefined ? {} : { owner: p.owner }),
      enabled: p.enabled,
      key_ref: p.key_ref,
      binding: dirs.length === 0
        ? { state: 'unbound' as const }
        : dirs.length === 1
          ? { state: 'bound' as const, dir: dirs[0]! }
          : { state: 'conflict' as const, dirs },
      created_at: p.created_at,
      ...(p.revoked_at === undefined ? {} : { revoked_at: p.revoked_at }),
      ...(p.rotated_at === undefined ? {} : { rotated_at: p.rotated_at }),
    }
  })
}

export const RELAY_CAPABILITY: SerenityCapability = {
  doc: {
    details:
      'ACC data relay: a generic bidirectional binary channel bound to cognitive trajectories (/relay/v1/* HTTP items + '
      + 'same-port WebSocket /relay/v1/stream). Peer credentials are keys stored in localstore '
      + '(RELAY_KEY_<PEER_ID>); requests use `Authorization: Bearer <key>`. Binding is declared by the trajectory in '
       + 'trajectory.yaml `relay.peers` (legacy trajectory.json mirror still read). The trajectory\'s own sidecar.ts is the data processor '
      + '(`channel.onRelay` / `channel.relaySend` / `channel.onStream`); ACC never processes data on its behalf — '
      + 'with no sidecar or no subscription, inbound items stay quietly in the trajectory inbox. '
      + '`relay status|peers|inbox|guide` are read-only; `relay send` writes to the outbox of the calling trajectory; '
      + '`relay peer add|revoke|rotate` manage peers; `relay bind|unbind` write the trajectory declaration. '
      + 'Key values are never echoed. Default listener: 127.0.0.1:3083, disabled until `relay.enabled=true`.',
    parameters: {
      action: { type: 'string', enum: [...RELAY_ACTIONS], required: true, description: 'status / peers / inbox / send / peer / bind / unbind / guide' },
      subaction: { type: 'string', description: 'peer: add | revoke | rotate | list' },
      peerId: { type: 'string', description: 'peer_id (^[a-z0-9][a-z0-9-]{0,63}$)' },
      name: { type: 'string', description: 'peer add: display name' },
      owner: { type: 'string', description: 'peer add: optional owner note' },
      to: { type: 'string', description: 'send: target peer_id' },
      file: { type: 'string', description: 'send: CCC-root-relative path (arbitrary binary)' },
      text: { type: 'string', description: 'send: UTF-8 text (alternative to --file)' },
      meta: { type: 'string', description: 'send: optional JSON metadata' },
      contentType: { type: 'string', description: 'send: optional content_type (opaque)' },
      itemId: { type: 'string', description: 'send: optional idempotency item_id' },
      peer: { type: 'string', description: 'inbox: filter by peer_id' },
      trajectory: { type: 'string', description: 'bind/unbind: trajectory directory name' },
    },
  },
  async run(args, env) {
    const action = typeof args.action === 'string' ? args.action : ''
    if (!(RELAY_ACTIONS as readonly string[]).includes(action)) {
      throw new Error(`RELAY_UNKNOWN_ACTION: unknown relay action "${action}" (${RELAY_ACTIONS.join('|')})`)
    }
    const root = env.root
    if (action === 'guide') return { ok: true, guide: RELAY_GUIDE }
    if (action === 'status') {
      const st = relayStatusOf(root)
      const enabled = readAdvancedSettings().relay.enabled
      return { ok: true, enabled, ...st }
    }
    if (action === 'peers') {
      return { ok: true, peers: peerSummary(root), count: listPeers(root).length }
    }
    if (action === 'inbox') {
      const dirName = boundDirNameOf(env.exec)
      if (dirName === null) {
        throw new Error('RELAY_NO_TRAJECTORY: 当前会话没有绑定认知轨迹 —— 先 `trajectory use <code>` 再调 relay inbox')
      }
      const peer = typeof args.peer === 'string' && args.peer !== '' ? args.peer : undefined
      if (peer !== undefined && !validatePeerId(peer)) throw new Error(`RELAY_BAD_PEER: invalid peer_id "${peer}"`)
      return {
        ok: true,
        dirName,
        items: listInbox(root, dirName, peer),
        unbound: relayStatusOf(root).stats.unboundItems,
      }
    }
    if (action === 'send') {
      const dirName = boundDirNameOf(env.exec)
      if (dirName === null) {
        throw new Error('RELAY_NO_TRAJECTORY: 当前会话没有绑定认知轨迹 —— 先 `trajectory use <code>` 再调 relay send')
      }
      const settings = readAdvancedSettings().relay
      if (!settings.enabled) {
        throw new Error('RELAY_DISABLED: relay is disabled (set "relay": {"enabled": true} in ~/.dsh/serenity-hooks.json)')
      }
      const to = typeof args.to === 'string' ? args.to : ''
      if (!validatePeerId(to)) throw new Error(`RELAY_BAD_PEER: --to must be a valid peer_id (got "${to}")`)
      const hasFile = typeof args.file === 'string' && args.file !== ''
      const hasText = typeof args.text === 'string'
      if (hasFile === hasText) throw new Error('RELAY_BAD_ARGS: relay send requires exactly one of --file <path> or --text "<utf8>"')
      const meta = parseJsonMeta(args.meta)
      let bytes: Buffer
      if (hasFile) {
        let abs: string
        try {
          abs = resolveInside(root, args.file as string)
        } catch {
          throw new Error(`RELAY_PATH_ESCAPE: --file "${String(args.file)}" resolves outside the CCC root`)
        }
        if (!existsSync(abs)) throw new Error(`RELAY_NOT_FOUND: file not found: ${String(args.file)}`)
        const st = statSync(abs)
        if (!st.isFile()) throw new Error(`RELAY_BAD_ARGS: not a regular file: ${String(args.file)}`)
        if (st.size > settings.maxItemBytes) throw new Error(`RELAY_TOO_LARGE: file exceeds maxItemBytes (${settings.maxItemBytes})`)
        bytes = readFileSync(abs)
      } else {
        bytes = Buffer.from(args.text as string, 'utf-8')
      }
      const result = await enqueueOutbound(root, dirName, to, bytes, {
        ...(typeof args.itemId === 'string' && args.itemId !== '' ? { itemId: args.itemId } : {}),
        ...(typeof args.contentType === 'string' && args.contentType !== '' ? { contentType: args.contentType } : {}),
        ...(meta === undefined ? {} : { meta }),
        ...(typeof args.kind === 'string' && args.kind !== '' ? { kind: args.kind } : {}),
        limits: settings,
        requireBound: true,
      })
      if (!result.ok) throw new Error(`${result.code}: ${result.detail}`)
      return {
        ok: true,
        dirName,
        item_id: result.item.id,
        seq: result.item.seq,
        bytes: result.item.bytes,
        sha256: result.item.sha256,
        ...(result.duplicate === true ? { duplicate: true } : {}),
      }
    }
    if (action === 'peer') {
      const sub = typeof args.subaction === 'string' ? args.subaction : ''
      if (sub === '' || sub === 'list') {
        return { ok: true, peers: peerSummary(root), count: listPeers(root).length }
      }
      const peerId = typeof args.peerId === 'string' ? args.peerId : ''
      if (!validatePeerId(peerId)) throw new Error(`RELAY_BAD_PEER: invalid peer_id "${peerId}"`)
      if (sub === 'add') {
        const r = addPeer(root, {
          peerId,
          ...(typeof args.name === 'string' && args.name !== '' ? { displayName: args.name } : {}),
          ...(typeof args.owner === 'string' && args.owner !== '' ? { owner: args.owner } : {}),
        })
        if (!r.ok) throw new Error(`${r.code}: ${r.detail}`)
        return {
          ok: true,
          peer: r.peer,
          key_ref: r.key_ref,
          credential_key: r.credential_key,
          hint: `key value is not echoed; read it with: localstore get ${r.key_ref}`,
        }
      }
      if (sub === 'revoke') {
        const r = revokePeer(root, peerId)
        if (!r.ok) throw new Error(`${r.code}: ${r.detail}`)
        relayStreamClosePeer(root, peerId, 4401, 'peer_revoked')
        return { ok: true, peer: r.peer, key_ref: r.key_ref }
      }
      if (sub === 'rotate') {
        const r = rotatePeer(root, peerId)
        if (!r.ok) throw new Error(`${r.code}: ${r.detail}`)
        relayStreamClosePeer(root, peerId, 4401, 'peer_rotated')
        return { ok: true, peer: r.peer, key_ref: r.key_ref, hint: `old key invalidated; read the new one with: localstore get ${r.key_ref}` }
      }
      throw new Error(`RELAY_UNKNOWN_ACTION: unknown peer action "${sub}" (add|revoke|rotate|list)`)
    }
    if (action === 'bind') {
      const peerId = typeof args.peerId === 'string' ? args.peerId : ''
      const trajectory = typeof args.trajectory === 'string' ? args.trajectory : ''
      if (!validatePeerId(peerId)) throw new Error(`RELAY_BAD_PEER: invalid peer_id "${peerId}"`)
      if (!validateTrajectoryDir(trajectory)) throw new Error(`RELAY_BAD_TRAJECTORY: invalid trajectory dir "${trajectory}"`)
      const r = writeBinding(root, peerId, trajectory)
      if (!r.ok) throw new Error(`${r.code}: ${r.detail}`)
      const moved = moveUnboundToInbox(root, peerId, trajectory)
      return { ok: true, dir: r.dir, peers: r.peers, moved_unbound: moved }
    }
    if (action === 'unbind') {
      const peerId = typeof args.peerId === 'string' ? args.peerId : ''
      if (!validatePeerId(peerId)) throw new Error(`RELAY_BAD_PEER: invalid peer_id "${peerId}"`)
      const r = unbindPeer(root, peerId, typeof args.trajectory === 'string' && args.trajectory !== '' ? args.trajectory : undefined)
      if (!r.ok) throw new Error(`${r.code}: ${r.detail}`)
      return { ok: true, dir: r.dir, peers: r.peers }
    }
    throw new Error(`RELAY_UNKNOWN_ACTION: unknown relay action "${action}"`)
  },
}
