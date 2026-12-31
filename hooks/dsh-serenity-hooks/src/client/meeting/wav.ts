/** 会议记录 client：16 kHz 单声道 16-bit PCM WAV 打包与采集 worklet 源码。 */

export const MEETING_SAMPLE_RATE = 16000

/** Float32 [-1,1] 采样 → 16 kHz mono 16-bit PCM WAV。 */
export function encodeWav(samples: Float32Array, sampleRate = MEETING_SAMPLE_RATE): ArrayBuffer {
  const dataBytes = samples.length * 2
  const buffer = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(buffer)
  const writeAscii = (offset: number, text: string): void => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i))
  }
  writeAscii(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeAscii(8, 'WAVE')
  writeAscii(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeAscii(36, 'data')
  view.setUint32(40, dataBytes, true)
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i] ?? 0))
    view.setInt16(44 + i * 2, Math.round(clamped * 0x7fff), true)
  }
  return buffer
}

/** AudioWorklet 处理器源码（经 Blob URL 加载；每 128 帧把输入 PCM 发给主线程）。 */
export const PCM_CAPTURE_WORKLET_SOURCE = `
class SerenityPcmCapture extends AudioWorkletProcessor {
  process(inputs) {
    const input = inputs[0]
    const channel = input && input[0]
    if (channel && channel.length) {
      this.port.postMessage(new Float32Array(channel))
    }
    return true
  }
}
registerProcessor('serenity-pcm-capture', SerenityPcmCapture)
`

/** 按源采样率到 16 kHz 的最近邻抽取（AudioContext 不支持指定 16k 时的兜底）。 */
export class Downsampler {
  private readonly step: number
  private pos = 0

  constructor(fromRate: number, toRate = MEETING_SAMPLE_RATE) {
    this.step = fromRate / toRate
  }

  push(chunk: Float32Array): Float32Array {
    if (this.step <= 1) return chunk
    const out: number[] = []
    while (this.pos < chunk.length) {
      out.push(chunk[Math.floor(this.pos)] ?? 0)
      this.pos += this.step
    }
    this.pos -= chunk.length
    return Float32Array.from(out)
  }
}
