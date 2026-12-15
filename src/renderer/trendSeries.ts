/**
 * 项目概况趋势图的数据装配：把若干组时间戳按时间窗聚合成曲线点。
 * 新增趋势传创建时间，完成趋势传完成时间；序列名由调用方定，这里不假设有哪几条。
 * 7 / 14 / 30 天按日，90 天按周（13 个点，最旧一周不足 7 天按实际天数算），
 * 独立成纯函数便于用固定 now 做边界验证，主组件只负责渲染。
 */
import type { TrendDay } from './components/HomeTrendChart'

import { shellT } from './messages/shell'

export interface TrendSeriesInput {
  /** 各序列的时间戳；key 同时用作 TrendDay 上的字段名与 CSS 类名 */
  series: Record<string, Array<string | undefined>>
  /** 时间窗天数：7 / 14 / 30 / 90（其他值按非法输入回退到 14） */
  windowDays: number
  /** 计算基准（测试可注入固定时间） */
  now?: number
}

export interface TrendSeries {
  trend: TrendDay[]
  /** KPI 卡片近 7 天迷你柱：固定取近 7 天，不跟随图表时间窗 */
  spark7: Record<string, number[]>
}

const dayKeyOf = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`

function countByDay(times: Array<string | undefined>): Map<string, number> {
  const counts = new Map<string, number>()
  for (const iso of times) {
    if (!iso) continue
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) continue
    const key = dayKeyOf(d)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return counts
}

export function buildTrendSeries({ series, windowDays, now = Date.now() }: TrendSeriesInput): TrendSeries {
  const keys = Object.keys(series)
  const byDay: Record<string, Map<string, number>> = {}
  for (const key of keys) byDay[key] = countByDay(series[key])

  const spanDays = [7, 14, 30, 90].includes(windowDays) ? windowDays : 14
  /* 90 天点位太密：按 7 天合并 */
  const bucketSize = spanDays > 30 ? 7 : 1
  const dayFromToday = (offset: number) => {
    const d = new Date(now)
    d.setDate(d.getDate() - offset)
    return d
  }

  const trend: TrendDay[] = []
  // 各语言共用当地日期分桶，仅周标题和星期标签随偏好变化。
  const weekdays = shellT('weekdays').split(' ')
  for (let index = Math.ceil(spanDays / bucketSize) - 1; index >= 0; index -= 1) {
    const newestOffset = index * bucketSize
    const oldestOffset = Math.min(newestOffset + bucketSize - 1, spanDays - 1)
    /* 先把各序列累加成 0，再逐天加； TrendDay 的其他字段最后补 */
    const point: TrendDay = { key: '', label: '', weekday: '' }
    for (const name of keys) point[name] = 0
    for (let offset = newestOffset; offset <= oldestOffset; offset += 1) {
      const key = dayKeyOf(dayFromToday(offset))
      for (const name of keys) point[name] = (point[name] as number) + (byDay[name].get(key) ?? 0)
    }
    const oldest = dayFromToday(oldestOffset)
    point.key = bucketSize === 1 ? dayKeyOf(oldest) : `w-${dayKeyOf(oldest)}`
    point.label = `${oldest.getMonth() + 1}/${oldest.getDate()}`
    point.weekday = bucketSize === 1 ? shellT('weekday', { day: weekdays[oldest.getDay()] }) : shellT('weekTotal')
    trend.push(point)
  }

  const spark7: Record<string, number[]> = {}
  for (const name of keys) spark7[name] = []
  for (let offset = 6; offset >= 0; offset -= 1) {
    const key = dayKeyOf(dayFromToday(offset))
    for (const name of keys) spark7[name].push(byDay[name].get(key) ?? 0)
  }

  return { trend, spark7 }
}
