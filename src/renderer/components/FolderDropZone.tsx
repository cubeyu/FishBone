import { projectsT as t } from '../messages/projects'
import { deviceLabel } from '../i18n'
import { useEffect, useState } from 'react'
import type { ProjectFolderInspection, ProjectImportResult } from '../../shared/desktop-api'
import { PROJECT_TYPES, type ProjectType } from '../../shared/models'
import { Modal } from './Modal'

interface Props {
  onImported: (result: Extract<ProjectImportResult, { ok: true }>['result']) => void
}

interface PendingDrop {
  directory: string
  inspection: Extract<ProjectFolderInspection, { ok: true }>
}

/**
 * 窗口级拖放：拖入「目录」时显示遮罩，松手后识别为项目。
 * - 拖文件（图片 / Markdown）不拦：交给面板内的局部 drop（插图、移动文档）
 * - 目录已被登记 → 直接切到该项目，不弹确认
 * - 有 .fishbone/project.json → 文案强调「恢复」，沿用原 id
 */
export function FolderDropZone({ onImported }: Props) {
  const [dragging, setDragging] = useState(false)
  const [pending, setPending] = useState<PendingDrop | null>(null)
  const [name, setName] = useState('')
  const [types, setTypes] = useState<ProjectType[]>([])
  const [bindVault, setBindVault] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let depth = 0
    const hasDirectory = (event: DragEvent): boolean => {
      const items = event.dataTransfer?.items
      if (!items) return false
      for (const item of items) {
        /* FileSystemDirectoryEntry 的 type 是 directory；Files 只给文件 */
        if (item.kind === 'file' && item.type === '' && item.webkitGetAsEntry?.()?.isDirectory) return true
        if (item.kind === 'file' && item.type === '' && !(item.getAsFile()?.size)) return true
      }
      return false
    }
    const onEnter = (event: DragEvent) => {
      if (!hasDirectory(event)) return
      event.preventDefault()
      depth += 1
      setDragging(true)
    }
    const onOver = (event: DragEvent) => {
      if (!hasDirectory(event)) return
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
    }
    const onLeave = () => {
      depth = Math.max(0, depth - 1)
      if (depth === 0) setDragging(false)
    }
    const onDrop = async (event: DragEvent) => {
      if (!hasDirectory(event) && !dragging) return
      event.preventDefault()
      depth = 0
      setDragging(false)
      const api = window.desktopApi
      const file = event.dataTransfer?.files?.[0]
      if (!api || !file) return
      const directory = api.file.pathFor(file)
      if (!directory) { setError(t('couldNotReadTheDroppedFolderPath')); return }
      const inspection = await api.projects.inspectFolder(directory)
      if (!inspection.ok) { setError(inspection.error); return }
      if (inspection.alreadyRegistered) {
        /* 已是项目：直接切过去，由父组件处理 */
        onImported({ project: { ...(await api.projects.list()).find((p) => p.id === inspection.alreadyRegistered!.id)! }, manifestWritten: false, vaultBound: false })
        return
      }
      setName(inspection.detected.manifest?.name || inspection.detected.folderName)
      setTypes(inspection.detected.types)
      setBindVault(Boolean(inspection.detected.vault))
      setError('')
      setPending({ directory, inspection })
    }
    window.addEventListener('dragenter', onEnter)
    window.addEventListener('dragover', onOver)
    window.addEventListener('dragleave', onLeave)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragenter', onEnter)
      window.removeEventListener('dragover', onOver)
      window.removeEventListener('dragleave', onLeave)
      window.removeEventListener('drop', onDrop)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const confirm = async () => {
    if (!pending) return
    const api = window.desktopApi
    if (!api) return
    setBusy(true)
    setError('')
    const result = await api.projects.importFolder({
      directory: pending.directory,
      name: name.trim() || undefined,
      types,
      bindVault,
    })
    setBusy(false)
    if (!result.ok) { setError(result.error); return }
    setPending(null)
    onImported(result.result)
  }

  const detected = pending?.inspection.detected
  const isRestore = Boolean(detected?.manifest?.valid)

  return (
    <>
      {dragging && (
        <div className="folder-drop-overlay" aria-hidden="true">
          <div className="folder-drop-card">
            <div className="folder-drop-icon">
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round"><path d="M3 7.5A1.5 1.5 0 0 1 4.5 6H9l2 2h8.5A1.5 1.5 0 0 1 21 9.5V18a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18z" /><path d="M12 10.5v5M9.5 13h5" /></svg>
            </div>
            <div className="folder-drop-title">{t('dropToDetectAProject')}</div>
            <div className="folder-drop-sub">{t('registersThePathWithoutCopyingOrMovingFiles')}</div>
          </div>
        </div>
      )}

      <Modal
        open={Boolean(pending)}
        onClose={() => { if (!busy) setPending(null) }}
        closable={!busy}
        width={560}
        title={isRestore ? t('restoreFishboneProject') : t('projectFolderDetected')}
        footer={(
          <>
            <button type="button" className="btn-ghost" onClick={() => setPending(null)} disabled={busy}>{t('cancel')}</button>
            <button type="button" className="btn-primary" onClick={() => void confirm()} disabled={busy}>
              {busy ? t('importing') : isRestore ? t('restoreProject') : t('importAsProject')}
            </button>
          </>
        )}
      >
        {detected && (
          <div className="folder-import">
            <div className="folder-import-head">
              <span className="folder-import-name">{detected.folderName}</span>
              <code className="folder-import-path">{pending!.directory}</code>
            </div>

            {detected.highlights.length > 0 && (
              <p className="folder-import-evidence">{t('detected')}{detected.highlights.join(' · ')}</p>
            )}
            {detected.evidence.length === 0 && detected.highlights.length === 0 && (
              <p className="folder-import-evidence muted">{t('noCodeProjectDetectedTheFolderNameWillBe')}</p>
            )}

            {isRestore ? (
              <p className="folder-import-restore">
                {t('restoreManifest', { id: `${detected.manifest!.id.slice(0, 8)}…` })}{pending!.inspection.idTaken ? (
                  <><br />{t('restoreIdConflict', { name: pending!.inspection.idTaken.name })}</>
                ) : null}
              </p>
            ) : detected.manifest && !detected.manifest.valid && (
              <p className="form-error">{detected.manifest.reason}{t('configurationWillBeRewritten')}</p>
            )}

            <label className="folder-import-field">
              <span>{t('projectName')}</span>
              <input type="text" value={name} onChange={(event) => setName(event.target.value)} disabled={busy} />
            </label>
            <div className="folder-import-field">
              <span>{t('supportedDevices')}</span>
              <div className="folder-import-types">
                {PROJECT_TYPES.map((type) => (
                  <label key={type} className={`folder-import-chip${types.includes(type) ? ' on' : ''}`}>
                    <input
                      type="checkbox"
                      checked={types.includes(type)}
                      onChange={(event) => setTypes((current) => event.target.checked ? [...current, type] : current.filter((t) => t !== type))}
                      disabled={busy}
                    />
                    {deviceLabel(type)}
                  </label>
                ))}
              </div>
            </div>

            {detected.vault && (
              <label className="folder-import-vault">
                <input type="checkbox" checked={bindVault} onChange={(event) => setBindVault(event.target.checked)} disabled={busy} />
                <span>
                  {t('linkKnowledgeBase')}<code>{detected.vault === '.' ? t('currentFolderIsTheVault') : `${detected.vault}/`}</code>
                  <small>{detected.vault === '.' ? t('containsObsidianUseThisFolderAsTheKnowledgeBase') : t('knowledgeBaseSubfolder')}</small>
                </span>
              </label>
            )}

            {error && <p className="form-error">{error}</p>}
          </div>
        )}
      </Modal>

      <Modal open={Boolean(error) && !pending} onClose={() => setError('')} title={t('cannotImport')}>
        <p className="form-error">{error}</p>
      </Modal>
    </>
  )
}
