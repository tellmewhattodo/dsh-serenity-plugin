/**
 * serenity_bash 的 `commands` 入参：一条命令一行的换行分隔字符串 → 逐条命令行。
 * 工具 schema 是单字符串；执行层（service.ts）仍接收 string[] 逐条预检/执行。
 */

/** 换行拆分：CRLF/CR 归一，逐行 trim，忽略空行 */
export function splitCommandLines(raw: string): string[] {
  return raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

/**
 * 读 `commands` 入参：新形态是 string（换行分隔）；数组是旧形态，容错读取供守卫/结果恢复用。
 */
export function commandLinesOfInput(value: unknown): string[] {
  if (typeof value === 'string') return splitCommandLines(value)
  if (Array.isArray(value)) {
    return value
      .filter((x): x is string => typeof x === 'string')
      .map((x) => x.trim())
      .filter((x) => x.length > 0)
  }
  return []
}
