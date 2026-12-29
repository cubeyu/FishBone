import { useCallback, useEffect, useRef, useState } from 'react'
import { useLocale } from '../../../use-locale'
import { savedAppsMessages as t } from '../../../messages/savedApps'
import type { DiscoveryParamValues } from '../../../../shared/discovery'
import type { SavedAppVersionEntry } from '../../../../shared/saved-apps'
import { SaIcon, SaSpinner } from './icons'
import { savedAppsError } from './helpers'

/** 详情抽屉 → 版本 tab：版本历史（网页端 catalog 代理，通常最近 25 条左右）。 */
export function SavedAppVersionsTab({ appleId, country, tab, params, sourceId }: {
  appleId: string
  country: string
  tab?: string
  params?: DiscoveryParamValues
  sourceId?: string
}) {
  useLocale()
  const [versions, setVersions] = useState<SavedAppVersionEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [stale, setStale] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [openNotes, setOpenNotes] = useState<Set<string>>(() => new Set())
  const seqRef = useRef(0)

  const load = useCallback(async (force = false) => {
    const api = window.desktopApi?.savedApps
    if (!api) { setError(t('versionsError')); setLoading(false); return }
    const seq = ++seqRef.current
    setLoading(true)
    setError(null)
    try {
      const result = await api.versions(appleId, country, { force, tab, params, sourceId })
      if (seq !== seqRef.current) return
      setVersions(result.versions)
      setStale(Boolean(result.stale))
      setOpenNotes(new Set())
    } catch (err) {
      if (seq !== seqRef.current) return
      setError(savedAppsError(err, t('versionsError')))
    } finally {
      if (seq === seqRef.current) setLoading(false)
    }
  }, [appleId, country, tab, params, sourceId])

  useEffect(() => {
    setVersions([])
    setStale(false)
    void load(false)
    return () => { seqRef.current += 1 }
  }, [load])

  const toggleNotes = (version: string) => {
    setOpenNotes((prev) => {
      const next = new Set(prev)
      if (next.has(version)) next.delete(version)
      else next.add(version)
      return next
    })
  }

  const LONG_NOTES = 140

  return (
    <div className="sa-versions">
      <div className="sa-versions-head">
        <div className="sa-sec-label">{t('versionsTitle')}</div>
        <button type="button" className="sa-icon-btn" title={t('versionsRefresh')} aria-label={t('versionsRefresh')} disabled={loading} onClick={() => void load(true)}>
          {loading ? <SaSpinner size={13} /> : <SaIcon name="refresh" size={13} />}
        </button>
      </div>

      {!loading && (stale || (error && versions.length > 0)) && <div className="sa-reviews-note" role="status">{t('localCatalogCopy')}</div>}
      {loading ? (
        <div className="sa-versions-loading" aria-busy="true" aria-label={t('versionsLoading')} role="status">
          {[0, 1, 2].map((index) => (
            <div className="sa-version-row sa-version-skel" key={index}>
              <span className="sa-skel sa-version-skel-ver" />
              <span className="sa-skel sa-version-skel-date" />
              <span className="sa-skel sa-review-skel-line" />
            </div>
          ))}
        </div>
      ) : error && versions.length === 0 ? (
        <div className="sa-state-card" role="alert">
          <span className="sa-state-ico"><SaIcon name="alert" size={22} /></span>
          <h3>{t('versionsError')}</h3>
          <p>{error}</p>
          <button type="button" className="sa-btn sa-btn-primary" onClick={() => void load(false)}>{t('retry')}</button>
        </div>
      ) : versions.length === 0 ? (
        <div className="sa-state-card sa-versions-empty">
          <span className="sa-state-ico"><SaIcon name="tag" size={22} /></span>
          <h3>{t('versionsEmpty')}</h3>
          <p>{t('versionsEmptyHint')}</p>
        </div>
      ) : (
        <>
          <div className="sa-versions-list" role="list" aria-label={t('versionsTitle')}>
            {versions.map((entry) => {
              const open = openNotes.has(entry.version)
              const long = entry.releaseNotes.length > LONG_NOTES
              return (
                <div className="sa-version-row" key={entry.version + entry.releaseDate} role="listitem">
                  <div className="sa-version-top">
                    <span className="sa-version-tag">{t('versionShort', { version: entry.version })}</span>
                    <span className="sa-version-date">{entry.releaseDate || '—'}</span>
                  </div>
                  {entry.releaseNotes && (
                    <>
                      <p className={`sa-version-notes${long && !open ? ' clamp' : ''}`}>{entry.releaseNotes}</p>
                      {long && (
                        <button type="button" className="sa-more-link" onClick={() => toggleNotes(entry.version)}>
                          {open ? t('reviewsCollapse') : t('reviewsExpand')}
                        </button>
                      )}
                    </>
                  )}
                </div>
              )
            })}
          </div>
          <div className="sa-reviews-note"><SaIcon name="info" size={13} /><span>{t('versionsSourceNote', { count: versions.length })}</span></div>
        </>
      )}
    </div>
  )
}
