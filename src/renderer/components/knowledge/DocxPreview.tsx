import { knowledgeMessages as t } from '../../messages/knowledge'
import { useEffect, useRef, useState } from 'react'
import { PreviewShell, type PreviewStatus } from './PreviewShell'
import type { PagePreviewProps } from './page-preview-props'
import { describePreviewError, fetchPreviewBytes } from './office-preview-utils'

/** .docx 用 docx-preview 懒加载渲染成 HTML，保留段落、表格、图片与分页 */
export function DocxPreview({ url, error }: PagePreviewProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState<PreviewStatus>('loading')
  const [message, setMessage] = useState('')
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    if (!url) {
      setStatus(error ? 'error' : 'loading')
      setMessage(error)
      return
    }

    let cancelled = false
    setStatus('loading')
    setMessage('')
    container.innerHTML = ''

    void (async () => {
      try {
        const buffer = await fetchPreviewBytes(url)
        const { renderAsync } = await import('docx-preview')
        if (cancelled) return
        container.innerHTML = ''
        await renderAsync(buffer, container, container, {
          className: 'docx',
          inWrapper: true,
          breakPages: true,
          ignoreWidth: false,
          ignoreHeight: false,
          useBase64URL: true,
          renderHeaders: true,
          renderFooters: true,
          renderFootnotes: true,
          renderEndnotes: true,
        })
        if (!cancelled) setStatus('ready')
      } catch (cause) {
        if (cancelled) return
        container.innerHTML = ''
        setStatus('error')
        setMessage(describePreviewError(cause))
      }
    })()

    return () => {
      cancelled = true
      container.innerHTML = ''
    }
  }, [url, reloadKey, error])

  return (
    <PreviewShell
      label="Word"
      hint={t('readOnlyPreview')}
      status={status}
      error={message}
      onReload={() => setReloadKey((key) => key + 1)}
    >
      <div ref={containerRef} className="kb-doc-scroll kb-docx" />
    </PreviewShell>
  )
}
