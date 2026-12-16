/**
 * session-actions/trajectory-menus.ts — 轨迹生命周期动作的右键菜单贡献（target 族 `trajectory`，2026-12-16）
 *
 * owner 令（2026-12-16 16:24）：「功能应当按照轨迹为中心进行设定」「完整考虑轨迹的生命周期进行设计实现」。
 * 轨迹行不再展示会话动作（置顶会话/标为未读/分叉/复制 Session ID/归档会话），改用本组：
 *   置顶轨迹（轨迹级持久 `.trajectory-pins.json`）｜ 重命名轨迹（写 name.md）｜ 复制轨迹标识（code）｜ 归档轨迹（单向）
 * 详情项（查看轨迹详情）由 client/index.ts 在拿到详情面板实例处注册（order -100，排在本组之前）。
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-context-menu/client'
import { confirmTrajectoryArchive, requestTrajectoryRename } from '../../trajectory-dialogs.js'
import { copyTextToClipboard, notifyTrajectoryChanged, postTrajectoryAction } from '../trajectory-actions.js'
import type { TrajectoryTargetValue } from '../trajectory-catalog.ts'

export function registerTrajectoryMenus(ctx: Context): void {
  const t = ctx.locale.bind('workspace')
  const notify = ctx.contextMenus.notify.bind(ctx.contextMenus)
  const failed = (): string => t('toast.trajectoryActionFailed')

  // 置顶 / 取消置顶：轨迹级持久（不是宿主 session pin —— 载体换代后 session pin 会丢）
  ctx.effect(() => ctx.contextMenus.register({
    id: 'trajectory.pin', target: 'trajectory', order: 100,
    resolve: (target: TrajectoryTargetValue) => [{
      id: 'pin',
      label: t(target.pinned ? 'menu.unpinTrajectory' : 'menu.pinTrajectory'),
      icon: { key: target.pinned ? 'workspace.unpin' : 'workspace.pin' },
      failureLabel: failed(),
      run: async () => {
        await postTrajectoryAction({ root: target.root, dirName: target.dirName, action: target.pinned ? 'unpin' : 'pin' })
        notifyTrajectoryChanged()
      },
    }],
  }), 'serenity: trajectory pin menu')

  // 重命名：只改显示名（name.md 首行），不改目录名
  ctx.effect(() => ctx.contextMenus.register({
    id: 'trajectory.rename', target: 'trajectory', order: 200,
    resolve: (target: TrajectoryTargetValue) => [{
      id: 'rename',
      label: t('menu.renameTrajectory'),
      icon: { key: 'workspace.rename' },
      failureLabel: failed(),
      run: async () => {
        const next = await requestTrajectoryRename(target.name)
        if (next === null || next === target.name) return
        await postTrajectoryAction({ root: target.root, dirName: target.dirName, action: 'rename', name: next })
        notifyTrajectoryChanged()
      },
    }],
  }), 'serenity: trajectory rename menu')

  // 复制轨迹标识：code（终身身份，send-now/wake 目标与界面都认它）
  ctx.effect(() => ctx.contextMenus.register({
    id: 'trajectory.copy', target: 'trajectory', order: 450,
    resolve: (target: TrajectoryTargetValue) => [{
      id: 'copy',
      label: t('menu.copyTrajectoryId'),
      icon: { key: 'workspace.copy' },
      run: async () => {
        const copied = await copyTextToClipboard(target.code)
        notify(t(copied ? 'toast.trajectoryIdCopied' : 'toast.trajectoryIdCopyFailed'), copied)
      },
    }],
  }), 'serenity: trajectory copy id menu')

  // 归档：轨迹生命周期唯一的不可逆变化（单向移入 _archived/）⇒ 先确认
  ctx.effect(() => ctx.contextMenus.register({
    id: 'trajectory.archive', target: 'trajectory', order: 600,
    resolve: (target: TrajectoryTargetValue) => [{
      id: 'archive',
      label: t('menu.archiveTrajectory'),
      icon: { key: 'workspace.archive' },
      separatorBefore: true,
      afterContent: true,
      failureLabel: failed(),
      run: async () => {
        const label = target.name !== '' ? target.name : target.code
        if (!await confirmTrajectoryArchive(label)) return
        await postTrajectoryAction({ root: target.root, dirName: target.dirName, action: 'archive' })
        notifyTrajectoryChanged()
      },
    }],
  }), 'serenity: trajectory archive menu')
}
