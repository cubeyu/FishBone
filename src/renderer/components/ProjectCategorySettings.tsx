import { projectsT as t } from '../messages/projects'
import { useId, useState } from 'react'
import type { Project } from '../../shared/models'
import { Dropdown } from './common/Dropdown'
import { Icon } from './common/ui'
import './ProjectCategorySettings.css'

interface Props {
  categories: string[]
  projects: Project[]
  onCreate: (name: string) => Promise<void>
  onRename: (oldName: string, name: string) => Promise<void>
  onRemove: (name: string) => Promise<void>
}

type Action = { kind: 'create' } | { kind: 'rename' | 'remove'; name: string }

/** 行尾「⋯」菜单：重命名 / 删除，点击行外或 Esc 收起（由公共 Dropdown 统一提供） */
function CategoryRowMenu({ name, disabled, onRename, onRemove }: {
  name: string
  disabled: boolean
  onRename: () => void
  onRemove: () => void
}) {
  const [open, setOpen] = useState(false)

  return (
    <Dropdown
      triggerClassName="category-settings-more"
      trigger={
        <button
          type="button"
          className={`set-btn category-settings-more-btn${open ? ' active' : ''}`}
          aria-label={t('moreActionsForCategory', { name: name })}
          title={t('more')}
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={disabled}
          onMouseDown={e => e.stopPropagation()}
        ><Icon name="dots" size={16} /></button>
      }
      open={open}
      onOpenChange={setOpen}
      align="right"
      width={132}
      maxHeight={160}
      items={[
        {
          key: 'rename',
          label: t('rename'),
          icon: <Icon name="pen" size={15} />,
          onSelect: onRename,
        },
        {
          key: 'remove',
          label: t('delete'),
          danger: true,
          icon: <Icon name="trash" size={15} />,
          onSelect: onRemove,
        },
      ]}
    />
  )
}

export function ProjectCategorySettings({ categories, projects, onCreate, onRename, onRemove }: Props) {
  const heading = useId()
  const [action, setAction] = useState<Action | null>(null)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const counts = new Map<string, number>()
  for (const { category } of projects) {
    if (category) counts.set(category, (counts.get(category) ?? 0) + 1)
  }

  function begin(next: Action | null) {
    setAction(next)
    setDraft(next?.kind === 'rename' ? next.name : '')
    setError('')
  }

  async function submit() {
    if (!action || busy) return
    const name = draft.trim()
    if (action.kind !== 'remove') {
      if (!name) { setError(t('enterACategoryName')); return }
      if (action.kind === 'rename' && action.name === name) { begin(null); return }
      if (categories.includes(name)) { setError(t('aCategoryWithThisNameAlreadyExistsChooseAnother')); return }
      if (['全部项目', '未分类'].includes(name)) { setError(t('thisNameIsReservedForABuiltInFilter')); return }
    }
    setBusy(true)
    try {
      if (action.kind === 'create') await onCreate(name)
      else if (action.kind === 'rename') await onRename(action.name, name)
      else await onRemove(action.name)
      begin(null)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('operationFailedTryAgain'))
    } finally {
      setBusy(false)
    }
  }

  function editor() {
    if (!action) return null
    const remove = action.kind === 'remove'
    return (
      <form className="category-settings-editor" onSubmit={e => { e.preventDefault(); void submit() }}>
        {action.kind === 'remove' ? (
          <div className="d">{t('deleteCategoryConfirmation', { name: action.name, count: counts.get(action.name) ?? 0 })}</div>
        ) : (
          <div className="field"><input autoFocus aria-label={action.kind === 'create' ? t('newCategoryName') : t('renameCategory')} placeholder={t('categoryName')} value={draft} disabled={busy}
            onChange={e => { setDraft(e.currentTarget.value); setError('') }} /></div>
        )}
        <div className="category-settings-actions">
          <button autoFocus={remove} className="set-btn" disabled={busy} type="button" onClick={() => begin(null)}>{t('cancel')}</button>
          <button className={`set-btn${remove ? ' category-settings-danger' : ''}`} disabled={busy} type="submit">{remove ? t('confirmDeletion') : t('save')}</button>
        </div>
        {error && <div className="form-error" role="alert">{error}</div>}
      </form>
    )
  }

  return (
    <section className="category-settings" aria-labelledby={heading}>
      <h4 id={heading}>{t('projectCategories')}</h4>
      <div className="set-group">
        <div className="set-item">
          <div><div className="t">{t('manageCategories')}</div><div className="d">{t('chooseTheseCategoriesWhenCreatingOrEditingProjects')}</div></div>
          <button className="set-btn" disabled={!!action} type="button" onClick={() => begin({ kind: 'create' })}>{t('addCategory')}</button>
        </div>
        {action?.kind === 'create' && <div className="set-item">{editor()}</div>}
        {categories.map(name => {
          const editing = action !== null && action.kind !== 'create' && action.name === name
          const renaming = editing && action.kind === 'rename'
          return (
            <div className="set-item" key={name}>
              <div className="category-settings-row">
                {(!editing || renaming) && (
                  <div className="category-settings-summary" aria-hidden={renaming || undefined}>
                    <div className="category-settings-name"><div className="t">{name}</div><div className="d">{t('projectCount', { count: counts.get(name) ?? 0 })}</div></div>
                    <div className="category-settings-actions">
                      <CategoryRowMenu
                        name={name}
                        disabled={!!action}
                        onRename={() => begin({ kind: 'rename', name })}
                        onRemove={() => begin({ kind: 'remove', name })}
                      />
                    </div>
                  </div>
                )}
                {editing && editor()}
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}
