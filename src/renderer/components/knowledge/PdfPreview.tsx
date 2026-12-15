import { knowledgeMessages as t } from '../../messages/knowledge'
import { useState } from 'react'
import { PreviewShell } from './PreviewShell'
import type { PagePreviewProps } from './page-preview-props'

/** PDF 交给 Chromium 内置 PDF 阅读器（窗口需开启 plugins），支持翻页/缩放/打印 */
export function PdfPreview({ url, path, error }: PagePreviewProps) {
  const [reloadKey, setReloadKey] = useState(0)

  return (
    <PreviewShell
      label="PDF"
      hint={t('builtInReader')}
      status={error ? 'error' : url ? 'ready' : 'loading'}
      error={error}
      onReload={() => setReloadKey((key) => key + 1)}
    >
      {url && (
        <iframe
          key={reloadKey}
          className="kb-page-frame kb-pdf-frame"
          src={url}
          title={t('pdfPreviewTitle', { path: path })}
        />
      )}
    </PreviewShell>
  )
}
