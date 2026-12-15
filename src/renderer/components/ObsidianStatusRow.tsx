import { settingsT as t } from '../messages/settings'
import { useEffect, useState } from 'react'

type Detection = 'checking' | 'installed' | 'not-detected' | 'failed'

const statusLabels: Record<Detection, string> = {
  get checking() { return t('detecting') },
  get installed() { return t('obsidianDetected') },
  get 'not-detected'() { return t('obsidianNotDetected') },
  get failed() { return t('detectionFailedTryAgain') },
}

export function ObsidianStatusRow() {
  const [status, setStatus] = useState<Detection>('checking')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const vault = window.desktopApi?.vault
    if (!vault?.obsidianStatus) {
      setStatus('failed')
      return
    }
    let current = true
    vault.obsidianStatus().then(result => {
      if (current) setStatus(result.installed ? 'installed' : 'not-detected')
    }).catch(() => {
      if (current) setStatus('failed')
    })
    return () => { current = false }
  }, [attempt])

  return (
    <div className="set-item">
      <div>
        <div className="t">{t('obsidianDetection')}</div>
        <div className="d" role="status">{statusLabels[status]}</div>
        {status === 'not-detected' && <div className="d">{t('youCanStillUseTheKnowledgeBaseInFishbone')}</div>}
      </div>
      <button type="button" className="set-btn" disabled={status === 'checking'} onClick={() => {
        setStatus('checking')
        setAttempt(value => value + 1)
      }}>{t('detectAgain')}</button>
    </div>
  )
}
