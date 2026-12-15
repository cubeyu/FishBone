import { ideasT as t } from '../../messages/ideas'
import { useMemo } from 'react'
import { InspirationCalendar } from './InspirationCalendar'
import type { Inspiration } from '../../../shared/models'

/** YYYY-MM-DD（本地时区） */
const dateKeyOf = (iso?: string | null): string => {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

/**
 * 灵感模块专属侧栏：全局灵感页整列使用；项目级灵感池把它当内容区左栏复用（只换背景口径）。
 * 上：月历（独立组件，flex 行模型，点选日期过滤时间线）
 * 下：灵感标签筛选（只显示灵感池自己的标签，与任务清单标签体系互不混用）
 */
export function InspirationSidebar({
  rows, extraTags, selectedDate, selectedTag, onSelectDate, onSelectTag,
}: {
  /** 全部灵感（由外层加载） */
  rows: Inspiration[]
  /** 会话内新建但未保存的灵感标签 */
  extraTags?: string[]
  /** 当前选中的灵感标签（null = 不过滤） */
  selectedTag: string | null
  /** 点击灵感标签：切换时间线的标签过滤 */
  onSelectTag: (tag: string | null) => void
  /** 当前选中的日期（YYYY-MM-DD 或 null） */
  selectedDate: string | null
  onSelectDate: (date: string | null) => void
}) {
  /* 每日灵感计数（按最后活跃日），供日历热力与选中过滤 */
  const counts = useMemo(() => {
    const map: Record<string, number> = {}
    for (const row of rows) {
      const key = dateKeyOf(row.updatedAt ?? row.createdAt)
      if (key) map[key] = (map[key] ?? 0) + 1
    }
    return map
  }, [rows])

  /* 灵感标签：并集 + 计数，字母序 */
  const inspirationTags = useMemo(() => {
    const tagCounts = new Map<string, number>()
    for (const row of rows) {
      for (const tag of row.tags ?? []) tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1)
    }
    /* 会话内新建但未保存的灵感标签也先展示（计数 0） */
    for (const tag of extraTags ?? []) if (!tagCounts.has(tag)) tagCounts.set(tag, 0)
    return [...tagCounts.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }, [rows, extraTags])

  return (
    <aside className="inspiration-rail">
      {/* ── 月历 ── */}
      <InspirationCalendar
        counts={counts}
        selectedDate={selectedDate}
        onSelectDate={onSelectDate}
      />

      {/* ── 灵感标签 ── */}
      <div className="ins-tags-section">
        <div className="ins-tags-label">
          {t('ideaTags')}<span className="ins-tags-count">{inspirationTags.length}</span>
        </div>
        <div className="ins-tags-list">
          {inspirationTags.length === 0 && <div className="ins-tags-empty">{t('tagsFromYourIdeasAppearHere2')}</div>}
          {inspirationTags.map(([tag, count]) => (
            <button
              key={tag}
              className={`ins-tag-row${selectedTag === tag ? ' active' : ''}`}
              onClick={() => onSelectTag(selectedTag === tag ? null : tag)}
            >
              <span className="ins-tag-name">#{tag}</span>
              <span className="ins-tag-num">{count}</span>
            </button>
          ))}
        </div>
      </div>
    </aside>
  )
}
