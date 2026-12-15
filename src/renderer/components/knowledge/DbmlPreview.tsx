import { knowledgeMessages as t, knowledgeErrorText } from '../../messages/knowledge'
import { createPortal } from 'react-dom'
import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { DbmlErView, DbmlErrorView, DbmlStructureView, type DbmlErHandle } from './DbmlViews'
import { outlineGlyph } from './icons'
import { Dropdown } from '../common/Dropdown'
import { createDbmlCompiler, DbmlSyntaxError, parseDbmlWith, dbmlTableKey, type DbmlCompilerLike, type DbmlSchema, type DbmlTable } from '../../../shared/dbml-model'
import { findMatchOffsets } from '../../../shared/text-find'
import { clearFindHighlights, collectTextMap, paintFindHighlights, rangeFromMatch, revealFindRange } from './find-in-document'
import type { PagePreviewFind } from './page-preview-props'

type Mode = 'structure' | 'er'

interface Props {
  /** .dbml 源码 */
  content: string
  /** 外部请求切换到源码（解析错误时「去源码视图修改」） */
  onShowSource?: () => void
  /** 二级视图（字段 / ER）；不传时用组件内状态 */
  designView?: string
  onDesignViewChange?: (view: string) => void
  /** 当前库（受控）；不传时用组件内状态 */
  schemaName?: string | null
  onSchemaNameChange?: (name: string) => void
  /**
   * 面板头部留给库选择器的位置：
   * - 不传（undefined）：留在工具条最前，其他调用方不受影响；
   * - 传元素：用 portal 抬到标题行；
   * - 传 null：头部没位置（如源码视图），库选择器不渲染。
   */
  headerSlot?: HTMLElement | null
  /** 面板头部留给「表导航」开关的位置：传了就进标题行，与全屏 / 更多同一排 */
  actionSlot?: HTMLElement | null
  /** 视图是否在前台：源码视图下仍挂载但隐藏，此时收起只属于可视视图的控件（表导航开关） */
  active?: boolean
  /** 面板的文档内查找：结构视图一次只渲染一张表，跨全部库/表搜索必须回数据层做 */
  find?: PagePreviewFind
}

/**
 * 知识库里 .dbml 文件的页面视图：表结构 / ER 关系图两种，源码走面板统一的源码切换。
 * @dbml/parse 约 600KB，首次打开时才动态加载。
 */
export function DbmlPreview({
  content, onShowSource, designView, onDesignViewChange, schemaName, onSchemaNameChange, headerSlot, actionSlot, active = true, find,
}: Props) {
  const [compiler, setCompiler] = useState<DbmlCompilerLike | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  /* 二级视图：受控于面板（按钮在工具条上），组件内留一份本地状态兜底 */
  const [innerMode, setInnerMode] = useState<Mode>('structure')
  const mode: Mode = designView === 'er' || designView === 'structure' ? designView : innerMode
  const setMode = (next: Mode) => { setInnerMode(next); onDesignViewChange?.(next) }
  const [selected, setSelected] = useState<string | null>(null)
  /* 右侧表导航显隐：独立的开关偏好（不跟 Markdown 文档导航共用，两种页面各自记住），收起后字段表占满宽度 */
  const [outlineOpen, setOutlineOpen] = useState(() => localStorage.getItem('fb.dbmlOutlineOpen') !== '0')
  useEffect(() => { localStorage.setItem('fb.dbmlOutlineOpen', outlineOpen ? '1' : '0') }, [outlineOpen])
  /* 当前查看的库（解析后才知道有哪些库）：默认取第一个；受控值优先，面板靠它在源码视图里定位 */
  const [innerSchema, setInnerSchema] = useState<string | null>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  /* ER 图缩放：工具条在顶部，状态和 fit 触发都提到这里 */
  const [zoom, setZoom] = useState(1)
  const erRef = useRef<DbmlErHandle | null>(null)
  /** 视图根：跨表搜索命中后在这里找 .dbml-main 画高亮 */
  const rootRef = useRef<HTMLDivElement | null>(null)
  /* Esc 关闭。外部点击关闭靠容器 onBlur（焦点离开 picker 且没落回菜单内），不用全局 mousedown：合成事件顺序下会和按钮 click 互相打断 */
  useEffect(() => {
    if (!pickerOpen) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setPickerOpen(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pickerOpen])

  useEffect(() => {
    let alive = true
    import('@dbml/parse')
      .then((module) => {
        if (!alive) return
        setCompiler(createDbmlCompiler(module))
      })
      .catch((error) => { if (alive) setLoadError(error instanceof Error ? error.message : String(error)) })
    return () => { alive = false }
  }, [])

  const parsed = useMemo(() => {
    if (!compiler) return null
    try {
      return { schema: parseDbmlWith(compiler, content), error: null }
    } catch (error) {
      return { schema: null, error: error instanceof DbmlSyntaxError ? error : new DbmlSyntaxError((error as Error).message, []) }
    }
  }, [compiler, content])

  if (loadError) return <div className="dbml-empty">{t('unableToLoadTheDBMLParser')}{knowledgeErrorText(loadError)}</div>
  if (!compiler || !parsed) return <div className="dbml-empty">{t('parsing')}</div>
  if (parsed.error) {
    const first = parsed.error.diagnostics[0]
    return <DbmlErrorView message={parsed.error.message} line={first?.line} column={first?.column} onEdit={() => onShowSource?.()} />
  }
  const { schema } = parsed
  const multiSchema = schema.schemas.length > 1
  /* 默认选中第一个库（解析后才知道有哪些库）。
   * 面板传了 onSchemaNameChange 就是受控：以它的值为准（换文件时会置空），
   * 不被组件内残留的旧库名干扰；否则用本地状态 */
  const wantedSchema = onSchemaNameChange ? schemaName : innerSchema
  const activeSchema = wantedSchema && schema.schemas.some((item) => item.name === wantedSchema)
    ? wantedSchema
    : (schema.schemas[0]?.name ?? 'public')
  /* 当前库下的表；选中态切库后要落到该库的第一张表 */
  const scopedTables = schema.tables.filter((table) => table.schema === activeSchema)
  const scopedRefs = schema.refs.filter((ref) => ref.from.schema === activeSchema && ref.to.schema === activeSchema)
  const current = selected && scopedTables.some((table) => dbmlTableKey(table) === selected) ? selected : (scopedTables[0] ? dbmlTableKey(scopedTables[0]) : null)
  const columnCount = scopedTables.reduce((sum, table) => sum + table.columns.length, 0)
  const scopedSchema: DbmlSchema = { ...schema, tables: scopedTables, refs: scopedRefs, schemas: schema.schemas.filter((item) => item.name === activeSchema) }
  const pickSchema = (name: string) => {
    setInnerSchema(name)
    onSchemaNameChange?.(name)
    setMode('structure')
    /* 切库后选中该库第一张表；保持字段视图而不是跳 ER */
    const first = schema.tables.find((table) => table.schema === name)
    setSelected(first ? dbmlTableKey(first) : null)
  }
  /* 表导航开关：与 Markdown 文档头的导航按钮同款图标；只在字段视图有意义，源码视图下不出现 */
  const outlineToggle = active && mode === 'structure' ? (
    <button
      type="button"
      className="dbml-outline-toggle"
      title={outlineOpen ? t('hideTableNavigation') : t('showTableNavigation')}
      aria-label={t('tableNavigation')}
      aria-pressed={outlineOpen}
      onClick={() => setOutlineOpen((open) => !open)}
    >
      {outlineGlyph}
    </button>
  ) : null

  /* 选择数据库：多库文件可切换，单库文件只展示同名胶囊。放在文档头部（标题行），与两个视图切换分层 */
  const schemaPicker = multiSchema
    ? (
      <Dropdown
        triggerClassName="dbml-schema-picker"
        trigger={
          <button
            type="button"
            className="dbml-schema-current"
            aria-expanded={pickerOpen}
            title={t('currentDatabaseSwitch', { name: activeSchema, dialect: schema.dialect ? ` · ${schema.dialect}` : '' })}
          >
            <span className="dbml-title">{activeSchema}</span>
            {schema.dialect && <span className="dbml-dialect">{schema.dialect}</span>}
            <span className="dbml-schema-caret" aria-hidden="true" />
          </button>
        }
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        width={220}
        maxHeight={320}
        menuClassName="dbml-schema-menu"
        items={schema.schemas.map((item) => {
          const count = schema.tables.filter((table) => table.schema === item.name).length
          return {
            key: item.name,
            label: (
              <>
                <span>{item.name}</span>
                <span className="dropdown-item-count">{count}{t('tables')}</span>
              </>
            ),
            className: activeSchema === item.name ? 'on' : '',
            onSelect: () => pickSchema(item.name),
          }
        })}
      />
    )
    /* 单库文件没有可选的库，但位置和尺寸要和多库时一致：否则切文件时标题行的按钮会左右挪 */
    : (
      <span
        className="dbml-schema-current dbml-schema-static"
        title={t('currentDatabase', { name: schema.name || activeSchema, dialect: schema.dialect ? ` · ${schema.dialect}` : '' })}
      >
        <span className="dbml-title">{schema.name || activeSchema}</span>
        {schema.dialect && <span className="dbml-dialect">{schema.dialect}</span>}
      </span>
    )

  return (
    <div className="dbml-preview" ref={rootRef}>
      {/* 工具条只负责对称留白与分隔线，横向排布交给内层单行容器 */}
      <div className="dbml-toolbar">
        <div className="dbml-toolbar-row">
          {/* 库选择器：面板给了头部挂载点就抬上去，否则留在工具条最前 */}
          {headerSlot !== undefined
            ? (headerSlot ? createPortal(schemaPicker, headerSlot) : null)
            : schemaPicker}
          {/* 左侧：二级视图切换（字段 / ER 关系图） */}
          <div className="kb-mode-toggle" role="group" aria-label={t('dBMLView')}>
            <button type="button" className={mode === 'structure' ? 'on' : ''} aria-pressed={mode === 'structure'} onClick={() => setMode('structure')}>{t('fields')}</button>
            <button type="button" className={mode === 'er' ? 'on' : ''} aria-pressed={mode === 'er'} onClick={() => setMode('er')}>{t('eRDiagram')}</button>
          </div>
          {/* 表导航开关：面板给了挂载点就进标题行，否则留在工具条 */}
          {actionSlot !== undefined
            ? (actionSlot ? createPortal(outlineToggle, actionSlot) : null)
            : outlineToggle}
          {/* 右侧：统计垫底（margin-left: auto），ER 模式下再挂缩放 */}
          <span className="dbml-stats">{scopedTables.length}{t('tables2')}{columnCount}{t('fields2')}{scopedRefs.length ? t('relationCount', { count: scopedRefs.length }) : ''}</span>
          {mode === 'er' && (
            <div className="dbml-zoom" role="group" aria-label={t('zoom')}>
              <button type="button" onClick={() => setZoom((value) => Math.max(0.25, Number((value - 0.1).toFixed(2))))} aria-label={t('zoomOut')} title={t('zoomOut')}>−</button>
              <span>{Math.round(zoom * 100)}%</span>
              <button type="button" onClick={() => setZoom((value) => Math.min(2.5, Number((value + 0.1).toFixed(2))))} aria-label={t('zoomIn')} title={t('zoomIn')}>+</button>
              <button type="button" className="dbml-zoom-fit" onClick={() => erRef.current?.fit()} title={t('fitTheEntireDiagramToTheContainerWidth')}>{t('fitWidth')}</button>
            </div>
          )}
        </div>
      </div>
      {/* 文件级说明不进视图：DBML 只负责结构，跨表约定写 Markdown 文档 */}
      {/* 跨表搜索（⌘F）：命中在别的表时把视图切过去，并在表详情里重画高亮 */}
      {find && (
        <DbmlFindBridge
          find={find}
          tables={schema.tables}
          current={current}
          rootRef={rootRef}
          onJump={(schemaOfTable, tableKey) => {
            if (schemaOfTable !== activeSchema) {
              setInnerSchema(schemaOfTable)
              onSchemaNameChange?.(schemaOfTable)
            }
            setSelected(tableKey)
            /* ER 图是 SVG，没有可高亮的文字层：命中后一律回到字段视图 */
            if (mode !== 'structure') setMode('structure')
          }}
        />
      )}
      {mode === 'structure' ? (
        <DbmlStructureView
          schema={scopedSchema}
          selected={current}
          onSelect={setSelected}
          outlineOpen={outlineOpen}
          onHideOutline={() => setOutlineOpen(false)}
        />
      ) : (
        <DbmlErView
          ref={erRef}
          schema={scopedSchema}
          zoom={zoom}
          onZoom={setZoom}
          onSelectTable={(key) => { setSelected(key); setMode('structure') }}
        />
      )}
    </div>
  )
}

/**
 * 跨表搜索的文本范围：用户在表详情里看得见的全部结构信息——
 * 表名 / alias / 说明 / 字段（名、类型、默认值、注释）/ 索引，不含 Ref 原文。
 */
function tableSearchText(table: DbmlTable): string {
  const parts: string[] = [table.schema, table.name, table.alias ?? '', table.note ?? '']
  for (const column of table.columns) parts.push(column.name, column.type, column.default ?? '', column.note ?? '')
  for (const index of table.indexes) parts.push(index.name ?? '', ...index.columns, index.note ?? '')
  return parts.join('\n')
}

interface FindBridgeProps {
  find: PagePreviewFind
  /** 全部库的全部表：跨库搜索才能找到「这个字段在哪个库哪张表」 */
  tables: DbmlTable[]
  /** 当前展示的表 key；切表（含手动点表导航）后高亮要在新表里重画 */
  current: string | null
  rootRef: RefObject<HTMLDivElement | null>
  onJump: (schemaName: string, tableKey: string) => void
}

/**
 * 跨表搜索的桥接组件：只跑 effect，不渲染可见节点。
 * 命中粒度是「表」——搜索词在该表任一字段 / 索引 / 说明里出现即算一个命中，
 * 序号变化就把视图切到那张表，再在表详情里给所有文字命中上色。
 */
function DbmlFindBridge({ find, tables, current, rootRef, onJump }: FindBridgeProps) {
  const query = find.query
  const active = Boolean(query.trim())
  const hits = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return []
    return tables
      .filter((table) => tableSearchText(table).toLowerCase().includes(needle))
      .map((table) => ({ schema: table.schema, key: dbmlTableKey(table) }))
  }, [tables, query])

  /* 回报命中表数：面板靠它显示「n/N 张表」与上下按钮状态 */
  const reportRef = useRef(find.onMatchCount)
  reportRef.current = find.onMatchCount
  useEffect(() => {
    reportRef.current(active ? hits.length : 0)
  }, [active, hits.length])

  /* 序号变化就跳表；回调放 ref，避免父组件内联函数导致 effect 反复触发 */
  const jumpRef = useRef(onJump)
  jumpRef.current = onJump
  useEffect(() => {
    if (!active || hits.length === 0) return
    const target = hits[Math.min(Math.max(find.index, 0), hits.length - 1)]
    jumpRef.current(target.schema, target.key)
  }, [active, find.index, hits])

  /* 表详情渲染完成后同步画高亮（不排 rAF：窗口被遮挡时 rAF 会被暂停） */
  useEffect(() => {
    const root = rootRef.current?.querySelector<HTMLElement>('.dbml-main') ?? null
    if (!root || !active) { clearFindHighlights(); return }
    const map = collectTextMap(root)
    const ranges = findMatchOffsets(map.text, query)
      .map((match) => rangeFromMatch(map, match))
      .filter((range): range is Range => Boolean(range))
    paintFindHighlights(ranges, 0)
    if (ranges[0]) revealFindRange(ranges[0])
  }, [active, query, current, rootRef])

  /* 离开视图时清掉高亮，避免残留到别的文件 */
  useEffect(() => () => clearFindHighlights(), [])

  return null
}
