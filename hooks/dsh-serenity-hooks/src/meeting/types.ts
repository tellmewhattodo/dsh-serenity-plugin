/** 会议记录：共享类型（服务端与配置读取面共用；不含运行期依赖）。 */

export type MeetingEngineId = 'os-native' | 'local-gpu' | 'sensevoice-local' | 'deepseek-asr'

/** 自动链顺序（本机优先，最后才是云端）。 */
export const MEETING_AUTO_CHAIN: readonly MeetingEngineId[] = [
  'os-native',
  'local-gpu',
  'sensevoice-local',
  'deepseek-asr',
]

export const MEETING_ENGINE_LABELS: Record<MeetingEngineId, string> = {
  'os-native': '系统原生',
  'local-gpu': '本机 GPU',
  'sensevoice-local': 'SenseVoice 本地',
  'deepseek-asr': 'DeepSeek 云端',
}

export interface MeetingSettings {
  /** 'auto' 或某个引擎 id */
  engine: string
  language: string
  chunkSeconds: number
  injectMinutes: number
  keepAudio: boolean
  localGpuEnginePath: string
  localGpuModelPath: string
}

export interface EngineProbe {
  id: MeetingEngineId
  available: boolean
  reason: string
}

export interface ProbeResult {
  engines: EngineProbe[]
  chain: MeetingEngineId[]
  chosen: MeetingEngineId | null
}

export type ChunkStatus = 'pending' | 'transcribing' | 'done' | 'failed' | 'silent'

export interface MeetingChunkRecord {
  seq: number
  receivedAt: number
  bytes: number
  sha256: string
  startMs: number
  durationMs: number
  status: ChunkStatus
  engine?: string
  text?: string
  error?: string
  attempts?: number
  injected?: boolean
  completedAt?: number
  lastAttemptAt?: number
}

export interface MeetingInjectionRecord {
  at: number
  fromSeq: number | null
  toSeq: number | null
  ok: boolean
  detail?: string
  final?: boolean
  /** start = 会议开始告知（一次）；update = 周期内容更新提示；final = 结束告知（旧记录无此字段） */
  kind?: 'start' | 'update' | 'final'
}

export type MeetingStatus = 'recording' | 'stopping' | 'finished' | 'interrupted'

export interface MeetingRecord {
  id: string
  root: string
  dirName: string
  code?: string
  createdAt: number
  startedAt: number
  /** 客户端首次心跳（麦克风确认开始工作）的时刻；未收到前不向轨迹注入任何消息 */
  recordingStartedAt?: number
  endedAt?: number
  status: MeetingStatus
  config: MeetingSettings
  engineChosen?: string
  chunks: MeetingChunkRecord[]
  injections: MeetingInjectionRecord[]
  lastHeartbeatAt?: number
  lastInjectionAt?: number
  error?: string
}

export interface MeetingSummary {
  meetingId: string
  dirName: string
  code?: string
  status: MeetingStatus
  startedAt: number
  config: MeetingSettings
  engine: string | null
  chunkCount: number
  transcribedCount: number
  pendingChunks: number
  injectedSegments: number
  lastHeartbeatAt?: number
  lastInjectionAt?: number
}

export class MeetingError extends Error {
  readonly status: number
  constructor(message: string, status = 400) {
    super(message)
    this.name = 'MeetingError'
    this.status = status
  }
}
