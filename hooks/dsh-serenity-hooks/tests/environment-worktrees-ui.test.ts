import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { worktreesOf } from '../src/client/serenity-ui/worktree-projection.js'
import { foldWorktrees } from '../src/client/serenity-ui/worktree-fold.js'
import type { HostWorktree, Repository } from '../src/client/serenity-ui/types.js'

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

const repo = (name: string): Repository => ({ repo: name, branch: 'feature-apaas-28056', status: 'ok' })
const tree = (name: string): HostWorktree => ({
  path: `/root/.agents/worktrees/${name}`, branch: 'feature-apaas-28056', owned: false,
})

describe('Git worktree 区块的折叠', () => {
  it('四条以内全部显示，四种条目不互相挤掉', () => {
    for (const [trees, repos] of [
      [[], ['a', 'b', 'c', 'd']],
      [['w1', 'w2', 'w3', 'w4'], []],
      [['w1', 'w2'], ['a', 'b']],
      [['w1'], ['a', 'b', 'c']],
    ] as const) {
      const fold = foldWorktrees(trees.map(tree), repos.map(repo), false)
      expect(fold.collapsible).toBe(false)
      expect(fold.total).toBe(4)
      expect(fold.worktrees).toHaveLength(trees.length)
      expect(fold.repositories).toHaveLength(repos.length)
    }
  })

  it('超过四条时折叠到最多四条，查看全部后还原', () => {
    const trees = ['w1', 'w2', 'w3'].map(tree)
    const repos = ['a', 'b', 'c'].map(repo)
    const collapsed = foldWorktrees(trees, repos, false)
    expect(collapsed.collapsible).toBe(true)
    expect(collapsed.total).toBe(6)
    expect(collapsed.worktrees.map(row => row.path)).toEqual([trees[0].path, trees[1].path])
    expect(collapsed.repositories.map(row => row.repo)).toEqual(['a', 'b'])
    const expanded = foldWorktrees(trees, repos, true)
    expect(expanded.worktrees).toHaveLength(3)
    expect(expanded.repositories).toHaveLength(3)
  })
})
