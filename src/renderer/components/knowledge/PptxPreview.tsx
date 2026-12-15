import { knowledgeMessages as t } from '../../messages/knowledge'
import { useEffect, useRef, useState } from 'react'
import { PreviewShell, type PreviewStatus } from './PreviewShell'
import type { PagePreviewProps } from './page-preview-props'
import { describePreviewError, fetchPreviewBytes } from './office-preview-utils'

interface PreviewerLike {
  preview: (buffer: ArrayBuffer) => Promise<unknown>
  destroy?: () => void
}

/** .pptx 用 pptx-preview 懒加载渲染；按容器宽度计算 16:9 画布 */
export function PptxPreview({ url, error }: PagePreviewProps) {
  const stageRef = useRef<HTMLDivElement>(null)
  const [status, setStatus] = useState<PreviewStatus>('loading')
  const [message, setMessage] = useState('')
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    if (!url) {
      setStatus(error ? 'error' : 'loading')
      setMessage(error)
      return
    }

    let cancelled = false
    let previewer: PreviewerLike | null = null
    setStatus('loading')
    setMessage('')
    stage.innerHTML = ''

    void (async () => {
      try {
        const buffer = await fetchPreviewBytes(url, 80 * 1024 * 1024)
        const { init } = await import('pptx-preview')
        if (cancelled) return

        const width = Math.min(960, Math.max(640, Math.floor(stage.clientWidth || 960)))
        previewer = init(stage, { width, height: Math.round((width * 9) / 16), mode: 'list' }) as PreviewerLike
        await previewer.preview(buffer)
        // 库默认把 wrapper 高度锁成初始化时的 16:9，4:3 或长页面会被裁切；
        // 改成自适应高度后由外层滚动，所有幻灯片都能完整显示。
        const wrapper = stage.querySelector<HTMLElement>('.pptx-preview-wrapper')
        if (wrapper) {
          wrapper.style.height = 'auto'
          wrapper.style.overflow = 'visible'
          wrapper.style.background = 'transparent'
        }
        if (!cancelled) setStatus('ready')
      } catch (cause) {
        if (cancelled) return
        stage.innerHTML = ''
        setStatus('error')
        setMessage(describePreviewError(cause))
      }
    })()

    return () => {
      cancelled = true
      previewer?.destroy?.()
      stage.innerHTML = ''
    }
  }, [url, reloadKey, error])

  return (
    <PreviewShell
      label={t('slides')}
      hint={t('readOnlyPreview')}
      status={status}
      error={message}
      onReload={() => setReloadKey((key) => key + 1)}
    >
      <div className="kb-pptx-scroll">
        <div ref={stageRef} className="kb-pptx-stage" />
      </div>
    </PreviewShell>
  )
}
