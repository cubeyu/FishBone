import { knowledgeMessages as t } from '../../messages/knowledge'

interface Props {
  path: string
  kind: 'image' | 'video'
  mediaUrl: (path: string) => string
  onClose: () => void
  onReveal: () => void
}

/** 媒体放大预览层：全屏遮罩 + 路径与「打开文件位置」 */
export function MediaLightbox({ path, kind, mediaUrl, onClose, onReveal }: Props) {
  return (
    <div className="kb-lightbox" onMouseDown={() => onClose()}>
      {kind === 'video' ? (
    <video
      className="kb-lightbox-media"
      src={mediaUrl(path)}
      controls
      autoPlay
      onMouseDown={(event) => event.stopPropagation()}
    />
      ) : (
    <img
      className="kb-lightbox-media"
      src={mediaUrl(path)}
      alt={path}
      onMouseDown={(event) => event.stopPropagation()}
    />
      )}
      <div className="kb-lightbox-bar">
    <span className="kb-lightbox-path">{path}</span>
    <button
      className="kb-lightbox-btn"
      onMouseDown={(event) => event.stopPropagation()}
      onClick={onReveal}
    >{t('showFileLocation')}</button>
      </div>
    </div>

  )
}
