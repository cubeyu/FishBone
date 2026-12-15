import { taskT } from '../../messages/tasks'
import { getLocale } from '../../i18n'
import type { TrendDay, TrendSeriesDef } from '../HomeTrendChart'

/**
 * 代码统计页（项目概况「代码」页签 / 驾驶舱「代码」页）的共享层：
 * 类型、快照行 → 页面统计的映射、格式化工具、趋势图常量与进页数据流。
 * 两个页面只负责布局与表格，数据逻辑全部在这里。
 */

/* ── 类型 ──────────────────────────────────────────────────────────── */

export interface DayStats { day: string; commits: number; additions: number; deletions: number }

export interface RepoSummary {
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

export interface MultiStats {
  today: { commits: number; additions: number; deletions: number }
  days: DayStats[]
  commits30d: number
  uncommitted: { additions: number; deletions: number; files: number }
  lastCommitAt: number | null
  repos: RepoSummary[]
  errors: Array<{ path: string; error: string }>
}

/** git.history 返回的点（快照优先回退 git log） */
export interface HistoryPoint {
  key: string
  label: string
  weekday?: string
  commits: number
  additions: number
  deletions: number
}

/* git.summary 返回的快照行类型 */
type GitSummarySnap = Awaited<ReturnType<typeof window.desktopApi['git']['summary']>>
export type GitSummaryRepo = NonNullable<GitSummarySnap['summary']>['repos'][number]

/* ── 映射与格式化 ──────────────────────────────────────────────────── */

/** 快照行 → 页面统计：首拉与补扎后的重拉共用同一套映射 */
export function toStats(repos: GitSummaryRepo[]): MultiStats {
  const rows: RepoSummary[] = repos.map((r) => ({
    path: r.path, name: r.name, branch: r.branch, ahead: r.ahead, behind: r.behind,
    today: { commits: r.todayCommits, additions: r.todayAdditions, deletions: r.todayDeletions },
    commits30d: r.commits30d, lastCommitAt: r.lastCommitAt, updatedAt: r.updatedAt,
    uncommitted: { additions: r.uncommittedAdditions, deletions: r.uncommittedDeletions, files: r.uncommittedFiles },
  }))
  const dayMap = new Map<string, DayStats>()
  for (const r of repos) {
    for (const d of r.days7) {
      const entry = dayMap.get(d.day) ?? { day: d.day, commits: 0, additions: 0, deletions: 0 }
      entry.commits += d.commits; entry.additions += d.additions; entry.deletions += d.deletions
      dayMap.set(d.day, entry)
    }
  }
  return {
    today: {
      commits: rows.reduce((sum, r) => sum + r.today.commits, 0),
      additions: rows.reduce((sum, r) => sum + r.today.additions, 0),
      deletions: rows.reduce((sum, r) => sum + r.today.deletions, 0),
    },
    days: [...dayMap.values()].sort((a, b) => a.day.localeCompare(b.day)),
    commits30d: rows.reduce((sum, r) => sum + r.commits30d, 0),
    uncommitted: {
      additions: rows.reduce((sum, r) => sum + r.uncommitted.additions, 0),
      deletions: rows.reduce((sum, r) => sum + r.uncommitted.deletions, 0),
      files: rows.reduce((sum, r) => sum + r.uncommitted.files, 0),
    },
    lastCommitAt: rows.reduce<number | null>((max, r) => r.lastCommitAt && (!max || r.lastCommitAt > max) ? r.lastCommitAt : max, null),
    repos: rows, errors: [],
  }
}

export const fmtLines = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))

/** 相对时间格式器按语言复用，避免仓库列表逐行创建实例。 */
const relativeFormatters = new Map<string, Intl.RelativeTimeFormat>()

/** 相对时间：输入最近提交毫秒时间，返回当前语言的时间描述。 */
export function relativeTime(ts: number | null): string {
  if (!ts) return '—'
  const diff = Date.now() - ts
  /** 最近一分钟至少显示一分钟，沿用原有分档边界。 */
  const minutes = Math.max(1, Math.floor(diff / 60000))
  /** 当前语言对应的缓存项仅在首次使用时创建。 */
  const locale = getLocale()
  if (!relativeFormatters.has(locale)) relativeFormatters.set(locale, new Intl.RelativeTimeFormat(locale, { numeric: 'always' }))
  const formatter = relativeFormatters.get(locale)!
  if (diff < 3600000) return formatter.format(-minutes, 'minute')
  if (diff < 86400000) return formatter.format(-Math.floor(diff / 3600000), 'hour')
  return formatter.format(-Math.floor(diff / 86400000), 'day')
}

/* ── 趋势图常量 ────────────────────────────────────────────────────── */

/** 旧消费者的星期索引常量保持兼容；实际界面星期由 Intl 根据当前语言生成。 */
export const DAY_LABEL = ['日', '一', '二', '三', '四', '五', '六']

/* 代码曲线的三维度：提交次数量纲小走左轴，新增/删除行数走右轴 */
export const CODE_SERIES: readonly TrendSeriesDef[] = [
  { key: 'commits', get label() { return taskT('commits') }, get unit() { return taskT('times') } },
  { key: 'additions', get label() { return taskT('additions') }, get unit() { return taskT('lines') }, axis: 'right' },
  { key: 'deletions', get label() { return taskT('deletions') }, get unit() { return taskT('lines') }, axis: 'right' },
]

/** 时间窗选项：1 天 = 小时点，7/30 天 = 日点 */
export const TREND_RANGES = [
  { days: 1, get label() { return taskT('oneDay') } },
  { days: 7, get label() { return taskT('sevenDays') } },
  { days: 30, get label() { return taskT('thirtyDays') } },
] as const
export type TrendDays = (typeof TREND_RANGES)[number]['days']

/** 把 git 日统计转成 HomeTrendChart 需要的行：label 月/日、weekday 周几 */
export function toTrendDays(days: DayStats[]): TrendDay[] {
  /** 单次转换复用星期格式器，避免每个数据点创建 Intl。 */
  const weekdayFormatter = new Intl.DateTimeFormat(getLocale(), { weekday: 'short' })
  return days.map((d) => {
    const date = new Date(`${d.day}T00:00:00`)
    return {
      key: d.day,
      label: d.day.slice(5).replace('-', '/'),
      weekday: weekdayFormatter.format(date),
      commits: d.commits,
      additions: d.additions,
      deletions: d.deletions,
    }
  })
}

/** history 接口的点 → HomeTrendChart 的行 */
export function historyToTrendDays(points: HistoryPoint[]): TrendDay[] {
  return points.map((p) => ({
    key: p.key,
    label: p.label,
    weekday: p.weekday ?? '',
    commits: p.commits,
    additions: p.additions,
    deletions: p.deletions,
  }))
}

/* ── 进页数据流 ────────────────────────────────────────────────────── */

/** 进页轮询参数：等主进程对缺口仓库的自动补扎落库 */
const POLL_MS = 2500
const POLL_MAX = 16

/**
 * 代码页数据流（项目概况 / 驾驶舱同源）：
 * - 进页纯读快照库：库里有什么先渲染什么（含部分数据），零 git 等待；
 * - 请求的仓库在库里没数据（刚绑定/从未扎账成功）→ 主进程自动补扎，
 *   这里限次轮询（纯读 summary）等落库，齐了就收手；
 * - 补不上（仓库真的坏了）到上限后停在已有数据 / 空态，不再跑 git。
 *
 * @param onStats 每次拿到数据就回调（含轮询中的部分数据）
 * @returns 取消函数（组件卸载时调，停掉在途轮询）
 */
export function loadGitStats(
  repoPaths: string[],
  onStats: (stats: MultiStats) => void,
  onFail: () => void,
): () => void {
  let alive = true
  let timer: ReturnType<typeof setTimeout> | null = null
  const api = window.desktopApi
  if (repoPaths.length === 0) { onFail(); return () => { alive = false } }

  const missing = (rows: GitSummaryRepo[]) => repoPaths.filter((p) => !rows.some((r) => r.path === p))

  /* 轮询耗尽（主进程补扎一直没落库）：必须收口，否则页面永远停在「正在统计」。
     库里已有部分数据就用它（onStats 已调过），一点数据都没有则走 onFail 空态 */
  let gotAny = false
  const poll = (attempt: number) => {
    if (!alive) return
    if (attempt >= POLL_MAX) { if (!gotAny) onFail(); return }
    timer = setTimeout(() => {
      if (!alive) return
      api?.git.summary(repoPaths).then((fresh) => {
        if (!alive) return
        if (fresh.summary) { gotAny = true; onStats(toStats(fresh.summary.repos)) }
        if (!fresh.summary || missing(fresh.summary.repos).length > 0) poll(attempt + 1)
      }).catch(() => { if (alive) poll(attempt + 1) })
    }, POLL_MS)
  }

  api?.git.summary(repoPaths).then((snap) => {
    if (!alive) return
    if (snap.summary) { gotAny = true; onStats(toStats(snap.summary.repos)) }
    if (!snap.summary || missing(snap.summary.repos).length > 0) poll(0)
  }).catch(() => { if (alive) onFail() })

  return () => { alive = false; if (timer) clearTimeout(timer) }
}

/** 1/30 天趋势曲线：快照 history（回退 git log）；7 天不走这里（直接用 stats.days） */
export function loadGitHistory(
  repoPaths: string[],
  days: 1 | 7 | 30,
  onPoints: (points: HistoryPoint[] | null) => void,
): () => void {
  let alive = true
  window.desktopApi?.git.history(repoPaths, days)
    .then((result) => { if (alive) onPoints(result?.ok ? result.points : null) })
    .catch(() => { if (alive) onPoints(null) })
  return () => { alive = false }
}
