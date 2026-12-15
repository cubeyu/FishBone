import { projectsT as t } from '../messages/projects'
import { useEffect, useId, useState } from 'react'
import type { Project } from '../../shared/models'
import './ProjectStorageList.css'

type FolderSize = Awaited<ReturnType<NonNullable<Window['desktopApi']>['projects']['folderSize']>>

function sizeLabel(result?: FolderSize): string {
  if (!result) return t('calculating')
  if (result.status === 'missing') return t('folderNotFound')
  if (result.status === 'unavailable' || result.bytes === null) return t('couldNotCalculate')
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
  let amount = result.bytes
  let unit = 0
  while (amount >= 1000 && unit < units.length - 1) { amount /= 1000; unit++ }
  const size = `${Number(amount.toFixed(1))} ${units[unit]}`
  return result.status === 'partial' ? t('partial', { size: size }) : size
}

function StorageRow({ project, size, onMoved }: { project: Project; size?: FolderSize; onMoved?: (project: Project) => void }) {
  const [error, setError] = useState('')
  const [opening, setOpening] = useState(false)
  const [moving, setMoving] = useState(false)
  const { directory, name } = project
  async function moveFolder() {
    if (!directory || moving) return
    setMoving(true)
    setError('')
    try {
      const base = await window.desktopApi?.dialog.pickDirectory()
      if (!base) return
      const result = await window.desktopApi?.projects.moveFolder(project.id, base)
      if (!result) setError(t('cannotMoveTheProjectFolderRightNow'))
      else if ('error' in result) setError(t('couldNotMove', { error: result.error }))
      else onMoved?.(result.project)
    } catch (cause) {
      setError(cause instanceof Error ? t('couldNotMove', { error: cause.message }) : t('couldNotMoveFolder'))
    } finally { setMoving(false) }
  }

  async function openFolder() {
    if (!directory || opening) return
    setOpening(true)
    setError('')
    try {
      const result = await window.desktopApi?.fs.openPath(directory)
      if (!result) setError(t('cannotOpenTheFolderRightNow'))
      else if ('error' in result) setError(t('couldNotOpenFolder', { error: result.error }))
    } catch (cause) {
      setError(cause instanceof Error ? t('couldNotOpenFolder', { error: cause.message }) : t('couldNotOpenFolder2'))
    } finally { setOpening(false) }
  }
  return <div className="set-item set-item-path">
    <div className="set-item-path-main">
      <div className="t" title={name}>{name}</div>
      {directory ? <code className="set-path set-path-inline" title={directory}>{directory}</code> : <span className="d">{t('projectFolderNotSet')}</span>}
      {error && <span className="form-error" role="alert">{error}</span>}
    </div>
    <span className="project-storage-size">{directory ? sizeLabel(size) : '—'}</span>
    <div className="project-storage-actions">
      <button
        type="button"
        className="set-btn"
        disabled={!directory || moving || size?.status === 'missing'}
        aria-label={t('moveFolderFor', { name: name })}
        title={t('selectADestinationTheProjectWillMoveIntoA')}
        onClick={moveFolder}
      >{moving ? t('moving') : t('moveTo')}</button>
      <button
        type="button"
        className="set-btn"
        disabled={!directory || opening || size?.status === 'missing'}
        aria-label={t('openFolderFor', { name: name })}
        onClick={openFolder}
      >{t('openFolder')}</button>
    </div>
  </div>
}

export function ProjectStorageList({ projects, onMoved }: { projects: Project[]; onMoved?: (project: Project) => void }) {
  const heading = useId()
  const [sizes, setSizes] = useState<Map<string, FolderSize>>(new Map())
  useEffect(() => {
    let cancelled = false
    const folders = projects.filter(project => project.directory)
    let next = 0
    setSizes(new Map())
    async function worker() {
      while (!cancelled && next < folders.length) {
        const { id } = folders[next++]
        let result: FolderSize
        try {
          result = await window.desktopApi?.projects.folderSize(id) ?? { bytes: null, status: 'unavailable' }
        } catch { result = { bytes: null, status: 'unavailable' } }
        if (!cancelled) setSizes(current => new Map(current).set(id, result))
      }
    }
    // Defer dispatch until after effect cleanup in React Strict Mode.
    queueMicrotask(() => { void worker(); void worker() })
    return () => { cancelled = true }
  }, [projects])

  return <section className="project-storage-list" aria-labelledby={heading}>
    <div id={heading} className="set-caption">{t('projectManagement')}</div>
    <div className="set-group">
      {projects.length === 0 && <div className="set-item"><span className="d">{t('noProjectsYet')}</span></div>}
      {projects.map(project => <StorageRow key={JSON.stringify([project.id, project.directory])} project={project} size={sizes.get(project.id)} onMoved={onMoved} />)}
    </div>
  </section>
}
