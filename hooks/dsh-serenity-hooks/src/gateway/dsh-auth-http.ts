/**
 * gateway/dsh-auth-http.ts — 签名入口 URL → set-cookie 的那一次本机 GET。
 *
 * 单独成文件的两个理由：
 *   · `dsh-auth.ts` 保持纯函数（cookie 提取 / 合并 / 缓存语义），单测不需要起真 HTTP 服务；
 *   · 「怎么发这个请求」是唯一与 node 运行时耦合的部分，要能在别的实现上替换。
 *
 * 🔴 超时是硬要求：这条 GET 走 loopback，但**上游进程可能就是它自己**（宿主重启中），
 *    没有超时会让一个挂住的请求把网关的首次反代一起吊死。
 */

import { request } from 'node:http'

import type { SetCookieFetcher } from './dsh-auth.js'

/**
 * 构造 fetcher：GET 一次、只取 `set-cookie`、正文直接丢弃。
 * @param timeoutMs 单次请求上界（默认 3 s；网关首个请求在它之后立即继续，不被阻塞）
 */
export function createSetCookieFetcher(timeoutMs = 3_000): SetCookieFetcher {
  return (url: string) =>
    new Promise<string | string[] | undefined>((resolve) => {
      let settled = false
      const settle = (value: string | string[] | undefined): void => {
        if (settled) return
        settled = true
        resolve(value)
      }
      try {
        const req = request(url, { method: 'GET', timeout: timeoutMs }, (res) => {
          const setCookie = res.headers['set-cookie']
          // 入口 URL 返回的是整页 HTML（可达数 MB）⇒ 必须 consume 掉，不能只是不读
          res.resume()
          res.on('end', () => settle(setCookie))
          res.on('error', () => settle(undefined))
        })
        req.on('timeout', () => {
          req.destroy()
          settle(undefined)
        })
        req.on('error', () => settle(undefined))
        req.end()
      } catch {
        settle(undefined)
      }
    })
}
