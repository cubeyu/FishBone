import { useImperativeHandle, useState, type Ref } from 'react'
import { IconChevronRight, IconFileImport, IconHistory, IconPlus } from '@tabler/icons-react'
import type { DiscoveryRule, DiscoveryRuleFocus } from '../../../shared/discovery'
import { isDiscoveryPreset, newDiscoveryRule } from '../../../shared/discovery-presets'
import { discoveryT as t } from '../../messages/discovery'
import { discoveryName } from '../../messages/discoveryBrowser'
import { ruleT as rt } from '../../messages/discoveryRules'
import { shellT } from '../../messages/shell'
import { useLocale } from '../../use-locale'
import { toast } from '../common/Toast'
import { Modal } from '../Modal'
import { DiscoveryIcon } from './DiscoveryIcon'
import { RuleEditor } from './RuleEditor'
import { RuleLogsDrawer, RuleManager, type RuleImport } from './RuleManager'
import { BatchExport } from './RuleBatch'
import { useDiscovery } from './state'
import './rules-settings.css'

type Editing = { rule: DiscoveryRule; focus?: DiscoveryRuleFocus; creating: boolean }

/** Settings → Integrations → Discovery rules. Reuses the full rule manager and editor. */
export function DiscoveryRulesSettings({ dropRef }: { dropRef?: Ref<(files: File[]) => void> }) {
  useLocale()
  const { state, error, mutate, reload } = useDiscovery(true)
  const [editing, setEditing] = useState<Editing | null>(null)
  const [newOpen, setNewOpen] = useState(false)
  const [logsOpen, setLogsOpen] = useState(false)
  const [importing, setImporting] = useState<RuleImport>(false)

  const choose = (rule: DiscoveryRule, focus?: DiscoveryRuleFocus) => {
    setNewOpen(false)
    setEditing({ rule, focus, creating: !state.rules.some(r => r.id === rule.id) })
  }
  const addBlank = () => {
    const blank = newDiscoveryRule()
    let n = 1
    while (state.rules.some(r => r.id === blank.id)) blank.id = `custom-${n++}`
    choose(blank)
  }
  const startImport = (files?: File[]) => {
    setNewOpen(false)
    setImporting(files ?? true)
  }
  useImperativeHandle(dropRef, () => startImport)
  async function save(rule: DiscoveryRule) {
    if (editing?.creating && state.rules.some(r => r.id === rule.id)) throw new Error(t('duplicate'))
    if (!editing?.creating && rule.id !== editing?.rule.id) throw new Error(t('duplicate'))
    await mutate({ type: 'saveRule', rule })
    setEditing(null)
    toast(t('changed'))
  }

  return <>
    <div className="settings-rules-head">
      <h4>{shellT('discoveryRules')}</h4>
      <div className="settings-rules-actions">
        <button type="button" className="dr-btn" onClick={() => setLogsOpen(true)}><IconHistory size={16} />{rt('logs')}</button>
        <button type="button" className="dr-btn" onClick={() => startImport()}><IconFileImport size={16} />{rt('import')}</button>
        <BatchExport rules={state.rules} />
        <button type="button" className="dr-btn primary" onClick={() => setNewOpen(true)}><IconPlus size={16} />{rt('addRule')}</button>
      </div>
    </div>
    <p className="set-hint settings-rules-hint">{t('rulesSettingsHint')}</p>
    {error ? (
      <div className="settings-rules-error" role="alert">{error}
        <button className="set-btn" onClick={() => void reload()}>{t('retry')}</button>
      </div>
    ) : !state.rules.length ? (
      <p className="set-hint">{t('rulesLoading')}</p>
    ) : (
      <div className="settings-discovery-rules">
        <RuleManager state={state} mutate={mutate} onEdit={choose} onNew={() => setNewOpen(true)} importing={importing} onImportChange={setImporting} />
      </div>
    )}
    {newOpen && <Modal open title={t('new')} width={460} onClose={() => setNewOpen(false)}>
      <div className="discovery-templates">
        <button onClick={addBlank}><IconPlus size={17} /><span className="discovery-template-label">{t('create')}</span><IconChevronRight size={16} /></button>
        <button onClick={() => startImport()}><IconFileImport size={17} /><span className="discovery-template-label">{t('importRule')}</span><IconChevronRight size={16} /></button>
        <small>{t('builtin')}</small>
        {state.rules.filter(isDiscoveryPreset).map(r => (
          <button key={r.id} onClick={() => choose(r)}>
            <DiscoveryIcon source={r.id} rule={r} />
            <span className="discovery-template-label">{discoveryName(r)}</span>
            <IconChevronRight size={16} />
          </button>
        ))}
      </div>
    </Modal>}
    {editing && <RuleEditor {...editing} rules={state.rules} items={state.items} onClose={() => setEditing(null)} onSave={save} />}
    <RuleLogsDrawer state={state} open={logsOpen} onClose={() => setLogsOpen(false)} />
  </>
}
