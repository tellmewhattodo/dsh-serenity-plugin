/**
 * surface/usage.ts — 兼容门面：实现已下沉到 kernel/usage.ts（trajectory 层需要它），
 * 保留本文件使既有 tests/seams 的 import 路径不变。
 */

export * from '../kernel/usage.js'
