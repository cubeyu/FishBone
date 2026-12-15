import { knowledgeMessages as t, knowledgeErrorText } from '../../messages/knowledge'
import type { ReactNode } from 'react'

export type PreviewStatus = 'loading' | 'ready' | 'error'

/** 网页 / PDF / Office 共用的预览外壳：类型标签、提示、刷新与加载/错误遮罩 */
export function PreviewShell({
  label, hint, status, error, onReload, children,
}: {
  label: string
  hint?: string
  status: PreviewStatus
  error?: string
  onReload: () => void
  children: ReactNode
}) {
  return (
    <div className="kb-page">
      <div className="kb-page-bar">
        <span className="kb-page-label">{label}</span>
        {hint && <span className="kb-page-hint">{hint}</span>}
        <button type="button" className="kb-page-reload" onClick={onReload}>{t('refresh')}</button>
      </div>
      <div className="kb-page-body">
        {children}
        {status !== 'ready' && (
          <div className={`kb-page-state${status === 'error' ? ' error' : ''}`}>
            {status === 'error' ? (error ? knowledgeErrorText(error) : t('failedToLoad')) : t('loading')}
          </div>
        )}
      </div>
    </div>
  )
}
