import { projectsT as t } from '../messages/projects'
import { deviceLabel } from '../i18n'
import type { ProjectType } from '../../shared/models'
import { DEVICE_TYPE_ICONS } from './common/deviceTypeIcons'

/** 新项目的默认资料键：常用的项目常量 */
export const DEFAULT_PROJECT_META_KEYS = ['官网', 'Bundle ID', '包名', '仓库'] as const

export interface MetaRow {
  key: string
  value: string
}

/** 把键值对象转成行；一条都没有时给默认键，让用户知道这里能填什么 */
export function metaToRows(meta?: Record<string, string>): MetaRow[] {
  const rows: MetaRow[] = []
  for (const [key, value] of Object.entries(meta ?? {})) rows.push({ key, value })
  if (rows.length === 0) for (const key of DEFAULT_PROJECT_META_KEYS) rows.push({ key, value: '' })
  return rows
}

/** 行 → 键值对象：空键 / 空值丢弃 */
export function rowsToMeta(rows: MetaRow[]): Record<string, string> {
  const out: Record<string, string> = {}
  for (const row of rows) {
    const key = row.key.trim()
    const value = row.value.trim()
    if (key && value) out[key] = value
  }
  return out
}

/**
 * 资料行编辑器：名称 + 值 + 删除。
 * 「添加一项」在弹窗 tabs 行右侧，不在这里；受控，状态由调用方持有。
 */
export function MetaRowsEditor({ rows, onChange }: { rows: MetaRow[]; onChange: (rows: MetaRow[]) => void }) {
  const update = (index: number, patch: Partial<MetaRow>) => {
    onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)))
  }
  return (
    <div className="dash-meta-edit">
      {rows.map((row, index) => (
        <div className="dash-meta-row" key={index}>
          <input
            className="dash-meta-key"
            type="text"
            placeholder={t('name')}
            value={row.key}
            aria-label={t('propertyName')}
            onChange={(event) => update(index, { key: event.target.value })}
          />
          <input
            className="dash-meta-value"
            type="text"
            placeholder={t('value')}
            value={row.value}
            aria-label={t('propertyValue')}
            onChange={(event) => update(index, { value: event.target.value })}
          />
          <button
            type="button"
            className="btn-ghost dash-meta-icon"
            title={t('deleteThisItem')}
            aria-label={t('deleteThisItem')}
            onClick={() => onChange(rows.filter((_, i) => i !== index))}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3" /></svg>
          </button>
        </div>
      ))}
    </div>
  )
}

interface CardProps {
  meta?: Record<string, string>
  description?: string
  types?: ProjectType[]
}

/**
 * 项目资料卡（概况页「资料」页签）：纯展示——简介、支持设备、资料键值表。
 * 编辑统一走「编辑项目」弹窗，卡片自身没有编辑态。
 */
export function ProjectMetaCard({ meta, description, types }: CardProps) {
  const entries = Object.entries(meta ?? {}).filter(([, value]) => value.trim() !== '')
  const hasDesc = Boolean(description?.trim())
  const hasTypes = (types ?? []).length > 0
  const empty = !hasDesc && !hasTypes && entries.length === 0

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
          {entries.length > 0 && (
            <dl className="dash-meta-list">
              {entries.map(([key, value]) => (
                <div className="dash-meta-item" key={key}>
                  <dt>{key}</dt>
                  <dd>{/^https?:\/\//i.test(value)
                    ? <a href={value} target="_blank" rel="noreferrer">{value}</a>
                    : value}</dd>
                </div>
              ))}
            </dl>
          )}
        </>
      )}
    </section>
  )
}
