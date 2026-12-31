import { describe, it, expect } from 'vitest'
import { Downsampler, encodeWav, MEETING_SAMPLE_RATE } from '../../src/client/meeting/wav.ts'
import { validateChunkWav } from '../../src/meeting/manager.ts'

describe('meeting client: WAV 打包与降采样', () => {
  it('encodeWav 产出通过服务端校验的 16 kHz mono 16-bit WAV（含 60s 分片）', () => {
    const seconds = 60
    const samples = new Float32Array(MEETING_SAMPLE_RATE * seconds).fill(0.25)
    const buffer = encodeWav(samples)
    expect(buffer.byteLength).toBe(44 + MEETING_SAMPLE_RATE * seconds * 2)
    const checked = validateChunkWav(new Uint8Array(buffer))
    expect(checked.ok).toBe(true)
    if (checked.ok) expect(checked.durationMs).toBe(60_000)
    expect(validateChunkWav(new Uint8Array(encodeWav(new Float32Array(MEETING_SAMPLE_RATE * 111)))).ok).toBe(false)
  })

  it('Downsampler 48k→16k 产出约三分之一采样数，16k 原样返回', () => {
    const input = new Float32Array(4800).fill(0.5)
    const ds = new Downsampler(48000)
    const out = ds.push(input)
    expect(out.length).toBe(1600)
    expect(out[0]).toBe(0.5)
    const same = new Float32Array([0.1, 0.2])
    expect(new Downsampler(16000).push(same)).toBe(same)
  })
})
