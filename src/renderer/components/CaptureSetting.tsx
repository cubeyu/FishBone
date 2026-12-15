import { settingsT as t } from '../messages/settings'
import { useEffect, useState } from 'react'
import type { CaptureAutoConfirm } from '../../shared/capture'

const SECOND_OPTIONS = [3, 5, 8, 10] as const

/** Settings → General → Agent 收录：自动确认开关与倒计时秒数。 */
export function CaptureSetting() {
  const api = window.desktopApi?.capture
  const [settings, setSettings] = useState<CaptureAutoConfirm | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!api) return
    let alive = true
    void api.getSettings()
      .then((next) => { if (alive) setSettings(next) })
      .catch(() => { if (alive) setError(t('captureSettingsAreCurrentlyUnavailable')) })
    return () => { alive = false }
  }, [api])

  async function update(patch: Partial<CaptureAutoConfirm>): Promise<void> {
    if (!api || busy || !settings) return
    setBusy(true)
    setError('')
    try {
      setSettings(await api.setSettings(patch))
    } catch {
      setError(t('couldNotUpdateCaptureSettingsTryAgain'))
    } finally {
      setBusy(false)
    }
  }

  const enabled = settings?.enabled ?? true
  const seconds = settings?.seconds ?? 5
  const options = [...new Set([...SECOND_OPTIONS, seconds])].sort((left, right) => left - right)

  return (
    <>
      <div className="set-caption">{t('agentCapture')}</div>
      <div className="set-group">
        <div className="set-item">
          <div>
            <div className="t">{t('confirmCapturesAutomatically')}</div>
            <div className="d">
              {api
                ? t('afterAnAgentSubmitsACaptureTheCardIn')
                : t('enableThisInTheFishboneDesktopApp')}
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-label={t('confirmCapturesAutomatically')}
            aria-checked={enabled}
            className={`switch${enabled ? ' on' : ''}`}
            disabled={!api || settings === null || busy}
            onClick={() => { void update({ enabled: !enabled }) }}
          >
            <span className="switch-knob" />
          </button>
        </div>
        <div className="set-item">
          <div>
            <div className="t">{t('autoConfirmCountdown')}</div>
            <div className="d">{t('savesWhenTimeIsUpEditingPausesTheCountdown')}</div>
          </div>
          <div className="task-tabs" role="group" aria-label={t('secondsBeforeAutoConfirm')}>
            {options.map((value) => (
              <button
                key={value}
                type="button"
                className={seconds === value ? 'active' : undefined}
                aria-pressed={seconds === value}
                disabled={!api || settings === null || busy || !enabled}
                onClick={() => { void update({ seconds: value }) }}
              >
                {t('confirmAfterSeconds', { seconds: value })}</button>
            ))}
          </div>
        </div>
        {error ? (
          <div className="set-item">
            <div className="d" role="alert">{error}</div>
          </div>
        ) : null}
      </div>
    </>
  )
}
