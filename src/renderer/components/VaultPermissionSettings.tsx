import { settingsT as t } from '../messages/settings'
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { Project, VaultDocEntry, VaultPermission } from '../../shared/models'
import { findOwnPermission, isSameVaultRoot, resolveVaultAccess } from '../../shared/vault-permissions'
import { Icon } from './common/ui'
import {
  docSmall, folderSmall, fileGlyph, imageGlyph, denyReadGlyph, denyWriteGlyph, textGlyph, videoGlyph,
} from './knowledge/icons'
import './VaultPermissionSettings.css'

interface Row {
  path: string
  title: string
  kind: 'file' | 'dir'
  fileKind?: VaultDocEntry['kind']
}

type FilterId = 'all' | 'read' | 'write' | 'restricted'

/** 读取当前语言的显示标签；业务标识保持原值。 */
function getFilters(): Array<{ id: FilterId; label: string }> { return [
  { id: 'all', get label() { return t('all') } },
  { id: 'read', get label() { return t('blockReads') } },
  { id: 'write', get label() { return t('blockWrites') } },
  { id: 'restricted', get label() { return t('restrictedOnly') } },
] }

function rowGlyph(row: Row): ReactNode {
  if (row.kind === 'dir') return folderSmall
  if (row.fileKind === 'image') return imageGlyph
  if (row.fileKind === 'video') return videoGlyph
  if (row.fileKind === 'text') return textGlyph
  if (row.fileKind === 'other') return fileGlyph
  return docSmall
}

/**
 * 设置 → 集成 → 知识库权限。
 * 列出当前项目的全部知识库文件与文件夹，就地开关两把 MCP 访问锁。
 */
export function VaultPermissionSettings({ projects }: { projects: Project[] }) {
  const api = window.desktopApi
  const vaultProjects = useMemo(() => projects.filter((item) => !!item.vaultRoot), [projects])
  const [projectId, setProjectId] = useState('')
  const [rows, setRows] = useState<Row[]>([])
  const [permissions, setPermissions] = useState<VaultPermission[]>([])
  const [rootPath, setRootPath] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<FilterId>('all')
  const [mcp, setMcp] = useState<{ enabled: boolean; allowWrite: boolean } | null>(null)
  const [mcpLoaded, setMcpLoaded] = useState(false)

  useEffect(() => {
    if (vaultProjects.some((item) => item.id === projectId)) return
    setProjectId(vaultProjects[0]?.id ?? '')
  }, [vaultProjects, projectId])

  const project = vaultProjects.find((item) => item.id === projectId)

  useEffect(() => {
    if (!api) { setMcpLoaded(true); return }
    api.mcp.status()
      .then((status) => setMcp({ enabled: status.enabled, allowWrite: status.allowWrite }))
      .catch(() => undefined)
      .finally(() => setMcpLoaded(true))
  }, [api])

  const load = useCallback(async () => {
    if (!api || !project?.vaultRoot) {
      setRows([])
      setPermissions([])
      setRootPath(null)
      return
    }
    setLoading(true)
    setError('')
    try {
      const [files, folders, perms] = await Promise.all([
        api.vault.listDocs(project.id),
        api.vault.listFolders(project.id).catch(() => [] as string[]),
        api.vault.permissions(project.id),
      ])
      setRows([
        ...folders.map((path) => ({
          path,
          title: path.split('/').pop() ?? path,
          kind: 'dir' as const,
        })),
        ...files.map((file) => ({
          path: file.path,
          title: file.title,
          kind: 'file' as const,
          fileKind: file.kind,
        })),
      ])
      setPermissions(perms.items)
      setRootPath(perms.rootPath)
    } catch (cause) {
      setRows([])
      setError(cause instanceof Error ? cause.message : t('couldNotLoadKnowledgeBase'))
    } finally {
      setLoading(false)
    }
  }, [api, project?.id, project?.vaultRoot])

  useEffect(() => { void load() }, [load])

  const accessOf = useCallback(
    (row: Row) => resolveVaultAccess(permissions, rootPath, row.path),
    [permissions, rootPath],
  )

  const stale = useMemo(
    () => permissions.filter((item) => !isSameVaultRoot(item.vaultRoot, rootPath)),
    [permissions, rootPath],
  )

  const counts = useMemo(() => {
    let files = 0
    let dirs = 0
    for (const row of rows) {
      const access = resolveVaultAccess(permissions, rootPath, row.path)
      if (!access.denyRead && !access.denyWrite) continue
      if (row.kind === 'dir') dirs += 1
      else files += 1
    }
    return { files, dirs }
  }, [rows, permissions, rootPath])

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    return rows.filter((row) => {
      if (keyword && !`${row.title} ${row.path}`.toLowerCase().includes(keyword)) return false
      const access = resolveVaultAccess(permissions, rootPath, row.path)
      if (filter === 'read') return access.denyRead
      if (filter === 'write') return access.denyWrite
      if (filter === 'restricted') return access.denyRead || access.denyWrite
      return true
    })
  }, [rows, permissions, rootPath, query, filter])

  async function toggle(row: Row, patch: { denyRead?: boolean; denyWrite?: boolean }) {
    if (!api || !project) return
    try {
      const result = await api.vault.setPermission(project.id, row.path, row.kind, patch)
      setPermissions((current) => {
        const rest = current.filter((item) => !(
          isSameVaultRoot(item.vaultRoot, rootPath) && item.path.toLowerCase() === row.path.toLowerCase()
        ))
        return result ? [...rest, result] : rest
      })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('couldNotSaveAccessRestrictions'))
    }
  }

  async function clearRow(row: Row) {
    if (!api || !project) return
    try {
      await api.vault.clearPermission(project.id, row.path)
      setPermissions((current) => current.filter((item) => !(
        isSameVaultRoot(item.vaultRoot, rootPath) && item.path.toLowerCase() === row.path.toLowerCase()
      )))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('couldNotClearAccessRestrictions'))
    }
  }

  async function clearStale() {
    if (!api || !project) return
    try {
      for (const item of stale) await api.vault.clearPermission(project.id, item.path)
      setPermissions((current) => current.filter((item) => isSameVaultRoot(item.vaultRoot, rootPath)))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('couldNotClearObsoleteRecords'))
    }
  }

  return (
    <>
      <h4>{t('knowledgeBasePermissions')}</h4>
      <p className="set-hint">
        {t('setAgentsMcpAccessToKnowledgeBaseFilesLocks')}</p>

      {mcpLoaded && (
        <div className={`vp-notice ${!mcp?.enabled ? 'off' : mcp.allowWrite ? 'ok' : 'warn'}`}>
          <Icon name="info" size={14} />
          <span>
            {!mcp?.enabled
              ? t('mcpIsDisabledTheseRestrictionsCurrentlyDoNotApply')
              : mcp.allowWrite
                ? t('mcpIsEnabledWithWriteAccessBothLocksApply')
                : t('mcpIsReadOnlyWriteLocksAreConfiguredBut')}
          </span>
        </div>
      )}

      <div className="set-caption">{t('project')}</div>
      {vaultProjects.length === 0 ? (
        <div className="set-group">
          <div className="set-item">
            <span className="d">{t('noProjectsHaveALinkedKnowledgeBaseLinkAn')}</span>
          </div>
        </div>
      ) : (
        <div className="vp-projects">
          {vaultProjects.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`vp-project${item.id === projectId ? ' active' : ''}`}
              title={item.vaultRoot}
              onClick={() => setProjectId(item.id)}
            >
              <span className="vp-project-name">{item.name}</span>
              <span className="vp-project-path">{item.vaultRoot?.split(/[\\/]/).pop() ?? ''}</span>
            </button>
          ))}
        </div>
      )}

      {project && (
        <>
          <div className="set-caption">{t('accessRestrictions')}</div>
          <div className="vp-toolbar">
            <label className="vp-search">
              <Icon name="search" size={14} />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t('searchTitleOrPath')}
                spellCheck={false}
              />
            </label>
            <div className="vp-filters">
              {getFilters().map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className={`vp-filter${filter === item.id ? ' active' : ''}`}
                  onClick={() => setFilter(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <span className="vp-stats">{t('permissionCounts', { files: counts.files, folders: counts.dirs })}</span>
            <button type="button" className="set-btn" onClick={() => void load()} disabled={loading}>
              {t('refresh')}</button>
          </div>

          {error && <p className="form-error">{error}</p>}

          {stale.length > 0 && (
            <div className="vp-stale">
              <span>
                {t('stalePermissions', { count: stale.length })}</span>
              <button type="button" className="set-btn" onClick={() => void clearStale()}>{t('clear')}</button>
            </div>
          )}

          <div className="set-group vp-list">
            {loading && <div className="set-item"><span className="d">{t('loading2')}</span></div>}
            {!loading && filtered.length === 0 && (
              <div className="set-item">
                <span className="d">{rows.length === 0 ? t('noFilesInThisKnowledgeBaseYet') : t('noMatchingFiles')}</span>
              </div>
            )}
            {!loading && filtered.map((row) => {
              const own = findOwnPermission(permissions, rootPath, row.path)
              const access = accessOf(row)
              const readInherited = access.denyRead && !own?.denyRead
              const writeInherited = access.denyWrite && !own?.denyWrite
              return (
                <div className="set-item vp-row" key={`${row.kind}:${row.path}`}>
                  <div className="vp-row-main">
                    <span className={`vp-row-icon${row.kind === 'dir' ? ' dir' : ''}`}>{rowGlyph(row)}</span>
                    <div className="vp-row-text">
                      <div className="t">{row.title}</div>
                      <div className="d">{row.path}{row.kind === 'dir' ? t('folder2') : ''}</div>
                    </div>
                  </div>
                  <div className="vp-row-side">
                    {row.kind === 'file' && access.denyRead && !access.denyWrite && (
                      <span className="vp-tag" title={t('agentsCannotSeeThisFileButCanStillWrite')}>{t('writeOnly')}</span>
                    )}
                    {access.readFrom && <span className="vp-source">{t('readLockInherited', { path: access.readFrom })}</span>}
                    {access.writeFrom && <span className="vp-source">{t('writeLockInherited', { path: access.writeFrom })}</span>}
                    <button
                      type="button"
                      className={`vp-lock${access.denyRead ? ' on' : ''}${readInherited ? ' inherited' : ''}`}
                      aria-pressed={access.denyRead}
                      disabled={readInherited}
                      title={readInherited
                          ? t('readsAreBlockedByParentFolderRemoveTheLock', { path: access.readFrom ?? '' })
                        : own?.denyRead ? t('allowReads') : t('blockMcpReads')}
                      onClick={() => void toggle(row, { denyRead: !(own?.denyRead ?? false) })}
                    >
                      {denyReadGlyph(10)}
                      <span>{t('blockReads')}</span>
                    </button>
                    <button
                      type="button"
                      className={`vp-lock${access.denyWrite ? ' on' : ''}${writeInherited ? ' inherited' : ''}`}
                      aria-pressed={access.denyWrite}
                      disabled={writeInherited}
                      title={writeInherited
                          ? t('writesAreBlockedByParentFolderRemoveTheLock', { path: access.writeFrom ?? '' })
                        : own?.denyWrite ? t('allowWrites') : t('blockMcpWrites')}
                      onClick={() => void toggle(row, { denyWrite: !(own?.denyWrite ?? false) })}
                    >
                      {denyWriteGlyph(10)}
                      <span>{t('blockWrites')}</span>
                    </button>
                    {own && (
                      <button
                        type="button"
                        className="set-btn vp-clear"
                        title={t('clearsOnlyThisItemSOwnRestrictionsInheritedFolder')}
                        onClick={() => void clearRow(row)}
                      >
                        {t('clear2')}</button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </>
      )}
    </>
  )
}
