import { taskT } from '../messages/tasks'
import React, { useEffect } from 'react'
import { createPortal } from 'react-dom'

export interface ModalProps {
  /** 是否显示 */
  open: boolean
  /** 标题（可为富文本） */
  title?: React.ReactNode
  /** 关闭回调：点遮罩、按 Esc、点关闭按钮都会触发 */
  onClose: () => void
  /** 底部操作区 */
  footer?: React.ReactNode
  /** 内容 */
  children: React.ReactNode
  /** 自定义宽度，默认 520 */
  width?: number
  /** 关闭后是否保留 DOM（默认不保留） */
  className?: string
  /** 是否显示右上角关闭按钮，默认显示 */
  closable?: boolean
  /**
   * 固定高度（px）：传了弹窗就撑到这个高度，标题与底部按钮固定、只有中间内容区滚动。
   * 用于两个页签内容长短不一的弹窗，切页签时高度不跳。
   */
  fixedHeight?: number
}

/**
 * 公共弹窗组件：玻璃质感、遮罩点击关闭、Esc 关闭、渲染到 body。
 */
export function Modal({ open, title, onClose, footer, children, width = 520, className = '', closable = true, fixedHeight }: ModalProps) {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  return createPortal(
    <div
      className="overlay"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}
    >
      <div
        className={`modal ${className}`.trim()}
        role="dialog"
        aria-modal="true"
        style={{ ...(width ? { width } : {}), ...(fixedHeight ? { height: fixedHeight } : {}) }}
      >
        {closable && (
          <button className="modal-close" onClick={onClose} title={taskT('close')} aria-label={taskT('close')}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none"
              stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M5 5l14 14M19 5L5 19" />
            </svg>
          </button>
        )}
        {title != null && typeof title === 'string'
          ? <h3>{title}</h3>
          : title}
        {fixedHeight
          ? <div className="modal-body">{children}</div>
          : children}
        {footer && <div className="modal-actions">{footer}</div>}
      </div>
    </div>,
    document.body,
  )
}
