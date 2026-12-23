import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { worktreesOf } from '../src/client/serenity-ui/worktree-projection.js'

const clientDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'client', 'serenity-ui')
const read = (name: string) => readFileSync(join(clientDir, name), 'utf8')

describe('环境卡片的 Git worktree 区块', () => {
  it('读宿主 worktree 投影的数组形态，忽略缺席与畸形条目', () => {
    expect(worktreesOf(undefined)).toEqual([])
    expect(worktreesOf({ worktree: {} })).toEqual([])
    expect(worktreesOf([
      { worktree: { path: '/root/.agents/worktrees/dsh-1', branch: 'topic', repositoryRoot: '/root' }, owned: true },
      { worktree: { path: '', branch: 'x' } },
      { worktree: { branch: 'no-path' } },
      null,
      { worktree: { path: '/root/.agents/worktrees/dsh-2' }, owned: false },
    ])).toEqual([
      { path: '/root/.agents/worktrees/dsh-1', branch: 'topic', repositoryRoot: '/root', owned: true },
      { path: '/root/.agents/worktrees/dsh-2', branch: null, repositoryRoot: undefined, owned: false },
    ])
  })

  it('适配组件读宿主 worktree 投影并传给环境行', () => {
    const adapter = read('EnvironmentAdapter.tsx')
    expect(adapter).toContain("readProjection('worktree')")
    expect(adapter).toContain('worktreesOf(')
    expect(adapter).toContain('worktrees={worktrees}')
  })

  it('环境行渲染 Git worktree 区块，含宿主投影行与仓库行', () => {
    const extras = read('EnvironmentExtras.tsx')
    expect(extras).toContain('data-environment="worktrees"')
    expect(extras).toContain('<b>Git worktree</b>')
    expect(extras).toContain('data-worktree=')
    expect(extras).toContain('data-more-worktrees')
    expect(extras).toContain('RepositoryRow')
    expect(read('EnvironmentRows.tsx')).toContain('worktrees={worktrees}')
  })
})
