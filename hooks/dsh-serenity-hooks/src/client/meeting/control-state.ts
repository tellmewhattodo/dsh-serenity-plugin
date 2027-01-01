/** 会议记录面板的纯状态判定（录制态按轨迹绑定，停止动作选路）。 */

export type LocalPhase = 'idle' | 'starting' | 'recording' | 'stopping'

/** 面板时钟与状态只认本轨迹的本地快照（模块级单例当前正在录的可能是别的轨迹）。 */
export interface LocalSnapshotLike {
  phase: LocalPhase
  root: string | null
  dirName: string | null
  meetingId: string | null
}

export function ownsTrajectory(local: LocalSnapshotLike, root: string | null, dirName: string): boolean {
  return root !== null && root !== '' && local.root === root && local.dirName === dirName
}

export function isLocalRecording(local: LocalSnapshotLike, root: string | null, dirName: string): boolean {
  return ownsTrajectory(local, root, dirName)
    && (local.phase === 'recording' || local.phase === 'stopping')
}

export function isLocalStarting(local: LocalSnapshotLike, root: string | null, dirName: string): boolean {
  return ownsTrajectory(local, root, dirName) && local.phase === 'starting'
}

export type StopAction = 'local' | 'remote' | 'none'

/** 本地采集优先（还要 flush 尾片）；否则停服务端那条会议；都没有则无动作。 */
export function resolveStopAction(input: {
  localRecording: boolean
  activeMeetingId: string | null
}): StopAction {
  if (input.localRecording) return 'local'
  if (input.activeMeetingId !== null && input.activeMeetingId !== '') return 'remote'
  return 'none'
}
