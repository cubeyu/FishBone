import { knowledgeMessages as t } from '../../messages/knowledge'
import { IconChevronDown, IconChevronUp, IconSearch, IconX } from '@tabler/icons-react'
import type { RefObject } from 'react'

interface Props {
  inputRef: RefObject<HTMLInputElement | null>
  query: string
  count: number
  /** 当前命中序号（0 起）；无命中时忽略 */
  index: number
  /** 计数后缀（接口视图命中粒度是「接口」而不是文字处） */
  countSuffix?: string
  onQueryChange: (query: string) => void
  onPrev: () => void
  onNext: () => void
  onClose: () => void
}

/**
 * 单文档查找条：文档头右侧的搜索按钮点开后，出现在头部与正文之间。
 * Enter 下一个、Shift+Enter 上一个、Esc 关闭；命中计数与导航按钮共处一行。
 */
export function FindBar({ inputRef, query, count, index, countSuffix, onQueryChange, onPrev, onNext, onClose }: Props) {
  return (
    <div className="kb-find-bar" role="search" aria-label={t('findInDocument')}>
      <label className="kb-find-field">
        <span className="kb-find-icon" aria-hidden="true"><IconSearch size={14} stroke={1.8} /></span>
        <input
          ref={inputRef}
          className="kb-find-input"
          type="text"
          value={query}
          spellCheck={false}
          placeholder={t('findInDocument')}
          aria-label={t('searchText')}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              if (event.shiftKey) onPrev()
              else onNext()
              return
            }
            if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              onClose()
            }
          }}
        />
        {query.trim() !== '' && (
          <span className={`kb-find-count${count === 0 ? ' is-empty' : ''}`} aria-live="polite">
            {count === 0 ? t('noMatches') : `${index + 1}/${count}${countSuffix ?? ''}`}
          </span>
        )}
      </label>
      <button
        type="button"
        className="btn-ghost kb-find-btn"
        title={t('previousShiftEnter')}
        aria-label={t('previousMatch')}
        disabled={count === 0}
        onClick={onPrev}
      >
        <IconChevronUp size={15} stroke={1.8} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="btn-ghost kb-find-btn"
        title={t('nextEnter')}
        aria-label={t('nextMatch')}
        disabled={count === 0}
        onClick={onNext}
      >
        <IconChevronDown size={15} stroke={1.8} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="btn-ghost kb-find-btn"
        title={t('closeFindEsc')}
        aria-label={t('closeFind')}
        onClick={onClose}
      >
        <IconX size={15} stroke={1.8} aria-hidden="true" />
      </button>
    </div>
  )
}
