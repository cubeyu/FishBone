import { useCallback, useEffect, useRef, useState } from 'react'
import { IconCopy, IconRefresh } from '@tabler/icons-react'
import type { CliStatus, DesktopApi } from '../../shared/desktop-api'
import { cliT as t } from '../messages/cli'
import { shellT } from '../messages/shell'
import { Modal } from './Modal'
import { Select } from './common/Select'
import { toast } from './common/Toast'
import './CliSettings.css'

type McpInfo = Awaited<ReturnType<DesktopApi['mcp']['status']>>

function CopyValue({ id, label, value }: { id: string; label: string; value: string }) {
  return <div className="cli-copy-value">
    <code className="set-path set-path-inline" title={value}>{value}</code>
    <button type="button" id={id} aria-label={label} title={label} onClick={() => {
      void window.desktopApi.copyText(value).then(() => toast(t('copied'))).catch(() => toast(shellT('copyFailed')))
    }}><IconCopy size={15} aria-hidden="true" /></button>
  </div>
}

export function CliSettings({ mcpInfo, loadMcp }: { mcpInfo: McpInfo | null; loadMcp: () => Promise<void> }) {
  const [status, setStatus] = useState<CliStatus | null>(null)
  const [busy, setBusy] = useState(true)
  const locked = useRef(false)
  const [selection, setSelection] = useState('')
  const [confirm, setConfirm] = useState<'bind' | 'uninstall' | null>(null)

  const run = useCallback(async (request: () => Promise<CliStatus>) => {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    setSelection('')
    try { setStatus(await request()) }
    catch { setStatus(null) } // 不透传含有本机配置的 IPC 异常，也不保留旧状态的写入入口。
    finally { locked.current = false; setBusy(false) }
  }, [])

  useEffect(() => { void run(() => window.desktopApi.cli.status()) }, [run])

  // 选项只用公开元数据。当前绑定与本次选择分开，连唯一的凭证也必须手选。
  const keys = mcpInfo?.http.keys ?? []
  const options = keys.map(({ id, name, profile, allowWrite }) => {
    const access = !allowWrite ? shellT('readOnly') : t(mcpInfo?.allowWrite ? 'writable' : 'globalReadOnly')
    const title = keys.some(key => key.name === name && key.id !== id) ? `${name} (${id})` : name
    return { value: id, label: `${title} · ${shellT(profile)} · ${access}` }
  })
  const selected = options.find(option => option.value === selection)
  const bound = options.find(option => option.value === status?.boundKeyId)
  const ready = mcpInfo?.enabled && mcpInfo.http.running
  const showCredentials = status?.installed && status.supported && !status.conflict
  const canBind = !!(showCredentials && ready && keys.length)
  const canInstall = status?.supported && !status.conflict && (!status.installed || (!status.aliasInstalled && !status.aliasConflict))
  const hasCommand = status?.installed || status?.aliasInstalled
  const canRemove = hasCommand || status?.hasBinding
  const removalLabel = t(hasCommand ? 'uninstall' : 'removeBinding')
  const state = !status ? busy ? t('checking') : shellT('unavailable')
    : !status.supported ? shellT('unavailable') : t(status.installed ? 'installed' : 'absent')
  const reason = status?.reason ?? (!status && !busy ? 'io-error' : null)

  return <section className="cli-settings" aria-labelledby="cli-title" aria-busy={busy}>
    <div className="skill-check-head">
      <div>
        <div className="t" id="cli-title">{t('title')}</div>
        <div className="d">{t('runtime')}</div>
      </div>
      <button className="set-btn" id="cli-check" disabled={busy} onClick={() => void run(async () => {
        const [next] = await Promise.all([window.desktopApi.cli.status(), loadMcp()])
        return next
      })}><IconRefresh size={15} aria-hidden="true" />{t(busy ? 'checking' : 'check')}</button>
    </div>
    <div className="set-group">
      <div className="set-item set-item-path">
        <div className="set-item-path-main">
          <div className="t" id="cli-status" role="status">fishbone · {state}</div>
          {status?.path && (status.supported || canRemove) && <div className="cli-paths">
            <span>{t('path')}</span>
            <CopyValue id="cli-copy-path" label={t('copyPath')} value={status.path} />
            <span>{t('alias')}</span>
            {status.aliasInstalled ? <CopyValue id="cli-copy-alias" label={t('copyAlias')} value={status.aliasPath} />
              : <span id="cli-alias-state">{t(status.aliasConflict ? 'aliasConflict' : 'absent')}</span>}
            <span>{t('binDir')}</span>
            <CopyValue id="cli-copy-dir" label={t('copyDir')} value={status.binDir} />
          </div>}
          {reason && <div className="form-error" id="cli-notice" role="status">{t(reason)}</div>}
        </div>
        {(canInstall || canRemove) && <div className="set-item-actions">
          {canInstall && <button className="set-btn primary" id="cli-install"
            disabled={busy} onClick={() => void run(() => window.desktopApi.cli.install())}>{t(status.installed ? 'installAlias' : 'install')}</button>}
          {canRemove && <button className="set-btn danger" id="cli-uninstall" disabled={busy}
            onClick={() => setConfirm('uninstall')}>{removalLabel}</button>}
        </div>}
      </div>
      {showCredentials && <div className="set-item">
        <div className="set-item-path-main">
          <div className="t">{t('credentials')}</div>
          <div className="d" id="cli-binding" role="status">
            {bound ? t('bound', { key: bound.label }) : canBind && reason !== 'stale-binding' && t('unbound')}
            {!canBind && reason !== 'mcp-offline' && reason !== 'missing-key' &&
              <div>{!mcpInfo ? shellT('skillServerFailed') : t(!ready ? 'mcp-offline' : 'missing-key')}</div>}
          </div>
          {bound && ready && <CopyValue id="cli-copy-command" label={t('copyCommand')} value="fishbone capabilities --json" />}
        </div>
        <div className="set-item-actions cli-key-actions">
          <Select id="cli-key" aria-label={selected?.label ?? t('choose')} menuClassName="cli-key-menu" menuWidth={320}
            options={options} value={selected?.value ?? ''} placeholder={t('choose')} disabled={busy || !canBind}
            onChange={setSelection} searchable={keys.length > 8} />
          <button className="set-btn" id="cli-bind" disabled={busy || !canBind || !selected || selected === bound}
            onClick={() => setConfirm('bind')}>{t('bind')}</button>
        </div>
      </div>}
    </div>
    {confirm && <Modal open className="cli-confirm" title={confirm === 'bind' ? t('bindTitle') : removalLabel}
      onClose={() => setConfirm(null)} footer={<>
        <button className="btn-ghost" id="cli-cancel" autoFocus onClick={() => setConfirm(null)}>{shellT('cancel')}</button>
        <button className={confirm === 'bind' ? 'btn-primary' : 'btn-danger'} id="cli-confirm"
          disabled={busy || (confirm === 'bind' ? !canBind || !selected : !canRemove)} onClick={() => {
            setConfirm(null)
            if (confirm === 'uninstall') void run(() => window.desktopApi.cli.uninstall())
            else if (selected) void run(() => window.desktopApi.cli.bind(selected.value))
          }}>{confirm === 'bind' ? t('confirm') : removalLabel}</button>
      </>}>
      {confirm === 'bind' && <p className="modal-text"><strong>{selected?.label}</strong></p>}
      <p className="modal-text">{t(confirm === 'bind' ? 'bindNote' : hasCommand ? 'uninstallNote' : 'removeBindingNote')}</p>
    </Modal>}
  </section>
}
