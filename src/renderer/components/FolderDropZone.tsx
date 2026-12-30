import { projectsT as t } from '../messages/projects'
import { deviceLabel } from '../i18n'
import { useEffect, useRef, useState } from 'react'
import { IconFileImport } from '@tabler/icons-react'
import { ruleT } from '../messages/discoveryRules'
import { toast } from './common/Toast'
import type { ProjectFolderInspection, ProjectImportResult } from '../../shared/desktop-api'
import { PROJECT_TYPES, type ProjectType } from '../../shared/models'
import { Modal } from './Modal'

interface Props {
  onImported: (result: Extract<ProjectImportResult, { ok: true }>['result']) => void
  /** 是否启用窗口级项目文件夹拖放识别。 */
  enabled?: boolean
  ruleArea: boolean
  onRuleDrop: (files: File[]) => void
}

interface PendingDrop {
  directory: string
  inspection: Extract<ProjectFolderInspection, { ok: true }>
}

// Chromium may hide filenames until drop. Empty MIME types are common for both FBS and folders.
const isRule = (file: File, ruleArea: boolean) => /\.fbs$/i.test(file.name) || (ruleArea && /\.json$/i.test(file.name))

/** Window fallback only. Editors, attachments and the material library get first refusal. */
export function FolderDropZone({ onImported, enabled = true, ruleArea, onRuleDrop }: Props) {
  const [dragging, setDragging] = useState<'folder' | 'rule' | 'unknown' | null>(null)
  const callbacks = useRef({ onRuleDrop, onImported })
  callbacks.current = { onRuleDrop, onImported }
  const [pending, setPending] = useState<PendingDrop | null>(null)
  const [name, setName] = useState('')
  const [types, setTypes] = useState<ProjectType[]>([])
  const [bindVault, setBindVault] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!enabled) setPending(null)
    let expiry: number | undefined
    const clear = () => {
      window.clearTimeout(expiry)
      setDragging(null)
    }
    const blocked = () => !!document.querySelector('.overlay:not(:has(.dr-import, .discovery-templates)), dialog[open], .dr-import-preview[aria-busy=true]')
    const onOver = (event: DragEvent) => {
      const data = event.dataTransfer
      if (!data?.types.includes('Files') || event.defaultPrevented) return clear()
      event.preventDefault()
      if (blocked()) {
        data.dropEffect = 'none'
        return clear()
      }
      const item = Array.from(data.items).find(entry => entry.kind === 'file')
      const entry = item?.webkitGetAsEntry?.()
      const file = data.files[0] ?? item?.getAsFile()
      if (entry?.isDirectory && !enabled) {
        data.dropEffect = 'none'
        return clear()
      }
      data.dropEffect = 'copy'
      if (entry?.isDirectory) setDragging('folder')
      else if (file) setDragging(isRule(file, ruleArea) ? 'rule' : null)
      else if (item?.type && !['application/octet-stream', 'application/json'].includes(item.type)) return clear()
      else setDragging(ruleArea ? 'rule' : enabled ? 'unknown' : null)
      // Cancelling an external drag may stop dragover without sending dragleave or dragend.
      window.clearTimeout(expiry)
      expiry = window.setTimeout(clear, 1200)
    }
    const onLeave = (event: DragEvent) => {
      if (!event.relatedTarget) clear()
    }
    const onDrop = async (event: DragEvent) => {
      const data = event.dataTransfer
      if (!data?.types.includes('Files') || event.defaultPrevented) return
      event.preventDefault()
      if (blocked()) return
      const files = Array.from(data.files)
      const file = files[0]
      const entry = Array.from(data.items).find(item => item.kind === 'file')?.webkitGetAsEntry?.()
      if (!file) return
      if (files.some(candidate => isRule(candidate, ruleArea)) && (!entry?.isDirectory || files.length > 1)) {
        callbacks.current.onRuleDrop(files)
        return
      }
      const isFolder = entry?.isDirectory ?? (!file.type && !file.size)
      if (!enabled || !isFolder || document.querySelector('.overlay')) {
        if (ruleArea) toast(ruleT('dropInvalid'))
        return
      }
      const api = window.desktopApi
      if (!api) return
      const directory = api.file.pathFor(file)
      if (!directory) { setError(t('couldNotReadTheDroppedFolderPath')); return }
      const inspection = await api.projects.inspectFolder(directory)
      if (!inspection.ok) { setError(inspection.error); return }
      if (inspection.alreadyRegistered) {
        /* 已是项目：直接切过去，由父组件处理 */
        callbacks.current.onImported({ project: { ...(await api.projects.list()).find((p) => p.id === inspection.alreadyRegistered!.id)! }, manifestWritten: false, vaultBound: false })
        return
      }
      setName(inspection.detected.manifest?.name || inspection.detected.folderName)
      setTypes(inspection.detected.types)
      setBindVault(Boolean(inspection.detected.vault))
      setError('')
      setPending({ directory, inspection })
    }
    window.addEventListener('dragenter', onOver)
    window.addEventListener('dragover', onOver)
    window.addEventListener('dragleave', onLeave)
    window.addEventListener('drop', clear, true)
    window.addEventListener('dragend', clear, true)
    window.addEventListener('blur', clear)
    window.addEventListener('drop', onDrop)
    return () => {
      clear()
      window.removeEventListener('dragenter', onOver)
      window.removeEventListener('dragover', onOver)
      window.removeEventListener('dragleave', onLeave)
      window.removeEventListener('drop', clear, true)
      window.removeEventListener('dragend', clear, true)
      window.removeEventListener('blur', clear)
      window.removeEventListener('drop', onDrop)
    }
  }, [enabled, ruleArea])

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
        <div className="folder-drop-overlay" data-drop-kind={dragging} aria-hidden="true">
          <div className="folder-drop-card">
            {dragging !== 'folder' ? <>
              <IconFileImport className="folder-drop-icon" size={28} />
              <div className="folder-drop-title">{ruleT(dragging === 'rule' ? 'dropRule' : 'dropFileOrFolder')}</div>
            </> : <>
            <div className="folder-drop-icon">
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round"><path d="M3 7.5A1.5 1.5 0 0 1 4.5 6H9l2 2h8.5A1.5 1.5 0 0 1 21 9.5V18a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18z" /><path d="M12 10.5v5M9.5 13h5" /></svg>
            </div>
            <div className="folder-drop-title">{t('dropToDetectAProject')}</div>
            <div className="folder-drop-sub">{t('registersThePathWithoutCopyingOrMovingFiles')}</div>
            </>}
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
