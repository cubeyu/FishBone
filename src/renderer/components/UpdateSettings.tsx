import { settingsT as t } from '../messages/settings'
import { getLocale } from '../i18n'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { UpdateChannel, UpdateChangelog, UpdateState } from '../../shared/desktop-api'
import type { ReleaseNoteEntry } from '../../shared/release-notes'
import { Modal } from './Modal'

const channelNote: Record<UpdateChannel, string> = {
  get auto() { return t('directDistributionNewVersionsDownloadAutomaticallySelectUpdateNow') },
  get manual() { return t('thisIsAnUnsignedMacosBuildNewVersionsCan') },
  get 'app-store'() { return t('thisVersionIsDistributedAndUpdatedThroughTheMac') },
  get 'microsoft-store'() { return t('thisVersionIsDistributedAndUpdatedThroughMicrosoftStore') },
  get development() { return t('updatesAreDisabledInDevelopmentPackagedAppsUseTheir') },
}

const formatDay = (iso: string): string => {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString(getLocale())
}

function statusText(state: UpdateState): string {
  switch (state.status) {
    case 'checking': return t('checking')
    case 'none': return state.message ?? t('youAreUpToDate')
    case 'available': return t('newVersionVAvailable', { version: state.version ?? '—' })
    case 'downloading': return t('downloading', { percent: state.progress ?? 0 })
    case 'downloaded': return t('vDownloadedSelectUpdateNowToInstall', { version: state.version ?? '—' })
    case 'error': return state.message ?? t('updateFailed')
    default: return t('notCheckedYet')
  }
}

export function UpdateSettings() {
  const api = window.desktopApi?.updater
  const appApi = window.desktopApi?.app
  const [state, setState] = useState<UpdateState | null>(null)
  const [busy, setBusy] = useState(false)
  const [changelog, setChangelog] = useState<UpdateChangelog | null>(null)
  const [changelogLoading, setChangelogLoading] = useState(false)
  const [changelogError, setChangelogError] = useState('')
  const [selectedVersion, setSelectedVersion] = useState<ReleaseNoteEntry | null>(null)

  useEffect(() => {
    if (!api) return
    let alive = true
    api.get().then((next) => { if (alive) setState(next) }).catch(() => undefined)
    const unsubscribe = api.onState((next) => setState(next))
    return () => { alive = false; unsubscribe() }
  }, [api])

  const loadChangelog = useCallback(() => {
    if (!api) { setChangelogError(t('releaseNotesAreUnavailableInThisEnvironment')); return }
    setChangelogError('')
    setChangelogLoading(true)
    api.changelog()
      .then((data) => setChangelog(data))
      .catch((error: Error) => setChangelogError(error.message || t('couldNotLoadReleaseNotes')))
      .finally(() => setChangelogLoading(false))
  }, [api])

  useEffect(() => { loadChangelog() }, [loadChangelog])

  /* 进入更新页自动检查一次；auto 渠道由主进程自动下载，这里只负责触发探测 */
  const autoCheckedRef = useRef(false)
  useEffect(() => {
    if (!state || !api || autoCheckedRef.current) return
    autoCheckedRef.current = true
    if (state.channel !== 'auto' && state.channel !== 'manual') return
    if (state.status === 'checking' || state.status === 'available' ||
        state.status === 'downloading' || state.status === 'downloaded') return
    void api.check().then(setState).catch(() => undefined)
  }, [state, api])

  async function run(action: () => Promise<UpdateState>) {
    setBusy(true)
    try { setState(await action()) } finally { setBusy(false) }
  }

  if (!state) return <p className="set-hint">{t('loadingUpdateStatus')}</p>

  const checkable = state.channel === 'auto' || state.channel === 'manual'
  // 开发模式没有更新来源，但保留按钮并明确禁用，避免状态行看起来缺少操作
  const canCheck = checkable || state.channel === 'development'
  const canDownload = state.channel === 'auto' && state.status === 'available'
  const canInstall = state.channel === 'auto' && state.status === 'downloaded'
  const canOpenRelease = state.channel === 'manual' && (state.status === 'available' || state.status === 'none' || state.status === 'error')
  const currentVersion = state.currentVersion.replace(/^v/i, '')
  const versions = changelog?.entries ?? []

  return (
    <>
      <h4>{t('updates')}</h4>
      <div className="set-caption">{t('versionAndChannel')}</div>
      <div className="set-group">
        <div className="set-item">
          <div>
            <div className="t">{t('currentVersion')}</div>
            <div className="d">{channelNote[state.channel]}</div>
          </div>
          <strong className="v">v{state.currentVersion}</strong>
        </div>
        <div className="set-item">
          <div>
            <div className="t">{t('status')}</div>
            <div className="d">{statusText(state)}</div>
          </div>
          <div className="set-inline-actions">
            {canOpenRelease && (
              <button className="set-btn" onClick={() => { void api?.openRelease() }}>{t('openReleasesPage')}</button>
            )}
            {canDownload && (
              <button className="set-btn" disabled={busy} onClick={() => { if (api) void run(() => api.download()) }}>
                {busy ? t('downloading2') : t('downloadUpdate')}
              </button>
            )}
            {canInstall && (
              <button className="set-btn" onClick={() => { void api?.install() }}>{t('updateNow')}</button>
            )}
            {canCheck && state.status !== 'downloading' && !canDownload && !canInstall && (
              <button
                className="set-btn"
                disabled={busy || state.status === 'checking' || !checkable}
                title={checkable ? undefined : t('updatesAreDisabledInDevelopment')}
                onClick={() => { if (api && checkable) void run(() => api.check()) }}
              >
                {busy ? t('checking2') : t('checkForUpdates')}
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="set-caption">
        {t('versionHistory')}{changelog ? t('versions', { count: versions.length }) : ''}
      </div>
      {changelogLoading && <p className="set-hint">{t('loadingVersionHistory')}</p>}
      {changelogError && (
        <div className="update-changelog-error">
          <p className="form-error">{changelogError}</p>
          <button className="set-btn" onClick={loadChangelog}>{t('retry')}</button>
        </div>
      )}
      {!changelogLoading && !changelogError && versions.length === 0 && (
        <p className="set-hint">{t('noVersionHistoryYet')}</p>
      )}
      {versions.length > 0 && (
        <div className="set-group update-versions">
          {versions.map((entry) => {
            const current = entry.version === currentVersion
            return (
              <div key={`${entry.version}-${entry.url}`} className={`update-version-row${current ? ' current' : ''}`}>
                <div className="update-version-main">
                  <strong>v{entry.version}</strong>
                  {current && <span className="update-changelog-current">{t('currentVersion')}</span>}
                  <span className="update-version-date">{formatDay(entry.publishedAt)}</span>
                </div>
                <button className="set-btn" onClick={() => setSelectedVersion(entry)}>{t('viewReleaseNotes')}</button>
              </div>
            )
          })}
        </div>
      )}

      <Modal
        open={Boolean(selectedVersion)}
        onClose={() => setSelectedVersion(null)}
        title={selectedVersion ? t('vReleaseNotes', { version: selectedVersion.version }) : t('releaseNotes2')}
        width={620}
        footer={<>
          <button
            className="btn-ghost"
            onClick={() => {
              const url = selectedVersion?.url || changelog?.sourceUrl
              if (url) void appApi?.openUrl(url)
            }}
          >{t('viewOnGithub')}</button>
          <button className="btn-primary" onClick={() => setSelectedVersion(null)}>{t('close')}</button>
        </>}
      >
        {selectedVersion && (
          <>
            <div className="update-changelog-head">
              <strong>v{selectedVersion.version}</strong>
              {selectedVersion.version === currentVersion && (
                <span className="update-changelog-current">{t('currentVersion')}</span>
              )}
              <span className="update-changelog-date">{formatDay(selectedVersion.publishedAt)}</span>
            </div>
            <div className="update-changelog-single">
              <pre className="update-changelog-notes">{selectedVersion.notes}</pre>
            </div>
          </>
        )}
      </Modal>
    </>
  )
}
