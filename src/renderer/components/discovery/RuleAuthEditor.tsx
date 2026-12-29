import { useState } from 'react'
import type { DiscoveryRule, DiscoveryRuleAuth } from '../../../shared/discovery'
import { discoveryBrowserT as t } from '../../messages/discoveryBrowser'
import { useLocale } from '../../use-locale'

function listOf(value: string): string[] {
  return [...new Set(value.split(/[\n,，]/).map(item => item.trim()).filter(Boolean))]
}

export function RuleAuthEditor({ rule, auth, onChange }: {
  rule: DiscoveryRule
  auth?: DiscoveryRuleAuth
  onChange: (auth: DiscoveryRuleAuth | undefined) => void
}) {
  useLocale()
  const [domains, setDomains] = useState(auth?.cookieDomains?.join('\n') ?? '')
  const [names, setNames] = useState(auth?.cookieNames?.join(', ') ?? '')
  const [capabilities, setCapabilities] = useState(auth?.capabilities?.join(', ') ?? '')
  if (rule.browser || auth?.type === 'browser') {
    const origin = `https://${rule.domain.toLowerCase()}`
    const valid = auth?.loginUrl?.startsWith(`${origin}/`) && !/[?#\\]/.test(auth.loginUrl)
    return <div className="dr-auth-editor">
      <div className="dr-auth-head">
        <strong>{t('accountAccess')}</strong>
        <span>{t(auth?.type === 'browser' ? 'browserSession' : 'accountAccessNone')}</span>
      </div>
      {auth?.type === 'browser' && <div className="field">
        <label>{t('accountAccessLogin')}</label>
        <input type="url" aria-label={t('accountAccessLogin')} aria-invalid={!valid} value={auth.loginUrl ?? ''} placeholder={`${origin}/login`}
          onChange={event => onChange({ ...auth, loginUrl: event.target.value })} />
        <p className={valid ? 'dr-request-hint' : 'dr-error'}>{t('browserLoginOrigin', { domain: rule.domain })}</p>
      </div>}
    </div>
  }

  function setType(next: string) {
    if (!next) { onChange(undefined); return }
    const value = next as DiscoveryRuleAuth['type']
    const updated: DiscoveryRuleAuth = { type: value }
    if (auth?.label) updated.label = auth.label
    if (auth?.labelEn) updated.labelEn = auth.labelEn
    if (auth?.loginUrl) updated.loginUrl = auth.loginUrl
    if (auth?.capabilities?.length) updated.capabilities = auth.capabilities
    if (auth?.required) updated.required = true
    if (value === 'cookie') {
      if (auth?.cookieDomains?.length) updated.cookieDomains = auth.cookieDomains
      if (auth?.cookieNames?.length) updated.cookieNames = auth.cookieNames
    }
    onChange(updated)
  }

  function setCookieDomains(value: string) { setDomains(value); if (auth) onChange({ ...auth, cookieDomains: listOf(value) }) }
  function setCookieNames(value: string) { setNames(value); if (auth) onChange({ ...auth, cookieNames: listOf(value) }) }
  function setCapabilityList(value: string) { setCapabilities(value); if (auth) onChange({ ...auth, capabilities: listOf(value) }) }

  return <div className="dr-auth-editor">
    <div className="dr-auth-head">
      <strong>{t('accountAccess')}</strong>
      <span className="dr-request-hint">{t('accountAccessHint')}</span>
    </div>
    <div className="field dr-auth-method">
      <label>{t('accountAccessType')}</label>
      <div className="task-tabs dr-auth-tabs" role="tablist" aria-label={t('accountAccessType')}>
        {[{ value: '', label: t('accountAccessNone') }, { value: 'token', label: t('accountToken') }, { value: 'cookie', label: t('accountCookie') }].map(option =>
          <button key={option.value} type="button" role="tab" aria-selected={(auth?.type ?? '') === option.value}
            className={(auth?.type ?? '') === option.value ? 'active' : ''}
            onClick={() => setType(option.value)}>{option.label}</button>)}
      </div>
    </div>
    {auth && <>
      <div className="form-row form-row-2">
        <div className="field"><label>{t('accountAccessLabel')}</label>
          <input value={auth.label ?? ''} maxLength={24} onChange={event => onChange({ ...auth, label: event.target.value })} />
        </div>
        <div className="field"><label>{t('accountAccessLabelEn')}</label>
          <input value={auth.labelEn ?? ''} maxLength={48} onChange={event => onChange({ ...auth, labelEn: event.target.value })} />
        </div>
      </div>
      <div className="field"><label>{t('accountAccessLogin')}</label>
        <input value={auth.loginUrl ?? ''} placeholder="https://example.com/login" onChange={event => onChange({ ...auth, loginUrl: event.target.value })} />
      </div>
      {auth.type === 'cookie' && <>
        <div className="field"><label>{t('accountAccessCookieDomains')}</label>
          <textarea className="dr-mono" rows={2} spellCheck={false} value={domains}
            placeholder={`${rule.domain}\n${rule.apiDomain}`} onChange={event => setCookieDomains(event.target.value)} />
        </div>
        <div className="field"><label>{t('accountAccessCookieNames')}</label>
          <input value={names} placeholder="web_session, a1, webId" spellCheck={false} onChange={event => setCookieNames(event.target.value)} />
        </div>
      </>}
      <div className="field"><label>{t('accountAccessCapabilities')}</label>
        <input value={capabilities} placeholder={t('accountAccessCapabilitiesHint')} spellCheck={false} onChange={event => setCapabilityList(event.target.value)} />
      </div>
      <label className="dr-check">
        <input type="checkbox" checked={auth.required === true} onChange={event => onChange({ ...auth, required: event.target.checked })} />
        <span>{t('accountAccessRequired')}</span>
      </label>
      <p className="dr-request-hint dr-auth-required-hint">{t('accountAccessRequiredHint')}</p>
    </>}
  </div>
}
