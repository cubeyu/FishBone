import { useEffect, useMemo, useState } from 'react'
import type { ProjectRepo } from '../../shared/models'
import { HomeTrendChart, type TrendDay, type TrendSeriesDef } from './HomeTrendChart'
import { Icon } from './common/ui'
import { GroupedStatsTable, type GroupedColumn, type GroupedRow } from './common/GroupedStatsTable'
import { GitHeatmap } from './common/GitHeatmap'

interface DayStats { day: string; commits: number; additions: number; deletions: number }
interface RepoSummary {
  path: string
  name: string
  branch: string | null
  ahead: number | null
  behind: number | null
  today: { commits: number; additions: number; deletions: number }
  commits30d: number
  lastCommitAt: number | null
  uncommitted: { additions: number; deletions: number; files: number }
}
interface MultiStats {
  today: { commits: number; additions: number; deletions: number }
  days: DayStats[]
  commits30d: number
  uncommitted: { additions: number; deletions: number; files: number }
  lastCommitAt: number | null
  repos: RepoSummary[]
  errors: Array<{ path: string; error: string }>
}

interface Props {
  /** 项目绑定的仓库列表；空 = 未绑定 */
  repos: ProjectRepo[]
  /** 同步信号：数值变化时重拉数据（点同步按钮后 +1） */
  syncSignal?: number
}

const fmtLines = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))

/** 相对时间：最近提交的「x 分钟前」 */
function relativeTime(ts: number | null): string {
  if (!ts) return '—'
  const diff = Date.now() - ts
  if (diff < 3600000) return `${Math.max(1, Math.floor(diff / 60000))} 分钟前`
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`
  return `${Math.floor(diff / 86400000)} 天前`
}

const DAY_LABEL = ['日', '一', '二', '三', '四', '五', '六']
/* 代码曲线的三维度：提交次数量纲小走左轴，新增/删除行数走右轴 */
const CODE_SERIES: readonly TrendSeriesDef[] = [
  { key: 'commits', label: '提交', unit: '次' },
  { key: 'additions', label: '新增', unit: '行', axis: 'right' },
  { key: 'deletions', label: '删除', unit: '行', axis: 'right' },
]

/** 把 git 日统计转成 HomeTrendChart 需要的行：label 月/日、weekday 周几 */
function toTrendDays(days: DayStats[]): TrendDay[] {
  return days.map((d) => {
    const date = new Date(`${d.day}T00:00:00`)
    return {
      key: d.day,
      label: d.day.slice(5).replace('-', '/'),
      weekday: `周${DAY_LABEL[date.getDay()]}`,
      commits: d.commits,
      additions: d.additions,
      deletions: d.deletions,
    }
  })
}

/** git:history 返回的点（快照优先回退 git log） */
interface HistoryPoint {
  key: string
  label: string
  weekday?: string
  commits: number
  additions: number
  deletions: number
}

/** 时间窗选项：1 天 = 小时点，7/30 天 = 日点 */
const TREND_RANGES = [
  { days: 1, label: '1 天' },
  { days: 7, label: '7 天' },
  { days: 30, label: '30 天' },
] as const
type TrendDays = (typeof TREND_RANGES)[number]['days']

/**
 * 项目概况「代码」页签：布局与「数据」模块同构——
 * KPI 行（今日提交/新增/删除、近 30 天、仓库数）→ 主工作面（7 天代码趋势 | 各仓库表 + 未提交改动）
 * → 页尾统计说明。未绑定时收起为一行引导；仓库失效时给出重新绑定入口。
 */
export function CodeStatsPage({ repos, syncSignal = 0 }: Props) {
  const [stats, setStats] = useState<MultiStats | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(repos.length > 0)
  /* 曲线图例开关：默认三维度全显示；「至少留一条」由图例自身禁用最后一条保证 */
  const [hiddenSeries, setHiddenSeries] = useState<readonly string[]>([])
  /* 趋势时间窗：默认 7 天；1/30 天走 history 接口（快照优先回退 git log） */
  const [trendDays, setTrendDays] = useState<TrendDays>(7)
  const [historyPoints, setHistoryPoints] = useState<HistoryPoint[] | null>(null)
  const toggleSeries = (key: string) => setHiddenSeries((prev) => (
    prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]
  ))
  /* repoPaths 拼成 key：列表变了才重拉；只算 git 条目（设计文件不进 git 统计） */
  const repoKey = repos.filter((repo) => (repo.kind ?? 'git') === 'git').map((repo) => repo.path).join('\n')

  /* 历史曲线：1 天/30 天走快照（不足回退 git log）；7 天直接用 stats.days 实时数据 */
  useEffect(() => {
    const paths = repoKey ? repoKey.split('\n') : []
    if (paths.length === 0 || trendDays === 7) { setHistoryPoints(null); return }
    let alive = true
    window.desktopApi?.git.history(paths, trendDays)
      .then((result) => { if (alive) setHistoryPoints(result?.ok ? result.points : null) })
      .catch(() => { if (alive) setHistoryPoints(null) })
    return () => { alive = false }
  }, [repoKey, trendDays, syncSignal])

  /* 进页数据流（与首页控制舱同源）：git.summary 纯读快照库毫秒级返回；
     本小时没扎账由主进程后台补，2.5s 后重拉一次静默刷新。git 实时统计不再阻塞页面 */
  useEffect(() => {
    const paths = repoKey ? repoKey.split('\n') : []
    if (paths.length === 0) { setStats(null); setLoading(false); return }
    let alive = true
    const api = window.desktopApi
    setLoading(true)
    api?.git.summary(paths).then((snap) => {
      if (!alive || !snap.summary) { if (alive) setLoading(false); return }
      const repos: RepoSummary[] = snap.summary.repos.map((r) => ({
        path: r.path, name: r.name, branch: r.branch, ahead: r.ahead, behind: r.behind,
        today: { commits: r.todayCommits, additions: r.todayAdditions, deletions: r.todayDeletions },
        commits30d: r.commits30d, lastCommitAt: r.lastCommitAt,
        uncommitted: { additions: r.uncommittedAdditions, deletions: r.uncommittedDeletions, files: r.uncommittedFiles },
      }))
      const dayMap = new Map<string, DayStats>()
      for (const r of snap.summary.repos) {
        for (const d of r.days7) {
          const entry = dayMap.get(d.day) ?? { day: d.day, commits: 0, additions: 0, deletions: 0 }
          entry.commits += d.commits; entry.additions += d.additions; entry.deletions += d.deletions
          dayMap.set(d.day, entry)
        }
      }
      setStats({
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
      })
      setError('')
      setLoading(false)
      /* 本小时快照缺失：后台补扎完成后重拉一次 */
      if (snap.snapshotHour !== snap.currentHour) {
        setTimeout(() => {
          if (!alive) return
          api?.git.summary(paths).then((fresh) => {
            if (!alive || !fresh.summary || fresh.snapshotHour === snap.snapshotHour) return
            /* 补扎后有新数据：直接用 fresh 更新 */
            const repos2: RepoSummary[] = fresh.summary.repos.map((r) => ({
              path: r.path, name: r.name, branch: r.branch, ahead: r.ahead, behind: r.behind,
              today: { commits: r.todayCommits, additions: r.todayAdditions, deletions: r.todayDeletions },
              commits30d: r.commits30d, lastCommitAt: r.lastCommitAt,
              uncommitted: { additions: r.uncommittedAdditions, deletions: r.uncommittedDeletions, files: r.uncommittedFiles },
            }))
            const dayMap2 = new Map<string, DayStats>()
            for (const r of fresh.summary.repos) {
              for (const d of r.days7) {
                const entry = dayMap2.get(d.day) ?? { day: d.day, commits: 0, additions: 0, deletions: 0 }
                entry.commits += d.commits; entry.additions += d.additions; entry.deletions += d.deletions
                dayMap2.set(d.day, entry)
              }
            }
            setStats({
              today: {
                commits: repos2.reduce((sum, r) => sum + r.today.commits, 0),
                additions: repos2.reduce((sum, r) => sum + r.today.additions, 0),
                deletions: repos2.reduce((sum, r) => sum + r.today.deletions, 0),
              },
              days: [...dayMap2.values()].sort((a, b) => a.day.localeCompare(b.day)),
              commits30d: repos2.reduce((sum, r) => sum + r.commits30d, 0),
              uncommitted: {
                additions: repos2.reduce((sum, r) => sum + r.uncommitted.additions, 0),
                deletions: repos2.reduce((sum, r) => sum + r.uncommitted.deletions, 0),
                files: repos2.reduce((sum, r) => sum + r.uncommitted.files, 0),
              },
              lastCommitAt: repos2.reduce<number | null>((max, r) => r.lastCommitAt && (!max || r.lastCommitAt > max) ? r.lastCommitAt : max, null),
              repos: repos2, errors: [],
            })
          }).catch(() => undefined)
        }, 2500)
      }
    }).catch(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [repoKey, syncSignal])

  /* 未绑定：一行引导，不占页面空间 */
  if (repos.length === 0) {
    return (
      <section className="dash-panel dash-code-empty">
        <div className="dash-git-bind">
          <span>绑定本地 Git 仓库后，这里显示今日提交与代码量；支持一个项目多个仓库。点右上角「去绑定仓库」添加。</span>
        </div>
      </section>
    )
  }

  if (loading) {
    return <p className="dash-git-hint">正在统计代码…</p>
  }

  if (error || !stats) {
    return (
      <section className="dash-panel">
        <div className="dash-git-bind">
          <span className="dash-git-error">{error || '仓库不可用'}</span>
          <span>点右上角「管理仓库」检查绑定路径。</span>
        </div>
      </section>
    )
  }

  const hasUncommitted = stats.uncommitted.files > 0
  const uncommittedRepos = stats.repos.filter((repo) => repo.uncommitted.files > 0)
  /* 趋势数据源：7 天用 stats.days（实时）；1/30 天用 history 快照点（可能还没回来 → 空图） */
  const trendChartData: TrendDay[] = trendDays === 7
    ? toTrendDays(stats.days)
    : (historyPoints ?? []).map((p) => ({
        key: p.key,
        label: p.label,
        weekday: p.weekday ?? '',
        commits: p.commits,
        additions: p.additions,
        deletions: p.deletions,
      }))
  /* KPI 的 7 天迷你柱：只有提交量适合做火花线 */
  const spark = stats.days.map((d) => d.commits)

  return (
    <>
      {/* KPI 行：与数据页同款大数字卡；纯展示因此不带点击 */}
      <section className="dash-kpis">
        {[
          { key: 'commit', label: '今日提交（次）', num: String(stats.today.commits), sub: `近 7 天 ${stats.days.reduce((sum, d) => sum + d.commits, 0)} 次`, spark },
          { key: 'add', label: '今日新增（行）', num: `+${fmtLines(stats.today.additions)}`, sub: `${uncommittedRepos.length ? `${uncommittedRepos.length} 个仓库有未提交` : '工作区干净'}`, spark: null },
          { key: 'del', label: '今日删除（行）', num: `−${fmtLines(stats.today.deletions)}`, sub: '按行统计，不含二进制', spark: null },
          { key: '30d', label: '近 30 天提交（次）', num: String(stats.commits30d), sub: `平均 ${(stats.commits30d / 30).toFixed(1)} 次/天`, spark: null },
          { key: 'repo', label: '仓库（个）', num: String(stats.repos.length), sub: stats.errors.length ? `${stats.errors.length} 个不可用` : '全部可用', spark: null },
        ].map((kpi) => (
          <div className={`dash-kpi dash-kpi--${kpi.key} is-static`} key={kpi.key}>
            <span className="dash-kpi-label">{kpi.label}</span>
            <strong className={`dash-kpi-num${kpi.key === 'add' ? ' is-add' : kpi.key === 'del' ? ' is-del' : ''}`}>
              {kpi.num}
            </strong>
            <em className="dash-kpi-sub">{kpi.sub}</em>
            {kpi.spark && kpi.spark.some((v) => v > 0) && (
              <div className="dash-spark">
                {kpi.spark.map((v, idx) => (
                  <i key={idx} style={{ height: `${Math.max(8, (v / Math.max(1, ...kpi.spark!)) * 100)}%` }} />
                ))}
              </div>
            )}
          </div>
        ))}
      </section>

      {/* 代码趋势：整行铺满，与数据页新增/完成趋势同构；时间窗 1 天（小时点）/ 7 天 / 30 天 */}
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
      <GitHeatmap repoPaths={repoKey ? repoKey.split('\n') : []} />

      {/* 仓库分析：通用分组统计表（与调用记录「按项目统计」同组件同色调） */}
      <RepoStatsTable repos={stats.repos} errors={stats.errors} />

    </>
  )
}

/* 仓库分析表的列定义：仓库 |（分隔）| 已提交组 |（分隔）| 未提交组 |（分隔）| 最近提交 */
const REPO_COLUMNS: GroupedColumn[] = [
  { key: 'name', label: '仓库', width: 'minmax(150px, 1.3fr)', align: 'left', sortable: true },
  { key: 'todayCommits', label: '今日提交（次）', width: 'minmax(76px, 0.9fr)', sortable: true },
  { key: 'todayAdd', label: '今日新增（行）', width: 'minmax(84px, 1fr)', sortable: true },
  { key: 'todayDel', label: '今日删除（行）', width: 'minmax(84px, 1fr)', sortable: true },
  { key: 'commits30d', label: '30 天提交（次）', width: 'minmax(84px, 0.9fr)', sortable: true },
  { key: 'dirtyFiles', label: '未提交文件（个）', width: 'minmax(88px, 0.9fr)', sortable: true },
  { key: 'dirtyAdd', label: '其中新增（行）', width: 'minmax(88px, 0.9fr)', sortable: true },
  { key: 'dirtyDel', label: '其中删除（行）', width: 'minmax(88px, 0.9fr)', sortable: true },
  { key: 'last', label: '最近提交', width: 'minmax(80px, 1fr)', sortable: true },
]
const REPO_SEPARATORS = ['todayCommits', 'dirtyFiles', 'last']

/** 仓库分析表：数据来自 gitMultiStats 的分仓摘要；错误仓库单独一行红底 */
function RepoStatsTable({ repos, errors }: {
  repos: RepoSummary[]
  errors: Array<{ path: string; error: string }>
}) {
  const rows: GroupedRow[] = [
    ...repos.map((repo) => {
      const dirty = repo.uncommitted.files > 0
      return {
        key: repo.path,
        title: repo.path,
        sortValues: {
          name: repo.name,
          todayCommits: repo.today.commits,
          todayAdd: repo.today.additions,
          todayDel: repo.today.deletions,
          commits30d: repo.commits30d,
          dirtyFiles: repo.uncommitted.files,
          dirtyAdd: repo.uncommitted.additions,
          dirtyDel: repo.uncommitted.deletions,
          last: repo.lastCommitAt ?? 0,
        },
        cells: {
          name: (
            <span className="dash-code-cell-name">
              <b>{repo.name}</b>
              <span className="dash-code-branch">
                <em>{repo.branch ?? '—'}</em>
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
    ...errors.map((item) => ({
      key: `error-${item.path}`,
      title: item.path,
      className: 'is-error',
      cells: {
        name: <span className="dash-code-cell-name"><b>{item.path.split('/').pop() || item.path}</b><em className="dash-code-branch-err">不可用 · {item.error}</em></span>,
      },
    })),
  ]
  return (
    <GroupedStatsTable
      columns={REPO_COLUMNS}
      separatorsBefore={REPO_SEPARATORS}
      rows={rows}
      ariaLabel="各仓库提交与未提交统计"
      className="dash-code-repos"
      emptyText="没有可统计的仓库"
      defaultSort={{ key: 'commits30d', dir: 'desc' }}
    />
  )
}
