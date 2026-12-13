import { IconCloudDownload } from '@tabler/icons-react'
import { Icon } from '../common/ui'
import { useEffect, useMemo, useState } from 'react'
import type { Project } from '../../../shared/models'
import { HomeTrendChart, type TrendDay } from '../HomeTrendChart'
import { GroupedStatsTable, type GroupedColumn, type GroupedRow } from '../common/GroupedStatsTable'
import { GitHeatmap } from '../common/GitHeatmap'
import { StatCards } from '../common/StatCard'

interface RepoSummary {
  path: string
  name: string
  branch: string | null
  ahead: number | null
  behind: number | null
  today: { commits: number; additions: number; deletions: number }
  commits30d: number
  lastCommitAt: number | null
  /** 该行快照的扎账时刻（毫秒）——数据更新时间 */
  updatedAt: number
  uncommitted: { additions: number; deletions: number; files: number }
}
interface MultiStats {
  today: { commits: number; additions: number; deletions: number }
  days: Array<{ day: string; commits: number; additions: number; deletions: number }>
  commits30d: number
  uncommitted: { additions: number; deletions: number; files: number }
  lastCommitAt: number | null
  repos: RepoSummary[]
  errors: Array<{ path: string; error: string }>
}
interface HistoryPoint {
  key: string
  label: string
  weekday?: string
  commits: number
  additions: number
  deletions: number
}

interface Props {
  /** 全部项目：收集它们绑定的仓库做跨项目汇总 */
  projects: Project[]
}

/* 模块级缓存：tab 切换导致组件重挂载时直接复用上次快照数据（毫秒级），
   后台拉新后静默覆盖。缓存 key = 仓库路径集。 */
let cachedStats: { key: string; data: MultiStats } | null = null

const fmtLines = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))

function relativeTime(ts: number | null): string {
  if (!ts) return '—'
  const diff = Date.now() - ts
  if (diff < 3600000) return `${Math.max(1, Math.floor(diff / 60000))} 分钟前`
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`
  return `${Math.floor(diff / 86400000)} 天前`
}

const DAY_LABEL = ['日', '一', '二', '三', '四', '五', '六']
const CODE_SERIES = [
  { key: 'commits', label: '提交', unit: '次' },
  { key: 'additions', label: '新增', unit: '行', axis: 'right' },
  { key: 'deletions', label: '删除', unit: '行', axis: 'right' },
] as const

const TREND_RANGES = [
  { days: 1, label: '1 天' },
  { days: 7, label: '7 天' },
  { days: 30, label: '30 天' },
] as const
type TrendDays = (typeof TREND_RANGES)[number]['days']

/** repoPath → 所属项目名（表格里显示「项目 / 仓库」两行） */
function projectOfRepos(projects: Project[]): Map<string, Project> {
  const map = new Map<string, Project>()
  for (const project of projects) for (const repo of project.gitRepos ?? []) map.set(repo.path, project)
  return map
}

/**
 * 首页「代码」视图：跨项目汇总全部绑定仓库的代码统计。
 * KPI 行（今日提交/新增/删除、近 30 天、仓库数）→ 代码趋势（1/7/30 天，
 * 1 天 = 小时点）→ 仓库明细表（项目 × 仓库，全列可排序）。
 * 没有任何项目绑定仓库时收起为一行引导。
 */
export function CockpitCodePage({ projects }: Props) {
  const [stats, setStats] = useState<MultiStats | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [hiddenSeries, setHiddenSeries] = useState<readonly string[]>([])
  const [trendDays, setTrendDays] = useState<TrendDays>(7)
  const [historyPoints, setHistoryPoints] = useState<HistoryPoint[] | null>(null)
  /* 点同步：对全部仓库立即扎账（跑 git 更新快照），带进行中状态 */
  const [refreshTick, setRefreshTick] = useState(0)
  const [syncing, setSyncing] = useState(false)

  /* 全部项目仓库去重：同一路径被两个项目绑定只算一次；只算 git 条目（设计文件单独展示） */
  const repoPaths = useMemo(() => {
    const set: string[] = []
    for (const project of projects) for (const repo of project.gitRepos ?? []) {
      if ((repo.kind ?? 'git') === 'git' && !set.includes(repo.path)) set.push(repo.path)
    }
    return set
  }, [projects])
  const repoKey = repoPaths.join('\n')
  const projectByRepo = useMemo(() => projectOfRepos(projects), [projects])

  /* 进页数据流（快照优先，零等待 git）：
     1. 模块缓存命中 → 同步渲染
     2. git.summary（纯读 SQLite，~60ms）→ 渲染；主进程发现本小时没扎账会后台补
     3. 补扎完成后（summary 返回的 currentHour ≠ snapshotHour 时延迟重拉）→ 静默刷新
     git 实时统计（~3s）只在后台扎账时跑，页面永远不阻塞。 */
  useEffect(() => {
    const paths = repoKey ? repoKey.split('\n') : []
    if (paths.length === 0) { setStats(null); setLoading(false); return }
    let alive = true
    const api = window.desktopApi

    /* 缓存命中直接用 */
    if (cachedStats && cachedStats.key === repoKey) {
      setStats(cachedStats.data)
      setLoading(false)
    } else {
      setLoading(true)
    }

    api?.git.summary(paths).then((snap) => {
      if (!alive || !snap.summary) { setLoading(false); return }
      const repos: RepoSummary[] = snap.summary.repos.map((r) => ({
        path: r.path, name: r.name, branch: r.branch, ahead: r.ahead, behind: r.behind,
        today: { commits: r.todayCommits, additions: r.todayAdditions, deletions: r.todayDeletions },
        commits30d: r.commits30d, lastCommitAt: r.lastCommitAt, updatedAt: r.updatedAt,
        uncommitted: { additions: r.uncommittedAdditions, deletions: r.uncommittedDeletions, files: r.uncommittedFiles },
      }))
      /* 7 天曲线：多仓按日合并 */
      const dayMap = new Map<string, { day: string; commits: number; additions: number; deletions: number }>()
      for (const r of snap.summary.repos) {
        for (const d of r.days7) {
          const entry = dayMap.get(d.day) ?? { day: d.day, commits: 0, additions: 0, deletions: 0 }
          entry.commits += d.commits; entry.additions += d.additions; entry.deletions += d.deletions
          dayMap.set(d.day, entry)
        }
      }
      const data: MultiStats = {
        today: {
          commits: repos.reduce((sum, r) => sum + r.today.commits, 0),
          additions: repos.reduce((sum, r) => sum + r.today.additions, 0),
          deletions: repos.reduce((sum, r) => sum + r.today.deletions, 0),
        },
        days: [...dayMap.values()].sort((a, b) => a.day.localeCompare(b.day)),
        commits30d: repos.reduce((sum, r) => sum + r.commits30d, 0),
        uncommitted: {
          additions: repos.reduce((sum, r) => sum + r.uncommitted.additions, 0),
          deletions: repos.reduce((sum, r) => sum + r.uncommitted.deletions, 0),
          files: repos.reduce((sum, r) => sum + r.uncommitted.files, 0),
        },
        lastCommitAt: repos.reduce<number | null>((max, r) => r.lastCommitAt && (!max || r.lastCommitAt > max) ? r.lastCommitAt : max, null),
        repos, errors: [],
      }
      if (!alive) return
      setStats(data)
      setError('')
      setLoading(false)
      cachedStats = { key: repoKey, data }
      /* 本小时快照缺失（刚启动/隔小时回来）：后台补扎完成后重拉一次 */
      if (snap.snapshotHour !== snap.currentHour) {
        setTimeout(() => {
          if (!alive) return
          api?.git.summary(paths).then((fresh) => {
            if (!alive || !fresh.summary || fresh.snapshotHour === snap.snapshotHour) return
            /* 补扎后有新数据：触发一次重拉（复用本 effect 逻辑） */
            setRefreshTick((t) => t + 1)
          }).catch(() => undefined)
        }, 2500)
      }
    }).catch(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [repoKey, refreshTick])

  /* 1/30 天走快照 history（回退 git log）；7 天直接用实时 stats.days */
  useEffect(() => {
    const paths = repoKey ? repoKey.split('\n') : []
    if (paths.length === 0 || trendDays === 7) { setHistoryPoints(null); return }
    let alive = true
    window.desktopApi?.git.history(paths, trendDays)
      .then((result) => { if (alive) setHistoryPoints(result?.ok ? result.points : null) })
      .catch(() => { if (alive) setHistoryPoints(null) })
    return () => { alive = false }
  }, [repoKey, trendDays])

  const toggleSeries = (key: string) => setHiddenSeries((prev) => {
    const next = prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]
    return next.length >= CODE_SERIES.length ? prev : next
  })

  /* 未绑定任何仓库：一行引导 */
  if (repoPaths.length === 0) {
    return (
      <div className="cockpit calls-page">
      <section className="dash-panel dash-code-empty">
        <div className="dash-git-bind">
          <span>在项目「编辑项目 → 开发配置」里绑定本地 Git 仓库后，这里汇总所有项目的提交与代码量。</span>
        </div>
      </section>
      </div>
    )
  }

  if (loading && !stats) return <div className="cockpit calls-page"><p className="dash-git-hint">正在汇总各项目代码…</p></div>

  if (error || !stats) {
    return (
      <div className="cockpit calls-page">
      <section className="dash-panel">
        <div className="dash-git-bind">
          <span className="dash-git-error">{error || '仓库不可用'}</span>
          <span>到各项目的「编辑项目 → 开发配置」检查仓库路径。</span>
        </div>
      </section>
      </div>
    )
  }

  const uncommittedRepos = stats.repos.filter((repo) => repo.uncommitted.files > 0)
  const spark = stats.days.map((d) => d.commits)
  const boundProjects = new Set(repoPaths.map((p) => projectByRepo.get(p)?.id).filter(Boolean)).size

  const trendChartData: TrendDay[] = trendDays === 7
    ? stats.days.map((d) => {
        const date = new Date(`${d.day}T00:00:00`)
        return {
          key: d.day, label: d.day.slice(5).replace('-', '/'), weekday: `周${DAY_LABEL[date.getDay()]}`,
          commits: d.commits, additions: d.additions, deletions: d.deletions,
        }
      })
    : (historyPoints ?? []).map((p) => ({
        key: p.key, label: p.label, weekday: p.weekday ?? '',
        commits: p.commits, additions: p.additions, deletions: p.deletions,
      }))

  /* 仓库明细表：项目 × 仓库 |（分隔）| 已提交组 |（分隔）| 未提交组 |（分隔）| 最近提交 */
  /* 11 列 + 3 分隔列在面板内放得下：压缩最小宽，内容（数字短）不受影响 */
  const columns: GroupedColumn[] = [
    { key: 'name', label: '项目 / 仓库', width: 'minmax(150px, 1.4fr)', align: 'left', sortable: true },
    { key: 'todayCommits', label: '今日提交（次）', width: 'minmax(64px, 0.8fr)', sortable: true },
    { key: 'todayAdd', label: '今日新增（行）', width: 'minmax(72px, 0.9fr)', sortable: true },
    { key: 'todayDel', label: '今日删除（行）', width: 'minmax(72px, 0.9fr)', sortable: true },
    { key: 'commits30d', label: '30 天提交（次）', width: 'minmax(72px, 0.8fr)', sortable: true },
    { key: 'dirtyFiles', label: '未提交文件（个）', width: 'minmax(76px, 0.8fr)', sortable: true },
    { key: 'dirtyAdd', label: '其中新增（行）', width: 'minmax(76px, 0.9fr)', sortable: true },
    { key: 'dirtyDel', label: '其中删除（行）', width: 'minmax(76px, 0.9fr)', sortable: true },
    { key: 'last', label: '最近提交', width: 'minmax(80px, 0.9fr)', sortable: true },
    { key: 'updated', label: '更新时间', width: 'minmax(76px, 0.9fr)', sortable: true },
  ]
  const separatorsBefore = ['todayCommits', 'dirtyFiles', 'last']

  const rows: GroupedRow[] = [
    ...stats.repos.map((repo) => {
      const dirty = repo.uncommitted.files > 0
      const project = projectByRepo.get(repo.path)
      return {
        key: repo.path,
        title: repo.path,
        sortValues: {
          name: `${project?.name ?? ''}/${repo.name}`,
          todayCommits: repo.today.commits,
          todayAdd: repo.today.additions,
          todayDel: repo.today.deletions,
          commits30d: repo.commits30d,
          dirtyFiles: repo.uncommitted.files,
          dirtyAdd: repo.uncommitted.additions,
          dirtyDel: repo.uncommitted.deletions,
          last: repo.lastCommitAt ?? 0,
          updated: repo.updatedAt,
        },
        cells: {
          name: (
            <span className="dash-code-cell-name">
              <b>{repo.name}</b>
              <span className="dash-code-branch">
                <em>{project?.name ? `${project.name} · ` : ''}{repo.branch ?? '—'}</em>
                {repo.ahead != null && repo.ahead > 0 && <i className="up" title={`本地领先上游 ${repo.ahead} 个提交未推送`}>↑{repo.ahead}</i>}
                {repo.behind != null && repo.behind > 0 && <i className="down" title={`上游有 ${repo.behind} 个提交未拉取`}>↓{repo.behind}</i>}
              </span>
            </span>
          ),
          todayCommits: repo.today.commits,
          todayAdd: `+${fmtLines(repo.today.additions)}`,
          todayDel: `−${fmtLines(repo.today.deletions)}`,
          commits30d: repo.commits30d,
          dirtyFiles: dirty ? repo.uncommitted.files : '—',
          dirtyAdd: dirty ? `+${fmtLines(repo.uncommitted.additions)}` : '—',
          dirtyDel: dirty ? `−${fmtLines(repo.uncommitted.deletions)}` : '—',
          last: relativeTime(repo.lastCommitAt),
          updated: relativeTime(repo.updatedAt),
        },
        cellClass: {
          todayAdd: 'is-add',
          todayDel: 'is-del',
          dirtyFiles: dirty ? 'is-warn strong' : 'is-zero',
          dirtyAdd: dirty ? 'is-add' : 'is-zero',
          dirtyDel: dirty ? 'is-del' : 'is-zero',
          last: 'is-zero',
        },
      }
    }),
    ...stats.errors.map((item) => ({
      key: `error-${item.path}`,
      title: item.path,
      className: 'is-error',
      sortValues: { name: item.path },
      cells: {
        name: (
          <span className="dash-code-cell-name">
            <b>{item.path.split('/').pop() || item.path}</b>
            <em className="dash-code-branch-err">不可用 · {item.error}</em>
          </span>
        ),
      },
    })),
  ]

  const headline = `${boundProjects} 个项目 · ${stats.repos.length} 个仓库的代码动态`
  const summaryLine = [
    `今日 ${stats.today.commits} 次提交`,
    stats.commits30d ? `近 30 天 ${stats.commits30d} 次` : '',
    uncommittedRepos.length ? `${uncommittedRepos.length} 个仓库有未提交` : '工作区干净',
  ].filter(Boolean).join(' · ')

  return (
    <div className="cockpit calls-page">
      {/* 标题区：与待办页同构（眉题日期 + 大标题 + 副标题 + 右侧刷新） */}
      <header className="calls-head cockpit-head-row">
        <div className="cockpit-head-text">
          <h1>代码</h1>
          <p className="cockpit-sub">{summaryLine}</p>
        </div>
        <div className="calls-actions">
          <button
            type="button"
            className="set-btn"
            disabled={syncing}
            title="立即同步全部仓库：拉取最新 git 状态并更新快照"
            onClick={() => {
              if (syncing) return
              setSyncing(true)
              window.desktopApi?.git.snapshotNow()
                .then(() => setRefreshTick((t) => t + 1))
                .finally(() => setSyncing(false))
            }}
          >
            <IconCloudDownload size={14} aria-hidden="true" />
            {syncing ? '同步中…' : '同步'}
          </button>
        </div>
      </header>

      {/* KPI 行：跨项目汇总（公共 StatCards，与调用页同卡） */}
      <StatCards ariaLabel="代码统计指标" items={[
        { key: 'commit', label: '今日提交（次）', value: String(stats.today.commits), sub: `近 7 天 ${stats.days.reduce((sum, d) => sum + d.commits, 0)} 次`, spark, sparkTone: 'commit' },
        { key: 'add', label: '今日新增（行）', value: `+${fmtLines(stats.today.additions)}`, tone: 'add', sub: `${uncommittedRepos.length ? `${uncommittedRepos.length} 个仓库有未提交` : '工作区干净'}` },
        { key: 'del', label: '今日删除（行）', value: `−${fmtLines(stats.today.deletions)}`, tone: 'del', sub: '按行统计，不含二进制' },
        { key: '30d', label: '近 30 天提交（次）', value: String(stats.commits30d), sub: `平均 ${(stats.commits30d / 30).toFixed(1)} 次/天` },
        { key: 'repo', label: '仓库（个）', value: String(stats.repos.length), sub: `${boundProjects} 个项目${stats.errors.length ? ` · ${stats.errors.length} 个不可用` : ' · 全部可用'}` },
      ]} />

      {/* 代码趋势：时间窗 1 天（小时点）/ 7 天 / 30 天 */}
      <section className="dash-main dash-code-main">
        <div className="dash-panel dash-panel--wide">
          <div className="dash-panel-head">
            <span className="dash-panel-title">代码趋势</span>
            <span className="dash-panel-tools dash-trend-tools">
              <span className="dash-range" role="group" aria-label="趋势时间窗">
                {TREND_RANGES.map((item) => (
                  <button
                    type="button"
                    key={item.days}
                    className={trendDays === item.days ? 'active' : ''}
                    aria-pressed={trendDays === item.days}
                    onClick={() => setTrendDays(item.days)}
                  >{item.label}</button>
                ))}
              </span>
              <em className="dash-git-meta">最近提交 {relativeTime(stats.lastCommitAt)}</em>
            </span>
          </div>
          <HomeTrendChart
            days={trendChartData}
            series={CODE_SERIES}
            noun="代码活动"
            rangeLabel={trendDays === 1 ? '最近 24 小时' : `最近 ${trendDays} 天`}
            emptyHint="这个时间窗内没有提交，提交后这里会画出曲线"
            hiddenKeys={hiddenSeries}
            onToggleKey={toggleSeries}
          />
        </div>
      </section>

      {/* 提交热力图：GitHub 风贡献格子（90 天 / 1 年），多仓按日聚合 */}
      <GitHeatmap repoPaths={repoPaths} />

      {/* 仓库明细：项目 × 仓库，全列可排序 */}
      <GroupedStatsTable
        columns={columns}
        separatorsBefore={separatorsBefore}
        rows={rows}
        ariaLabel="各项目仓库的提交与未提交统计"
        className="dash-code-repos"
        emptyText="没有可统计的仓库"
        defaultSort={{ key: 'commits30d', dir: 'desc' }}
      />
    </div>
  )
}
