import { projectsT as t } from '../messages/projects'
import { deviceLabel } from '../i18n'
import type { ProjectMeta, ProjectType } from '../../shared/models'
import { DEVICE_TYPE_ICONS } from './common/deviceTypeIcons'

/** 新项目的默认资料键：常用的项目常量 */
export const DEFAULT_PROJECT_META_KEYS = ['官网', 'Bundle ID', '包名', '仓库'] as const

export interface MetaRow {
  key: string
  value: string
}

export interface MetaGroup {
  name: string
  rows: MetaRow[]
}

/** 把项目资料转成编辑器使用的分组；普通资料放在空名称的分组里，保持旧数据原样。 */
export function metaToGroups(meta?: ProjectMeta): MetaGroup[] {
  const groups: MetaGroup[] = []
  let ungrouped: MetaRow[] = []
  for (const [name, value] of Object.entries(meta ?? {})) {
    if (typeof value === 'string') {
      ungrouped.push({ key: name, value })
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      groups.push({
        name,
        rows: Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
          .map(([key, fieldValue]) => ({ key, value: fieldValue })),
      })
    }
  }
  if (ungrouped.length === 0 && groups.length === 0) {
    ungrouped = DEFAULT_PROJECT_META_KEYS.map((key) => ({ key, value: '' }))
  }
  if (ungrouped.length > 0) groups.unshift({ name: '', rows: ungrouped })
  return groups
}

/** 分组 → 项目资料对象：有名称的组存为字符串键值对象，普通资料仍是字符串；空项丢弃。 */
export function groupsToMeta(groups: MetaGroup[]): ProjectMeta {
  const out: ProjectMeta = {}
  for (const group of groups) {
    const name = group.name.trim()
    const fields: Record<string, string> = {}
    for (const row of group.rows) {
      const key = row.key.trim()
      const value = row.value.trim()
      if (!key || !value) continue
      if (name) fields[key] = value
      else out[key] = value
    }
    if (name && Object.keys(fields).length > 0) out[name] = fields
  }
  return out
}

/** 保存前检查分组重名，以及分组名与普通资料键重名（同一层对象键会互相覆盖）。 */
export function validateMetaGroups(groups: MetaGroup[]): 'duplicateGroupName' | 'groupNameConflict' | null {
  const names = groups.map((group) => group.name.trim())
  if (new Set(names).size !== names.length) return 'duplicateGroupName'
  const ungroupedKeys = new Set<string>()
  for (const group of groups) {
    if (group.name.trim()) continue
    for (const row of group.rows) {
      if (row.key.trim() && row.value.trim()) ungroupedKeys.add(row.key.trim())
    }
  }
  for (const group of groups) {
    const name = group.name.trim()
    if (!name) continue
    const hasValue = group.rows.some((row) => row.key.trim() && row.value.trim())
    if (hasValue && ungroupedKeys.has(name)) return 'groupNameConflict'
  }
  return null
}

function MetaValue({ value }: { value: string }) {
  return /^https?:\/\//i.test(value)
    ? <a href={value} target="_blank" rel="noreferrer">{value}</a>
    : value
}

/**
 * 资料分组编辑器：分组名 + 若干「名称 / 值 / 删除」行。
 * 添加分组在弹窗 tabs 行右侧；每个分组内可继续添加字段。受控，状态由调用方持有。
 */
export function MetaGroupsEditor({ groups, onChange }: { groups: MetaGroup[]; onChange: (groups: MetaGroup[]) => void }) {
  const updateGroup = (groupIndex: number, patch: Partial<MetaGroup>) => {
    onChange(groups.map((group, index) => (index === groupIndex ? { ...group, ...patch } : group)))
  }
  const updateRow = (groupIndex: number, rowIndex: number, patch: Partial<MetaRow>) => {
    onChange(groups.map((group, index) => index === groupIndex
      ? { ...group, rows: group.rows.map((row, i) => (i === rowIndex ? { ...row, ...patch } : row)) }
      : group))
  }
  return (
    <div className="dash-meta-edit">
      {groups.map((group, groupIndex) => (
        <section className="dash-meta-group" key={groupIndex} aria-label={group.name.trim() || t('ungrouped')}>
          <div className="dash-meta-group-head">
            <input
              className="dash-meta-group-name"
              type="text"
              placeholder={t('groupNamePlaceholder')}
              value={group.name}
              aria-label={t('groupName')}
              onChange={(event) => updateGroup(groupIndex, { name: event.target.value })}
            />
            <div className="dash-meta-group-actions">
              <button
                type="button"
                className="btn-ghost dash-meta-icon dash-meta-group-add"
                title={t('addField')}
                aria-label={t('addField')}
                onClick={() => updateGroup(groupIndex, { rows: [...group.rows, { key: '', value: '' }] })}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
              </button>
              <button
                type="button"
                className="btn-ghost dash-meta-icon"
                title={t('deleteGroup')}
                aria-label={t('deleteGroup')}
                onClick={() => onChange(groups.filter((_, i) => i !== groupIndex))}
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" /></svg>
              </button>
            </div>
          </div>
          {group.rows.map((row, rowIndex) => (
            <div className="dash-meta-row" key={rowIndex}>
              <input
                className="dash-meta-key"
                type="text"
                placeholder={t('name')}
                value={row.key}
                aria-label={t('propertyName')}
                onChange={(event) => updateRow(groupIndex, rowIndex, { key: event.target.value })}
              />
              <input
                className="dash-meta-value"
                type="text"
                placeholder={t('value')}
                value={row.value}
                aria-label={t('propertyValue')}
                onChange={(event) => updateRow(groupIndex, rowIndex, { value: event.target.value })}
              />
              <button
                type="button"
                className="btn-ghost dash-meta-icon"
                title={t('deleteThisItem')}
                aria-label={t('deleteThisItem')}
                onClick={() => updateGroup(groupIndex, { rows: group.rows.filter((_, i) => i !== rowIndex) })}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" /></svg>
              </button>
            </div>
          ))}
        </section>
      ))}
    </div>
  )
}

interface CardProps {
  meta?: ProjectMeta
  description?: string
  types?: ProjectType[]
}

/**
 * 项目资料卡（概况页「资料」页签）：纯展示——简介、支持设备、资料分组。
 * 编辑统一走「编辑项目」弹窗，卡片自身没有编辑态。
 */
export function ProjectMetaCard({ meta, description, types }: CardProps) {
  const groups = metaToGroups(meta)
    .map((group) => ({ ...group, rows: group.rows.filter((row) => row.key.trim() && row.value.trim()) }))
    .filter((group) => group.rows.length > 0)
  const hasDesc = Boolean(description?.trim())
  const hasTypes = (types ?? []).length > 0
  const empty = !hasDesc && !hasTypes && groups.length === 0

  return (
    <section className="dash-panel dash-meta">
      <div className="dash-panel-head">
        <span className="dash-panel-title">{t('description')}</span>
      </div>

      {empty ? (
        <p className="dash-meta-empty">{t('noDescriptionYetUseEditProjectInTheTop')}</p>
      ) : (
        <>
          {hasDesc && <p className="dash-meta-desc-text">{description!.trim()}</p>}
          {hasTypes && (
            <div className="dash-meta-types-wrap">
              <span className="dash-meta-types-label">{t('supportedDevices')}</span>
              <div className="dash-meta-types" aria-label={t('supportedDevices')}>
              {types!.map((type) => {
                const Icon = DEVICE_TYPE_ICONS[type]
                return (
                  <span className="dash-meta-type" key={type} title={deviceLabel(type)}>
                    <Icon size={14} stroke={1.8} aria-hidden="true" />
                    {deviceLabel(type)}
                  </span>
                )
              })}
              </div>
            </div>
          )}
          {groups.length > 0 && (
            <div className="dash-meta-groups">
              {groups.map((group) => group.name ? (
                <section className="dash-meta-group-card" key={group.name}>
                  <div className="dash-meta-group-title">{group.name}</div>
                  <dl className="dash-meta-list">
                    {group.rows.map(({ key, value }) => (
                      <div className="dash-meta-item" key={`${group.name}:${key}`}>
                        <dt>{key}</dt>
                        <dd><MetaValue value={value} /></dd>
                      </div>
                    ))}
                  </dl>
                </section>
              ) : (
                <dl className="dash-meta-list" key="ungrouped">
                  {group.rows.map(({ key, value }) => (
                    <div className="dash-meta-item" key={key}>
                      <dt>{key}</dt>
                      <dd><MetaValue value={value} /></dd>
                    </div>
                  ))}
                </dl>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  )
}
