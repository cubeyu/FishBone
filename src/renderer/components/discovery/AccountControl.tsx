import { useState, type FormEvent } from 'react'
import { IconChevronDown, IconExternalLink, IconLock, IconPencil, IconPlus, IconTrash, IconUser, IconWorld } from '@tabler/icons-react'
import type { DiscoveryAccountInput, DiscoveryAccountState, DiscoveryAccountSummary, DiscoveryLoginInput, DiscoveryRule } from '../../../shared/discovery'
import { discoveryBrowserT as t } from '../../messages/discoveryBrowser'
import { useLocale } from '../../use-locale'
import { Modal } from '../Modal'
import { Dropdown, type DropdownItem } from '../common/Dropdown'
import { confirmDialog } from '../common/confirm'
import { toast } from '../common/Toast'
import { describeError } from './state'

type Editing = 'new' | DiscoveryAccountSummary | null

export interface AccountMenuModule {
  key: string
  label: string
  active: boolean
  onSelect: () => void
}

export interface AccountControlProps {
  rule: DiscoveryRule
  accounts: DiscoveryAccountSummary[]
  activeId: string | null
  onSelect: (channel: string, id: string | null) => Promise<unknown>
  onSave: (input: DiscoveryAccountInput) => Promise<unknown>
  onLogin: (input: DiscoveryLoginInput) => Promise<DiscoveryAccountState | null>
  onRemove: (id: string) => Promise<unknown>
  /** Account-scoped views rendered inside this account menu instead of the public tab bar. */
  modules?: AccountMenuModule[]
}

function statusText(account: DiscoveryAccountSummary): string {
  if (account.status === 'expired') return t('accountExpired')
  if (account.status === 'needs-login') return t('accountNeedsLogin')
  return ''
}

export function AccountControl({ rule, accounts, activeId, onSelect, onSave, onLogin, onRemove, modules = [] }: AccountControlProps) {
  useLocale()
  const auth = rule.auth
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<Editing>(null)
  const [name, setName] = useState('')
  const [username, setUsername] = useState('')
  const [credential, setCredential] = useState('')
  const [saving, setSaving] = useState(false)
  const [browserBusy, setBrowserBusy] = useState(false)
  const [error, setError] = useState('')
  if (!auth) return null
  const active = accounts.find(account => account.id === activeId)
  const activeModule = modules.find(module => module.active)
  const triggerText = active ? (activeModule ? `${active.name} · ${activeModule.label}` : active.name) : t('account')
  const kindLabel = auth.type === 'cookie' ? t('accountCookie') : t('accountToken')
  const isolated = auth.type === 'browser'
  const signIn = isolated ? t('browserSignIn', { domain: rule.domain }) : t('accountBrowserLogin')
  const canBrowserLogin = !!auth.loginUrl && (isolated || (auth.type === 'cookie' && !!auth.cookieNames?.length))

  function beginNew() {
    setEditing('new'); setName(''); setUsername(''); setCredential(''); setError('')
  }
  function beginEdit(account: DiscoveryAccountSummary) {
    setEditing(account); setName(account.name); setUsername(account.username ?? ''); setCredential(''); setError('')
  }
  function close() {
    setOpen(false); setEditing(null); setCredential(''); setError(''); setSaving(false)
  }
  function addAccount() {
    if (isolated) setEditing(null); else beginNew()
    setOpen(true); setError('')
  }
  async function choose(id: string) {
    try { await onSelect(rule.id, id); setOpen(false) }
    catch (cause) { toast(describeError(cause)) }
  }
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!name.trim()) { setError(t('accountName')) ; return }
    if (editing === 'new' && !credential.trim()) { setError(t('accountCredential')); return }
    setSaving(true); setError('')
    try {
      await onSave({
        ...(editing && editing !== 'new' ? { id: editing.id } : {}),
        channel: rule.id,
        name: name.trim(),
        ...(username.trim() ? { username: username.trim() } : {}),
        kind: auth!.type,
        capabilities: auth!.capabilities ?? [],
        ...(credential.trim() ? { value: credential.trim() } : {}),
      })
      setCredential(''); setEditing(null); toast(t('accountSaved'))
    } catch (cause) { setError(describeError(cause)) }
    finally { setSaving(false) }
  }
  async function browserLogin(reconnect?: DiscoveryAccountSummary) {
    if (browserBusy || !canBrowserLogin) return
    const editingAccount = reconnect ?? (editing && editing !== 'new' ? editing : undefined)
    // Leave the name empty when the user has not entered one; main will prefer the signed-in nickname.
    const accountName = name.trim() || editingAccount?.name || ''
    const accountUsername = username.trim() || editingAccount?.username || ''
    setBrowserBusy(true); setError('')
    try {
      const next = await onLogin({
        channel: rule.id,
        ...(editingAccount ? { accountId: editingAccount.id } : {}),
        ...(!isolated && accountName ? { name: accountName } : {}),
        ...(!isolated && accountUsername ? { username: accountUsername } : {}),
      })
      if (!next) return
      setOpen(false); setEditing(null); setCredential(''); setError('')
      toast(t('accountSaved'))
    } catch (cause) { setError(describeError(cause)) }
    finally { setBrowserBusy(false) }
  }

  async function remove(account: DiscoveryAccountSummary) {
    const confirmed = await confirmDialog({ title: t('accountRemoveConfirm', { name: account.name }), message: t('accountRemoveHint'), confirmLabel: t('accountRemove'), danger: true })
    if (!confirmed) return
    try {
      await onRemove(account.id)
      if (editing && editing !== 'new' && editing.id === account.id) setEditing(null)
      toast(t('accountRemoved'))
    } catch (cause) { setError(describeError(cause)) }
  }

  const trigger = <button type="button" className="db-btn source-account-btn source-account-chip source-account-chip-active" aria-pressed="true" aria-label={triggerText} title={triggerText} data-account-id={active?.id}>
    <IconUser size={14} /><span className="db-clip">{triggerText}</span><IconChevronDown size={14} />
  </button>
  const items: DropdownItem[] = modules.map((module, i) => ({
    key: module.key, label: module.label, checked: module.active, checkRight: true,
    sectionLabel: i === 0 ? t('accountModules') : undefined,
    onSelect: module.onSelect,
  }))
  if (isolated) items.push({ key: 'manage', label: t('accounts'), dividerBefore: true, icon: <IconUser size={14} />, onSelect: addAccount })
  const form = !isolated && editing && <form className="dd-account-form" onSubmit={submit}>
    <div className="dd-line dd-account-form-head">
      <strong>{editing === 'new' ? t('addAccount') : t('accountEdit')}</strong>
      <button type="button" className="dd-account-cancel" onClick={() => setEditing(null)}>{t('cancel')}</button>
    </div>
    <div className="dd-account-fields-grid">
      <label className="dd-account-field"><span>{t('accountName')}</span>
        <input className="dd-input" data-account-field="name" value={name} maxLength={64} autoComplete="off" autoFocus placeholder={t('accountName')} onChange={event => setName(event.target.value)} />
      </label>
      <label className="dd-account-field"><span>{t('accountUsername')}</span>
        <input className="dd-input" data-account-field="username" value={username} maxLength={80} autoComplete="off" placeholder={t('accountUsername')} onChange={event => setUsername(event.target.value)} />
      </label>
    </div>
    <label className="dd-account-field"><span>{kindLabel}</span>
      {auth.type === 'cookie'
        ? <textarea className="dd-input dd-account-secret" data-account-field="credential" value={credential} rows={3} spellCheck={false} autoComplete="off" placeholder={editing === 'new' ? t('accountCookieHint') : t('accountCredentialKeep')} onChange={event => setCredential(event.target.value)} />
        : <input className="dd-input" data-account-field="credential" type="password" value={credential} autoComplete="off" placeholder={editing === 'new' ? t('accountTokenHint') : t('accountCredentialKeep')} onChange={event => setCredential(event.target.value)} />}
    </label>
    {auth.type === 'cookie' && !!auth.cookieNames?.length && <p className="dd-meta">{t('accountCookieNames', { names: auth.cookieNames.join(', ') })}</p>}
    {auth.type === 'cookie' && !!auth.cookieDomains?.length && <p className="dd-meta">{t('accountDomains', { domains: auth.cookieDomains.join(', ') })}</p>}
    {error && <p className="dd-alert" role="alert">{error}</p>}
    <div className="dd-account-form-actions">
      <button type="submit" className="btn-primary" disabled={saving}>{saving ? t('accountSaving') : t('accountSave')}</button>
    </div>
  </form>
  return <>
    {accounts.length
      ? <div className="source-account-list">
          {accounts.map(account => {
            const status = statusText(account)
            const name = status ? `${account.name} · ${status}` : account.name
            if (account.id === active?.id) {
              return items.length > 0
                ? <Dropdown key={account.id} width={230} maxHeight={320} align="right" items={items} trigger={trigger} />
                : <span key={account.id} className="db-btn source-account-btn source-account-chip source-account-chip-active" aria-pressed="true" title={triggerText} data-account-id={account.id}><IconUser size={14} /><span className="db-clip">{triggerText}</span></span>
            }
            return <button key={account.id} type="button" className="source-account-chip" data-account-status={account.status}
              title={`${t('accountSwitch')}: ${name}`} aria-label={`${t('accountSwitch')}: ${name}`}
              disabled={account.status !== 'active'} onClick={() => void choose(account.id)}>
              <IconUser size={14} /><span className="db-clip">{name}</span>
            </button>
          })}
          <button type="button" className="source-account-add" title={t('addAccount')} aria-label={t('addAccount')} onClick={addAccount}>
            <IconPlus size={14} /><span>{t('addAccount')}</span>
          </button>
        </div>
      : <button type="button" className="db-btn source-account-btn" title={isolated ? signIn : undefined} onClick={addAccount}>
          <IconUser size={14} /><span className="db-clip">{isolated ? signIn : t('addAccount')}</span>
        </button>}
    <Modal open={open} title={t('accounts')} width={580} onClose={close} className="dd-account-dialog">
      <div className="dd-account-modal">
        <div className="dd-account-intro-row">
          <p className="dd-account-intro">{isolated ? t('browserSessionHint', { domain: rule.domain }) : t(auth.required ? 'accountHintRequired' : 'accountHint')}</p>
          {canBrowserLogin
            ? <button type="button" className="dd-account-login" data-account-login="browser" title={isolated ? signIn : t('accountBrowserLoginHint')} disabled={browserBusy} onClick={() => void browserLogin()}>
                <IconWorld size={14} /><span className="db-clip">{browserBusy ? t('accountBrowserLoginWaiting') : signIn}</span>
              </button>
            : auth.loginUrl && <button type="button" className="dd-account-login" onClick={() => void window.desktopApi.app.openUrl(auth.loginUrl!)}><IconExternalLink size={14} />{t('accountLogin')}</button>}
        </div>
        {canBrowserLogin && !isolated && <p className="dd-meta dd-account-browser-hint">{t('accountBrowserLoginHint')}</p>}
        {error && !editing && <p className="dd-alert" role="alert">{error}</p>}
        {accounts.length > 0 && <div className="dd-account-section-head"><strong>{t('accountSavedCount', { count: accounts.length })}</strong></div>}
        <div className="dd-account-list">
          {accounts.map(account => {
            const meta = [!isolated && account.username, t(isolated ? 'browserSession' : account.kind === 'cookie' ? 'accountCookie' : 'accountToken'), statusText(account)].filter(Boolean).join(' · ')
            return <div className="dd-account-row" key={account.id} data-account-status={account.status}>
              <button type="button" className="dd-account-pick" aria-pressed={account.id === activeId} onClick={() => isolated && account.status !== 'active' ? void browserLogin(account) : void choose(account.id)}>
                <span className="dd-account-avatar" aria-hidden="true">{account.name.trim().slice(0, 1).toUpperCase()}</span>
                <span className="dd-account-name">
                  <span className="dd-account-name-line"><strong>{account.name}</strong>{account.id === activeId && <span className="sa-mini-tag">{t('accountCurrentTag')}</span>}</span>
                  {meta && <span className="dd-meta">{meta}</span>}
                </span>
              </button>
              {isolated ? <button type="button" className="dd-tool dd-account-action" disabled={browserBusy} title={t('accountNeedsLogin')} aria-label={t('accountNeedsLogin')} onClick={() => void browserLogin(account)}><IconWorld size={15} /></button>
                : <button type="button" className="dd-tool dd-account-action" title={t('accountEdit')} aria-label={t('accountEdit')} onClick={() => beginEdit(account)}><IconPencil size={15} /></button>}
              <button type="button" className="dd-tool dd-account-action" title={t('accountRemove')} aria-label={t('accountRemove')} onClick={() => void remove(account)}><IconTrash size={15} /></button>
            </div>
          })}
        </div>
        {!accounts.length && !editing && <p className="dd-account-empty">{t('accountEmpty')}</p>}
        {!editing && !isolated && <button type="button" className="dd-account-add" onClick={beginNew}><IconPlus size={15} />{t('addAccount')}</button>}
        {form}
        <p className="dd-account-security"><IconLock size={13} /><span>{t(isolated ? 'browserSession' : 'accountSecurity')}</span></p>
      </div>
    </Modal>
  </>
}
