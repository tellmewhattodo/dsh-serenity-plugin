/**
 * client/SerenityBashToolView.tsx — serenity_bash 的客户端工具视图（v1.166.0-dev.5）
 *
 * 取代宿主通用行：通用行把 args 当 JSON 原样印（换行与转义引号全露出来），
 * 输出整段平铺、与命令对不上。本视图把「调用了什么」和「返回了什么」逐条配对：
 * 每条命令一张 TerminalBlock（`$ 命令` + 输出 + 退出码徽标），图片块单独渲染。
 *
 * 与 DiagramToolView 同一条纪律：不声明任何子槽（`tool.call.images` 只能有一个声明者），
 * 图片走 owner 交来的 loadImage 自渲染。
 */
import type {} from '@deepseek-ai/dsh-client-ui-tool/client'
import type { MessageImageLoader, ToolResultNode } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { TerminalBlockLabels } from '@deepseek-ai/dsh-client-ui-primitives/client'
import {
  DisclosureRow,
  IconApiOutlineRegular,
  InspectButton,
  TerminalBlock,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'

import type { DiagramImageRef } from './diagram-result.js'
import {
  SERENITY_BASH_TOOL_NAME,
  commandLinesOfArgs,
  firstFailureExit,
  firstLine,
  serenityBashResultModel,
} from './serenity-bash-result.js'
import './SerenityBashToolView.css'

/** 本行 props = 框架合成的完整面（owner ＋ keyed key ＋ session 标准套件）。 */
export type SerenityBashToolViewProps = PropsRuntime<'tool.call.toolview'>

const TERMINAL_LABELS: TerminalBlockLabels = {
  commandLine: (line) => `命令第 ${line} 行`,
  signal: (signal) => `信号 ${signal}`,
  exitCode: (code) => `退出码 ${code}`,
  noExitCode: '未正常退出',
  running: '运行中',
  failed: '失败',
  done: '已完成',
  copy: '复制',
  copied: '已复制',
  noOutput: '无输出',
  collapseAria: '收起输出',
  collapse: '收起',
  expandAria: (hidden) => `展开其余 ${hidden} 行输出`,
  expand: (hidden) => `… 其余 ${hidden} 行`,
}

const BASH_ICON = <IconApiOutlineRegular size={14} />

type BashState = 'preparing' | 'running' | 'ok' | 'error'

/** 图片块：用会话授权的 loader 取 URL 后渲染（同 DiagramToolView；不声明子槽）。 */
function BashImage({
  image,
  loadImage,
}: {
  readonly image: DiagramImageRef
  readonly loadImage: MessageImageLoader
}): ReactNode {
  const [url, setUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    setFailed(false)
    const cached = loadImage.peek?.(image)
    if (cached !== undefined) {
      setUrl(cached)
      return
    }
    let live = true
    void loadImage(image).then(
      (resolved) => {
        if (live) setUrl(resolved)
      },
      () => {
        if (live) {
          setUrl(null)
          setFailed(true)
        }
      },
    )
    return () => {
      live = false
    }
  }, [image, loadImage])

  if (failed) return <div className="sp-sbImageError">图片加载失败</div>
  if (url === null) return <div className="sp-sbImageHint">图片加载中…</div>
  return <img className="sp-sbImage" src={url} alt={image.name ?? SERENITY_BASH_TOOL_NAME} />
}

/** 仅当结果文本对不上命令（回退）或工具级失败时，把命令行单独列出来。 */
function RawCommandLines({ commands }: { readonly commands: readonly string[] }): ReactNode {
  if (commands.length === 0) return null
  return (
    <div className="sp-sbRaw">
      {commands.map((command, index) => (
        <div key={index} className="sp-sbCommandLine">{`$ ${command}`}</div>
      ))}
    </div>
  )
}

function resultBody(result: ReturnType<typeof serenityBashResultModel>, loadImage: MessageImageLoader): ReactNode {
  if (result.isError) {
    const errorText = result.errorLine ?? result.text
    return (
      <>
        <RawCommandLines commands={result.commands} />
        {errorText === '' ? null : <pre className="sp-sbRaw sp-sbError">{errorText}</pre>}
        {result.images.length > 0
          ? (
            <div className="sp-sbImages">
              {result.images.map((image, index) => <BashImage key={index} image={image} loadImage={loadImage} />)}
            </div>
          )
          : null}
      </>
    )
  }
  if (result.sections !== null) {
    return (
      <>
        {result.sections.map((section, index) => (
          <TerminalBlock
            key={index}
            command={section.command}
            output={section.output}
            exitCode={section.exitCode}
            maxLines={Infinity}
            labels={TERMINAL_LABELS}
            className="sp-sbTerminal"
          />
        ))}
        {result.images.length > 0
          ? (
            <div className="sp-sbImages">
              {result.images.map((image, index) => <BashImage key={index} image={image} loadImage={loadImage} />)}
            </div>
          )
          : null}
      </>
    )
  }
  return (
    <>
      <RawCommandLines commands={result.commands} />
      {result.text === '' ? null : <pre className="sp-sbRaw">{result.text}</pre>}
      {result.images.length > 0
        ? (
          <div className="sp-sbImages">
            {result.images.map((image, index) => <BashImage key={index} image={image} loadImage={loadImage} />)}
          </div>
        )
        : null}
    </>
  )
}

/**
 * serenity_bash 的原子工具视图（注册进 keyed 槽 `tool.call.toolview`，key = `serenity_bash`）。
 * 所有 Hook 在顶层无条件调用；三个阶段只在渲染分支里分流。
 */
export function SerenityBashToolView(props: SerenityBashToolViewProps): ReactNode {
  const { expanded, toggle } = props.useDisclosure()
  const commands = useMemo(() => commandLinesOfArgs(props.block.args), [props.block.args])
  const result = useMemo(
    () => (props.phase === 'result' ? serenityBashResultModel(props.block as ToolResultNode) : null),
    [props.phase, props.block],
  )

  const failure = firstFailureExit(result?.sections ?? null)
  const isError = props.phase === 'result' && (result?.isError === true || failure !== null)
  const state: BashState = props.phase === 'preparing'
    ? 'preparing'
    : props.phase === 'start' ? 'running' : isError ? 'error' : 'ok'

  const first = commands[0]
  const headline = first ?? (result === null ? '' : firstLine(result.errorLine ?? result.text))
  const more = commands.length - 1
  const expandable = props.phase !== 'preparing'
    && (commands.length > 0 || (result !== null && (result.text !== '' || result.images.length > 0 || result.isError)))
  const open = expanded && expandable

  const collapsedContent = headline === ''
    ? (state === 'preparing' ? '准备中…' : state === 'running' ? '执行中…' : null)
    : (
      <>
        <span className="sp-sbSep" data-shimmer-decoration aria-hidden />
        <span className="sp-sbSummary">{headline}</span>
        {more > 0 ? <span className="sp-sbMore">{`+${more}`}</span> : null}
      </>
    )

  const headerAccessory = failure !== null
    ? <span className="sp-sbExit">{`退出码 ${failure}`}</span>
    : (isError ? <span className="sp-sbExit">失败</span> : undefined)

  return (
    <div className="sp-sbCard" data-serenity-bash="" data-state={state}>
      <DisclosureRow
        icon={BASH_ICON}
        title={SERENITY_BASH_TOOL_NAME}
        running={state === 'preparing' || state === 'running'}
        open={open}
        expandable={expandable}
        expandOnRowClick
        keepContentWhenOpen
        onToggle={toggle}
        collapsedContent={collapsedContent}
        headerAccessory={headerAccessory}
      >
        <div className="sp-sbBody">
          {props.phase === 'start'
            ? (
              <TerminalBlock
                command={commands.join('\n')}
                running
                maxLines={Infinity}
                labels={TERMINAL_LABELS}
                className="sp-sbTerminal"
              />
            )
            : null}
          {result !== null ? resultBody(result, props.loadImage) : null}
          {props.inspect === undefined ? null : <InspectButton label="查看" onClick={props.inspect} />}
        </div>
      </DisclosureRow>
    </div>
  )
}
