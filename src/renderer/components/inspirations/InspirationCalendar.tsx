import { formatIdeaDate, ideaMonthLabel, ideasT as t } from '../../messages/ideas'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Popover } from '../common/Popover'

/** YYYY-MM-DD（本地时区） */
const dateKeyOf = (iso?: string | null): string => {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

/** 读取当前语言的显示标签；业务标识保持原值。 */
function getWeekHead() { return [t('sun'), t('mon'), t('tue'), t('wed'), t('thu'), t('fri'), t('sat')] }

interface CalendarDay {
  /** YYYY-MM-DD */
  key: string
  label: number
  count: number
  isCurrentMonth: boolean
  isToday: boolean
  isSelected: boolean
}

/**
 * 月份网格：前后用邻月日期补齐成整周，按每周 7 个切成行。
 * 纯函数，无依赖，保证每行恰好 7 个格子。
 */
function buildWeeks(
  year: number, month: number, counts: Record<string, number>,
  todayKey: string, selectedDate: string | null,
): CalendarDay[][] {
  const monthKey = `${year}-${String(month + 1).padStart(2, '0')}`
  const days: CalendarDay[] = []

  const makeDay = (year2: number, month2: number, day2: number): CalendarDay => {
    const key = `${year2}-${String(month2 + 1).padStart(2, '0')}-${String(day2).padStart(2, '0')}`
    return {
      key,
      label: day2,
      count: counts[key] ?? 0,
      isCurrentMonth: `${year2}-${String(month2 + 1).padStart(2, '0')}` === monthKey,
      isToday: key === todayKey,
      isSelected: key === selectedDate,
    }
  }

  const lead = new Date(year, month, 1).getDay() // 周日开头
  const daysInMonth = new Date(year, month + 1, 0).getDate()

  const prevMonth = month === 0 ? 11 : month - 1
  const prevYear = month === 0 ? year - 1 : year
  const prevDays = new Date(year, month, 0).getDate()
  for (let i = lead - 1; i >= 0; i--) days.push(makeDay(prevYear, prevMonth, prevDays - i))

  for (let day = 1; day <= daysInMonth; day++) days.push(makeDay(year, month, day))

  const nextMonth = month === 11 ? 0 : month + 1
  const nextYear = month === 11 ? year + 1 : year
  const trailing = (7 - (days.length % 7)) % 7
  for (let day = 1; day <= trailing; day++) days.push(makeDay(nextYear, nextMonth, day))

  // 恰好整周：切成行
  const weeks: CalendarDay[][] = []
  for (let i = 0; i < days.length; i += 7) weeks.push(days.slice(i, i + 7))
  return weeks
}

/** 当月最大密度，下限 1（memos calculateMaxCount 同款） */
const calculateMaxCount = (counts: Record<string, number>): number =>
  Math.max(1, ...Object.values(counts))

/** 0 = 无灵感；1–4 = 计数占峰值比例的四档热力（GitHub 热力图风格） */
const activityLevelOf = (count: number, maxCount: number): 0 | 1 | 2 | 3 | 4 => {
  if (count <= 0) return 0
  const ratio = count / maxCount
  if (ratio > 0.75) return 4
  if (ratio > 0.5) return 3
  if (ratio > 0.25) return 2
  return 1
}

/** chip 状态优先级（memos getFillClass）：跨月淡字 → 选中实心 → 今天描边 → 热力 → 空日退隐 */
const stateOf = (day: CalendarDay, maxCount: number): string => {
  if (!day.isCurrentMonth) return 'ical-outside'
  if (day.isSelected) return 'ical-selected'
  if (day.isToday) return 'ical-today'
  const level = activityLevelOf(day.count, maxCount)
  return level === 0 ? 'ical-empty' : `ical-heat-${level}`
}

/**
 * 灵感月历（交互对齐 memos 紧凑月历）：
 * - flex 行模型：每周一行、每行恰好 7 个等分格子，结构上不可能错行或溢出
 * - 热力密度 4 级淡染、今天描边、选中实心、Today 三态按钮
 */
export function InspirationCalendar({
  counts, selectedDate, onSelectDate,
}: {
  /** YYYY-MM-DD → 当日灵感数（由外层统计） */
  counts: Record<string, number>
  /** 当前选中日期（null = 未选） */
  selectedDate: string | null
  onSelectDate: (date: string | null) => void
}) {
  const now = new Date()
  const todayKey = dateKeyOf(now.toISOString())
  /* 初始视图：已选日期直接落在所选月份（版本/测试包抽屉改旧日期不用手翻月），否则今天。
   * 抽屉里的日历在 Popover 关闭时整体卸载，每次打开都会重新走这个初始化。 */
  const [view, setView] = useState(() => {
    if (selectedDate) {
      const year = Number(selectedDate.slice(0, 4))
      const month = Number(selectedDate.slice(5, 7)) - 1
      if (Number.isInteger(year) && month >= 0 && month <= 11) return { year, month }
    }
    return { year: now.getFullYear(), month: now.getMonth() }
  })

  const weeks = useMemo(
    () => buildWeeks(view.year, view.month, counts, todayKey, selectedDate),
    [view.year, view.month, counts, todayKey, selectedDate],
  )
  const maxCount = useMemo(() => calculateMaxCount(counts), [counts])

  const viewMonthKey = `${view.year}-${String(view.month + 1).padStart(2, '0')}`
  const todayMonthKey = todayKey.slice(0, 7)
  const todaySelected = selectedDate === todayKey

  const shiftMonth = (delta: number) => {
    const next = new Date(view.year, view.month + delta, 1)
    setView({ year: next.getFullYear(), month: next.getMonth() })
  }

  /** Today 三态（memos getTodayPath 语义）：跨月回当月 → 当月选中今天 → 再按取消 */
  const goToday = () => {
    if (viewMonthKey !== todayMonthKey) {
      setView({ year: now.getFullYear(), month: now.getMonth() })
      return
    }
    onSelectDate(todaySelected ? null : todayKey)
  }

  const tooltipOf = (day: CalendarDay): string =>
    day.count > 0 ? t('ideas', { count: day.count, date: formatIdeaDate(day.key) }) : day.key

  /* ── 年 / 月下拉 ── */
  const [yearOpen, setYearOpen] = useState(false)
  const [monthOpen, setMonthOpen] = useState(false)
  const yearBtnRef = useRef<HTMLButtonElement>(null)
  const monthBtnRef = useRef<HTMLButtonElement>(null)
  const yearListRef = useRef<HTMLDivElement>(null)

  const yearOptions = useMemo(() => {
    const list: Array<{ year: number; count: number }> = []
    for (let y = now.getFullYear() - 6; y <= now.getFullYear() + 6; y++) {
      const prefix = `${y}-`
      let count = 0
      for (const [key, n] of Object.entries(counts)) if (key.startsWith(prefix)) count += n
      list.push({ year: y, count })
    }
    return list
  }, [counts, now])

  const monthOptions = useMemo(() => {
    const list: Array<{ month: number; count: number }> = []
    for (let m = 0; m < 12; m++) {
      const prefix = `${view.year}-${String(m + 1).padStart(2, '0')}`
      let count = 0
      for (const [key, n] of Object.entries(counts)) if (key.startsWith(prefix)) count += n
      list.push({ month: m, count })
    }
    return list
  }, [counts, view.year])

  /* 打开年份下拉时滚动到当前选中年 */
  useEffect(() => {
    if (!yearOpen) return
    const t = window.setTimeout(() => {
      yearListRef.current
        ?.querySelector('.ical-dd-item.active')
        ?.scrollIntoView({ block: 'center' })
    }, 60)
    return () => window.clearTimeout(t)
  }, [yearOpen])

  const pickYear = (y: number) => {
    setView({ year: y, month: view.month })
    setYearOpen(false)
  }
  const pickMonth = (m: number) => {
    setView({ year: view.year, month: m })
    setMonthOpen(false)
  }

  return (
    <div className="ical" role="group" aria-label={t('ideaCalendar', { year: view.year, month: view.month + 1 })}>
      <div className="ical-head">
        <div className="ical-dd-group">
          <button
            ref={yearBtnRef}
            className={`ical-dd${yearOpen ? ' open' : ''}`}
            onClick={() => { setYearOpen(v => !v); setMonthOpen(false) }}
          >
            {t('calendarYear', { year: view.year })}<span className="ical-caret" />
          </button>
          <button
            ref={monthBtnRef}
            className={`ical-dd${monthOpen ? ' open' : ''}`}
            onClick={() => { setMonthOpen(v => !v); setYearOpen(false) }}
          >
            {ideaMonthLabel(view.month + 1)}<span className="ical-caret" />
          </button>
        </div>
        <span className="ical-nav">
          <button title={t('previousMonth')} onClick={() => shiftMonth(-1)}>
            <span className="ical-nav-icon" />
          </button>
          <button title={t('nextMonth')} onClick={() => shiftMonth(1)}>
            <span className="ical-nav-icon flip" />
          </button>
          <button
            className={todaySelected ? 'active' : ''}
            title={t('today')}
            onClick={goToday}
          >{t('today2')}</button>
        </span>
      </div>

      {/* 年份下拉 */}
      <Popover
        open={yearOpen}
        anchor={yearBtnRef.current}
        width={132}
        maxHeight={264}
        onOutsideClick={() => setYearOpen(false)}
      >
        <div className="ical-dd-list" ref={yearListRef}>
          {yearOptions.map(({ year, count }) => (
            <button
              key={year}
              className={`ical-dd-item${year === view.year ? ' active' : ''}`}
              onClick={() => pickYear(year)}
            >
              <span>{t('calendarYear', { year })}</span>
              {count > 0 && <span className="n">{count}</span>}
            </button>
          ))}
        </div>
      </Popover>

      {/* 月份下拉 */}
      <Popover
        open={monthOpen}
        anchor={monthBtnRef.current}
        width={140}
        maxHeight={300}
        onOutsideClick={() => setMonthOpen(false)}
      >
        <div className="ical-dd-list">
          {monthOptions.map(({ month, count }) => (
            <button
              key={month}
              className={`ical-dd-item${month === view.month ? ' active' : ''}`}
              onClick={() => pickMonth(month)}
            >
              <span>{ideaMonthLabel(month + 1)}</span>
              {count > 0 && <span className="n">{count}</span>}
            </button>
          ))}
        </div>
      </Popover>

      <div className="ical-weeks" aria-hidden="true">
        {getWeekHead().map((label) => <span className="ical-weeklabel" key={label}>{label}</span>)}
      </div>

      <div className="ical-rows">
        {weeks.map((week, wi) => (
          <div className="ical-row" key={`${week[0]?.key ?? wi}`}>
            {week.map((day) => {
              const cls = `ical-chip ${stateOf(day, maxCount)}`
              return (
                <span className="ical-cell" key={day.key}>
                  {day.isCurrentMonth ? (
                    <button
                      type="button"
                      className={cls}
                      title={tooltipOf(day)}
                      aria-label={t('calendarDayTooltip', { tooltip: tooltipOf(day), selected: day.isSelected ? t('selected') : '' })}
                      aria-current={day.isToday ? 'date' : undefined}
                      onClick={() => onSelectDate(selectedDate === day.key ? null : day.key)}
                    >
                      {day.label}
                    </button>
                  ) : (
                    <span className={cls} aria-hidden="true">{day.label}</span>
                  )}
                </span>
              )
            })}
          </div>
        ))}
      </div>

      {selectedDate && (
        <button className="ical-clear" onClick={() => onSelectDate(null)}>
          {t('selectedDate', { date: formatIdeaDate(selectedDate) })}</button>
      )}
    </div>
  )
}
