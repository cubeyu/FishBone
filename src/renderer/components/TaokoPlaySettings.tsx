import { settingsT as t } from '../messages/settings'
import React, { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'

import { feedbackIssue, feedbackLimits } from '../../shared/feedback-validation'
import { Modal } from './Modal'

type Service = NonNullable<Window['desktopApi']>['taokoplay']
const website = 'https://www.taokoplay.com'

export function OfficialWebsite() {
  const [error, setError] = useState('')
  async function openWebsite() {
    setError('')
    try {
      const result = await window.desktopApi?.app.openUrl(website)
      if (!result || 'error' in result) setError(t('couldNotOpenTheWebsiteTryAgainLater'))
    } catch { setError(t('couldNotOpenTheWebsiteTryAgainLater')) }
  }
  return <div className="set-item">
    <div><div className="t">{t('website')}</div>{error && <p role="alert">{error}</p>}</div>
    <button type="button" className="set-btn" onClick={openWebsite}>{t('openWebsite')}</button>
  </div>
}

function Feedback({ service }: { service: Service }) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [content, setContent] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [showThanks, setShowThanks] = useState(false)

  useEffect(() => {
    if (!showThanks) return
    const timer = window.setTimeout(() => setShowThanks(false), 3000)
    return () => window.clearTimeout(timer)
  }, [showThanks])

  const issue = feedbackIssue(content, name, email)
  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (busy || Boolean(issue)) return
    setBusy(true); setStatus('')
    try {
      await service.feedback({authorName: name.trim(), authorEmail: email.trim() || undefined, content: content.trim()})
      setOpen(false)
      setShowThanks(true)
      setContent(''); setName(''); setEmail('')
    } catch { setStatus(t('couldNotConfirmDeliveryYourDraftIsStillHere')) }
    finally { setBusy(false) }
  }
  return <><div className="set-caption">{t('feedback')}</div>
    <div className="set-group"><div className="set-item">
      <div className="t">{t('issuesAndSuggestions')}</div>
      <button className="set-btn" onClick={() => { setShowThanks(false); setStatus(''); setOpen(true) }}>{t('writeFeedback')}</button>
    </div></div>
    {createPortal(
      <div className={showThanks ? 'feedback-toast' : undefined} role="status">
        {showThanks && t('thankYouForYourFeedback')}
      </div>,
      document.body,
    )}
    <Modal open={open} title={t('feedback')} closable={!busy} onClose={() => { if (!busy) { setOpen(false); setStatus('') } }}>
    <form className="tp-form" onSubmit={submit}>
    <div className="field">
      <label htmlFor="feedback-content">{t('feedback2')}</label>
      <textarea id="feedback-content" autoFocus required aria-describedby="feedback-hint" maxLength={feedbackLimits.maxContent} disabled={busy} value={content} onChange={e => setContent(e.target.value)} rows={4}/>
      <small id="feedback-hint" className="hint">{content.trim() && issue ? issue : t('feedbackMustBeCharacters', { min: feedbackLimits.minContent, max: feedbackLimits.maxContent })}</small>
    </div>
    <div className="field">
      <label htmlFor="feedback-name">{t('nameOrNickname')}</label>
      <input id="feedback-name" required maxLength={feedbackLimits.maxName} disabled={busy} value={name} onChange={e => setName(e.target.value)}/>
    </div>
    <div className="field">
      <label htmlFor="feedback-email">{t('emailOptional')}</label>
      <input id="feedback-email" type="email" maxLength={254} disabled={busy} value={email} onChange={e => setEmail(e.target.value)}/>
    </div>
    <div className="modal-actions"><button type="submit" className="btn-primary" disabled={busy || Boolean(issue)}>{busy ? t('sending') : t('sendFeedback')}</button></div>
    {status && <p role="status">{status}</p>}
  </form></Modal></>
}

export function TaokoPlaySettings() {
  const service = window.desktopApi?.taokoplay
  return <div className="tp-settings">{service ? <Feedback service={service}/> : <p role="status">{t('theDesktopServiceIsUnavailableInThisEnvironment')}</p>}</div>
}
