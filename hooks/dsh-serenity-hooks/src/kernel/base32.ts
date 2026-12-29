/**
 * kernel/base32.ts — base32 解码（从 gateway/totp.ts 下沉：kernel/config.ts 的 TOTP 校验需要它，
 * 而 kernel 不得 import kernel 以外的 src 模块）。
 */

// ── base32（RFC 4648，无填充）──

/** 字母表（gateway/totp.ts 的 base32Encode 也 import 它，避免第二份常量） */
export const B32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'

/** base32（无填充，大小写不敏感）→ 字节；非法字符抛错。 */
export function base32Decode(input: string): Uint8Array {
  const clean = input.toUpperCase().replace(/[\s=]/g, '')
  if (clean.length === 0) throw new Error('empty base32')
  const out: number[] = []
  let bits = 0
  let value = 0
  for (const ch of clean) {
    const idx = B32_ALPHABET.indexOf(ch)
    if (idx === -1) throw new Error(`invalid base32 char: ${ch}`)
    value = (value << 5) | idx
    bits += 5
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff)
      bits -= 8
    }
  }
  return Uint8Array.from(out)
}
