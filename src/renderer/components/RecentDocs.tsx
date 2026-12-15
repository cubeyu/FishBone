import { t } from '../messages/dashboard'
import { getLocale } from '../i18n'
import { useEffect, useState } from 'react'
import { IconFolderOpen } from '@tabler/icons-react'
import type { VaultDocEntry } from '../../shared/models'
import { formatSize } from './knowledge/format'
import { FileFormatIcon } from './knowledge/FileFormatIcon'

interface Props {
  projectId: string
  /** 知识库写入计数，变了就重新拉列表 */
  refreshTick: number
  /** 点文档：跳知识库并打开它 */
  onOpen: (doc: VaultDocEntry) => void
  /** 最多列几条，默认 8 */
  limit?: number
}

/** 2026/12/7 这种绝对日期 */
function dateLabel(iso: string): string {
  const at = new Date(iso)
  if (!Number.isFinite(at.getTime())) return ''
  return at.toLocaleDateString(getLocale())
}

/**
 * 首页「最近更新」：知识库里按文件更新时间倒序的文档列表。
 * 每行：文件类型图标 | 标题 + 格式·大小·日期 | 「在 Finder 中显示」按钮
 */
export function RecentDocs({ projectId, refreshTick, onOpen, limit = 8 }: Props) {
  const [docs, setDocs] = useState<VaultDocEntry[]>([])

  useEffect(() => {
    const api = window.desktopApi
    if (!api) return
    let cancelled = false
    api.vault.listDocs(projectId).then((list) => {
      if (cancelled) return
      setDocs([...list].sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()))
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [projectId, refreshTick])

  if (docs.length === 0) {
    return (
      <div className="recent-docs-empty">
        <p>{t('emptyKnowledgeBase')}</p>
        <span>{t('firstDocHint')}</span>
      </div>
    )
  }

  return (
    <ul className="recent-docs" aria-label={t('recentDocs')}>
      {docs.slice(0, limit).map((doc) => {
        const ext = (doc.ext ?? '').replace(/^\./, '').toUpperCase()
        const meta = [ext, formatSize(doc.size), dateLabel(doc.updatedAt)].filter(Boolean).join(' · ')
        return (
          <li key={doc.path} className="recent-doc-item">
            <button
              type="button"
              className="recent-doc-row"
              title={doc.path}
              onClick={() => onOpen(doc)}
            >
              <span className="recent-doc-icon" aria-hidden="true">
                <FileFormatIcon path={doc.path} />
              </span>
              <span className="recent-doc-main">
                <span className="recent-doc-title">{doc.title || doc.path}</span>
                <span className="recent-doc-meta">{meta}</span>
              </span>
            </button>
            <button
              type="button"
              className="recent-doc-reveal"
              title={t('revealInFinder')}
              aria-label={t('revealDocInFinder', { p0: doc.title || doc.path })}
              onClick={() => window.desktopApi?.vault.reveal(projectId, doc.path)}
            >
              <IconFolderOpen size={16} stroke={1.7} aria-hidden="true" />
            </button>
          </li>
        )
      })}
    </ul>
  )
}
