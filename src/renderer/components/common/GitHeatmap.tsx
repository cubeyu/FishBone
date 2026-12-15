import { taskT } from '../../messages/tasks'
import { useLocale } from '../../use-locale'
import { useEffect, useMemo, useState } from 'react'
import { Popover } from './Popover'

interface HeatmapPoint {
  day: string
  commits: number
  additions: number
  deletions: number
}

interface Props {
  /** 项目绑定的仓库路径（去重） */
  repoPaths: string[]
  /** 仓库显示名（hover 拆分行）：path → 「项目 · 仓库名」；省略用路径末段 */
  repoLabels?: Record<string, string>
}


/** 色阶阈值（按当日提交数的四分位计算） */
function levelOf(commits: number, thresholds: [number, number, number]): 0 | 1 | 2 | 3 | 4 {
  if (commits === 0) return 0
  if (commits <= thresholds[0]) return 1
  if (commits <= thresholds[1]) return 2
  if (commits <= thresholds[2]) return 3
  return 4
}

/**
 * GitHub 风贡献热力图：列=周（一列七天，周一在顶），行=周几，
 * 格子色阶按当日提交数分 5 档；月份标签锚定每月首日所在周列；
 * hover 出卡片（日期/提交数/增删行）。数据走 git:heatmap（快照优先回退 git）。
 */
export function GitHeatmap({ repoPaths, repoLabels }: Props) {
  /** 语言只刷新展示派生值，不参与统计查询或轮询依赖。 */
  const locale = useLocale()
  /** 月份与星期格式器随语言更新，避免逐格重复创建。 */
  const calendar = useMemo(() => ({ month: new Intl.DateTimeFormat(locale, { month: 'short' }), weekday: new Intl.DateTimeFormat(locale, { weekday: 'short' }) }), [locale])
  const [total, setTotal] = useState(0)
  const [daily, setDaily] = useState<HeatmapPoint[]>([])
  const [perRepo, setPerRepo] = useState<Array<{ path: string; name: string; daily: number[] }>>([])
  const [source, setSource] = useState<'snapshot' | 'git'>('snapshot')
  const [range, setRange] = useState<90 | 365>(365)
  const [loading, setLoading] = useState(true)
  const [pending, setPending] = useState(false)
  /** 原始诊断保留原文；本地兜底文案在渲染时按语言生成。 */
  const [error, setError] = useState<string | true>('')
  const [hover, setHover] = useState<{
    cell: { day: string; point: HeatmapPoint | null; level: 0 | 1 | 2 | 3 | 4 }
    /** 视口坐标锚点（格子中心），tooltip 走 Popover portal 到 body，不被表格/面板遮挡 */
    point: { x: number; y: number }
    repos: Array<{ label: string; commits: number }>
  } | null>(null)
  const repoKey = repoPaths.join('\n')
  const todayKey = useMemo(() => {
    const d = new Date()
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  }, [])

  useEffect(() => {
    const paths = repoKey ? repoKey.split('\n') : []
    if (paths.length === 0) { setDaily([]); setLoading(false); return }
    let alive = true
    let pollTimer: ReturnType<typeof setTimeout> | null = null
    const POLL_MS = 2000
    const POLL_MAX = 30 /* 2s × 30 = 60s：给后台首算大仓的 git log 留足时间 */

    /* 进页纯读库：库里有什么先画什么（pending = 数据不全，后台补算中）；
       轮询等后台补算落库，拿到完整数据（pending=false）就收手 */
    const fetchOnce = (attempt: number) => {
      window.desktopApi?.git.heatmap(paths, range)
        .then((result) => {
          if (!alive) return
          if (result?.ok) {
            setTotal(result.total); setDaily(result.daily); setError('')
            setSource(result.source ?? 'git')
            setPerRepo(result.repos ?? [])
            const isPending = result.pending === true
            setPending(isPending)
            setLoading(false)
            if (isPending && attempt < POLL_MAX) {
              pollTimer = setTimeout(() => fetchOnce(attempt + 1), POLL_MS)
            }
          } else {
            setDaily([]); setError(result?.error || true); setPending(false); setLoading(false)
          }
        })
        .catch(() => {
          if (!alive) return
          setDaily([]); setError(true); setPending(false); setLoading(false)
        })
    }
    setLoading(true)
    /* 延迟一帧再请求：让 KPI/趋势（git.summary）先走，热力图不抢首屏 */
    const timer = setTimeout(() => fetchOnce(0), 60)
    return () => { alive = false; clearTimeout(timer); if (pollTimer) clearTimeout(pollTimer) }
  }, [repoKey, range])

  /* 布局：格子按周分列（列内索引 0..6 = 周一..周日）。
     补位格也推算出真实日期（窗口前/后），保证每个格子都能 hover 出卡片 */
  const weeks = useMemo(() => {
    if (daily.length === 0) return []
    const out: Array<Array<{ day: string; point: HeatmapPoint | null; level: 0 | 1 | 2 | 3 | 4 }>> = []
    let current: NonNullable<(typeof out)[number]> = []
    const counts = daily.map((d) => d.commits).filter((c) => c > 0).sort((a, b) => a - b)
    const q = (p: number) => counts[Math.floor(counts.length * p)] ?? 1
    const thresholds: [number, number, number] = [q(0.25), q(0.5), q(0.75)]
    const shiftDay = (day: string, delta: number): string => {
      const [y, m, d] = day.split('-').map(Number)
      const date = new Date(y, m - 1, d + delta)
      return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
    }
    for (const point of daily) {
      const dow = new Date(`${point.day}T00:00:00`).getDay() // 0=周日
      if (current.length === 0 && dow !== 1 && out.length === 0) {
        /* 首列补位：周一之前的位置放窗口前的真实日期 */
        const pad = dow === 0 ? 6 : dow - 1
        for (let i = 0; i < pad; i += 1) {
          current.push({ day: shiftDay(point.day, i - pad), point: null, level: 0 })
        }
      }
      current.push({ day: point.day, point, level: levelOf(point.commits, thresholds) })
      if (current.length === 7) { out.push(current); current = [] }
    }
    if (current.length > 0) {
      const lastDay = daily[daily.length - 1].day
      let k = 1
      while (current.length < 7) {
        current.push({ day: shiftDay(lastDay, k), point: null, level: 0 })
        k += 1
      }
      out.push(current)
    }
    return out
  }, [daily])

  /* 月份标签：锚定每月首日所在的周列（grid-column-start），与格子共用同一套列宽 */
  const monthMarks = useMemo(() => {
    const marks: Array<{ label: string; col: number }> = []
    let lastMonth = -1
    for (const entry of daily) {
      const month = Number(entry.day.slice(5, 7)) - 1
      if (month !== lastMonth) {
        const col = weeks.findIndex((week) => week.some((c) => c && c.day === entry.day))
        if (col >= 0) marks.push({ label: calendar.month.format(new Date(`${entry.day}T00:00:00`)), col })
        lastMonth = month
      }
    }
    return marks
  }, [daily, weeks, calendar])

  if (repoPaths.length === 0) return null

  return (
    <section className="dash-panel dash-heatmap" data-pending={pending ? 'true' : 'false'}>
      <div className="dash-panel-head">
        <span className="dash-panel-title">
          {taskT('commitHeatmap')}
          <em className="dash-heatmap-total">{taskT('heatmapTotal', { days: range, count: total })}</em>
          {pending && <em className="dash-git-meta">{taskT('heatmapPending')}</em>}
        </span>
        <span className="dash-panel-tools dash-range" role="group" aria-label={taskT('heatmapRange')}>
          {([90, 365] as const).map((value) => (
            <button
              type="button"
              key={value}
              className={range === value ? 'active' : ''}
              aria-pressed={range === value}
              onClick={() => setRange(value)}
            >{value === 90 ? taskT('ninetyDays') : taskT('oneYear')}</button>
          ))}
        </span>
      </div>

      {loading ? (
        <p className="dash-git-hint">{taskT('calculating')}</p>
      ) : error && daily.length === 0 ? (
        <p className="dash-git-hint">{error === true ? taskT('readFailed') : error}</p>
      ) : (
        <div className="dash-heatmap-scroll">
          <div className="dash-heatmap-grid" role="img" aria-label={taskT('heatmapAria', { days: range, count: total })}>
            {/* 月份标签行：与格子行同一套列宽，标签落在每月首日所在列（左对齐 = 对齐月起点） */}
            <div className="dash-heatmap-row is-months" style={{ gridTemplateColumns: `34px repeat(${weeks.length}, 1fr)` }}>
              <span className="dash-heatmap-dow" />
              {monthMarks.map((mark, idx) => (
                <span
                  className="dash-heatmap-month"
                  key={`${mark.label}-${idx}`}
                  style={{ gridColumnStart: mark.col + 1 + 1 }}
                >{mark.label}</span>
              ))}
            </div>
            {/* 七行：周几标签 + 每周列的格子（repeat(周数, 1fr) 强制均分铺满） */}
            {[1, 2, 3, 4, 5, 6, 0].map((dow, row) => (
              <div
                className="dash-heatmap-row"
                key={dow}
                style={{ gridTemplateColumns: `34px repeat(${weeks.length}, 1fr)` }}
              >
                {(row % 2 === 0) && <span className="dash-heatmap-dow">{calendar.weekday.format(new Date(2026, 0, 4 + dow))}</span>}
                {(row % 2 !== 0) && <span className="dash-heatmap-dow" />}
                {weeks.map((week, col) => {
                  const cell = week[row]
                  /* hover 拆分：多仓时按天取各仓提交数，只显示有提交的仓库 */
                  const dayRepos = cell
                    ? perRepo
                      .map((r) => ({
                        label: repoLabels?.[r.path] ?? r.name,
                        commits: r.daily[daily.findIndex((d) => d.day === cell.day)] ?? 0,
                      }))
                      .filter((r) => r.commits > 0)
                    : []
                  return (
                    <span
                      className={`dash-heatmap-cell l${cell.level}`}
                      key={`${dow}-${col}`}
                      onMouseEnter={(e) => {
                        const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
                        /* 视口坐标：格子中心底边，交给 Popover 做翻转/收边 */
                        setHover({
                          cell,
                          point: { x: rect.left + rect.width / 2, y: rect.bottom },
                          repos: dayRepos,
                        })
                      }}
                      onMouseLeave={() => setHover(null)}
                    />
                  )
                })}
              </div>
            ))}
            {/* 图例 */}
            <div className="dash-heatmap-legend">
              <span>{taskT('less')}</span>
              {[0, 1, 2, 3, 4].map((level) => (
                <span className={`dash-heatmap-cell l${level}`} key={level} />
              ))}
              <span>{taskT('more')}</span>
            </div>
          </div>
        </div>
      )}

      {/* hover 卡片：portal 到 body 顶层，不被仓库表格 / 面板遮挡；贴边自动翻转与收进窗口 */}
      <Popover
        open={hover !== null}
        point={hover?.point ?? null}
        autoWidth
        minWidth={170}
        maxWidth={320}
        estimatedHeight={hover && perRepo.length > 1 && hover.repos.length > 0 ? 60 + hover.repos.length * 18 : 60}
        className="dash-heatmap-tip-layer"
      >
        {hover && (
          <div className="dash-heatmap-tip" role="tooltip">
            <div className="dash-heatmap-tip-day">
              {hover.cell.day} {calendar.weekday.format(new Date(`${hover.cell.day}T00:00:00`))}
              {!hover.cell.point && (
                <em className="dash-heatmap-tip-out">
                  {hover.cell.day > todayKey ? taskT('future') : taskT('outsideRange')}
                </em>
              )}
            </div>
            {hover.cell.point ? (
              <div className="dash-heatmap-tip-num">
                {taskT('commitsCount', { count: hover.cell.point.commits })}
                {hover.cell.point.additions > 0 || hover.cell.point.deletions > 0 ? (
                  <span className="dash-heatmap-tip-delta">
                    <em className="is-add">+{hover.cell.point.additions}</em>
                    <em className="is-del">−{hover.cell.point.deletions}</em>
                  </span>
                ) : null}
              </div>
            ) : (
              <div className="dash-heatmap-tip-num is-zero">{taskT('noCommits')}</div>
            )}
            {/* 多仓拆分：项目绑了多个仓就显示（单仓项目的合计就是它本身，不重复）；
                每仓一行只列当日有提交的仓，跨仓时显示「项目 · 仓库」 */}
            {perRepo.length > 1 && hover.repos.length > 0 && (
              <div className="dash-heatmap-tip-repos">
                {hover.repos.map((r) => (
                  <span className="dash-heatmap-tip-repo" key={r.label}>
                    <em>{r.label}</em>
                    <b>{taskT('timesCount', { count: r.commits })}</b>
                  </span>
                ))}
              </div>
            )}
          </div>
        )}
      </Popover>
    </section>
  )
}
