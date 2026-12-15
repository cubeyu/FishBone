import { knowledgeMessages as t, knowledgeErrorText } from '../../messages/knowledge'
import { createPortal } from 'react-dom'
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement } from 'react'
import type { DevApiDesign, DevApiEndpoint, DevApiField } from '../../../shared/api-design'
import { apiDesignFromOpenApi } from '../../../shared/openapi-parse'
import { apiTagCount, apiTagPaths, buildApiTagTree, type DevApiTagNode } from '../../../shared/api-design'
import { findMatchOffsets } from '../../../shared/text-find'
import { chevronGlyph, folderSmall, outlineGlyph } from './icons'
import { KnowledgeOutline } from './Outline'
import { clearFindHighlights, collectTextMap, paintFindHighlights, rangeFromMatch, revealFindRange } from './find-in-document'
import type { PagePreviewFind } from './page-preview-props'

interface Props {
  /** openapi.yaml / json 源码 */
  content: string
  onShowSource?: () => void
  /** 面板头部留给「接口导航」开关的位置：传了就进标题行，与全屏 / 更多同一排 */
  actionSlot?: HTMLElement | null
  /** 视图是否在前台：源码视图下仍挂载但隐藏，此时收起导航开关 */
  active?: boolean
  /** 面板的文档内查找：接口视图一次只渲染一个接口，跨接口搜索必须回数据层做 */
  find?: PagePreviewFind
}

interface Parsed {
  design: DevApiDesign
  error: string | null
}

/**
 * 跨接口搜索的文本范围：只收用户在详情里看得见的东西（摘要、参数、请求体、响应），
 * 不要再收 schema 原文——那会把未展示的内部字段也算命中。
 */
function endpointSearchText(endpoint: DevApiEndpoint): string {
  const parts: string[] = [
    endpoint.method, endpoint.path,
    endpoint.summary ?? '', endpoint.description ?? '',
    ...(endpoint.tags ?? []),
  ]
  /* 嵌套子字段也算命中：搜 data.userId 能定位到响应里展开 data 后可见的那个接口 */
  const collectFields = (fields: DevApiField[]) => {
    for (const field of fields) {
      parts.push(field.name, field.type ?? '', field.description ?? '')
      if (field.children) collectFields(field.children)
    }
  }
  for (const param of endpoint.params ?? []) parts.push(param.name, param.type ?? '', param.description ?? '', param.example ?? '')
  if (endpoint.body?.fields) collectFields(endpoint.body.fields)
  if (endpoint.body?.example) parts.push(endpoint.body.example)
  for (const response of endpoint.responses ?? []) {
    parts.push(String(response.status), response.description ?? '')
    if (response.fields) collectFields(response.fields)
    if (response.example) parts.push(response.example)
  }
  return parts.join('\n')
}

const FIELD_CHEVRON = (
  <svg
    width="10" height="10" viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="m9 6 6 6-6 6" />
  </svg>
)

/** 字段表：三列，必填用字段名后的 `*` 标记，省掉一整列空白。
    object / array<object> 的嵌套子字段默认收起，点字段名前的箭头逐级展开，缩进区分层级 */
function FieldTable({ fields }: { fields: NonNullable<DevApiEndpoint['body']>['fields'] }) {
  /* 展开状态键用字段的完整路径（data.items.book），同级重名或跨层同名互不影响 */
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set())
  if (!fields || fields.length === 0) return null
  const toggle = (key: string) => setExpanded((current) => {
    const next = new Set(current)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    return next
  })
  const renderRows = (items: DevApiField[], depth: number, prefix: string): ReactElement[] =>
    items.flatMap((field) => {
      const key = prefix ? `${prefix}.${field.name}` : field.name
      const hasChildren = Boolean(field.children?.length)
      const isOpen = hasChildren && expanded.has(key)
      const row = (
        <tr key={key} className={`api-field-row${hasChildren ? ' has-children' : ''}`}>
          <td style={{ '--depth': depth } as CSSProperties}>
            {hasChildren ? (
              <button
                type="button"
                className={`api-field-chevron${isOpen ? ' open' : ''}`}
                aria-expanded={isOpen}
                aria-label={isOpen ? t('collapseChildFields', { name: field.name }) : t('expandChildFields', { name: field.name })}
                onClick={() => toggle(key)}
              >
                {FIELD_CHEVRON}
              </button>
            ) : (
              <span className="api-field-spacer" aria-hidden="true" />
            )}
            <code>{field.name}</code>
            {field.required && <span className="api-required" title={t('required')}>*</span>}
          </td>
          <td><code className="api-type">{field.type || 'string'}</code></td>
          <td>{field.description || ''}</td>
        </tr>
      )
      const childRows = isOpen && field.children ? renderRows(field.children, depth + 1, key) : []
      return [row, ...childRows]
    })
  return (
    <table className="api-fields">
      <thead><tr><th>{t('fields')}</th><th>{t('type')}</th><th>{t('description')}</th></tr></thead>
      <tbody>
        {renderRows(fields, 0, '')}
      </tbody>
    </table>
  )
}

interface TagBranchProps {
  node: DevApiTagNode
  depth: number
  activeId: string | null
  collapsed: Set<string>
  onToggle: (path: string) => void
  onSelect: (id: string) => void
}

/** 递归渲染文件夹树：文件夹可折叠，接口项一行「方法 + 摘要」 */
function TagBranch({ node, depth, activeId, collapsed, onToggle, onSelect }: TagBranchProps) {
  return (
    <>
      {node.children.map((child) => {
        const isOpen = !collapsed.has(child.path)
        return (
          <div key={child.path} className="api-tree-folder" style={{ '--depth': depth } as CSSProperties}>
            <button
              type="button"
              className="api-tree-folder-head"
              aria-expanded={isOpen}
              onClick={() => onToggle(child.path)}
            >
              <svg
                className={`api-tree-chevron${isOpen ? ' open' : ''}`}
                width="12" height="12" viewBox="0 0 24 24" fill="none"
                stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="m9 6 6 6-6 6" />
              </svg>
              <span className="api-tree-folder-icon">{folderSmall}</span>
              <span className="api-tree-folder-name">{child.name}</span>
              <span className="api-tree-count">{apiTagCount(child)}</span>
            </button>
            {isOpen && (
              <div className="api-tree-children" style={{ '--depth': depth } as CSSProperties}>
                {/* 递归渲染子文件夹与本单位自己的接口，避免在父层重复输出 */}
                <TagBranch
                  node={child}
                  depth={depth + 1}
                  activeId={activeId}
                  collapsed={collapsed}
                  onToggle={onToggle}
                  onSelect={onSelect}
                />
              </div>
            )}
          </div>
        )
      })}
      {node.endpoints.map((endpoint) => (
        <button
          key={endpoint.id}
          type="button"
          className={`api-tree-leaf${activeId === endpoint.id ? ' active' : ''}${endpoint.deprecated ? ' deprecated' : ''}`}
          style={{ '--depth': depth } as CSSProperties}
          onClick={() => onSelect(endpoint.id)}
          title={`${endpoint.method} ${endpoint.path}`}
        >
          <span className={`api-method ${endpoint.method.toLowerCase()}`}>{endpoint.method}</span>
          <span className="api-tree-leaf-name">{endpoint.summary || endpoint.path}</span>
        </button>
      ))}
    </>
  )
}

/** 右栏：单个接口的完整说明（参数 / 请求体 / 响应） */
function EndpointDetail({ endpoint }: { endpoint: DevApiEndpoint }) {
  const params = endpoint.params ?? []
  const responses = endpoint.responses ?? []
  return (
    <div className="api-endpoint-detail">
      {/* 头部：一行方法 + 路径 + 摘要，说明另起。
          不显示 tag（分类）与状态码：分类在右侧导航的分组里已经体现，
          状态码下面「响应」区块会逐个列出（含说明与字段），这里重复只是噪音 */}
      <header className="api-detail-card">
        <div className="api-detail-line">
          <span className={`api-method ${endpoint.method.toLowerCase()}`}>{endpoint.method}</span>
          <code className="api-path">{endpoint.path}</code>
          {endpoint.summary && <span className="api-detail-summary">{endpoint.summary}</span>}
          {endpoint.deprecated && <span className="api-deprecated">{t('deprecated')}</span>}
        </div>
        {endpoint.description && <p className="api-detail-desc">{endpoint.description}</p>}
      </header>

      {params.length > 0 && (
        <section className="api-section">
          <h5 className="api-section-params">{t('parameters')}<span className="api-count">{params.length}</span></h5>
          <table className="api-fields">
            <thead>
              <tr><th>{t('fields')}</th><th>{t('type')}</th><th>{t('description')}</th></tr>
            </thead>
            <tbody>
              {params.map((param) => (
                <tr key={`${param.location}-${param.name}`}>
                  <td>
                    <code>{param.name}</code>
                    {param.required && <span className="api-required" title={t('required')}>*</span>}
                  </td>
                  <td>
                    <code className="api-type">{param.type || 'string'}</code>
                    <span className={`api-param-in ${param.location}`}>{param.location}</span>
                  </td>
                  <td>
                    {param.description || ''}
                    {param.example && <span className="api-example">{t('example')}{param.example}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {endpoint.body && (
        <section className="api-section">
          <h5 className="api-section-body">{t('requestBody')}{endpoint.body.contentType && <span className="api-content-type">{endpoint.body.contentType}</span>}</h5>
          {endpoint.body.description && <p className="api-desc">{endpoint.body.description}</p>}
          <FieldTable fields={endpoint.body.fields} />
          {endpoint.body.example && <pre className="api-example-block">{endpoint.body.example}</pre>}
        </section>
      )}

      {responses.length > 0 && (
        <section className="api-section">
          <h5 className="api-section-responses">{t('responses')}<span className="api-count">{responses.length}</span></h5>
          {responses.map((response) => (
            <div key={response.status} className="api-response">
              <div className="api-response-head">
                <span className={`api-status ${response.status < 300 ? 'ok' : response.status < 400 ? 'redirect' : 'error'}`}>{response.status}</span>
                {response.description && <span>{response.description}</span>}
                {response.contentType && <span className="api-content-type">{response.contentType}</span>}
              </div>
              <FieldTable fields={response.fields} />
              {response.example && <pre className="api-example-block">{response.example}</pre>}
            </div>
          ))}
        </section>
      )}
    </div>
  )
}

/**
 * 知识库里 OpenAPI 文件的页面视图：左侧列接口（按 tag 分组），右侧看选中接口的详情。
 * 与 .dbml 的表结构视图同一套左右布局。
 */
export function OpenApiPreview({ content, onShowSource, actionSlot, active: isActive = true, find }: Props) {
  const [parsed, setParsed] = useState<Parsed | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  /** 详情区容器：跨接口搜索命中后在这里画高亮 */
  const mainRef = useRef<HTMLElement | null>(null)
  /** 已折叠的文件夹路径；默认全部展开 */
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  /* 右侧接口导航显隐：与 DBML 表导航共用「设计视图导航」偏好，两种文件行为一致 */
  const [outlineOpen, setOutlineOpen] = useState(() => localStorage.getItem('fb.dbmlOutlineOpen') !== '0')
  useEffect(() => { localStorage.setItem('fb.dbmlOutlineOpen', outlineOpen ? '1' : '0') }, [outlineOpen])

  /* 解析：JSON 直接 parse；YAML 按需加载 yaml 包后再解析 */
  useEffect(() => {
    let alive = true
    setParsed(null)
    parseText(content)
      .then((doc) => { if (alive) setParsed({ design: apiDesignFromOpenApi(doc), error: null }) })
      .catch((error) => { if (alive) setParsed({ design: { endpoints: [] }, error: error instanceof Error ? error.message : String(error) }) })
    return () => { alive = false }
  }, [content])

  const design = parsed?.design
  const tree = useMemo(() => buildApiTagTree(design?.endpoints ?? []), [design])

  /* 当前接口：选中的优先，否则第一条 */
  const active = design
    ? (design.endpoints.find((endpoint) => endpoint.id === selectedId) ?? design.endpoints[0] ?? null)
    : null

  /* ── 面板查找（⌘F）：跨全部接口搜索，命中后切到对应接口并在详情里高亮 ── */
  const findQuery = find?.query ?? ''
  const findActive = Boolean(findQuery.trim())
  /* 命中的粒度是「接口」：搜索词在该接口的摘要 / 参数 / 请求体 / 响应里出现过即算一个命中 */
  const findMatchIds = useMemo(() => {
    const needle = findQuery.trim().toLowerCase()
    if (!needle || !design) return []
    return design.endpoints
      .filter((endpoint) => endpointSearchText(endpoint).toLowerCase().includes(needle))
      .map((endpoint) => endpoint.id)
  }, [design, findQuery])

  /* 回报命中接口数：面板靠它显示「3/7 个接口」与上下按钮状态 */
  const reportMatchCount = find?.onMatchCount
  useEffect(() => {
    if (!reportMatchCount) return
    reportMatchCount(findActive ? findMatchIds.length : 0)
  }, [reportMatchCount, findActive, findMatchIds.length])

  /* 序号变化就切接口；越界时钉在最后一个，不直接不跳 */
  useEffect(() => {
    if (!findActive || findMatchIds.length === 0) return
    const target = findMatchIds[Math.min(Math.max(find?.index ?? 0, 0), findMatchIds.length - 1)]
    setSelectedId(target)
  }, [findActive, find?.index, findMatchIds])

  /* 当前接口渲染完成后在详情区画高亮：命中可能分散在参数与响应多处，当前项滚进视区。
     这里同步画、不排 rAF——窗口被遮挡时 rAF 会被浏览器暂停，高亮会一直不出来；
     依赖里带 parsed：解析完成前没有 .dbml-main，解析完必须补画一次 */
  const activeDetailId = active?.id ?? null
  useEffect(() => {
    const root = mainRef.current
    if (!root || !findActive) { clearFindHighlights(); return }
    const map = collectTextMap(root)
    const ranges = findMatchOffsets(map.text, findQuery)
      .map((match) => rangeFromMatch(map, match))
      .filter((range): range is Range => Boolean(range))
    paintFindHighlights(ranges, 0)
    if (ranges[0]) revealFindRange(ranges[0])
  }, [findActive, findQuery, activeDetailId, parsed])

  /* 离开视图（切源码 / 换文档）时清掉高亮，避免残留到别的文件 */
  useEffect(() => () => clearFindHighlights(), [])

  if (!parsed) return <div className="dbml-empty">{t('parsing')}</div>
  if (parsed.error) {
    return (
      <div className="dbml-error">
        <h4>{t('unableToParseThisOpenAPIFile')}</h4>
        <p><code>{knowledgeErrorText(parsed.error)}</code></p>
        <p className="dbml-hint">{t('requiresAnOpenapi3XOrSwagger2')}</p>
        <button type="button" className="btn-ghost" onClick={() => onShowSource?.()}>{t('editInSourceView')}</button>
      </div>
    )
  }

  /* 导航开关：与 DBML 表导航同款图标与位置（标题行、全屏左侧） */
  const outlineToggle = isActive ? (
    <button
      type="button"
      className="dbml-outline-toggle"
      title={outlineOpen ? t('hideEndpointNavigation') : t('showEndpointNavigation')}
      aria-label={t('endpointNavigation')}
      aria-pressed={outlineOpen}
      onClick={() => setOutlineOpen((open) => !open)}
    >
      {outlineGlyph}
    </button>
  ) : null

  return (
    <div className="api-preview">
      <div className="dbml-toolbar">
        <div className="dbml-toolbar-row">
          <span className="dbml-title">
            {design!.title || 'OpenAPI'}
            {design!.version && <span className="dbml-dialect">{design!.version}</span>}
          </span>
          <span className="dbml-stats">{design!.endpoints.length}{t('endpoints')}</span>
          {design!.baseUrl && <code className="api-base-url">{design!.baseUrl}</code>}
          {/* 导航开关：面板给了头部挂载点就抬上去，否则留在工具条 */}
          {actionSlot !== undefined
            ? (actionSlot ? createPortal(outlineToggle, actionSlot) : null)
            : outlineToggle}
        </div>
      </div>

      {/* 与 DBML 表结构视图同一套左右布局：主区在前，导航卡片靠右 */}
      <div className="dbml-view">
        <section className="dbml-main" ref={mainRef}>
          {active
            ? <EndpointDetail key={active.id} endpoint={active} />
            : <div className="dbml-empty">{t('selectAnEndpointOnTheRightToView')}</div>}
        </section>

        {/* 收起后整张卡片不渲染（flex 容器里的 hidden 属性会被 display:flex 覆盖） */}
        {outlineOpen && (
          <KnowledgeOutline
            title={t('endpointNavigation')}
            count={design!.endpoints.length}
            className="dbml-outline"
            onCollapse={() => setOutlineOpen(false)}
            /* 折叠 / 展开全部分组：接口多时一键收拢 */
            headAction={(
              <button
                type="button"
                className="kb-outline-action"
                title={collapsed.size > 0 ? t('expandAllGroups') : t('collapseAllGroups')}
                aria-label={collapsed.size > 0 ? t('expandAllGroups') : t('collapseAllGroups')}
                onClick={() => setCollapsed((current) => current.size > 0 ? new Set() : new Set(apiTagPaths(tree)))}
              >
                {chevronGlyph}
              </button>
            )}
          >
            <TagBranch
              node={tree}
              depth={0}
              activeId={active?.id ?? null}
              collapsed={collapsed}
              onToggle={(path) => setCollapsed((current) => {
                const next = new Set(current)
                if (next.has(path)) next.delete(path)
                else next.add(path)
                return next
              })}
              onSelect={setSelectedId}
            />
          </KnowledgeOutline>
        )}
      </div>
    </div>
  )
}

/** JSON 直接解析；YAML 时按需加载 yaml 包（渲染层 ESM 动态 import） */
async function parseText(content: string): Promise<unknown> {
  const body = content.replace(/^\uFEFF/, '').trim()
  try { return JSON.parse(body) } catch { /* 不是 JSON */ }
  const { parse } = await import('yaml')
  return parse(body)
}
