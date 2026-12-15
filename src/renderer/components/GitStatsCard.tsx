import { t } from '../messages/dashboard'
import { useEffect, useState } from 'react'
import type { ProjectRepo } from '../../shared/models'
import { HomeTrendChart, type TrendDay } from './HomeTrendChart'
import { GroupedStatsTable, type GroupedColumn, type GroupedRow } from './common/GroupedStatsTable'
import { GitHeatmap } from './common/GitHeatmap'
import {
  type HistoryPoint, type MultiStats, type RepoSummary, type TrendDays,
  CODE_SERIES, TREND_RANGES, fmtLines, historyToTrendDays, loadGitHistory, loadGitStats, relativeTime, toTrendDays,
} from './common/git-stats'

interface Props {
  /** 项目绑定的仓库列表；空 = 未绑定 */
  repos: ProjectRepo[]
  /** 同步信号：数值变化时重拉数据（点同步按钮后 +1） */
  syncSignal?: number
}

/**
 * 项目概况「代码」页签：布局与「数据」模块同构——
 * KPI 行（今日提交/新增/删除、近 30 天、仓库数）→ 主工作面（7 天代码趋势 | 各仓库表 + 未提交改动）
 * → 页尾统计说明。未绑定时收起为一行引导；仓库失效时给出重新绑定入口。
 * 数据逻辑（类型/映射/轮询）在 common/git-stats.ts，与驾驶舱代码页共用。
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
    return loadGitHistory(paths, trendDays, setHistoryPoints)
  }, [repoKey, trendDays, syncSignal])

  /* 进页数据流：纯读快照库，缺口才轮询（详见 loadGitStats） */
  useEffect(() => {
    const paths = repoKey ? repoKey.split('\n') : []
    if (paths.length === 0) { setStats(null); setLoading(false); return }
    setLoading(true)
    return loadGitStats(
      paths,
      (data) => { setStats(data); setError(''); setLoading(false) },
      () => setLoading(false),
    )
  }, [repoKey, syncSignal])

  /* 未绑定：一行引导，不占页面空间 */
  if (repos.length === 0) {
    return (
      <section className="dash-panel dash-code-empty">
        <div className="dash-git-bind">
          <span>{t('bindRepoHint')}</span>
        </div>
      </section>
    )
  }

  if (loading) {
    return <p className="dash-git-hint">{t('loadingRepoStats')}</p>
  }

  if (error || !stats) {
    return (
      <section className="dash-panel">
        <div className="dash-git-bind">
          <span className="dash-git-error">{error || t('repoPending')}</span>
          <span>{t('collectRepoHint')}</span>
        </div>
      </section>
    )
  }

  const hasUncommitted = stats.uncommitted.files > 0
  const uncommittedRepos = stats.repos.filter((repo) => repo.uncommitted.files > 0)
  /* 趋势数据源：7 天用 stats.days（实时）；1/30 天用 history 快照点（可能还没回来 → 空图） */
  const trendChartData: TrendDay[] = trendDays === 7
    ? toTrendDays(stats.days)
    : historyToTrendDays(historyPoints ?? [])
  /* KPI 的 7 天迷你柱：只有提交量适合做火花线 */
  const spark = stats.days.map((d) => d.commits)

  return (
    <>
      {/* KPI 行：与数据页同款大数字卡；纯展示因此不带点击 */}
      <section className="dash-kpis">
        {[
          { key: 'commit', label: t('todayCommits'), num: String(stats.today.commits), sub: t('weekCommitsCount', { p0: stats.days.reduce((sum, d) => sum + d.commits, 0) }), spark },
          { key: 'add', label: t('todayAdditions'), num: `+${fmtLines(stats.today.additions)}`, sub: `${uncommittedRepos.length ? t('uncommittedRepos', { p0: uncommittedRepos.length }) : t('cleanWorkspace')}`, spark: null },
          { key: 'del', label: t('todayDeletions'), num: `−${fmtLines(stats.today.deletions)}`, sub: t('lineStatsHint'), spark: null },
          { key: '30d', label: t('monthCommits'), num: String(stats.commits30d), sub: t('averageCommits', { p0: (stats.commits30d / 30).toFixed(1) }), spark: null },
          { key: 'repo', label: t('repositoriesCount'), num: String(stats.repos.length), sub: stats.errors.length ? t('unavailableCount', { p0: stats.errors.length }) : t('allAvailable'), spark: null },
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
            <span className="dash-panel-title">{t('codeTrend')}</span>
            <span className="dash-panel-tools dash-trend-tools">
              <span className="dash-range" role="group" aria-label={t('trendWindow')}>
                {TREND_RANGES.map((item) => (
                  <button
                    type="button"
                    key={item.days}
                    className={trendDays === item.days ? 'active' : ''}
                    aria-pressed={trendDays === item.days}
                    onClick={() => setTrendDays(item.days)}
                  >{t('lastDays', { p0: item.days })}</button>
                ))}
              </span>
              <em className="dash-git-meta">{t('lastCommit')}{relativeTime(stats.lastCommitAt)}</em>
            </span>
          </div>
          <HomeTrendChart
            days={trendChartData}
            series={CODE_SERIES}
            noun={t('codeActivity')}
            rangeLabel={trendDays === 1 ? t('last24Hours') : t('lastDays', { p0: trendDays })}
            emptyHint={t('noCommitsHint')}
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

/* 仓库分析表的列定义：仓库 |（分隔）| 已提交组 |（分隔）| 未提交组 |（分隔）| 最近提交
 * 表头文字用半角括号省宽，最小宽 / 权重按「表头文字 + 排序箭头」实际需要留余量 */
const REPO_COLUMNS: GroupedColumn[] = [
  { key: 'name', get label() { return t('repository') }, width: 'minmax(130px, 1.3fr)', align: 'left', sortable: true },
  { key: 'todayCommits', get label() { return t('todayCommitsColumn') }, width: 'minmax(85px, 0.85fr)', sortable: true },
  { key: 'todayAdd', get label() { return t('todayAdditionsColumn') }, width: 'minmax(85px, 0.85fr)', sortable: true },
  { key: 'todayDel', get label() { return t('todayDeletionsColumn') }, width: 'minmax(85px, 0.85fr)', sortable: true },
  { key: 'commits30d', get label() { return t('monthCommitsColumn') }, width: 'minmax(91px, 0.9fr)', sortable: true },
  { key: 'dirtyFiles', get label() { return t('uncommittedFiles') }, width: 'minmax(96px, 0.95fr)', sortable: true },
  { key: 'dirtyAdd', get label() { return t('uncommittedAdditions') }, width: 'minmax(85px, 0.85fr)', sortable: true },
  { key: 'dirtyDel', get label() { return t('uncommittedDeletions') }, width: 'minmax(85px, 0.85fr)', sortable: true },
  { key: 'last', get label() { return t('lastCommit') }, width: 'minmax(65px, 0.7fr)', sortable: true },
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
                {repo.ahead != null && repo.ahead > 0 && <i className="up" title={t('unpushedCommits', { p0: repo.ahead })}>↑{repo.ahead}</i>}
                {repo.behind != null && repo.behind > 0 && <i className="down" title={t('unpulledCommits', { p0: repo.behind })}>↓{repo.behind}</i>}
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
        name: <span className="dash-code-cell-name"><b>{item.path.split('/').pop() || item.path}</b><em className="dash-code-branch-err">{t('unavailablePrefix')}{item.error}</em></span>,
      },
    })),
  ]
  return (
    <GroupedStatsTable
      columns={REPO_COLUMNS}
      separatorsBefore={REPO_SEPARATORS}
      rows={rows}
      ariaLabel={t('repoStats')}
      className="dash-code-repos"
      emptyText={t('noRepos')}
      defaultSort={{ key: 'commits30d', dir: 'desc' }}
    />
  )
}
