/**
 * 会议记录：ASR 引擎层。
 *
 * 宿主 `speechToText` seam 上的两个 provider（`sensevoice-local` / `deepseek-asr`）直接复用；
 * `os-native` 与 `local-gpu` 在 P1 只报告不可用（P3 / P2）。
 */

import { hostService } from '../host/access.js'
import {
  MEETING_AUTO_CHAIN,
  type EngineProbe,
  type MeetingEngineId,
  type MeetingSettings,
  type ProbeResult,
} from './types.js'

interface HostSpeechProviderView {
  id: string
  name?: string
  location?: string
  languages?: readonly string[]
  preparation?: { phase?: string; reason?: string; message?: string }
}

interface HostSpeechSnapshot {
  providers?: readonly HostSpeechProviderView[]
  selection?: { mode?: string; providerId?: string; language?: string }
}

export interface HostSpeechToTextLike {
  snapshot?: () => HostSpeechSnapshot
  resolve?: (request: { audio: Uint8Array; providerId?: string; language?: string }) => unknown
  transcribe?: (spec: unknown, signal: AbortSignal) => Promise<{ text?: string; audioSeconds?: number; inferenceSeconds?: number }>
}

export function hostSpeechToText(ctx: unknown): HostSpeechToTextLike | undefined {
  return hostService<HostSpeechToTextLike>(ctx, 'speechToText')
}

function findProvider(
  snapshot: HostSpeechSnapshot | undefined,
  predicate: (p: HostSpeechProviderView) => boolean,
): HostSpeechProviderView | undefined {
  return (snapshot?.providers ?? []).find(predicate)
}

function providerReadyReason(provider: HostSpeechProviderView | undefined, label: string): { available: boolean; reason: string } {
  if (provider === undefined) return { available: false, reason: `宿主未加载 ${label} provider` }
  const phase = provider.preparation?.phase ?? 'unavailable'
  if (phase === 'ready' || phase === 'standby') return { available: true, reason: '已就绪' }
  if (phase === 'downloading' || phase === 'checking' || phase === 'loading' || phase === 'waking' || phase === 'cancelling') {
    return { available: false, reason: `准备中（${phase}）` }
  }
  if (phase === 'unprepared') return { available: false, reason: '模型未准备（请先在宿主语音设置中准备）' }
  if (phase === 'failed') return { available: false, reason: provider.preparation?.message ?? '准备失败' }
  if (phase === 'unavailable') {
    const why = provider.preparation?.reason
    if (why === 'sign-in-required') return { available: false, reason: '未检测到 DeepSeek 凭据' }
    return { available: false, reason: why ?? '不可用' }
  }
  return { available: false, reason: `不可用（${phase}）` }
}

export function probeMeetingEngines(
  ctx: unknown,
  settings: MeetingSettings,
  platform: NodeJS.Platform = process.platform,
): ProbeResult {
  const seam = hostSpeechToText(ctx)
  let snapshot: HostSpeechSnapshot | undefined
  try {
    snapshot = seam?.snapshot?.()
  } catch {
    snapshot = undefined
  }
  const sense = findProvider(snapshot, (p) => p.id === 'sensevoice-local' || p.id.includes('sensevoice'))
  const deepseek = findProvider(snapshot, (p) => p.id === 'deepseek-asr' || p.location === 'cloud')

  const senseState = providerReadyReason(sense, 'SenseVoice')
  const deepseekState = providerReadyReason(deepseek, 'DeepSeek ASR')
  const engines: EngineProbe[] = []
  for (const id of MEETING_AUTO_CHAIN) {
    if (id === 'os-native') {
      const reason = platform === 'linux'
        ? 'Linux：无系统语音识别 API'
        : '未实现（P3：系统原生语音识别适配器）'
      engines.push({ id, available: false, reason })
    } else if (id === 'local-gpu') {
      const configured = settings.localGpuEnginePath.trim() !== '' && settings.localGpuModelPath.trim() !== ''
      engines.push({
        id,
        available: false,
        reason: configured ? '已配置路径，但本机 GPU 引擎尚未实现（P2）' : '未配置引擎/模型（P2）',
      })
    } else if (id === 'sensevoice-local') {
      engines.push({ id, ...senseState })
    } else {
      engines.push({ id, ...deepseekState })
    }
  }

  const byId = new Map(engines.map((e) => [e.id, e]))
  let chosen: MeetingEngineId | null = null
  if (settings.engine !== 'auto') {
    const requested = byId.get(settings.engine as MeetingEngineId)
    chosen = requested?.available ? requested.id : null
  } else {
    chosen = MEETING_AUTO_CHAIN.find((id) => byId.get(id)?.available === true) ?? null
  }
  return { engines, chain: [...MEETING_AUTO_CHAIN], chosen }
}

/** 一次转写：走宿主 seam 的 resolve + transcribe（一次 resolve 固定一个 provider）。 */
export async function transcribeWithEngine(
  ctx: unknown,
  engineId: string,
  wav: Uint8Array,
  language: string,
  timeoutMs = 180_000,
): Promise<{ text: string; engine: string }> {
  const seam = hostSpeechToText(ctx)
  if (seam === undefined || typeof seam.resolve !== 'function' || typeof seam.transcribe !== 'function') {
    throw new Error('宿主 speechToText 服务不可用')
  }
  const spec = seam.resolve({ audio: wav, providerId: engineId, language })
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error('asr timeout')), timeoutMs)
  try {
    const result = await seam.transcribe(spec, controller.signal)
    return { text: typeof result?.text === 'string' ? result.text : '', engine: engineId }
  } finally {
    clearTimeout(timer)
  }
}

/** 自动链上从 current 起（含）还能用的引擎顺序（手动指定时只返回该引擎）。 */
export function candidateEngines(probe: ProbeResult, settings: MeetingSettings, current: string | null): MeetingEngineId[] {
  if (settings.engine !== 'auto') {
    const requested = probe.engines.find((e) => e.id === settings.engine)
    return requested?.available ? [requested.id] : []
  }
  const available = probe.engines.filter((e) => e.available).map((e) => e.id)
  const ordered = [...available]
  const startAt = current === null ? -1 : ordered.indexOf(current as MeetingEngineId)
  if (startAt > 0) {
    ordered.push(...ordered.splice(0, startAt))
  }
  return ordered
}
