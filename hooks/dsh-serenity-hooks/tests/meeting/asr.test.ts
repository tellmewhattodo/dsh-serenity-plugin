import { describe, it, expect } from 'vitest'
import { candidateEngines, probeMeetingEngines, transcribeWithEngine } from '../../src/meeting/asr.ts'
import type { MeetingSettings } from '../../src/meeting/types.ts'

const SETTINGS: MeetingSettings = {
  engine: 'auto', language: 'zh', chunkSeconds: 60, injectMinutes: 5, keepAudio: false,
  localGpuEnginePath: '', localGpuModelPath: '',
}

function ctxWith(snapshot: unknown, transcribe?: (spec: unknown, signal: AbortSignal) => Promise<{ text: string }>): unknown {
  const service = {
    snapshot: () => snapshot,
    resolve: (req: { providerId?: string }) => ({ provider: { info: { id: req.providerId } }, audio: new Uint8Array([1]), language: 'zh' }),
    transcribe: transcribe ?? (async () => ({ text: 'ok' })),
  }
  return { get: (name: string) => (name === 'speechToText' ? service : undefined) }
}

describe('meeting: asr 引擎探测与选择', () => {
  it('自动链跳过不可用档；SenseVoice 未准备 → 落到 DeepSeek；手动指定不可用 ⇒ chosen null', () => {
    const snapshot = {
      providers: [
        { id: 'sensevoice-local', preparation: { phase: 'unprepared' } },
        { id: 'deepseek-asr', location: 'cloud', preparation: { phase: 'ready' } },
      ],
    }
    const ctx = ctxWith(snapshot)
    const auto = probeMeetingEngines(ctx, SETTINGS, 'linux')
    expect(auto.chosen).toBe('deepseek-asr')
    const byId = new Map(auto.engines.map((e) => [e.id, e]))
    expect(byId.get('os-native')?.reason).toContain('Linux')
    expect(byId.get('sensevoice-local')?.available).toBe(false)
    expect(byId.get('deepseek-asr')?.available).toBe(true)
    const manual = probeMeetingEngines(ctx, { ...SETTINGS, engine: 'sensevoice-local' }, 'linux')
    expect(manual.chosen).toBeNull()
  })

  it('准备中 / 下载中 / 云端无凭据都判不可用', () => {
    const ctx = ctxWith({
      providers: [
        { id: 'sensevoice-local', preparation: { phase: 'downloading' } },
        { id: 'deepseek-asr', location: 'cloud', preparation: { phase: 'unavailable', reason: 'sign-in-required' } },
      ],
    })
    const probe = probeMeetingEngines(ctx, SETTINGS, 'linux')
    expect(probe.chosen).toBeNull()
    expect(probe.engines.find((e) => e.id === 'deepseek-asr')?.reason).toContain('凭据')
  })

  it('无 speechToText 服务：两个宿主引擎都报不可用', () => {
    const probe = probeMeetingEngines({ get: () => undefined }, SETTINGS, 'linux')
    expect(probe.engines.filter((e) => e.id === 'sensevoice-local' || e.id === 'deepseek-asr').every((e) => !e.available)).toBe(true)
    expect(probe.chosen).toBeNull()
  })

  it('candidateEngines 在 auto 下把当前引擎排首位，手动指定只给该引擎', () => {
    const probe = {
      engines: [
        { id: 'os-native' as const, available: false, reason: '' },
        { id: 'local-gpu' as const, available: false, reason: '' },
        { id: 'sensevoice-local' as const, available: true, reason: '' },
        { id: 'deepseek-asr' as const, available: true, reason: '' },
      ],
      chain: ['os-native', 'local-gpu', 'sensevoice-local', 'deepseek-asr'] as const,
      chosen: 'deepseek-asr' as const,
    }
    expect(candidateEngines({ ...probe, chain: [...probe.chain] }, SETTINGS, 'deepseek-asr')).toEqual(['deepseek-asr', 'sensevoice-local'])
    expect(candidateEngines({ ...probe, chain: [...probe.chain] }, { ...SETTINGS, engine: 'sensevoice-local' }, null))
      .toEqual(['sensevoice-local'])
  })

  it('transcribeWithEngine 经 seam resolve + transcribe 执行并传 providerId', async () => {
    let resolvedWith: unknown = null
    const ctx = {
      get: (name: string) => name !== 'speechToText' ? undefined : {
        snapshot: () => ({ providers: [] }),
        resolve: (req: unknown) => { resolvedWith = req; return { provider: {}, audio: new Uint8Array([1]), language: 'zh' } },
        transcribe: async () => ({ text: '转写结果' }),
      },
    }
    const out = await transcribeWithEngine(ctx, 'deepseek-asr', new Uint8Array([1, 2]), 'zh')
    expect(out.text).toBe('转写结果')
    expect(out.engine).toBe('deepseek-asr')
    expect((resolvedWith as { providerId?: string }).providerId).toBe('deepseek-asr')
    await expect(transcribeWithEngine({ get: () => undefined }, 'deepseek-asr', new Uint8Array([1]), 'zh'))
      .rejects.toThrow('speechToText')
  })
})
