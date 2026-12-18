import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { projectsT as t } from '../messages/projects'
import { PROJECT_MEMORY_MAX_CHARS, type Project } from '../../shared/models'
import { renderMarkdown } from './markdown'

/**
 * 项目记忆（概况页「记忆」页签）：每个项目独立的 Markdown 约定。
 * 预览显示渲染后的 Markdown，点「编辑」进 textarea，切回「预览」时保存。
 * 内容随 get_project_context 返回给 AI，可写代码规范、协作约定或知识库索引。
 */
export function ProjectMemoryCard({ projectId, memory, mode, onModeChange, onSaved }: {
  projectId: string
  memory?: string
  mode: 'preview' | 'edit'
  onModeChange: (mode: 'preview' | 'edit') => void
  onSaved: (next: Project) => void
}) {
  const [draft, setDraft] = useState(memory ?? '')
  const [saving, setSaving] = useState(false)
  const [savedAt, setSavedAt] = useState(0)
  const [error, setError] = useState('')
  const dirty = draft !== (memory ?? '')

  const save = async (): Promise<boolean> => {
    if (saving) return false
    if (!dirty) return true
    setSaving(true)
    setError('')
    try {
      const updated = await window.desktopApi?.projects.update(projectId, { memory: draft })
      if (!updated) {
        setError(t('projectMemorySaveFailed'))
        return false
      }
      onSaved(updated)
      setSavedAt(Date.now())
      return true
    } catch (err) {
      setError((err as Error).message || t('projectMemorySaveFailed'))
      return false
    } finally {
      setSaving(false)
    }
  }

  /* 点「预览」时先保存；保存失败则留在编辑态并显示错误。 */
  const previousMode = useRef(mode)
  useEffect(() => {
    const previous = previousMode.current
    previousMode.current = mode
    if (mode !== 'preview' || previous !== 'edit' || !dirty) return
    void save().then((ok) => { if (!ok) onModeChange('edit') })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode])

  /* 预览中链接用系统浏览器打开：渲染器里直接跳转会在 Electron 内另开窗口 */
  const openPreviewLink = (event: ReactMouseEvent) => {
    const anchor = (event.target as HTMLElement).closest('a.md-link')
    const href = anchor?.getAttribute('href')
    if (!href) return
    event.preventDefault()
    event.stopPropagation()
    void window.desktopApi?.app.openUrl(href)
  }

  return (
    <section className="dash-panel dash-memory">
      <div className="dash-panel-head">
        <span className="dash-panel-title">
          {t('projectMemoryTitle')}
          <em className="dash-panel-note">Markdown</em>
        </span>
      </div>
      <p className="dash-memory-hint">{t('projectMemoryHint')}</p>
      {mode === 'preview' ? (
        draft.trim()
          ? <div className="md-body dash-memory-preview" onClickCapture={openPreviewLink}>{renderMarkdown(draft)}</div>
          : <div className="dash-memory-preview dash-memory-preview-empty">{t('projectMemoryEmpty')}</div>
      ) : (
        <textarea
          className="dash-memory-input"
          value={draft}
          maxLength={PROJECT_MEMORY_MAX_CHARS}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={t('projectMemoryPlaceholder')}
          spellCheck={false}
          aria-label={t('projectMemoryTitle')}
        />
      )}
      <div className="dash-memory-foot">
        <span>{t('projectMemoryChars', { count: draft.length, max: PROJECT_MEMORY_MAX_CHARS })}</span>
        <span className={error ? 'dash-memory-error' : 'dash-memory-status'}>
          {saving ? t('projectMemorySaving') : error || (savedAt > 0 && !dirty ? t('projectMemorySaved') : '')}
        </span>
      </div>
    </section>
  )
}
