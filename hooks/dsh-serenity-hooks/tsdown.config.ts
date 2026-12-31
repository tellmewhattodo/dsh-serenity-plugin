/**
 * tsdown.config.ts — 双 bundle 预设（仿 dsh-external/dsh-ui-progress 自包含版）
 *
 *  - lib/index.js  — Node half（宿主 Loader 导入）
 *  - lib/invariant.js — 不变量伴生
 *  - lib/client.js — 浏览器 bundle：closure factory 交给
 *    window.__ModuleLoader__.load({ id, factory })；平台模块（react、
 *    @deepseek-ai/dsh-client-*）经 loader 冻结模块表解析为 external。
 *  - CSS：普通 .css 经内联插件注入 <style data-sp-css>（零依赖，无需 lightningcss）。
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, resolve as resolvePath, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { UserConfig } from 'tsdown'
import postcss from 'postcss'

const PLUGIN_ID = '@shgroup/dsh-serenity-hooks'

/** 本包根目录（tsdown.config.ts 所在处）—— CSS 虚拟 id 相对化的基准 */
const PKG_ROOT = dirname(fileURLToPath(import.meta.url))

/** web shell 冻结模块表中的平台模块（external，不打包） */
const PLATFORM_MODULES = [
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  'cordis',
  // v1.28.0 适配 0.1.2-rc.1（A1）：dsh-client-runtime 包已删 → 从 PLATFORM_MODULES 移除
  // （client 现全部 import type → 编译期擦除，不涉 bundle）
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-web-react',
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-ui-primitives/client',
  '@deepseek-ai/dsh-client-locale',
  // 2026-12-16 fork ui-workspace：它 require 的另外两个宿主冻结模块（官方 bundle 头部逐字）
  '@deepseek-ai/cordis',
  '@deepseek-ai/dsh-client-store',
] as const

const isExternal = (source: string): boolean => PLATFORM_MODULES.includes(source as never)

/**
 * fork 的 ui-workspace 源码里内联进来的 @deepseek-ai 值导入（官方 bundle 也是内联它们，
 * 不占宿主冻结模块表）——purity 插件只对这批放行，其余跨插件值导入仍禁止。
 */
const INLINE_PACKAGES = [
  '@deepseek-ai/dsh-api-workspace-controller',
  '@deepseek-ai/dsh-api-session-controller',
  '@deepseek-ai/dsh-util-text-search',
  '@deepseek-ai/dsh-util-values',
  '@deepseek-ai/dsh-util-workspace-path',
] as const

const isInlineAllowed = (source: string): boolean =>
  INLINE_PACKAGES.some((p) => source === p || source.startsWith(`${p}/`))

/** CSS 虚拟模块前缀（resolveId 返回 \0 开头，避免被外部解析） */
const CSS_VIRTUAL_PREFIX = '\0sp-css:'
const CSS_MODULE_VIRTUAL_PREFIX = '\0sp-cssmod:'

/** 把一份 .module.css 编译成「作用域化类名 ＋ 可导出映射」；:global(...) 片段原样保留。 */
function compileCssModule(relPath: string, source: string): { css: string; classes: Record<string, string>; hash: string } {
  const hash = createHash('sha1').update(relPath).digest('hex').slice(0, 6)
  const classNames = new Set<string>()
  const scoped = (name: string): string => `srws_${hash}_${name}`
  const root = postcss.parse(source)

  const transformSelector = (selector: string): string => {
    let out = ''
    let i = 0
    while (i < selector.length) {
      if (selector.startsWith(':global(', i)) {
        let depth = 0
        let j = i + ':global'.length
        for (; j < selector.length; j += 1) {
          if (selector[j] === '(') depth += 1
          else if (selector[j] === ')') {
            depth -= 1
            if (depth === 0) break
          }
        }
        out += selector.slice(i, j + 1)
        i = j + 1
        continue
      }
      if (selector[i] === '.') {
        const m = /^\.(-?[A-Za-z_][A-Za-z0-9_-]*)/.exec(selector.slice(i))
        if (m !== null) {
          classNames.add(m[1]!)
          out += `.${scoped(m[1]!)}`
          i += m[0].length
          continue
        }
      }
      out += selector[i]
      i += 1
    }
    return out
  }

  root.walkRules((rule) => {
    const parent = rule.parent
    if (parent !== undefined && parent.type === 'atrule' && /keyframes$/i.test(parent.name)) return
    rule.selector = rule.selector.split(',').map((part) => transformSelector(part.trim())).join(', ')
  })

  const classes: Record<string, string> = {}
  for (const name of classNames) classes[name] = scoped(name)
  return { css: root.toString(), classes, hash }
}

export default [
  {
    // Node half
    // 🔴 `cro-lib` 必须是**独立产物**：CRO 程序以 env 拿到它的绝对路径后自己 import
    //    （见 `src/cro/core.ts` 的 `croLibEnv()`）。若被内联进 index.js，
    //    CCC 里的程序就 import 不到了一个独立文件 ⇒ 库形同不存在。
    entry: {
      index: 'src/index.ts',
      invariant: 'src/kernel/invariant.ts',
      'cro-lib': 'src/cro/lib.ts',
      // runner 入口：ACC spawn 它、把轨迹的判据文件当参数传进去
      'cro-runner': 'src/cro/rule-entry.ts',
      // Sidecar runner 入口：ACC spawn 它、把轨迹的 sidecar.ts 当参数传进去
      'sidecar-runner': 'src/sidecar/runner-entry.ts',
    },
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    clean: true,
    // v1.25.9：marked（Skiff 调试页 markdown 渲染）打包进 lib/index.js——
    // 非 DSH 生态依赖（peerDeps 不覆盖），插件运行时无 node_modules 解析面。
    // 2026-12-16：unbash（serenity_bash 的 bash 解析器，0 依赖纯 TS）同样内联。
    // 2026-12-31：yaml（轨迹声明 trajectory.yaml 的解析器）同样内联，不新增运行时解析面。
    noExternal: ['marked', 'unbash', 'yaml'],
  },
  {
    // Browser bundle: lib/client.js, served by the harness at /plugins/<id>/client.js
    entry: { client: 'src/client/index.ts' },
    outDir: 'lib',
    format: 'cjs',
    platform: 'browser',
    dts: false,
    clean: false,
    external: [...PLATFORM_MODULES],
    define: {
      'process.env.NODE_ENV': JSON.stringify('production'),
      'import.meta.env.MODE': JSON.stringify('production'),
      'import.meta.env': JSON.stringify({ MODE: 'production' }),
    },
    noExternal: (id: string) => (isExternal(id) ? undefined : true),
    plugins: [
      {
        name: 'dsh-client-bundle-purity',
        resolveId(source: string) {
          if (!source.startsWith('@deepseek-ai/')) return null
          if (isExternal(source)) return null
          if (isInlineAllowed(source)) return null
          throw new Error(
            `client bundle purity: "${source}" is not a platform module — `
            + 'cross-plugin value imports are forbidden; collaborate through cordis services',
          )
        },
      },
      {
        // fork ui-workspace 的 CSS modules：类名作用域化＋模块映射＋按文件 marker 注入
        name: 'dsh-css-modules',
        resolveId(source: string, importer: string | undefined) {
          if (!source.endsWith('.module.css')) return null
          if (!importer) throw new Error(`css-modules: cannot resolve "${source}" without an importer`)
          const abs = resolvePath(dirname(importer), source)
          return CSS_MODULE_VIRTUAL_PREFIX + relative(PKG_ROOT, abs).replace(/\.module\.css$/, '')
        },
        load(virtualId: string) {
          if (!virtualId.startsWith(CSS_MODULE_VIRTUAL_PREFIX)) return null
          const rel = virtualId.slice(CSS_MODULE_VIRTUAL_PREFIX.length)
          const file = resolvePath(PKG_ROOT, `${rel}.module.css`)
          this.addWatchFile(file)
          const result = compileCssModule(rel, readFileSync(file, 'utf-8'))
          const marker = `style[data-srws-css="${result.hash}"]`
          return [
            `const css = ${JSON.stringify(result.css)};`,
            `if (typeof document !== 'undefined' && document.querySelector(${JSON.stringify(marker)}) === null) {`,
            `  const tag = document.createElement('style');`,
            `  tag.setAttribute('data-srws-css', ${JSON.stringify(result.hash)});`,
            `  tag.textContent = css;`,
            `  document.head.appendChild(tag);`,
            `}`,
            `export default ${JSON.stringify(result.classes)};`,
          ].join('\n')
        },
      },
      {
        // CSS 内联：把 .css 编译为「注入 <style data-sp-css>」模块（执行时一次注入）
        // 虚拟 id 去掉 .css 后缀（tsdown 0.22 css-guard 会拦截 .css 结尾的模块并要求 @tsdown/css）
        name: 'dsh-css-inline',
        resolveId(source: string, importer: string | undefined) {
          if (!source.endsWith('.css') || source.endsWith('.module.css')) return null
          if (!importer) throw new Error(`css-inline: cannot resolve "${source}" without an importer`)
          const abs = resolvePath(dirname(importer), source)
          // 🔴 虚拟 id 必须**相对化**：绝对路径会被 rolldown 写进产物的 `//#region \0sp-css:<abs>`
          // 注释里 ⇒ **构建机绝对路径随 npm 包发布**（2026-10-14 隐私核查实测 6 处）。
          // 相对仓库根 ⇒ 注释里只剩 `src/client/...`，无用户名、无私有目录结构。
          return CSS_VIRTUAL_PREFIX + relative(PKG_ROOT, abs).replace(/\.css$/, '')
        },
        load(virtualId: string) {
          if (!virtualId.startsWith(CSS_VIRTUAL_PREFIX)) return null
          const rel = virtualId.slice(CSS_VIRTUAL_PREFIX.length)
          const file = resolvePath(PKG_ROOT, rel + '.css')
          this.addWatchFile(file)
          const css = readFileSync(file, 'utf-8')
          // v1.23.2 修复：每个 CSS 用**文件名唯一 marker**（`data-sp-css="<basename>"`）——
          // 旧实现所有 CSS 共用 `style[data-sp-css]`：第一个注入后创建该 style，
          // 后续 CSS 的幂等判断（querySelector 非 null）全部跳过 → 面板只剩第一个 CSS
          // 生效（"网页丢失资源"外观，S142 用户反馈）。按文件独立 marker 后各自注入。
          const id = rel.split(/[\\/]/).pop()?.replace(/\.css$/, '') ?? 'sp'
          const marker = `style[data-sp-css="${id}"]`
          return [
            `const css = ${JSON.stringify(css)};`,
            `if (typeof document !== 'undefined' && document.querySelector(${JSON.stringify(marker)}) === null) {`,
            `  const tag = document.createElement('style');`,
            `  tag.setAttribute('data-sp-css', ${JSON.stringify(id)});`,
            `  tag.textContent = css;`,
            `  document.head.appendChild(tag);`,
            `}`,
            `export default css;`,
          ].join('\n')
        },
      },
    ],
    outputOptions: {
      entryFileNames: 'client.js',
      banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(PLUGIN_ID)}, factory: (require) => {`,
      footer: `return module.exports; } });`,
      intro: 'var module = { exports: {} }; var exports = module.exports;',
    },
  },
] satisfies UserConfig[]
