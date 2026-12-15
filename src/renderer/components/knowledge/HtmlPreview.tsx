import { knowledgeMessages as t } from '../../messages/knowledge'
import { useState } from 'react'
import { PreviewShell } from './PreviewShell'
import type { PagePreviewProps } from './page-preview-props'

/**
 * HTML 网页预览：用 sandbox iframe 渲染 Vault 里的页面。
 * - 脚本、表单、弹窗、顶层跳转都被 sandbox / CSP 禁用
 * - 相对 CSS / 图片 / 字体通过 fishbone-preview:// 按 Vault 目录解析
 */
export function HtmlPreview({ url, path, error }: PagePreviewProps) {
  const [reloadKey, setReloadKey] = useState(0)

  return (
    <PreviewShell
      label={t('webPreview')}
      hint={t('scriptsDisabled')}
      status={error ? 'error' : url ? 'ready' : 'loading'}
      error={error}
      onReload={() => setReloadKey((key) => key + 1)}
    >
      {url && (
        <iframe
          key={reloadKey}
          className="kb-page-frame"
          src={url}
          sandbox=""
          referrerPolicy="no-referrer"
          title={t('webPreviewTitle', { path: path })}
        />
      )}
    </PreviewShell>
  )
}
