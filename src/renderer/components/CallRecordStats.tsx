import { settingsT as t } from '../messages/settings'
import { useLocale } from '../use-locale'
import { useMemo } from 'react'
import type { CallStats } from '../../shared/activity'
import { StatCards } from './common/StatCard'
import { HomeTrendChart, type TrendDay, type TrendSeriesDef } from './HomeTrendChart'
import { ACTION_LABELS, DOMAIN_LABELS } from './CallRecordStats.labels'

interface Props {
  stats: CallStats | null
  /** cards = 只出 4 张指标卡（概况页），charts = 只出分布图（分析页），省略两者都出 */
  view?: 'cards' | 'charts'
  /** 曲线图的空态与读屏文案（如「最近 7 天」） */
  rangeLabel?: string
  /** day = X 轴按天；hour = X 轴按小时（「今天」视图） */
  granularity?: 'day' | 'hour'
}

/** 曲线配色沿用趋势图那三个 key（req / bug / ins 已有曲线、面积、点的样式） */
const PALETTE = ['req', 'bug', 'ins'] as const
/** 读取当前语言的显示标签；业务标识保持原值。 */
function getWeekdays() { return [t('sun'), t('mon'), t('tue'), t('wed'), t('thu'), t('fri'), t('sat')] }

const formatDuration = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`)

/** 按维度列全部项的次数（曲线只画前三，这里补齐其余）；项目表上方用 */
export function AllItems({ rows, labels }: {
  rows: Array<{ key: string; total: number }>
  labels: Record<string, string>
}) {
  if (rows.length === 0) return null
  return (
    <div className="calls-stat-items">
      {rows.map((row) => (
        <span className="calls-stat-item" key={row.key}>
          <span>{labels[row.key] ?? row.key}</span>
          <em>{row.total}</em>
        </span>
      ))}
    </div>
  )
}

/**
 * 调用统计：4 个指标 + 按领域 / 按动作两张分布。
 * 数据来自预聚合的日统计表，筛选器与列表共用；清理明细不影响这里的数字。
 */
/**
 * 把「日 × 维度」的统计压成趋势图数据。
 * 取每个维度按总量前 3 名各画一条线，其余并成「其他」，最多四条线（配色只有三档，其他用中性色）。
 */
interface DimRow { key: string; total: number; domain?: string; action?: string }

function toTrendDays(
  rows: DimRow[],
  dimension: 'domain' | 'action',
  labels: Record<string, string>,
): { days: TrendDay[]; series: TrendSeriesDef[] } {
  if (rows.length === 0) return { days: [], series: [] }
  /* 各维度总量排名，取前 3 */
  const totals = new Map<string, number>()
  for (const row of rows) {
    const name = String(row[dimension] ?? '')
    if (!name) continue
    totals.set(name, (totals.get(name) ?? 0) + row.total)
  }
  const top = [...totals.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([name]) => name)
  const series: TrendSeriesDef[] = top.map((name, index) => ({ key: PALETTE[index], label: labels[name] ?? name }))

  /* 按天汇总：只累加进前 3，其余丢弃（曲线只展示主要来源） */
  const byDay = new Map<string, TrendDay>()
  for (const row of rows) {
    const name = String(row[dimension] ?? '')
    const index = top.indexOf(name)
    if (index < 0) continue
    const day = byDay.get(row.key) ?? (() => {
      /* key 可能是「YYYY-MM-DD」（按天）或「YYYY-MM-DD HH」（按小时） */
      const [datePart, hourPart] = row.key.split(' ')
      const date = new Date(`${datePart}T00:00:00`)
      const hourly = hourPart !== undefined
      const entry: TrendDay = {
        key: row.key,
        label: hourly ? `${hourPart}:00` : `${date.getMonth() + 1}/${date.getDate()}`,
        weekday: hourly ? t('hourLabel', { hour: hourPart }) : getWeekdays()[date.getDay()],
      }
      for (const item of PALETTE) entry[item] = 0
      byDay.set(row.key, entry)
      return entry
    })()
    const key = PALETTE[index]
    day[key] = (Number(day[key]) || 0) + row.total
  }
  const days = [...byDay.values()].sort((a, b) => a.key.localeCompare(b.key))
  /* 按小时视图：把没有调用的小时补 0，X 轴才是完整的 0-23 点 */
  if (days.length > 0 && days[0].key.includes(' ')) {
    const datePart = days[0].key.split(' ')[0]
    for (let hour = 0; hour < 24; hour += 1) {
      const key = `${datePart} ${String(hour).padStart(2, '0')}`
      if (byDay.has(key)) continue
      const entry: TrendDay = { key, label: `${String(hour).padStart(2, '0')}:00`, weekday: t('hourLabel', { hour: String(hour).padStart(2, '0') }) }
      for (const item of PALETTE) entry[item] = 0
      days.push(entry)
    }
    days.sort((a, b) => a.key.localeCompare(b.key))
  }
  return { days, series }
}

export function CallRecordStats({ stats, view, rangeLabel = t('selectedTimeRange') }: Props) {
  // 语言参与趋势标签缓存，切换时只重算展示数据，不重新读取统计。
  const locale = useLocale()
  const domainTrend = useMemo(
    () => (stats ? toTrendDays(stats.byDayDomain ?? [], 'domain', DOMAIN_LABELS) : { days: [], series: [] }),
    [stats, locale],
  )
  const actionTrend = useMemo(
    () => (stats ? toTrendDays(stats.byDayAction ?? [], 'action', ACTION_LABELS) : { days: [], series: [] }),
    [stats, locale],
  )
  if (!stats) return null
  const successRate = stats.total > 0 ? Math.round((stats.ok / stats.total) * 1000) / 10 : 0
  const avgDuration = stats.total > 0 ? stats.durationMs / stats.total : 0
  const showCards = view !== 'charts'
  const showCharts = view !== 'cards'
  return (
    <div className={`calls-stats${view ? ` is-${view}` : ''}`}>
      {showCards && (
        <StatCards className="stat-cards--4" ariaLabel={t('callStatistics')} items={[
          {
            key: 'total', label: t('totalCalls'), value: String(stats.total),
            sub: t('succeeded2', { ok: stats.ok, failed: stats.failed > 0 ? t('failed2', { count: stats.failed }) : '', partial: stats.partial > 0 ? t('partial', { count: stats.partial }) : '' }),
          },
          {
            key: 'rate', label: t('successRate'),
            value: stats.total > 0 ? `${successRate}%` : '—',
            tone: successRate < 90 && stats.total > 0 ? 'warn' : undefined,
            sub: t('failedAndPartialCallsCountAsUnsuccessful'),
          },
          {
            key: 'avg', label: t('averageDuration'),
            value: stats.total > 0 ? formatDuration(avgDuration) : '—',
            sub: t('fromStartToFinish'),
          },
          { key: 'clients', label: t('activeCredentials'), value: String(stats.clients), sub: t('excludesDesktop') },
        ]} />
      )}
      {showCharts && (
        <div className="calls-stat-charts">
          <div className="calls-stat-chart">
            <div className="calls-stat-chart-title">{t('byDomain')}</div>
            <div className="calls-stat-plot">
              <HomeTrendChart
                days={domainTrend.days}
                series={domainTrend.series}
                noun={t('calls')}
                rangeLabel={rangeLabel}
                emptyHint={t('noCallRecordsInTheSelectedTimeRange')}
              />
            </div>
          </div>
          <div className="calls-stat-chart">
            <div className="calls-stat-chart-title">{t('byAction')}</div>
            <div className="calls-stat-plot">
              <HomeTrendChart
                days={actionTrend.days}
                series={actionTrend.series}
                noun={t('calls')}
                rangeLabel={rangeLabel}
                emptyHint={t('noCallRecordsInTheSelectedTimeRange')}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
