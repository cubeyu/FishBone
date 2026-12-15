import { knowledgeMessages as t, knowledgeErrorText } from '../../messages/knowledge'
import { createContext, forwardRef, Fragment, useCallback, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import type { CSSProperties, ReactElement } from 'react'
import type { DbmlSchema, DbmlTable } from '../../../shared/dbml-model'
import { dbmlToMermaid, dbmlTableKey } from '../../../shared/dbml-model'
import { noteTextWithoutJsonSpec, parseJsonSpec, parseNoteRefs, resolveNoteRef, type JsonSpec, type JsonSpecField, type NoteRef } from '../../../shared/dbml-note'
import { MermaidDiagram } from '../common/MermaidDiagram'
import { KnowledgeOutline } from './Outline'

/* ── 表间跳转：Ref 行与 ER 图共用 ───────────────── */

const NavigateContext = createContext<(tableName: string) => void>(() => {})

/** Mermaid ER 图节点 id 的生成规则与 dbmlToMermaid 一致（非 [A-Za-z0-9_-] 折叠成 _，数字开头补前缀） */
function mermaidNodeId(value: string): string {
  const id = value.replace(/[^\w-]/g, '_')
  return /^[A-Za-z_]/.test(id) ? id : `_${id}`
}

/** 从 mermaid 节点 id 反查表 key（`schema.name`）；折叠后可能重名，取第一个匹配 */
/** 从节点 id 反查表 key：可见表同库时节点名是表名，跨库时带 schema 前缀 */
function tableKeyFromNodeId(schema: DbmlSchema, nodeId: string): string | null {
  const shortNames = new Set(schema.tables.map((table) => table.schema)).size <= 1
  const table = schema.tables.find((item) => mermaidNodeId(shortNames ? item.name : dbmlTableKey(item)) === nodeId)
  return table ? dbmlTableKey(table) : null
}

/* ── 表结构视图 ───────────────────────────────── */

interface StructureProps {
  schema: DbmlSchema
  /** 选中的表 key（`schema.name`） */
  selected: string | null
  onSelect: (key: string) => void
  /** 右侧表导航是否展开：与 Markdown 文档导航同一套显隐开关 */
  outlineOpen?: boolean
  /** 点卡片右上角收起表导航 */
  onHideOutline?: () => void
}

/** 单表字段表 + 右侧表导航（与 Markdown 文档导航同一套观感，表多时按分组滚动） */
export function DbmlStructureView({ schema, selected, onSelect, outlineOpen = true, onHideOutline }: StructureProps) {
  const grouped = useMemo(() => groupByTableGroup(schema, schema.tables), [schema])
  const table = schema.tables.find((item) => dbmlTableKey(item) === selected) ?? null

  return (
    <div className="dbml-view">
      <section className="dbml-main">
        {table ? (
          <NavigateContext.Provider value={onSelect}>
            <DbmlTableDetail schema={schema} table={table} />
          </NavigateContext.Provider>
        ) : (
          <div className="dbml-empty">{schema.tables.length === 0 ? t('noTablesInThisDbmlFile') : t('selectATableOnTheRightToView')}</div>
        )}
      </section>

      {/* 收起后整张卡片不渲染（flex 容器里的 hidden 属性会被 display:flex 覆盖） */}
      {outlineOpen && (
        <KnowledgeOutline
          title={t('tableNavigation')}
          count={schema.tables.length}
          className="dbml-outline"
          onCollapse={onHideOutline}
        >
          {grouped.map(([group, tables]) => (
            <div key={group || '__none'} className="dbml-outline-group">
              {group && <div className="dbml-outline-group-title">{group}</div>}
              {tables.map((item) => {
                const key = dbmlTableKey(item)
                return (
                  <button
                    key={key}
                    type="button"
                    className={`dbml-nav-item${key === selected ? ' active' : ''}`}
                    onClick={() => onSelect(key)}
                    title={item.note || (item.alias ? `${item.name} · ${item.alias}` : item.name)}
                  >
                    {/* 清单只显示真实表名：中文名会增加一列噪音，放表头标签里就够了 */}
                    <span className="dbml-table-name">{item.name}</span>
                    <span className="dbml-table-meta">{item.columns.length}</span>
                  </button>
                )
              })}
            </div>
          ))}
        </KnowledgeOutline>
      )}
    </div>
  )
}

/**
 * 表的中文名：只认 DBML 的 alias（`Table books as 书架表`）。
 * 不从 Note 里猜——Note 是简介，不是名字。
 */
function displayAlias(table: DbmlTable): string | null {
  return table.alias && table.alias !== table.name ? table.alias : null
}

/** 左侧表清单按 TableGroup 分组（按声明顺序，未分组放最后）；库由上层筛选，单库视角不需要再分层 */
function groupByTableGroup(schema: DbmlSchema, tables: DbmlTable[]): Array<[string, DbmlTable[]]> {
  const buckets = new Map<string, DbmlTable[]>()
  for (const table of tables) {
    const key = table.group ?? ''
    const bucket = buckets.get(key)
    if (bucket) bucket.push(table)
    else buckets.set(key, [table])
  }
  const ordered: Array<[string, DbmlTable[]]> = []
  for (const group of schema.tableGroups) {
    const bucket = buckets.get(group.name)
    if (bucket) { ordered.push([group.name, bucket]); buckets.delete(group.name) }
  }
  for (const [name, bucket] of buckets) ordered.push([name, bucket])
  return ordered
}

interface DetailProps {
  schema: DbmlSchema
  table: DbmlTable
}

function DbmlTableDetail({ schema, table }: DetailProps) {
  const navigate = useContext(NavigateContext)
  const key = dbmlTableKey(table)
  const outgoing = useMemo(() => schema.refs.filter((ref) => dbmlTableKey(ref.to) === key), [schema.refs, key])
  const incoming = useMemo(() => schema.refs.filter((ref) => dbmlTableKey(ref.from) === key), [schema.refs, key])
  /** 说明里写出的 JSON 结构（围栏 / 花括号 / 列表三种写法） */
  const specsByColumn = useMemo(() => {
    const map = new Map<string, JsonSpec>()
    for (const column of table.columns) {
      const spec = parseJsonSpec(column.note)
      if (spec) map.set(column.name, spec)
    }
    return map
  }, [table])
  const [openSpecs, setOpenSpecs] = useState<Set<string>>(new Set())
  /* 换表时收起展开的结构：字段名属于当前表，带到下一张表就会张冠李戴 */
  useEffect(() => { setOpenSpecs(new Set()) }, [key])
  const toggleSpec = (column: string) => setOpenSpecs((current) => {
    const next = new Set(current)
    if (next.has(column)) next.delete(column)
    else next.add(column)
    return next
  })
  return (
    <>
      <header className="dbml-table-header">
        <div className="dbml-table-title">
          {/* 中文名（alias）做主标题、物理表名做副标题；Table Note 作为简介跟在下面 */}
          <h3>
            {/* 表名做主标题；alias 做标签（与「PK / NN」同一套视觉语言），没有 alias 就只显示表名 */}
            <span className={displayAlias(table) ? 'dbml-table-name-main' : 'dbml-table-name-main dbml-table-name-main--solo'}>{table.name}</span>
            {displayAlias(table) && <span className="dbml-table-tag">{displayAlias(table)}</span>}
          </h3>
          {table.note && <p className="dbml-table-note">{table.note}</p>}
        </div>
        <span className="dbml-count">{table.columns.length}{t('fields2')}</span>
      </header>
      <table className="dbml-columns">
        <thead>
          <tr><th>{t('fields')}</th><th>{t('type')}</th><th>{t('key')}</th><th>{t('default')}</th><th>{t('description')}</th></tr>
        </thead>
        <tbody>
          {table.columns.map((column) => {
            const spec = specsByColumn.get(column.name)
            const specOpen = Boolean(spec && openSpecs.has(column.name))
            return (
              <Fragment key={column.name}>
                <tr>
                  <td><code>{column.name}</code></td>
                  <td><code className="dbml-type">{column.type}</code></td>
                  <td className="dbml-keys">
                    {column.primaryKey && <span className="dbml-key pk">PK</span>}
                    {column.unique && !column.primaryKey && <span className="dbml-key uk">UK</span>}
                    {column.notNull && !column.primaryKey && <span className="dbml-key nn">NN</span>}
                    {column.increment && <span className="dbml-key inc">AI</span>}
                  </td>
                  <td className="dbml-default">{column.default ?? ''}</td>
                  <td className="dbml-note">
                    <ColumnNote note={noteTextWithoutJsonSpec(column.note, spec)} schema={schema} onNavigate={navigate} />
                    {spec && (
                      <button
                        type="button"
                        className="dbml-json-toggle"
                        aria-expanded={specOpen}
                        title={specOpen ? t('collapseStructure') : t('expandTheStructureStoredInThisField')}
                        onClick={() => toggleSpec(column.name)}
                      >
                        <span className="dbml-json-chip">JSON</span>
                        {spec.fields.length}{t('items')}<span className="dbml-json-caret" aria-hidden="true">{specOpen ? t('collapse') : t('expand')}</span>
                      </button>
                    )}
                  </td>
                </tr>
                {specOpen && (
                  <tr className="dbml-json-row">
                    <td colSpan={5}>
                      <JsonSpecTable spec={spec!} />
                    </td>
                  </tr>
                )}
              </Fragment>
            )
          })}
        </tbody>
      </table>

      {(outgoing.length > 0 || incoming.length > 0) && (
        <div className="dbml-relations">
          <h4>{t('relationships')}</h4>
          {outgoing.map((ref, index) => (
            <button key={`o${index}`} type="button" className="dbml-ref" onClick={() => navigate(dbmlTableKey(ref.from))}>
              <span className="dbml-ref-arrow">→</span>
              <code>{ref.to.columns.join(', ')}</code>
              <span className="dbml-ref-text">{t('references')}</span>
              <code className="dbml-ref-target">{ref.from.table}</code>
              <code>.{ref.from.columns.join(', ')}</code>
              {ref.onDelete && ref.onDelete !== 'no action' && <span className="dbml-ref-action">{t('delete')}{ref.onDelete}</span>}
            </button>
          ))}
          {incoming.map((ref, index) => (
            <button key={`i${index}`} type="button" className="dbml-ref incoming" onClick={() => navigate(dbmlTableKey(ref.to))}>
              <span className="dbml-ref-arrow">←</span>
              <code className="dbml-ref-target">{ref.to.table}</code>
              <code>.{ref.to.columns.join(', ')}</code>
              <span className="dbml-ref-text">{t('referencedBy')}</span>
              {ref.onDelete && ref.onDelete !== 'no action' && <span className="dbml-ref-action">{t('delete')}{ref.onDelete}</span>}
            </button>
          ))}
        </div>
      )}

      {table.indexes.length > 0 && (
        <div className="dbml-indexes">
          <h4>{t('indexes')}</h4>
          {table.indexes.map((index, indexNumber) => (
            <div key={indexNumber} className="dbml-index">
              <code>{index.name || `(${index.columns.join(', ')})`}</code>
              <span>({index.columns.join(', ')})</span>
              {index.unique && <span className="dbml-key uk">{t('unique')}</span>}
              {index.note && <span className="dbml-note">{index.note}</span>}
            </div>
          ))}
        </div>
      )}
    </>
  )
}

/** 说明正文：`→ 表.列` 解析得到的表若真的存在，就渲染成可点链接 */
function ColumnNote({ note, schema, onNavigate }: { note?: string; schema: DbmlSchema; onNavigate: (tableName: string) => void }) {
  if (!note) return null
  const segments = parseNoteRefs(note)
  return (
    <>
      {segments.map((segment, index) => {
        const target = segment.ref ? noteRefTarget(schema, segment.ref) : null
        if (!segment.ref || !target) return <Fragment key={index}>{segment.text}</Fragment>
        return (
          <button
            key={index}
            type="button"
            className="dbml-note-ref"
            title={t('jumpToField', { table: target.table, column: target.column ? `.${target.column}` : '' })}
            onClick={() => onNavigate(target.tableKey)}
          >
            {segment.text}
          </button>
        )
      })}
    </>
  )
}

function noteRefTarget(schema: DbmlSchema, ref: NoteRef): { tableKey: string; table: string; column?: string } | null {
  const resolved = resolveNoteRef(schema, ref)
  if (!resolved) return null
  const table = schema.tables.find((item) => item.schema === resolved.schemaName && item.name === resolved.table)
  if (!table) return null
  return { tableKey: dbmlTableKey(table), table: table.name, column: resolved.column }
}

const JSON_FIELD_CHEVRON = (
  <svg
    width="10" height="10" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="m9 6 6 6-6 6" />
  </svg>
)

/** 说明里的 JSON 结构展开后的小表：键 / 类型 / 说明。
    object 的嵌套子键默认收起，点键名前的箭头逐级展开（与接口字段表同交互），缩进区分层级 */
function JsonSpecTable({ spec }: { spec: JsonSpec }) {
  /* 展开状态键用键的完整路径（body.font），跨层同名互不影响 */
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  const toggle = (key: string) => setExpanded((current) => {
    const next = new Set(current)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    return next
  })
  const renderRows = (fields: JsonSpecField[], depth: number, prefix: string): ReactElement[] =>
    fields.flatMap((field) => {
      const key = prefix ? `${prefix}.${field.name}` : field.name
      const hasChildren = Boolean(field.children?.length)
      const isOpen = hasChildren && expanded.has(key)
      const row = (
        <tr key={key}>
          <td style={{ '--depth': depth } as CSSProperties}>
            {hasChildren ? (
              <button
                type="button"
                className={`dbml-json-chevron${isOpen ? ' open' : ''}`}
                aria-expanded={isOpen}
                aria-label={isOpen ? t('collapseChildKeys', { name: field.name }) : t('expandChildKeys', { name: field.name })}
                onClick={() => toggle(key)}
              >
                {JSON_FIELD_CHEVRON}
              </button>
            ) : (
              <span className="dbml-json-spacer" aria-hidden="true" />
            )}
            <code>{field.name}</code>
          </td>
          <td>{field.type ? <code className="dbml-type">{field.type}</code> : <span className="dbml-json-empty">{t('unspecified')}</span>}</td>
          <td>{field.description || ''}</td>
        </tr>
      )
      const childRows = isOpen && field.children ? renderRows(field.children, depth + 1, key) : []
      return [row, ...childRows]
    })
  return (
    <div className="dbml-json-body">
      <span className="dbml-json-title">{t('structureStoredInThisField')}</span>
      <table className="dbml-json-fields">
        <thead><tr><th>{t('key')}</th><th>{t('type')}</th><th>{t('description')}</th></tr></thead>
        <tbody>{renderRows(spec.fields, 0, '')}</tbody>
      </table>
    </div>
  )
}

/* ── ER 关系图 ───────────────────────────────── */

export interface DbmlErHandle {
  /** 按容器宽度把图缩到「整图可见」 */
  fit: () => void
}

interface ErProps {
  schema: DbmlSchema
  zoom: number
  onZoom: (zoom: number) => void
  onSelectTable?: (key: string) => void
}

/**
 * ER 关系图。缩放状态由父组件持有（工具条在顶部，和「字段 / ER 关系图」同一行），
 * 通过 ref 暴露 fit：容器尺寸只有这里能量。
 */
export const DbmlErView = forwardRef<DbmlErHandle, ErProps>(function DbmlErView({ schema, zoom, onZoom, onSelectTable }, ref) {
  const source = useMemo(() => dbmlToMermaid(schema, { compact: true }), [schema])
  const containerRef = useRef<HTMLDivElement | null>(null)

  /** 按容器宽度把图缩到「整图可见」；Mermaid 异步渲染，所以要等 onRendered 回调再量 */
  const fit = useCallback(() => {
    const container = containerRef.current
    if (!container) return
    const svg = container.querySelector('svg')
    /* Mermaid 的 SVG 是 viewBox + 100% 宽，自然宽度要从 viewBox 取 */
    const viewBox = svg?.getAttribute('viewBox')?.split(/[\s,]+/).map(Number)
    const width = viewBox && viewBox.length === 4 && viewBox[2] > 0 ? viewBox[2] : svg?.clientWidth ?? 0
    if (!width) return
    const next = Math.min(1, (container.clientWidth - 32) / width)
    onZoom(Math.max(0.25, Number(next.toFixed(2))))
  }, [onZoom])

  useImperativeHandle(ref, () => ({ fit }), [fit])

  return (
    <div className="dbml-er-wrap">
      <div
        ref={containerRef}
        className="dbml-er"
        onWheel={(event) => {
          if (!event.ctrlKey && !event.metaKey) return
          event.preventDefault()
          const delta = event.deltaY > 0 ? -0.08 : 0.08
          onZoom(Math.min(2.5, Math.max(0.25, Number((zoom + delta).toFixed(2)))))
        }}
      >
        <div className="dbml-er-canvas" style={{ transform: `scale(${zoom})` }}>
          {schema.tables.length === 0 && <div className="dbml-empty">{t('noTables')}</div>}
          {schema.tables.length > 0 && schema.refs.length === 0 && (
            <div className="dbml-hint">{t('noRefDeclarationsTheERDiagramOnlyContains')}<code>Ref: parent.id &lt; child.parent_id</code>{t('toDrawRelationships')}</div>
          )}
          {schema.tables.length > 0 && (
            <MermaidDiagram
              source={source}
              onRendered={fit}
              onNodeClick={onSelectTable ? (nodeId) => {
                const key = tableKeyFromNodeId(schema, nodeId)
                if (key) onSelectTable(key)
              } : undefined}
            />
          )}
        </div>
      </div>
    </div>
  )
})

/* ── 解析错误 ───────────────────────────────── */

export function DbmlErrorView({ message, line, column, onEdit }: { message: string; line?: number; column?: number; onEdit: () => void }) {
  return (
    <div className="dbml-error">
      <h4>{t('unableToParseThisDbmlFile')}</h4>
      <p>
        <code>{knowledgeErrorText(message)}</code>
        {line != null && <>{t('errorLocation', { line, column: column != null ? t('errorColumn', { column }) : '' })}</>}
      </p>
      <p className="dbml-hint">{t('commonCausesTableNamesWithSpacesOrHyphens')}</p>
      <button type="button" className="btn-ghost" onClick={onEdit}>{t('editInSourceView')}</button>
    </div>
  )
}
