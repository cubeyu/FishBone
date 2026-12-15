import { taskT } from '../messages/tasks'
import { enumLabel } from '../i18n'
import { useLocale } from '../use-locale'
import React, { useEffect, useMemo, useState } from 'react'
import type { KnowledgeSearchHit } from '../../shared/knowledge-search'
import type { Bug, Project, ReleaseVersionWithBuilds, Requirement, VaultDocEntry } from '../../shared/models'
import { BUG_SEVERITY_OPTIONS, REQUIREMENT_PRIORITY_OPTIONS, optionLabel } from '../../shared/task-enums'
import { VERSION_STATUS_LABELS } from '../../shared/models'
import { REQUIREMENT_STATUS, BUG_STATUS } from './tasks/TaskEditor'
import { FileFormatIcon } from './knowledge/FileFormatIcon'
import './knowledge/search-hits.css'

type Scope = 'all' | 'knowledge' | 'requirements' | 'bugs' | 'versions'

interface ResultItem {
  id: string
  scope: Exclude<Scope, 'all'>
  title: string
  meta: string
  icon: React.ReactNode
  hit?: KnowledgeSearchHit
}

interface Props {
  open: boolean
  project: Project | null
  onClose: () => void
  /** 打开某个结果：知识库文档 / 任务清单 tab / 版本 */
  onOpen: (target: Pick<ResultItem, 'scope' | 'id' | 'hit'>) => void
}

const SCOPE_LABELS: Array<{ id: Scope; label: string }> = [
  { id: 'all', get label() { return taskT('all') } },
  { id: 'knowledge', get label() { return taskT('knowledge') } },
  { id: 'requirements', get label() { return taskT('requirement') } },
  { id: 'bugs', get label() { return taskT('bugs') } },
  { id: 'versions', get label() { return taskT('releases') } },
]

const taskIcon = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <path d="M4 7h16M4 12h16M4 17h10" />
  </svg>
)
const bugIcon = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="13" r="5" /><path d="M12 8V5M6 10 3.5 8.5M18 10l2.5-1.5M6 16l-2.5 1.5M18 16l2.5 1.5" />
  </svg>
)
const versionIcon = (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <path d="M4 9V5.5A1.5 1.5 0 0 1 5.5 4H9l11 11-5 5z" /><circle cx="7.5" cy="7.5" r="1.2" />
  </svg>
)

export function GlobalSearch({ open, ...props }: Props) {
  if (!open) return null
  return <SearchDialog key={JSON.stringify([props.project?.id, props.project?.vaultRoot])} {...props} />
}

function SearchDialog({ project, onClose, onOpen }: Omit<Props, 'open'>) {
  /** 派生搜索摘要随语言刷新，原文和已取得的数据保持原样。 */
  const locale = useLocale()
  /** 搜索结果共享日期格式器，语言变化只重算展示。 */
  const dateFormatter = useMemo(() => new Intl.DateTimeFormat(locale), [locale])
  const api = window.desktopApi
  const projectId = project?.id
  const [query, setQuery] = useState('')
  const [scope, setScope] = useState<Scope>('all')
  const [catalog, setCatalog] = useState<{
    docs: VaultDocEntry[]; reqs: Requirement[]; bugs: Bug[]; versions: ReleaseVersionWithBuilds[]
  } | null>(null)
  const [content, setContent] = useState<{ query: string; hits: KnowledgeSearchHit[]; failed?: boolean } | null>(null)
  const keyword = query.trim()
  const contentQuery = project?.vaultRoot && (scope === 'all' || scope === 'knowledge') ? keyword : ''

  useEffect(() => {
    if (!api || !projectId) return
    let cancelled = false
    void Promise.all([
      api.vault.listDocs(projectId).catch(() => []),
      api.requirements.list(projectId).catch(() => []),
      api.bugs.list(projectId).catch(() => []),
      api.versions.list(projectId).catch(() => []),
    ]).then(([docs, reqs, bugs, versions]) => {
      if (!cancelled) setCatalog({ docs, reqs, bugs, versions })
    })
    return () => { cancelled = true }
  }, [api, projectId])

  useEffect(() => {
    setContent(null)
    if (!api || !projectId || !contentQuery) return
    let cancelled = false
    const timer = window.setTimeout(async () => {
      try {
        const { hits } = await api.vault.searchContent(projectId, contentQuery)
        if (!cancelled) setContent({ query: contentQuery, hits: hits.filter((hit) => hit.projectId === projectId) })
      } catch {
        if (!cancelled) setContent({ query: contentQuery, hits: [], failed: true })
      }
    }, 200)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [api, projectId, contentQuery])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.isComposing) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const items = useMemo<ResultItem[]>(() => {
    if (!catalog) return []
    const { docs, reqs, bugs, versions } = catalog
    const list: ResultItem[] = []
    for (const doc of docs.filter((entry) => entry.path.toLowerCase().endsWith('.md'))) {
      /** 旧文档可能缺少有效时间；无效值不阻断整份搜索目录。 */
      const updatedAt = new Date(doc.updatedAt)
      list.push({ id: doc.path, scope: 'knowledge', title: doc.title, meta: `${doc.path} · ${Number.isNaN(updatedAt.getTime()) ? '—' : dateFormatter.format(updatedAt)}`, icon: <FileFormatIcon path={doc.path} /> })
    }
    for (const req of reqs) {
      list.push({ id: req.id, scope: 'requirements', title: req.title, meta: taskT('requirementSummary', { status: enumLabel(req.status ?? '', REQUIREMENT_STATUS.find(([v]) => v === req.status)?.[1] ?? req.status ?? '—'), priority: req.priority ? ` · ${enumLabel(req.priority, optionLabel(REQUIREMENT_PRIORITY_OPTIONS, req.priority))}` : '' }), icon: taskIcon })
    }
    for (const bug of bugs) {
      list.push({ id: bug.id, scope: 'bugs', title: bug.title, meta: `${taskT('bug')} · ${enumLabel(bug.status ?? '', BUG_STATUS.find(([v]) => v === bug.status)?.[1] ?? bug.status ?? '—')}${bug.severity ? ` · ${enumLabel(bug.severity, optionLabel(BUG_SEVERITY_OPTIONS, bug.severity))}` : ''}`, icon: bugIcon })
    }
    for (const ver of versions) {
      list.push({ id: ver.id, scope: 'versions', title: `v${ver.version}`, meta: taskT('versionSummary', { status: enumLabel(ver.status, VERSION_STATUS_LABELS[ver.status]), requirements: ver.requirementCount, bugs: ver.bugCount }), icon: versionIcon })
    }
    return list
  }, [catalog, locale, dateFormatter])

  const currentContent = content?.query === contentQuery ? content : null
  const results = useMemo(() => {
    const scoped = scope === 'all' ? items : items.filter((item) => item.scope === scope)
    if (!keyword) return scoped.slice(0, 30)
    const term = keyword.toLowerCase()
    const metadata = scoped.filter((item) => `${item.title} ${item.meta}`.toLowerCase().includes(term)).slice(0, 50)
    const passages: ResultItem[] = (currentContent?.hits ?? []).map((hit) => ({
      id: hit.path, scope: 'knowledge', title: hit.title, meta: taskT('matchLine', { line: hit.matchLine, path: hit.path }), icon: <FileFormatIcon path={hit.path} />, hit,
    }))
    return [...passages, ...metadata]
  }, [items, scope, keyword, currentContent, locale])

  const counts = {
    knowledge: catalog?.docs.length ?? 0,
    requirements: catalog?.reqs.length ?? 0,
    bugs: catalog?.bugs.length ?? 0,
    versions: catalog?.versions.length ?? 0,
  }
  const loadingCatalog = Boolean(api && projectId && !catalog)
  const searchingContent = Boolean(api && projectId && contentQuery && !currentContent)
  let emptyHint = keyword ? taskT('noKeywordResults', { keyword }) : taskT('nothingToSearch')
  if (!project) emptyHint = taskT('selectProject')
  else if (scope === 'knowledge' && !project.vaultRoot) emptyHint = taskT('noVault')

  function openItem({ scope, id, hit }: ResultItem) {
    onOpen(hit ? { scope, id, hit } : { scope, id })
  }

  return (
    <div className="gs-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <div className="gs-card" role="dialog" aria-label={taskT('globalSearch')}>
        <div className="gs-head">
          <span className="gs-icon">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
              <circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5" />
            </svg>
          </span>
          <input
            autoFocus
            className="gs-input"
            placeholder={project ? taskT('searchProject', { project: project.name }) : taskT('search')}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing && results[0]) openItem(results[0])
            }}
          />
          <kbd className="gs-esc">Esc</kbd>
        </div>

        <div className="gs-scopes">
          {SCOPE_LABELS.map((item) => (
            <button
              key={item.id}
              className={`gs-scope${scope === item.id ? ' active' : ''}`}
              aria-pressed={scope === item.id}
              onClick={() => setScope(item.id)}
            >
              {item.label}
              {item.id !== 'all' && <span className="gs-count">{counts[item.id]}</span>}
            </button>
          ))}
        </div>

        <div className="gs-results">
          {searchingContent && <p className="gs-hint" role="status">{taskT('searchingContent')}</p>}
          {loadingCatalog && !searchingContent && <p className="gs-hint" role="status">{taskT('loading')}</p>}
          {currentContent?.failed && <p className="gs-hint" role="status">{taskT('contentSearchFailed')}</p>}
          {!loadingCatalog && !searchingContent && !currentContent?.failed && results.length === 0 && (
            <p className="gs-hint" role="status">{emptyHint}</p>
          )}
          {results.map((item) => {
            const scopeLabel = item.hit ? taskT('knowledgeContent') : SCOPE_LABELS.find((s) => s.id === item.scope)?.label
            /* 结果都来自当前项目，标签带上项目名，多项目时一眼分清来源 */
            const origin = project?.name ? `${project.name} · ${scopeLabel}` : scopeLabel
            return (
            <button
              key={item.hit ? JSON.stringify([item.id, item.hit.headingId, item.hit.lineRange, item.hit.matchLine]) : `${item.scope}:${item.id}`}
              className="gs-row"
              onClick={() => openItem(item)}
            >
              <span className="gs-row-icon" data-scope={item.scope} aria-hidden="true">{item.icon}</span>
              <span className="gs-row-text">
                <span className="gs-row-title" title={item.title}>{item.title}</span>
                {item.hit && <>
                  <span className="gs-row-meta" title={item.hit.headingPath.join(' › ')}>{item.hit.headingPath.join(' › ') || taskT('documentStart')}</span>
                  <span className="gs-hit-snippet" title={item.hit.snippet}>{item.hit.snippet}</span>
                </>}
                <span className="gs-row-meta" title={item.meta}>{item.meta}</span>
              </span>
              <span className="gs-row-scope" title={origin}>{origin}</span>
            </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}
