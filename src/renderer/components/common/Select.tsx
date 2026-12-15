import { taskT } from '../../messages/tasks'
import { useEffect, useRef, useState } from 'react'
import { Popover } from './Popover'

export interface SelectOption {
  value: string
  label: string
}

interface Props {
  id?: string
  value: string
  options: SelectOption[]
  onChange?: (value: string) => void
  disabled?: boolean
  title?: string
  /** 弹层最小宽度，默认跟随按钮 */
  menuWidth?: number
  /** 弹层固定宽度（传入后不再跟随按钮宽度，用于窄容器内防撑满） */
  menuMaxWidth?: number
  /** 弹层对齐方式：默认右对齐；筛选类下拉传 left，让菜单与按钮左缘对齐 */
  align?: 'left' | 'right'
  /** 可取消选中：已选具体值时悬停按钮显示 ×，点击清空（onChange('')） */
  clearable?: boolean
  /** 弹层顶部显示搜索框（选项多时使用） */
  searchable?: boolean
  /** 弹层附加类名（局部调整菜单行高等样式） */
  menuClassName?: string
  /** 未选中任何值时按钮显示的占位文案（不写入候选列表） */
  placeholder?: string
  /** 选中后右侧常显 ×（不使用 hover 才出现），点击清空 */
  showClearAlways?: boolean
}

/** 统一的下拉组件：自绘按钮 + 自定义弹层，不使用系统 select */
export function Select({
  id, value, options, onChange, disabled, title, menuWidth = 140, menuMaxWidth, align = 'right', clearable = false, searchable = false,
  menuClassName, placeholder, showClearAlways = false,
}: Props) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const wrapRef = useRef<HTMLDivElement>(null)
  const current = options.find((option) => option.value === value)
  const label = current?.label ?? placeholder ?? options[0]?.label ?? ''
  const showClear = clearable && !disabled && value !== ''
  const clearAlways = showClearAlways && showClear

  /* 关闭时重置搜索词 */
  useEffect(() => { if (!open) setQuery('') }, [open])

  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement
      if (wrapRef.current?.contains(target)) return
      if (target.closest?.('[data-popover]')) return
      setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div className="set-select-wrap" ref={wrapRef}>
      <button
        type="button"
        id={id}
        aria-expanded={open}
        className={`set-select${open ? ' open' : ''}${showClear ? ' clearable' : ''}${clearAlways ? ' clear-always' : ''}${current ? '' : ' is-empty'}`}
        disabled={disabled}
        title={title ?? label}
        onClick={() => { if (!disabled) setOpen((v) => !v) }}
      >
        <span className="set-select-label">{label}</span>
        {showClear && (
          <svg
            className="set-select-clear"
            role="button"
            aria-label={taskT('deselect')}
            width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"
            onClick={(event) => { event.stopPropagation(); setOpen(false); onChange?.('') }}
          >
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        )}
        <svg className="set-select-chev" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      <Popover
        open={open}
        anchor={wrapRef.current}
        width={menuMaxWidth}
        minWidth={menuWidth}
        align={align}
        estimatedHeight={Math.min(340, 40 + options.length * 30 + (searchable ? 44 : 0))}
        maxHeight={searchable ? 340 : 300}
        className={`set-select-popover${menuClassName ? ` ${menuClassName}` : ''}`}
      >
        {searchable && (
          <input
            className="set-select-search"
            autoFocus
            value={query}
            placeholder={taskT('search')}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              event.stopPropagation()
              if (event.key === 'Escape') setOpen(false)
            }}
          />
        )}
        {(query
          ? options.filter((option) => option.label.toLowerCase().includes(query.trim().toLowerCase()))
          : options
        ).map((option) => (
          <button
            key={option.value}
            type="button"
            className={`menu-item${option.value === value ? ' selected' : ''}`}
            onClick={() => {
              // 单选：选中后立即关闭菜单
              setOpen(false)
              onChange?.(option.value)
            }}
          >
            <span className="set-select-option">{option.label}</span>
            {option.value === value && (
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="m5 12.5 4.5 4.5L19 7" />
              </svg>
            )}
          </button>
        ))}
        {searchable && query.trim() && options.filter((option) => option.label.toLowerCase().includes(query.trim().toLowerCase())).length === 0 && (
          <div className="set-select-empty">{taskT('noMatches')}</div>
        )}
      </Popover>
    </div>
  )
}

interface ComboProps {
  value: string
  options: string[]
  /** 可选的展示标签；搜索同时支持标签和原值，回调始终返回原值。 */
  optionLabel?: (value: string) => string
  onChange: (value: string) => void
  placeholder?: string
  /** 允许输入未在候选里的自由文本 */
  freeText?: boolean
  menuWidth?: number
  /** 弹层固定宽度（传入后不再跟随按钮宽度） */
  menuMaxWidth?: number
  /** 可清除筛选：已有值时悬停显示 ×，点击清空 */
  clearable?: boolean
  /** 约束边界元素（弹层不超出该区域） */
  boundary?: HTMLElement | null
  /** 以 ref 方式传入边界 */
  boundaryRef?: React.RefObject<HTMLElement | null>
}

/** 可输入的快捷选择框：点开显示候选，输入即模糊匹配，无匹配时保留输入文本 */
export function ComboBox({ value, options, optionLabel, onChange, placeholder, freeText = true, menuWidth = 200, menuMaxWidth, clearable = false, boundary, boundaryRef }: ComboProps) {
  const [open, setOpen] = useState(false)
  const [draft, setDraft] = useState(value)
  const [active, setActive] = useState(0)
  const [typed, setTyped] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const showClear = clearable && value !== ''

  useEffect(() => { setDraft(value) }, [value])

  // 刚展开时展示全部候选，只有手动输入后才按关键字过滤
  const keyword = typed ? draft.trim().toLowerCase() : ''
  const filtered = keyword
    ? options.filter((option) => option.toLowerCase().includes(keyword) || optionLabel?.(option).toLowerCase().includes(keyword))
    : options

  const commit = (next: string) => {
    onChange(next)
    setDraft(next)
    setOpen(false)
  }

  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement
      if (wrapRef.current?.contains(target)) return
      if (target.closest?.('[data-popover]')) return
      // 点击外部：保留手工输入
      if (freeText) onChange(draft.trim())
      setOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [open, draft, freeText, onChange])

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (!open) { setOpen(true); return }
      setActive((index) => Math.min(filtered.length - 1, index + 1))
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActive((index) => Math.max(0, index - 1))
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      if (open && filtered[active] && filtered[active].toLowerCase().startsWith(keyword)) {
        commit(filtered[active])
        return
      }
      if (open && filtered[active] && keyword) {
        commit(filtered[active])
        return
      }
      commit(draft.trim())
      return
    }
    if (event.key === 'Escape') { setOpen(false); setDraft(value); setTyped(false); return }
  }

  return (
    <div className={`combo-wrap${showClear ? ' clearable' : ''}`} ref={wrapRef}>
      <input
        ref={inputRef}
        className="combo-input"
        value={open && typed ? draft : optionLabel?.(value) ?? value}
        placeholder={placeholder}
        onClick={() => { setOpen(true); setDraft(value); setTyped(false); setActive(0); inputRef.current?.focus() }}
        onFocus={() => { setOpen(true); setDraft(value); setTyped(false) }}
        onChange={(event) => { setDraft(event.target.value); setTyped(true); setActive(0); if (!open) setOpen(true) }}
        onKeyDown={onKeyDown}
      />
      {showClear && (
        <svg
          className="combo-clear"
          role="button"
          aria-label={taskT('clearFilter')}
          width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"
          onClick={(event) => { event.stopPropagation(); setOpen(false); onChange(''); setDraft(''); setTyped(false) }}
        >
          <path d="M6 6l12 12M18 6 6 18" />
        </svg>
      )}
      <svg className="combo-chev" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" onClick={() => setOpen((v) => !v)}>
        <path d="m6 9 6 6 6-6" />
      </svg>
      <Popover
        open={open}
        anchor={wrapRef.current}
        width={menuMaxWidth}
        minWidth={menuWidth}
        estimatedHeight={Math.min(320, 40 + filtered.length * 30)}
        maxHeight={320}
        className="combo-popover"
        boundary={boundary}
        boundaryRef={boundaryRef}
      >
        {filtered.map((option, index) => (
          <button
            key={option}
            type="button"
            className={`menu-item${option === value ? ' selected' : ''}${index === active ? ' active' : ''}`}
            onMouseEnter={() => setActive(index)}
            onClick={() => commit(option)}
          >
            <span className="set-select-option">{optionLabel?.(option) ?? option}</span>
          </button>
        ))}
        {filtered.length === 0 && (
          <div className="combo-empty">
            {freeText && draft.trim() ? taskT('useValue', { value: draft.trim() }) : taskT('noResults')}
          </div>
        )}
      </Popover>
    </div>
  )
}
