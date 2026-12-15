import { t } from '../messages/dashboard'
import { getLocale } from '../i18n'
import { useLocale } from '../use-locale'
/**
 * 项目概况：趋势面积曲线（时间窗由外部切换，长区间按周聚合）。
 * 若干条曲线 + 曲线下渐变面积 + 空心数据点 + 悬停读数；新增 / 完成趋势与代码趋势共用。
 * 纯 SVG 手绘：尺寸跟随容器，Y 轴取整数刻度，曲线用单调三次插值（不过冲、不画到负值）。
 * 序列可用 axis 指定右轴（量纲不同的第二条线），面积只画左轴序列。
 * 曲线颜色靠 series key 对应的类名（req / bug / ins / commits / additions / deletions）
 * 绑到 CSS 变量，新 key 要补样式。
 */
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { PointerEvent as ReactPointerEvent } from 'react'

export interface TrendDay {
  /** 稳定 key：本地年月日，避免跨年同月日串数据 */
  key: string
  /** X 轴刻度：月/日 */
  label: string
  /** 悬浮提示用：周几 */
  weekday: string
  /** 各序列当天的计数，key 与 series 对应 */
  [series: string]: number | string
}

export interface TrendSeriesDef {
  key: string
  label: string
  /**
   * 归哪个 Y 轴，缺省 left。量纲不同的序列（代码行 vs 提交次数）放右轴，
   * 否则几千行会把几十次提交压平在基线附近。
   */
  axis?: 'left' | 'right'
  /** 读数单位：悬浮框与读屏朗读用 */
  unit?: string
}

/** 新增趋势的三条线；完成趋势只有需求与 BUG，由调用方自己传 */
export const TREND_SERIES_CREATED: readonly TrendSeriesDef[] = [
  { key: 'req', get label() { return t('requirements') } },
  { key: 'bug', get label() { return t('bugs') } },
  { key: 'ins', get label() { return t('inspirations') } },
]

/** 面板被拉高时的最小绘图高度；实际高度由容器决定（见 .dash-chart flex:1） */
const MIN_CHART_HEIGHT = 150
const MARGIN = { top: 10, right: 16, bottom: 24, left: 38 }
/** 命中区左右各外扩，补上点位于边缘时的手感 */
const HIT_PAD = 10
/** 有右轴序列时右侧要多留出刻度数字的宽度 */
const RIGHT_AXIS_PAD = 44
/** 曲线下渐变面积：贴着曲线处最浓，落到底部消失（浓度按主题在 CSS 里调，按各自面积 bbox 计算） */
const AREA_STOPS = ['0%', '55%', '100%'] as const

/** 时间窗内各序列合计（图例与 aria 文案共用）；不传 keys 按新增趋势的三个算 */
export function trendTotals(days: TrendDay[], keys?: readonly string[]): Record<string, number> {
  const list = keys ?? TREND_SERIES_CREATED.map((series) => series.key)
  const out: Record<string, number> = {}
  for (const key of list) out[key] = days.reduce((sum, day) => sum + (Number(day[key]) || 0), 0)
  return out
}

/** 一组序列在时间窗内的单日峰值：左右轴各自算刻度上界 */
function peakOf(days: TrendDay[], list: readonly TrendSeriesDef[]): number {
  return days.reduce(
    (peak, day) => list.reduce((p, item) => Math.max(p, Number(day[item.key]) || 0), peak),
    0,
  )
}

/**
 * Y 轴上界与整数刻度：取「刻度段数 ≤ 4」的最小整步长。
 * 步长按 1 / 2 / 2.5 / 5 / 10 的十进制档位算，不写死上限——
 * 代码行数会到几千上万，固定候选表末尾会让右轴变成 0 到 7000 每 1000 一格。
 */
function yScale(max: number): { top: number; ticks: number[] } {
  const target = Math.max(1, max)
  const rough = target / 4
  const magnitude = 10 ** Math.floor(Math.log10(rough))
  let step = magnitude
  for (const factor of [1, 2, 2.5, 5, 10]) {
    step = magnitude * factor
    if (step >= rough) break
  }
  /* 计数类数据不出小数刻度 */
  step = Math.max(1, Math.round(step))
  const top = step * Math.max(1, Math.ceil(max / step))
  const ticks: number[] = []
  for (let value = 0; value <= top; value += step) ticks.push(value)
  return { top, ticks }
}

const round = (value: number) => Math.round(value * 100) / 100

/**
 * 单调三次曲线（Fritsch–Carlson）：曲线经过每个数据点，
 * 且相邻点之间不越过两端的值 —— 计数类数据不会画出「负新增」的假波动。
 */
function monotonePath(points: Array<[number, number]>): string {
  if (points.length === 0) return ''
  if (points.length === 1) return `M ${round(points[0][0])} ${round(points[0][1])}`
  const count = points.length
  const dx: number[] = []
  const slope: number[] = []
  for (let i = 0; i < count - 1; i += 1) {
    dx[i] = points[i + 1][0] - points[i][0]
    slope[i] = dx[i] === 0 ? 0 : (points[i + 1][1] - points[i][1]) / dx[i]
  }
  const tangent: number[] = [slope[0]]
  for (let i = 1; i < count - 1; i += 1) {
    if (slope[i - 1] * slope[i] <= 0) tangent[i] = 0
    else {
      const w1 = 2 * dx[i] + dx[i - 1]
      const w2 = dx[i] + 2 * dx[i - 1]
      tangent[i] = (w1 + w2) / (w1 / slope[i - 1] + w2 / slope[i])
    }
  }
  tangent[count - 1] = slope[count - 2]

  let path = `M ${round(points[0][0])} ${round(points[0][1])}`
  for (let i = 0; i < count - 1; i += 1) {
    const c1x = points[i][0] + dx[i] / 3
    const c1y = points[i][1] + (tangent[i] * dx[i]) / 3
    const c2x = points[i + 1][0] - dx[i] / 3
    const c2y = points[i + 1][1] - (tangent[i + 1] * dx[i]) / 3
    path += ` C ${round(c1x)} ${round(c1y)}, ${round(c2x)} ${round(c2y)}, ${round(points[i + 1][0])} ${round(points[i + 1][1])}`
  }
  return path
}

/** 曲线闭合到底线：与曲线同一条描边，保证面积贴边不露缝 */
function areaPath(points: Array<[number, number]>, baseline: number): string {
  if (points.length === 0) return ''
  const first = points[0][0]
  const last = points[points.length - 1][0]
  return `${monotonePath(points)} L ${round(last)} ${round(baseline)} L ${round(first)} ${round(baseline)} Z`
}

export interface HomeTrendChartProps {
  days: TrendDay[]
  /** 画哪几条线；省略为新增趋势的三条 */
  series?: readonly TrendSeriesDef[]
  /** 这张图在量什么：空态、读屏与悬浮都用它组句 */
  noun?: string
  /** 空态下的引导语 */
  emptyHint?: string
  /** 时间窗文案（空态与读屏提示）：如「最近 30 天」 */
  rangeLabel?: string
  /** 长区间按周聚合：读屏文案补充「按周汇总」 */
  weekly?: boolean
  /** 被关掉的序列 key：不画线、不算刻度、不进悬浮框；图例里置灰 */
  hiddenKeys?: readonly string[]
  /** 点图例：传入被点序列的 key，由调用方决定开还是关 */
  onToggleKey?: (key: string) => void
}

export function HomeTrendChart({
  days: sourceDays, series: sourceSeries = TREND_SERIES_CREATED, noun = t('created'),
  emptyHint = t('createdTrendHint'),
  rangeLabel = t('last14Days'), weekly = false,
  hiddenKeys = [], onToggleKey,
}: HomeTrendChartProps) {
  /** 仅重算展示日期和固定图例，保留原始序列键、数据和外部自定义名称。 */
  const locale = useLocale()
  const series = useMemo(() => sourceSeries.map((item) => ({
    ...item,
    label: item.label === '需求' ? t('requirements') : item.label === '灵感' ? t('inspirations')
      : item.label === '提交' ? t('commits') : item.label === '新增' ? t('additions')
        : item.label === '删除' ? t('deletions') : item.label,
    unit: item.unit === '次' ? t('times') : item.unit === '行' ? t('lines') : item.unit,
  })), [sourceSeries, locale])
  const days = useMemo(() => {
    /** 每批日期复用格式化器，避免长区间为每个点重复创建 Intl 实例。 */
    const dateFormat = new Intl.DateTimeFormat(locale, { month: 'numeric', day: 'numeric' })
    const weekdayFormat = new Intl.DateTimeFormat(locale, { weekday: 'short' })
    return sourceDays.map((item) => {
      /** 只解析已知日期键；小时点、自定义轴标签沿用原值。 */
      if (!/^\d{4}-\d{2}-\d{2}$/.test(item.key)) return item
      const date = new Date(`${item.key}T00:00:00`)
      if (!Number.isFinite(date.getTime())) return item
      return { ...item, label: dateFormat.format(date), weekday: weekdayFormat.format(date) }
    })
  }, [sourceDays, locale])
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(0)
  const [height, setHeight] = useState(0)
  const [hover, setHover] = useState<number | null>(null)
  /* 渐变 id 必须全页唯一：项目概况与窗口重挂载时同 id 会互相抢色 */
  const gradientId = `trend-area-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`

  /* 跟随容器尺寸重算几何：拉伸 viewBox 会把文字和圆点一起拉变形 */
  useEffect(() => {
    const element = wrapRef.current
    if (!element) return
    const measure = () => {
      const rect = element.getBoundingClientRect()
      setWidth(Math.round(rect.width))
      setHeight(Math.round(rect.height))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const count = days.length
  /* 图例合计始终算全部序列（关掉线不影响「共多少条」）；刻度、空态与画线只看没关的 */
  const seriesKeys = useMemo(() => series.map((item) => item.key), [series])
  const totals = useMemo(() => trendTotals(days, seriesKeys), [days, seriesKeys])
  const visible = useMemo(() => series.filter((item) => !hiddenKeys.includes(item.key)), [series, hiddenKeys])
  const visibleKeys = useMemo(() => visible.map((item) => item.key), [visible])
  /* 左右轴各自取值域：右轴只在确实有序列时才占宽度 */
  const leftSeries = visible.filter((item) => (item.axis ?? 'left') !== 'right')
  const rightSeries = visible.filter((item) => item.axis === 'right')
  const leftScale = yScale(peakOf(days, leftSeries))
  const rightScale = yScale(peakOf(days, rightSeries))
  const empty = visibleKeys.every((key) => totals[key] === 0)

  const chartHeight = Math.max(MIN_CHART_HEIGHT, height)
  const rightPad = rightSeries.length > 0 ? RIGHT_AXIS_PAD : MARGIN.right
  const plotWidth = Math.max(1, width - MARGIN.left - rightPad)
  const plotHeight = chartHeight - MARGIN.top - MARGIN.bottom
  const baseline = MARGIN.top + plotHeight
  const xAt = (index: number) => (
    count <= 1 ? MARGIN.left + plotWidth / 2 : MARGIN.left + (plotWidth * index) / (count - 1)
  )
  const yAt = (value: number, axis: 'left' | 'right' = 'left') => (
    baseline - (Math.max(0, value) / (axis === 'right' ? rightScale.top : leftScale.top)) * plotHeight
  )
  /* 网格跟随左轴；左轴序列全关掉时改用右轴刻度，免得网格和读数脱节 */
  const gridAxis: 'left' | 'right' = leftSeries.length > 0 || rightSeries.length === 0 ? 'left' : 'right'
  const gridScale = gridAxis === 'right' ? rightScale : leftScale
  /** 窄窗口时隔几个点标一次日期，保证日期不叠字；始终保留最后一天（今天） */
  const spacing = count > 1 ? plotWidth / (count - 1) : plotWidth
  const labelStride = Math.max(1, Math.ceil(46 / Math.max(1, spacing)))
  const hasLabel = (index: number) => labelStride === 1 || (count - 1 - index) % labelStride === 0
  const activeSeries = visible.filter((item) => days.some((day) => (Number(day[item.key]) || 0) > 0))
  /* 面积只给左轴序列：两组量纲的面积叠在一起会糊成一片 */
  const areaSeries = activeSeries.filter((item) => (item.axis ?? 'left') !== 'right')
  const hoverDay = hover !== null ? days[hover] : undefined
  /* 30 天这种密点位收小圆点，避免点连成串；悬浮点始终比常态大一圈 */
  const dotRadius = count > 18 ? 2.4 : 3.2
  const focusRadius = dotRadius + 1.4
  const rangeText = `${rangeLabel}${weekly ? t('weeklySuffix') : ''}`

  const pointerToIndex = (event: ReactPointerEvent<SVGRectElement>) => {
    if (count === 0) return null
    const rect = event.currentTarget.getBoundingClientRect()
    const local = event.clientX - rect.left - HIT_PAD
    const ratio = Math.min(1, Math.max(0, local / plotWidth))
    return Math.round(ratio * (count - 1))
  }

  return (
    <div className="dash-chart">
      <div className="dash-chart-plot" ref={wrapRef}>
      {empty ? (
        <div className="dash-chart-empty" style={{ height: chartHeight }}>
          <img className="dash-chart-empty-art" src="./branding/empty-state.png" alt="" draggable={false} />
          <span>{t('chartEmpty', { range: rangeLabel, noun })}</span>
          <em>{emptyHint}</em>
        </div>
      ) : width > 0 && (
        <svg
          className="dash-chart-svg"
          width={width}
          height={chartHeight}
          viewBox={`0 0 ${width} ${chartHeight}`}
          role="img"
          aria-label={t('chartSummary', { range: rangeText, noun, summary: visible.map((item) => `${item.label} ${totals[item.key].toLocaleString(locale)} ${item.unit ?? t('entries')}`).join(', ') })}
        >
          {/* 渐变面积：每个序列一条自上而下淡出的填充（颜色留在 CSS，主题切换不用改这里） */}
          <defs>
            {areaSeries.map((series) => (
              <linearGradient
                id={`${gradientId}-${series.key}`}
                key={`area-${series.key}`}
                x1="0"
                y1="0"
                x2="0"
                y2="1"
              >
                {AREA_STOPS.map((offset, index) => (
                  <stop
                    key={offset}
                    offset={offset}
                    className={`dash-chart-area-stop ${series.key} s${index}`}
                  />
                ))}
              </linearGradient>
            ))}
          </defs>

          {/* 网格：只有淡横线与日期对齐的竖线，不画坐标轴线与刻度短线 */}
          {gridScale.ticks.map((tick) => (
            <line
              key={`y-${tick}`}
              className="dash-chart-grid"
              x1={MARGIN.left}
              x2={width - rightPad}
              y1={yAt(tick, gridAxis)}
              y2={yAt(tick, gridAxis)}
            />
          ))}
          {days.map((day, index) => (
            hasLabel(index) && index > 0 && index < count - 1 ? (
              <line
                key={`v-${day.key}`}
                className="dash-chart-vgrid"
                x1={xAt(index)}
                x2={xAt(index)}
                y1={MARGIN.top}
                y2={baseline}
              />
            ) : null
          ))}
          {leftSeries.length > 0 && leftScale.ticks.map((tick) => (
            <text
              key={`tick-${tick}`}
              className="dash-chart-axis"
              x={MARGIN.left - 10}
              y={yAt(tick)}
              textAnchor="end"
              dominantBaseline="middle"
            >{tick}</text>
          ))}
          {/* 右轴刻度：量纲与左轴不同，单独标注，不参与网格 */}
          {rightSeries.length > 0 && rightScale.ticks.map((tick) => (
            <text
              key={`rtick-${tick}`}
              className="dash-chart-axis"
              x={width - rightPad + 12}
              y={yAt(tick, 'right')}
              textAnchor="start"
              dominantBaseline="middle"
            >{tick}</text>
          ))}
          {days.map((day, index) => (hasLabel(index) ? (
            <text
              key={`x-${day.key}`}
              className="dash-chart-axis"
              x={xAt(index)}
              y={baseline + 18}
              textAnchor="middle"
            >{day.label}</text>
          ) : null))}

          {/* 悬浮竖线：先画在曲线下面，避免压住读数点 */}
          {hover !== null && (
            <line
              className="dash-chart-guide"
              x1={xAt(hover)}
              x2={xAt(hover)}
              y1={MARGIN.top}
              y2={baseline}
            />
          )}

          {/* 先铺所有面积，再画曲线与数据点：后画的面积不会盖住前一条曲线 */}
          {areaSeries.map((series) => (
            <path
              key={`fill-${series.key}`}
              className={`dash-chart-area ${series.key}`}
              fill={`url(#${gradientId}-${series.key})`}
              d={areaPath(days.map((day, index) => [xAt(index), yAt(Number(day[series.key]) || 0)] as [number, number]), baseline)}
            />
          ))}
          {/* 各序列曲线 + 数据点：全 0 的序列不画线，避免都贴基线时互相遮住 */}
          {activeSeries.map((series) => {
            const axis = series.axis ?? 'left'
            return (
              <g className={`dash-chart-series ${series.key}`} key={series.key}>
                <path
                  className="dash-chart-line"
                  d={monotonePath(days.map((day, index) => [xAt(index), yAt(Number(day[series.key]) || 0, axis)]))}
                />
                {days.map((day, index) => {
                  const focused = hover === index
                  /* 0 值不画点：少一层贴基线的彩点噪点，读数交给悬浮提示 */
                  if (!focused && (Number(day[series.key]) || 0) === 0) return null
                  return (
                    <circle
                      key={`${series.key}-${day.key}`}
                      className={`dash-chart-dot${focused ? ' is-focus' : ''}`}
                      cx={xAt(index)}
                      cy={yAt(Number(day[series.key]) || 0, axis)}
                      r={focused ? focusRadius : dotRadius}
                    />
                  )
                })}
              </g>
            )
          })}

          {/* 命中区盖在最上层：指针移动只改 hover，不做坐标点击 */}
          <rect
            className="dash-chart-hit"
            x={MARGIN.left - HIT_PAD}
            y={MARGIN.top}
            width={plotWidth + HIT_PAD * 2}
            height={plotHeight}
            fill="transparent"
            onPointerMove={(event) => setHover(pointerToIndex(event))}
            onPointerLeave={() => setHover(null)}
          />
        </svg>
      )}

      {hover !== null && hoverDay && (
        <div
          className={`dash-chart-tip${hover > (count - 1) / 2 ? ' is-left' : ' is-right'}`}
          style={{ left: xAt(hover), top: MARGIN.top }}
        >
          <div className="dash-chart-tip-date">
            {hoverDay.label}<span>{hoverDay.weekday}</span>
          </div>
          {visible.map((item) => (
            <div className={`dash-chart-tip-row${(Number(hoverDay[item.key]) || 0) === 0 ? ' is-zero' : ''}`} key={item.key}>
              <i className={item.key} />
              <span>{item.label}</span>
              <b>
                {(Number(hoverDay[item.key]) || 0).toLocaleString(getLocale())}
                {item.unit && <em className="dash-chart-tip-unit">{item.unit}</em>}
              </b>
            </div>
          ))}
        </div>
      )}
      </div>

      {/* 图例在曲线下方：点一下关掉这条线，再点恢复；至少留一条，全关掉就没图了 */}
      <div className="dash-chart-legend" role="group" aria-label={t('chartLegend', { p0: noun })}>
        {series.map((item) => {
          const off = hiddenKeys.includes(item.key)
          /* 最后一条开着的不能再关：全关掉图就空了 */
          const disabled = !off && visibleKeys.length === 1
          return (
            <button
              type="button"
              key={item.key}
              className={`dash-chart-legend-item${off ? ' is-off' : ''}`}
              aria-pressed={!off}
              disabled={disabled}
              title={off ? t('showSeries', { p0: item.label }) : t('hideSeries', { p0: item.label })}
              onClick={() => onToggleKey?.(item.key)}
            >
              <i className={item.key} />
              {item.label}
              <em title={item.unit ? `${totals[item.key]} ${item.unit}` : undefined}>
                {totals[item.key].toLocaleString(getLocale())}
              </em>
            </button>
          )
        })}
      </div>
    </div>
  )
}
