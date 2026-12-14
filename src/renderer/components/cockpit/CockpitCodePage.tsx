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
          <span className="dash-git-error">{error || '仓库数据还没采集完成'}</span>
          <span>刚绑定的仓库几分钟内会自动采集，或点右上角「同步」立即采集；若一直提示，再到各项目的「编辑项目 → 开发配置」检查路径。</span>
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
    { key: 'name', label: '项目 / 仓库', width: 'minmax(173px, 2fr)', align: 'left', sortable: true },
    { key: 'todayCommits', label: '今日提交(次)', width: 'minmax(85px, 0.85fr)', sortable: true },
    { key: 'todayAdd', label: '今日新增(行)', width: 'minmax(85px, 0.85fr)', sortable: true },
    { key: 'todayDel', label: '今日删除(行)', width: 'minmax(85px, 0.85fr)', sortable: true },
    { key: 'commits30d', label: '30 天提交(次)', width: 'minmax(90px, 0.9fr)', sortable: true },
    { key: 'dirtyFiles', label: '未提交文件(个)', width: 'minmax(95px, 0.95fr)', sortable: true },
    { key: 'dirtyAdd', label: '其中新增(行)', width: 'minmax(85px, 0.85fr)', sortable: true },
    { key: 'dirtyDel', label: '其中删除(行)', width: 'minmax(85px, 0.85fr)', sortable: true },
    { key: 'last', label: '最近提交', width: 'minmax(64px, 0.7fr)', sortable: true },
    { key: 'updated', label: '更新时间', width: 'minmax(64px, 0.7fr)', sortable: true },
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
                  : ((project?.icon?.trim() || project?.name?.slice(0, 1) || repo.name.slice(0, 1)) || '项')}
              </span>
              <span className="dash-code-cell-name">
                <b>{repo.name}</b>
                <span className="dash-code-branch">
                  <em>{project?.name ? `${project.name} · ` : ''}{repo.branch ?? '—'}</em>
                  {repo.ahead != null && repo.ahead > 0 && <i className="up" title={`本地领先上游 ${repo.ahead} 个提交未推送`}>↑{repo.ahead}</i>}
                  {repo.behind != null && repo.behind > 0 && <i className="down" title={`上游有 ${repo.behind} 个提交未拉取`}>↓{repo.behind}</i>}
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
            onClick={() => {
              if (syncing) return
              setSyncing(true)
              window.desktopApi?.git.snapshotNow()
                .then(() => setRefreshTick((t) => t + 1))
                .finally(() => { setSyncing(false); setSyncProgress(null) })
            }}
            title={syncing && syncProgress?.current
              ? `正在采集 ${syncProgress.current.split('/').pop()}…`
              : '立即同步全部仓库：拉取最新 git 状态并更新快照'}
          >
            <IconCloudDownload size={14} aria-hidden="true" />
            {syncing
              ? (syncProgress && syncProgress.total > 0 ? `同步中 ${syncProgress.done}/${syncProgress.total}` : '同步中…')
              : '同步'}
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
        ariaLabel="各项目仓库的提交与未提交统计"
        className="dash-code-repos"
        emptyText="没有可统计的仓库"
        defaultSort={{ key: 'commits30d', dir: 'desc' }}
      />
    </div>
  )
}
