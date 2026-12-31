/** 会议记录 client 侧共享类型（与 service 路由 wire 形状对齐）。 */

export interface MeetingSettingsWire {
  engine: string
  language: string
  chunkSeconds: number
  injectMinutes: number
  keepAudio: boolean
  localGpuEnginePath: string
  localGpuModelPath: string
}

export interface MeetingSummaryWire {
  meetingId: string
  dirName: string
  code?: string
  status: 'recording' | 'stopping' | 'finished' | 'interrupted'
  startedAt: number
  config: MeetingSettingsWire
  engine: string | null
  chunkCount: number
  transcribedCount: number
  pendingChunks: number
  injectedSegments: number
  lastHeartbeatAt?: number
  lastInjectionAt?: number
}

export interface EngineProbeWire {
  id: string
  available: boolean
  reason: string
}

export interface ProbeWire {
  engines: EngineProbeWire[]
  chain: string[]
  chosen: string | null
}

export interface StartMeetingResponse {
  meetingId: string
  config: MeetingSettingsWire
  engine: string | null
  existing: boolean
}

export const ENGINE_LABELS: Record<string, string> = {
  'os-native': '系统原生',
  'local-gpu': '本机 GPU',
  'sensevoice-local': 'SenseVoice 本地',
  'deepseek-asr': 'DeepSeek 云端',
  auto: '自动',
}

export function engineLabel(id: string | null | undefined): string {
  if (id === null || id === undefined || id === '') return '未知引擎'
  return ENGINE_LABELS[id] ?? id
}
