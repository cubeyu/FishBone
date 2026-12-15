import { t } from '../../messages/dashboard'
import { IconCloudDownload } from '@tabler/icons-react'
import { useEffect, useMemo, useState } from 'react'
import { isProjectIconUrl, type Project } from '../../../shared/models'
import { HomeTrendChart, type TrendDay } from '../HomeTrendChart'
import { GroupedStatsTable, type GroupedColumn, type GroupedRow } from '../common/GroupedStatsTable'
import { GitHeatmap } from '../common/GitHeatmap'
import { StatCards } from '../common/StatCard'
import {
  type HistoryPoint, type MultiStats, type TrendDays,
  CODE_SERIES, TREND_RANGES, fmtLines, historyToTrendDays, loadGitHistory, loadGitStats, relativeTime, toTrendDays,
} from '../common/git-stats'

interface Props {
  /** 全部项目：收集它们绑定的仓库做跨项目汇总 */
  projects: Project[]
}

/* 模块级缓存：tab 切换导致组件重挂载时直接复用上次快照数据（毫秒级），
   后台拉新后静默覆盖。缓存 key = 仓库路径集。 */
let cachedStats: { key: string; data: MultiStats } | null = null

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
  /* 仓库采集进度：主进程每采完一仓推一次（同步按钮显示「同步中 n/m」） */
  const [syncProgress, setSyncProgress] = useState<{ done: number; total: number; current: string | null } | null>(null)
  useEffect(() => window.desktopApi?.git.onSnapshotProgress(setSyncProgress), [])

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

  /* 进页数据流：模块缓存命中同步渲染，否则纯读快照库；缺口才轮询（详见 loadGitStats） */
  useEffect(() => {
    const paths = repoKey ? repoKey.split('\n') : []
    if (paths.length === 0) { setStats(null); setLoading(false); return }
    if (cachedStats && cachedStats.key === repoKey) {
      setStats(cachedStats.data)
      setLoading(false)
    } else {
      setLoading(true)
    }
    return loadGitStats(
      paths,
      (data) => { setStats(data); setError(''); setLoading(false); cachedStats = { key: repoKey, data } },
      () => setLoading(false),
    )
  }, [repoKey, refreshTick])

  /* 1/30 天走快照 history（回退 git log）；7 天直接用 stats.days */
  useEffect(() => {
    const paths = repoKey ? repoKey.split('\n') : []
    if (paths.length === 0 || trendDays === 7) { setHistoryPoints(null); return }
    return loadGitHistory(paths, trendDays, setHistoryPoints)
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
          <span>{t('bindAllReposHint')}</span>
        </div>
      </section>
      </div>
    )
  }

  if (loading && !stats) return <div className="cockpit calls-page"><p className="dash-git-hint">{t('loadingCode')}</p></div>

  if (error || !stats) {
    return (
      <div className="cockpit calls-page">
      <section className="dash-panel">
        <div className="dash-git-bind">
          <span className="dash-git-error">{error || t('repoPending')}</span>
          <span>{t('collectAllReposHint')}</span>
        </div>
      </section>
      </div>
    )
  }

  const uncommittedRepos = stats.repos.filter((repo) => repo.uncommitted.files > 0)
  const spark = stats.days.map((d) => d.commits)
  const boundProjects = new Set(repoPaths.map((p) => projectByRepo.get(p)?.id).filter(Boolean)).size

  const trendChartData: TrendDay[] = trendDays === 7
    ? toTrendDays(stats.days)
    : historyToTrendDays(historyPoints ?? [])

  /* 仓库明细表：项目 × 仓库 |（分隔）| 已提交组 |（分隔）| 未提交组 |（分隔）| 最近提交 */
  /* 11 列 + 3 分隔列：表头文字用半角括号省宽，最小宽 / 权重按「表头文字 + 排序箭头」的
     实际需要留余量（约 1160px 面板下各列都放得下，箭头不被列宽截掉）；首列左留
     项目图标位（26px + 9px 间距），名称列宽 173px 下文字仍有 138px */
  const columns: GroupedColumn[] = [
    { key: 'name', label: t('projectRepo'), width: 'minmax(173px, 2fr)', align: 'left', sortable: true },
    { key: 'todayCommits', label: t('todayCommitsColumn'), width: 'minmax(85px, 0.85fr)', sortable: true },
    { key: 'todayAdd', label: t('todayAdditionsColumn'), width: 'minmax(85px, 0.85fr)', sortable: true },
    { key: 'todayDel', label: t('todayDeletionsColumn'), width: 'minmax(85px, 0.85fr)', sortable: true },
    { key: 'commits30d', label: t('monthCommitsColumn'), width: 'minmax(90px, 0.9fr)', sortable: true },
    { key: 'dirtyFiles', label: t('uncommittedFiles'), width: 'minmax(95px, 0.95fr)', sortable: true },
    { key: 'dirtyAdd', label: t('uncommittedAdditions'), width: 'minmax(85px, 0.85fr)', sortable: true },
    { key: 'dirtyDel', label: t('uncommittedDeletions'), width: 'minmax(85px, 0.85fr)', sortable: true },
    { key: 'last', label: t('lastCommit'), width: 'minmax(64px, 0.7fr)', sortable: true },
    { key: 'updated', label: t('updatedAt'), width: 'minmax(64px, 0.7fr)', sortable: true },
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
            <span className="hname">
              <span className="h-icon" aria-hidden="true">
                {project && isProjectIconUrl(project.icon)
                  ? <img src={project.icon} alt="" />
                  : ((project?.icon?.trim() || project?.name?.slice(0, 1) || repo.name.slice(0, 1)) || t('items'))}
              </span>
              <span className="dash-code-cell-name">
                <b>{repo.name}</b>
                <span className="dash-code-branch">
                  <em>{project?.name ? `${project.name} · ` : ''}{repo.branch ?? '—'}</em>
                  {repo.ahead != null && repo.ahead > 0 && <i className="up" title={t('unpushedCommits', { p0: repo.ahead })}>↑{repo.ahead}</i>}
                  {repo.behind != null && repo.behind > 0 && <i className="down" title={t('unpulledCommits', { p0: repo.behind })}>↓{repo.behind}</i>}
                </span>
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
            <em className="dash-code-branch-err">{t('unavailablePrefix')}{item.error}</em>
          </span>
        ),
      },
    })),
  ]

  const headline = t('codeActivitySummary', { p0: boundProjects, p1: stats.repos.length })
  const summaryLine = [
    t('todayCommitsCount', { p0: stats.today.commits }),
    stats.commits30d ? t('monthCommitsCount', { p0: stats.commits30d }) : '',
    uncommittedRepos.length ? t('uncommittedRepos', { p0: uncommittedRepos.length }) : t('cleanWorkspace'),
  ].filter(Boolean).join(' · ')

  return (
    <div className="cockpit calls-page">
      {/* 标题区：与待办页同构（眉题日期 + 大标题 + 副标题 + 右侧刷新） */}
      <header className="calls-head cockpit-head-row">
        <div className="cockpit-head-text">
          <h1>{t('code')}</h1>
          <p className="cockpit-sub">{summaryLine}</p>
        </div>
        <div className="calls-actions">
          <button
            type="button"
            className="set-btn"
            disabled={syncing}
            onClick={() => {
              if (syncing) return
              setSyncing(true)
              window.desktopApi?.git.snapshotNow()
                .then(() => setRefreshTick((t) => t + 1))
                .finally(() => { setSyncing(false); setSyncProgress(null) })
            }}
            title={syncing && syncProgress?.current
              ? t('collectingRepo', { p0: syncProgress.current.split('/').pop() ?? syncProgress.current })
              : t('syncAllHint')}
          >
            <IconCloudDownload size={14} aria-hidden="true" />
            {syncing
              ? (syncProgress && syncProgress.total > 0 ? t('syncProgress', { p0: syncProgress.done, p1: syncProgress.total }) : t('syncing'))
              : t('sync')}
          </button>
        </div>
      </header>

      {/* KPI 行：跨项目汇总（公共 StatCards，与调用页同卡） */}
      <StatCards ariaLabel={t('codeStats')} items={[
        { key: 'commit', label: t('todayCommits'), value: String(stats.today.commits), sub: t('weekCommitsCount', { p0: stats.days.reduce((sum, d) => sum + d.commits, 0) }), spark, sparkTone: 'commit' },
        { key: 'add', label: t('todayAdditions'), value: `+${fmtLines(stats.today.additions)}`, tone: 'add', sub: `${uncommittedRepos.length ? t('uncommittedRepos', { p0: uncommittedRepos.length }) : t('cleanWorkspace')}` },
        { key: 'del', label: t('todayDeletions'), value: `−${fmtLines(stats.today.deletions)}`, tone: 'del', sub: t('lineStatsHint') },
        { key: '30d', label: t('monthCommits'), value: String(stats.commits30d), sub: t('averageCommits', { p0: (stats.commits30d / 30).toFixed(1) }) },
        { key: 'repo', label: t('repositoriesCount'), value: String(stats.repos.length), sub: t('projectCount', { p0: boundProjects, p1: stats.errors.length ? t('unavailableSuffix', { p0: stats.errors.length }) : t('allAvailableSuffix') }) },
      ]} />

      {/* 代码趋势：时间窗 1 天（小时点）/ 7 天 / 30 天 */}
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

      {/* 提交热力图：hover 拆分显示「项目 · 仓库」，第一行合计 */}
      <GitHeatmap
        repoPaths={repoPaths}
        repoLabels={Object.fromEntries(repoPaths.map((p) => {
          const project = projectByRepo.get(p)
          return [p, project ? `${project.name} · ${p.split('/').pop() || p}` : p.split('/').pop() || p]
        }))}
      />

      {/* 仓库明细：项目 × 仓库，全列可排序 */}
      <GroupedStatsTable
        columns={columns}
        separatorsBefore={separatorsBefore}
        rows={rows}
        ariaLabel={t('allRepoStats')}
        className="dash-code-repos"
        emptyText={t('noRepos')}
        defaultSort={{ key: 'commits30d', dir: 'desc' }}
      />
    </div>
  )
}
