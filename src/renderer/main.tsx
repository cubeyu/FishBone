import React, { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { createRoot } from 'react-dom/client'
import './styles.css'
import './settings.css'
import { PROJECT_TYPES, VERSION_STATUS_LABELS, isProjectIconUrl, type Project, type ReleaseVersionWithBuilds, type Inspiration, type TaskAttachment } from '../shared/models'
import type { CollectionPathInfo, McpToolProfile } from '../shared/desktop-api'
import { SkillCompatibility, useMcpSettings } from './components/SkillCompatibility'
import { CliSettings } from './components/CliSettings'
import { cliT } from './messages/cli'
import { BUG_SEVERITY_OPTIONS } from '../shared/task-enums'
import { IconCloudDownload } from '@tabler/icons-react'
import { compareVersionNumbers } from '../shared/version-order'
import { Modal } from './components/Modal'
import { FolderDropZone } from './components/FolderDropZone'
import { ProjectStorageList } from './components/ProjectStorageList'
import { ProjectCategorySettings } from './components/ProjectCategorySettings'
import { ProjectCategoryField } from './components/ProjectCategoryField'
import { chevronGlyph } from './components/knowledge/icons'
import { KnowledgePanel, type KnowledgeFocus } from './components/KnowledgePanel'
import { HomeTrendChart, TREND_SERIES_CREATED, type TrendSeriesDef } from './components/HomeTrendChart'
import { ReleaseTimeline, TIMELINE_KINDS, type TimelineKind } from './components/ReleaseTimeline'
import { RecentDocs } from './components/RecentDocs'
import { buildTrendSeries } from './trendSeries'
import { acceptLanguage, deviceLabel, enumLabel, getLanguage, getLocale, subscribeLocale } from './i18n'
import { isPreference } from '../shared/i18n/locale'
import { shellT } from './messages/shell'
import { projectsT } from './messages/projects'
import { PROJECT_SORTS, loadProjectSort, saveProjectSort, sortProjects, type ProjectSort } from './project-sort'
import { mcpGroupLabel, mcpToolSummary, mcpParamHelp } from './messages/mcp-display'

/** 月份传入 1–12；格式化时只改变显示，不影响统计窗口或日期键。 */
function monthName(month: number): string {
  return getLocale() === 'en' ? new Date(2000, month - 1, 1).toLocaleString('en', { month: 'short' }) : String(month)
}

/** MCP 凭证的客户端类型标签 */
const MCP_CLIENT_LABELS: Record<string, string> = {
  'claude-code': 'Claude Code',
  cursor: 'Cursor',
  codex: 'Codex',
  dsh: 'DSH',
  get generic() { return shellT('generic') },
}

const MCP_CLIENT_OPTIONS = ['claude-code', 'cursor', 'codex', 'dsh', 'generic'] as const

/** 按凭证的客户端类型生成接入片段：命令 / TOML / YAML / JSON */
/** 复制给 Agent 的接入话术：连接配置 + 安装内置技能的步骤 */
function mcpKeySnippet(
  client: string,
  url: string,
  token: string,
  skills: ReadonlyArray<{ name: string; version: number }>,
  profile: McpToolProfile,
  coreToolNames: ReadonlyArray<string>,
  allowWrite: boolean,
): string {
  const connect = client === 'claude-code'
    ? `claude mcp add --transport http fishbone ${url} --header "Authorization: Bearer ${token}"`
    : client === 'codex'
      ? `[mcp_servers.fishbone]\nurl = "${url}"\nhttp_headers = { Authorization = "Bearer ${token}" }`
      : client === 'dsh'
        ? [
            '- insert:',
            '    - id: mcp-fishbone',
            "      name: '@deepseek-ai/dsh-mcp-client'",
            '      config:',
            '        serverName: fishbone',
            '        transport: streamable-http',
            `        url: ${url}`,
            '        headers:',
            `          Authorization: 'Bearer ${token}'`,
          ].join('\n')
        : JSON.stringify({
            mcpServers: { fishbone: { type: 'http', url, headers: { Authorization: `Bearer ${token}` } } },
          }, null, 2)
  const separator = getLocale() === 'en' ? ', ' : '、'
  const resources = skills.map(skill => `fishbone://skills/${skill.name} (v${skill.version})`).join(separator) || shellT('noBundledSkills')
  return [
    shellT('connectIntro'),
    '',
    shellT('connectStep'),
    connect,
    '',
    profile === 'core'
      ? shellT('coreAccess', { count: coreToolNames.length, names: coreToolNames.join(separator) })
      : shellT('fullAccess'),
    allowWrite ? shellT('allowWrites') : shellT('readOnlyAccess'),
    '',
    shellT('installStep'),
    shellT('readSkills', { resources }),
    shellT('skillLocations'),
    shellT('resourcesOptional'),
    '',
    shellT('receiptStep'),
    shellT('receiptInstructions'),
    shellT('receiptTemplate'),
    shellT('receiptMissing'),
  ].join('\n')
}

import { Splitter } from './components/Splitter'
import { OfficialWebsite, TaokoPlaySettings } from './components/TaokoPlaySettings'
import { ObsidianStatusRow } from './components/ObsidianStatusRow'
import { UpdateSettings } from './components/UpdateSettings'
import { AiChannelsSettings } from './components/ai/AiChannelsSettings'
import { UpdateToast } from './components/UpdateToast'
import { MetaGroupsEditor, ProjectMetaCard, metaToGroups, groupsToMeta, validateMetaGroups, type MetaGroup, type MetaFocus } from './components/ProjectMetaCard'
import { ProjectMemoryCard } from './components/ProjectMemoryCard'
import { CodeStatsPage } from './components/GitStatsCard'
import { StatCards } from './components/common/StatCard'
import { ProjectReposEditor } from './components/ProjectReposEditor'
import { ProjectLanguagesField } from './components/ProjectLanguagesField'
import type { ProjectRepo, ProjectType } from '../shared/models'
import type { WindowMaterial } from '../shared/desktop-api'

import { VaultPermissionSettings } from './components/VaultPermissionSettings'
import { PetSetting } from './pet/PetSetting'
import { CaptureSetting } from './components/CaptureSetting'
import { CallRecordsSettings } from './components/CallRecordsSettings'
import { GlobalSearch } from './components/GlobalSearch'
import { Select } from './components/common/Select'
import { DEVICE_TYPE_ICONS } from './components/common/deviceTypeIcons'
import { ToastHost, toast } from './components/common/Toast'
import { ConfirmHost, confirmDialog } from './components/common/confirm'
import { TaskEditor, REQUIREMENT_STATUS, BUG_STATUS, type TaskKind, type TaskRow, type PendingAttachment } from './components/tasks/TaskEditor'
import { Dropdown } from './components/common/Dropdown'
import { DrawerTabContext, type DrawerTabInfo } from './components/common/DrawerTabContext'
import { TopbarDrawerTab } from './components/common/TopbarDrawerTab'
import { VersionPanel } from './components/versions/VersionPanel'
import { CockpitPage } from './components/cockpit/CockpitPage'
import { CockpitCodePage } from './components/cockpit/CockpitCodePage'
import { COCKPIT_RAIL_WIDTH, CockpitRail, type CockpitViewId } from './components/cockpit/CockpitRail'
import { ProjectGlyphActive, ProjectGlyphIdle } from './components/common/ProjectGlyphs'
import { ProjectHomeMark } from './components/common/ProjectHomeGlyphs'
import { InspirationPanel } from './components/inspirations/InspirationPanel'
import { CollectionsGlyph } from './components/collections/CollectionsGlyph'
import { CollectionsSidebar, VIEW_LABEL, type CollectionsView } from './components/collections/CollectionsSidebar'
import { CollectionsPanel } from './components/collections/CollectionsPanel'
import { useDiscoveryWorkspace } from './components/discovery/DiscoveryPanel'
import { DiscoveryRulesSettings } from './components/discovery/DiscoveryRulesSettings'
import { DiscoveryMark } from './components/discovery/DiscoveryMark'
import { useMaterialLibrary } from './components/collections/useMaterialLibrary'
import { InspirationPool } from './components/inspirations/InspirationPool'
import { InspirationSidebar } from './components/inspirations/InspirationSidebar'
import { loadTaskMeta, saveTaskMeta, type TaskMeta } from './components/tasks/taskMeta'
import {
  Icon, Logo, Empty, WorkList, day, Switch,
  type WorkRow,
} from './components/common/ui'

/* 平台标记与窗口按钮占位：Windows / Linux 隐藏原生标题栏后，顶栏按系统窗口按钮位置调整留白 */
type WindowControlsOverlayLike = {
  visible: boolean
  getTitlebarAreaRect(): DOMRect
  addEventListener(type: 'geometrychange', listener: () => void): void
}

const windowControlsOverlay = (navigator as unknown as { windowControlsOverlay?: WindowControlsOverlayLike }).windowControlsOverlay

/** 读取 Window Controls Overlay 的实际按钮区域，写成 CSS 变量（--wco-left / --wco-right） */
function syncTitlebarInsets(): void {
  if (!windowControlsOverlay?.visible) return
  const rect = windowControlsOverlay.getTitlebarAreaRect()
  const left = Math.max(0, Math.round(rect.x))
  const right = Math.max(0, Math.round(window.innerWidth - rect.x - rect.width))
  document.documentElement.style.setProperty('--wco-left', `${left}px`)
  document.documentElement.style.setProperty('--wco-right', `${right}px`)
}

const runtimePlatform = window.desktopApi?.platform
const initialWindowMaterial = window.desktopApi?.windowMaterial
if (initialWindowMaterial?.available && initialWindowMaterial.value !== 'none') {
  document.documentElement.dataset.material = initialWindowMaterial.value
}
if (runtimePlatform) {
  document.documentElement.dataset.platform = runtimePlatform
  if (runtimePlatform === 'win32' || runtimePlatform === 'linux') {
    syncTitlebarInsets()
    windowControlsOverlay?.addEventListener('geometrychange', syncTitlebarInsets)
    window.addEventListener('resize', syncTitlebarInsets)
    requestAnimationFrame(syncTitlebarInsets)
  }
}

/* inspirations = 跨项目的全局灵感池；项目级灵感池已并入项目概况「灵感」页签，不再是独立模块 */
type ModuleId = 'cockpit' | 'home' | 'knowledge' | 'tasks' | 'inspirations' | 'collections' | 'discovery' | 'versions' | 'activity' | 'settings'
type TaskTab = 'requirements' | 'bugs'
/** 完成趋势只看闭环：需求 done、BUG verified；灵感没有「完成」语义，不进这张图 */
const TREND_SERIES_DONE: readonly TrendSeriesDef[] = [
  { key: 'req', get label() { return shellT('requirements') } },
  { key: 'bug', get label() { return shellT('bugs') } },
]

/** 项目工作区内的子页；停在这些页时记下，点一级菜单「项目」回来时接着上次的位置 */
const PROJECT_MODULES: ReadonlySet<ModuleId> = new Set(['home', 'knowledge', 'tasks', 'versions', 'activity'])

type AppInfo = Awaited<ReturnType<Window['desktopApi']['app']['info']>>
type UpdateChannel = Awaited<ReturnType<Window['desktopApi']['updater']['get']>>['channel']

/** 设置页左侧导航：按用途分组 */
const settingsNavigation = () => [
  { label: shellT('personal'), items: [['general', shellT('general'), 'sliders'], ['appearance', shellT('appearance'), 'sun'], ['storage', shellT('storage'), 'database']] },
  { label: shellT('projects'), items: [['categories', shellT('projectCategories'), 'folder']] },
  { label: shellT('integrations'), items: [['mcp', shellT('mcpSkills'), 'mcp'], ['ai-channels', shellT('aiChannels'), 'channels'], ['vault-permissions', shellT('permissions'), 'lock'], ['discovery-rules', shellT('discoveryRules'), 'compass']] },
  { label: shellT('other'), items: [['update', shellT('updates'), 'refresh'], ['about', shellT('about'), 'info']] },
] as const

/* ── 应用 ─────────────────────────────────────── */
/** 复制命令弹窗：按客户端类型展示接入话术，底部一次性复制给 Agent */
function CopyCommandDialog({ open, onClose, keyId, keyName, url, skills, profile, coreToolNames, allowWrite }: {
  open: boolean
  onClose: () => void
  keyId: string
  keyName: string
  url: string
  skills: ReadonlyArray<{ name: string; version: number }>
  profile: McpToolProfile
  coreToolNames: ReadonlyArray<string>
  allowWrite: boolean
}): React.JSX.Element {
  const [client, setClient] = useState('claude-code')
  const [token, setToken] = useState('')
  const [loadError, setLoadError] = useState('')

  useEffect(() => {
    if (!open) return
    setClient('claude-code')
    setToken('')
    setLoadError('')
    window.desktopApi?.mcp.copyKey(keyId)
      .then(({ token: value }) => {
        if (value) setToken(value)
        else setLoadError(shellT('tokenMissing'))
      })
      .catch(() => setLoadError(shellT('tokenError')))
  }, [open, keyId])

  const snippet = token ? mcpKeySnippet(client, url, token, skills, profile, coreToolNames, allowWrite) : (loadError || shellT('tokenLoading'))

  const copy = () => {
    if (!token) return
    window.desktopApi?.copyText(snippet)
      .then(() => toast(shellT('copied')))
      .catch(() => toast(shellT('copyFailed')))
  }

  return (
    <Modal
      open={open}
      title={shellT('copyForKey', { name: keyName })}
      onClose={onClose}
      width={640}
      footer={<>
        <button className="btn-ghost" onClick={onClose}>{shellT('close')}</button>
        <button className="btn-primary" disabled={!token} onClick={copy}>{shellT('copyForAgent')}</button>
      </>}
    >
      <div className="set-tabs">
        {MCP_CLIENT_OPTIONS.map((option) => (
          <button
            key={option}
            type="button"
            className={`set-tab${client === option ? ' active' : ''}`}
            onClick={() => setClient(option)}
          >{MCP_CLIENT_LABELS[option]}</button>
        ))}
      </div>
      <pre className="mcp-snippet">{snippet}</pre>
      <p className="modal-text muted">{shellT('tokenHint')}</p>
    </Modal>
  )
}

/** 新建凭证弹窗：名称与类型状态都留在组件内，切换类型不会触发整页重渲染 */
function NewCredentialDialog({ open, onClose, onCreate }: {
  open: boolean
  onClose: () => void
  onCreate: (name: string, profile: McpToolProfile, allowWrite: boolean) => void
}): React.JSX.Element {
  const [name, setName] = useState('')
  const [profile, setProfile] = useState<McpToolProfile>('core')
  /** 新凭证可在第一次连接前就限制为只读。 */
  const [readOnly, setReadOnly] = useState(false)

  useEffect(() => {
    if (!open) return
    setName('')
    setProfile('core')
    setReadOnly(false)
  }, [open])

  const submit = () => {
    const trimmed = name.trim()
    if (!trimmed) return
    onCreate(trimmed, profile, !readOnly)
  }

  return (
    <Modal
      open={open}
      title={shellT('newCredential')}
      onClose={onClose}
      footer={<>
        <button className="btn-ghost" onClick={onClose}>{shellT('cancel')}</button>
        <button className="btn-primary" disabled={!name.trim()} onClick={submit}>{shellT('new')}</button>
      </>}
    >
      <div className="field">
        <label>{shellT('name')}</label>
        <input
          autoFocus
          value={name}
          placeholder={shellT('nameHint')}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) submit()
          }}
        />
      </div>
      <div className="field">
        <label>{shellT('toolProfile')}</label>
        <Select
          value={profile}
          options={[{ value: 'core', label: shellT('coreOption') }, { value: 'full', label: shellT('fullOption') }]}
          onChange={(next) => setProfile(next as McpToolProfile)}
        />
        <p className="modal-text muted" style={{ marginTop: 6 }}>
          {shellT('coreDescription')}
        </p>
      </div>
      <div className="set-item-actions">
        <Switch checked={readOnly} aria-labelledby="new-key-readonly" onChange={setReadOnly} />
        <span id="new-key-readonly">{shellT('readOnlyOnly')}</span>
      </div>
    </Modal>
  )
}

function App(): React.JSX.Element {
  // 同语种从「跟随系统」切到手选也要同步偏好，不能仅订阅 locale。
  const language = React.useSyncExternalStore(subscribeLocale, getLanguage)
  const SET_NAV_GROUPS = useMemo(settingsNavigation, [language.locale])
  const [projects, setProjects] = useState<Project[]>([])
  const [activeProject, setActiveProject] = useState<string | null>(null)
  // null 表示全部，空字符串表示未分类。
  const [categoryFilter, setCategoryFilter] = useState<string | null>(null)
  const [projectSort, setProjectSort] = useState<ProjectSort>(loadProjectSort)
  const [categories, setCategories] = useState<string[]>([])
  function categoryApi() {
    const api = window.desktopApi?.projectCategories
    if (!api) throw new Error(shellT('categoriesUnavailable'))
    return api
  }
  async function updateCategory(name: string, replacement: string | null) {
    const api = categoryApi()
    const list = replacement === null ? await api.remove(name) : await api.rename(name, replacement)
    setCategories(list)
    setProjects(rows => rows.map(p => p.category === name ? { ...p, category: replacement ?? '' } : p))
    if (replacement === null && categoryFilter === name && !activeProject && projects[0]) {
      setActiveProject(projects[0].id)
      setExpanded(projects[0].id)
    }
    setCategoryFilter(filter => filter === name ? replacement : filter)
    setForm(f => f.category === name ? { ...f, category: replacement ?? '' } : f)
  }
  const categoryProjects = categoryFilter === null ? projects : projects.filter(p => (p.category || '') === categoryFilter)
  const filterLabel = categoryFilter === null ? shellT('allProjects') : categoryFilter || shellT('uncategorized')
  function changeCategory(category: string | null) {
    setCategoryFilter(category)
    setMenuFor(null)
    const matches = projects.filter(p => category === null || (p.category || '') === category)
    if (!matches.some(p => p.id === activeProject)) {
      setActiveProject(matches[0]?.id ?? null)
      setExpanded(matches[0]?.id ?? null)
      setModule('home')
    }
  }
  const [expanded, setExpanded] = useState<string | null>(null)
  /** 设置「进入项目」的当前值；改动写 localStorage，selectProject 每次现读，所以这里只驱动 Select 重渲染 */
  const [startModulePref, setStartModulePref] = useState<'home' | 'knowledge' | 'tasks' | 'versions'>(
    () => {
      const saved = localStorage.getItem('fb.startModule')
      return saved === 'knowledge' || saved === 'tasks' || saved === 'versions' ? saved : 'home'
    },
  )
  /* 应用启动进入的模块 = 设置里的「进入项目」（选中项目时默认跳的界面）；无记录时进首页控制舱 */
  const [module, setModule] = useState<ModuleId>(
    () => {
      const saved = localStorage.getItem('fb.startModule')
      return saved === 'knowledge' || saved === 'tasks' || saved === 'versions' ? saved : 'cockpit'
    },
  )
  /* 上次离开项目工作区时停在哪个子页：一级菜单「项目」回来时用它，而不是永远回概况 */
  const lastProjectModuleRef = useRef<ModuleId>('home')
  useEffect(() => {
    if (PROJECT_MODULES.has(module)) lastProjectModuleRef.current = module
  }, [module])
  /** 首页（控制舱）当前视图；目前只有「待办」= 控制舱这页，后续视图往 CockpitRail 的清单里加 */
  const [cockpitView, setCockpitView] = useState<CockpitViewId>('todos')

  const [taskTab, setTaskTab] = useState<TaskTab>('requirements')
  const [localUser, setLocalUser] = useState<{ name: string; initial: string } | null>(null)
  const [taskEditor, setTaskEditor] = useState<{ kind: TaskKind; row: TaskRow | null } | null>(null)
  /** 控制舱点条目：先切项目与模块，等该项目任务列表回来后再打开抽屉 */
  const [pendingTaskOpen, setPendingTaskOpen] = useState<{ kind: TaskKind; id: string } | null>(null)
  /* 项目概况甘特图：点条只在原位开抽屉，不切到任务清单 / 版本迭代页 */
  const [ganttTaskDrawer, setGanttTaskDrawer] = useState<{ kind: TaskKind; row: TaskRow } | null>(null)
  const [ganttVersionDrawer, setGanttVersionDrawer] = useState<string | null>(null)
  /* 一次性聚焦请求：抽屉打开后立即消费，避免版本数据刷新时重置抽屉里的草稿 */
  const [ganttVersionFocus, setGanttVersionFocus] = useState<string | null>(null)
  const [taskBusy, setTaskBusy] = useState(false)
  const [taskMeta, setTaskMeta] = useState<TaskMeta>(() => loadTaskMeta('default'))
  // 切换项目时同步标签库/分类库
  useEffect(() => {
    if (activeProject) setTaskMeta(loadTaskMeta(activeProject))
  }, [activeProject])

  useEffect(() => {
    if (!activeProject) return
    setTaskMeta(loadTaskMeta(activeProject))
  }, [activeProject])
  const [reqs, setReqs] = useState<WorkRow[]>([])
  const [bugs, setBugs] = useState<WorkRow[]>([])
  const [vers, setVers] = useState<ReleaseVersionWithBuilds[]>([])
  /* 灵感：全局池数据与侧栏筛选状态（rows 供侧栏日历/标签共用） */
  const [insRows, setInsRows] = useState<Inspiration[]>([])
  /* 收藏板块：目录树和主面板共用素材快照，仅在收藏页监听磁盘变更。 */
  const [collectionView, setCollectionView] = useState<CollectionsView>('materials')
  const discovery = useDiscoveryWorkspace(module === 'discovery')
  const [collectionTag, setCollectionTag] = useState<string | null>(null)
  const [collectionFolder, setCollectionFolder] = useState<string | null>(null)
  const collectionLibrary = useMaterialLibrary(module === 'collections' && collectionView === 'materials', setCollectionFolder)
  /** 需求 id → 标题（灵感卡片菜单显示 @需求名） */
  const [requirementNames, setRequirementNames] = useState<Record<string, string>>({})
  /* 项目概况页：当前项目灵感（KPI 计数 + 「灵感」页签自带的数据走 InspirationPool） */
  const [projectIns, setProjectIns] = useState<Inspiration[]>([])
  /* 抽屉标签与宽度（任务/版本/灵感统一由 DrawerTabContext 提供） */
  const [drawerTab, setDrawerTab] = useState<DrawerTabInfo | null>(null)
  const [drawerTabWidth, setDrawerTabWidth] = useState(0)
  /* 项目概况：新增趋势时间窗（7/14/30 天按日聚合，90 天按周聚合） */
  const [trendRange, setTrendRange] = useState<'7' | '14' | '30' | '90'>('14')
  /* 项目概况：甘特时间范围（月 / 季） */
  const [ganttRange, setGanttRange] = useState<'month' | 'quarter' | 'year'>('month')
  /* 甘特当前查看的月份/季度锚点（默认今天） */
  const [ganttAnchor, setGanttAnchor] = useState<Date>(() => new Date())
  const g2ScrollRef = useRef<HTMLDivElement>(null)
  /* 甘特状态过滤（多选，空 = 全部） */
  const [ganttReqFilter, setGanttReqFilter] = useState<string[]>(() => REQUIREMENT_STATUS.map(([value]) => value))
  const [ganttBugFilter, setGanttBugFilter] = useState<string[]>(() => BUG_STATUS.map(([value]) => value))
  const [ganttVerFilter, setGanttVerFilter] = useState<string[]>(['planned', 'released'])

  /** 把今天所在列滚动到甘特视口中间（列宽按实际渲染宽度计算，兼容月/季/年视图） */
  const centerGanttOnToday = () => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const el = g2ScrollRef.current
        if (!el) return
        const board = el.querySelector('.g2-board') as HTMLElement | null
        const cols = ganttData.dayCells.length
        if (!board || cols === 0) return
        const colW = board.clientWidth / cols
        const today = new Date()
        const winStart = ganttRange === 'year'
          ? new Date(today.getFullYear(), 0, 1)
          : ganttRange === 'quarter'
            ? new Date(today.getFullYear(), Math.floor(today.getMonth() / 3) * 3, 1)
            : new Date(today.getFullYear(), today.getMonth(), 1)
        const dayIdx = Math.floor(
          (new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() - winStart.getTime()) / 86400000,
        )
        el.scrollLeft = Math.max(0, dayIdx * colW - el.clientWidth / 2 + colW / 2)
      })
    })
  }

  /** 回到今天：重置锚点并横向滚动，让今天所在列居中显示 */
  const scrollGanttToToday = () => {
    setGanttAnchor(new Date())
    centerGanttOnToday()
  }


  /* 项目概况：视图切换（数据 / 灵感 / 甘特图） */
  const [homeTab, setHomeTab] = useState<'data' | 'inspiration' | 'gantt' | 'code' | 'meta' | 'memory'>('data')
  const [projectMemoryMode, setProjectMemoryMode] = useState<'preview' | 'edit'>('preview')
  /* 代码页签手动同步：点击后扎账并把信号传给 CodeStatsPage 重拉 */
  const [codeSyncTick, setCodeSyncTick] = useState(0)
  const [codeSyncing, setCodeSyncing] = useState(false)
  /* 仓库采集进度：主进程每采完一仓推一次（同步按钮显示「同步中 n/m」） */
  const [codeSyncProgress, setCodeSyncProgress] = useState<{ done: number; total: number; current: string | null } | null>(null)
  useEffect(() => window.desktopApi?.git.onSnapshotProgress(setCodeSyncProgress), [])
  /* 最近同步时刻（毫秒）：进页签时从快照库取，手动同步后更新 */
  const [lastSyncAt, setLastSyncAt] = useState<number | null>(null)
  const runCodeSync = () => {
    if (codeSyncing) return
    setCodeSyncing(true)
    /* 项目页「同步」只采当前项目绑定的 git 仓库；全部仓库的全量同步在驾驶舱代码页 */
    const paths = (active?.gitRepos ?? []).filter((r) => (r.kind ?? 'git') === 'git').map((r) => r.path)
    window.desktopApi?.git.snapshotNow(paths)
      .then(() => {
        setCodeSyncTick((t) => t + 1)
        setLastSyncAt(Date.now())
      })
      .finally(() => {
        setCodeSyncing(false)
        setCodeSyncProgress(null)
      })
  }
  /* 相对时间文案 */
  const lastSyncLabel = lastSyncAt === null ? '' : (() => {
    const diff = Date.now() - lastSyncAt
    if (diff < 60000) return shellT('justSynced')
    if (diff < 3600000) return shellT('syncedMinutes', { count: Math.floor(diff / 60000) })
    if (diff < 86400000) return shellT('syncedHours', { count: Math.floor(diff / 3600000) })
    return diff < 172800000 ? shellT('syncedYesterday') : shellT('syncedDays', { count: Math.floor(diff / 86400000) })
  })()
  /* 离开项目概况 / 切换子页签 / 换项目时收起甘特抽屉，回来不再自动弹 */
  useEffect(() => {
    setGanttTaskDrawer(null)
    setGanttVersionDrawer(null)
    setGanttVersionFocus(null)
  }, [module, homeTab, activeProject])
  /* 打开甘特视图时默认滚动到今天（锚点在当月/当季时） */
  useEffect(() => {
    if (homeTab !== 'gantt') return
    const anchorIsToday =
      ganttAnchor.getFullYear() === new Date().getFullYear()
      && (ganttRange === 'year'
        ? true
        : ganttRange === 'quarter'
          ? Math.floor(ganttAnchor.getMonth() / 3) === Math.floor(new Date().getMonth() / 3)
          : ganttAnchor.getMonth() === new Date().getMonth())
    if (anchorIsToday) centerGanttOnToday()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [homeTab, ganttAnchor, ganttRange])
  /* 灵感分页（每页 100 条，滚动触底加载） */
  const insPageSize = 100
  const insOffsetRef = useRef(0)
  const [insHasMore, setInsHasMore] = useState(false)
  const [insLoadingMore, setInsLoadingMore] = useState(false)
  const [insDate, setInsDate] = useState<string | null>(null)
  const [insTag, setInsTag] = useState<string | null>(null)
  /** 灵感卡片跳转需求：等目标项目需求列表加载完成后打开对应需求编辑抽屉 */
  const [reqJump, setReqJump] = useState<{ projectId: string; requirementId: string } | null>(null)
  /* 会话内新建的灵感标签（保存前先展示在侧栏） */
  const [insExtraTags, setInsExtraTags] = useState<string[]>([])
  const [insDrawerOpen, setInsDrawerOpen] = useState(false)
  const [selectedVersionId, setSelectedVersionId] = useState<string | null>(null)
  /** 甘特图点版本条：切到版本迭代后展开该版本抽屉，用完即清空 */
  const [modalMode, setModalMode] = useState<'create' | 'edit' | null>(null)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [menuFor, setMenuFor] = useState<string | null>(null)
  const [form, setForm] = useState({
    name: '', category: '', iconImage: '', desc: '', directory: '', types: [] as ProjectType[], languages: [] as string[],
    /* 资料行原样保存（含空行），提交时再清洗；对象形态会让刚加的空行立刻消失 */
    metaGroups: [] as MetaGroup[],
    /* Git 仓库列表（开发配置 tab，可多仓） */
    gitRepos: [] as ProjectRepo[],
  })
  /* 开发配置 tab：探测状态由 ProjectReposEditor 内聚，这里不再持有 */
  /* 弹窗内的页签：基本信息 / 设备与语言 / 项目资料 / 开发配置；新建默认停在基本信息 */
  const [projectModalTab, setProjectModalTab] = useState<'basic' | 'platform' | 'meta' | 'dev'>('basic')
  const [metaFocus, setMetaFocus] = useState<MetaFocus | null>(null)
  /* 开发配置 tab 的「添加仓库」下拉挂载点：ProjectReposEditor portal 到 tabs 行右侧 */
  const [devActionSlot, setDevActionSlot] = useState<HTMLDivElement | null>(null)
  const [dragOver, setDragOver] = useState(false)
  const [defaultDir, setDefaultDir] = useState('')
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => localStorage.getItem('fb.sidebarCollapsed') === '1',
  )
  const [railDragging, setRailDragging] = useState(false)
  const [railWidth, setRailWidth] = useState(() => {
    const saved = Number(localStorage.getItem('fb.railWidth'))
    return Number.isFinite(saved) && saved >= 165 && saved <= 460 ? saved : 220
  })
  const [folderIssue, setFolderIssue] = useState<{ project: Project; status: 'missing' | 'incomplete' | 'unset' | 'unreadable' } | null>(null)
  const dismissedFolders = useRef<Set<string>>(new Set())
  /**
   * 用户是否动过图标。编辑态下 iconImage 要异步取回原始 data URL，
   * 取回来之前是空的——不能因为「空」就当作要清除图标，否则会误删已有文件。
   */
  const [iconTouched, setIconTouched] = useState(false)
  const [formError, setFormError] = useState('')
  const [projectSubmitting, setProjectSubmitting] = useState(false)
  const projectSubmittingRef = useRef(false)
  const [info, setInfo] = useState<AppInfo | null>(null)
  /** 设置页显示应用级素材收藏和发现收藏目录。 */
  const [collectionPaths, setCollectionPaths] = useState<CollectionPathInfo | null>(null)
  /** 收藏目录迁移进行中时锁定对应按钮，避免并发搬运文件。 */
  const [collectionPathMoving, setCollectionPathMoving] = useState<'materials' | 'discovery' | null>(null)
  /** 更新渠道；null 表示尚未读取。App Store 版不渲染任何更新入口 */
  const [updateChannel, setUpdateChannel] = useState<UpdateChannel | null>(null)
  /** Windows 11 窗口材质：Mica / 亚克力 / 关闭（只在 22H2+ 提供） */
  const windowMaterialAvailable = Boolean(window.desktopApi?.windowMaterial?.available)
  const materialBuild = window.desktopApi?.windowMaterial?.build ?? 0
  const [windowMaterial, setWindowMaterial] = useState<WindowMaterial>(
    () => window.desktopApi?.windowMaterial?.value ?? 'none',
  )
  const [setSection, setSetSection] = useState<(typeof SET_NAV_GROUPS)[number]['items'][number][0]>('general')
  const settingsRuleDrop = useRef<((files: File[]) => void) | null>(null)

  /* 托盘 / 桌宠的「活动中心」入口：统一跳到 首页 → 调用（MCP 调用记录） */
  useEffect(() => window.desktopApi?.activity?.onOpenPanel(() => {
    setCockpitView('calls')
    setModule('cockpit')
  }), [])
  // 顶层维护更新进度和重连名单，切换凭证页签时仍保留。
  const mcpSettings = useMcpSettings(module === 'settings' && setSection === 'mcp', info?.version)
  const { mcpInfo, loadMcp } = mcpSettings
  const [mcpGroup, setMcpGroup] = useState<string>('all')
  const [mcpTab, setMcpTab] = useState<'overview' | 'keys' | 'tools'>('overview')
  const [keyDialogOpen, setKeyDialogOpen] = useState(false)
  const [copyTarget, setCopyTarget] = useState<{ id: string; name: string; profile: McpToolProfile } | null>(null)
  const [mcpToolOpen, setMcpToolOpen] = useState<string | null>(null)

  const createAccessKey = (name: string, profile: McpToolProfile, allowWrite: boolean) => {
    window.desktopApi?.mcp.addKey(name, profile, allowWrite).then(() => {
      setKeyDialogOpen(false)
      loadMcp()
    }).catch(() => undefined)
  }

  useEffect(() => {
    window.desktopApi?.localUser().then(setLocalUser).catch(() => undefined)
    reloadInspirations()
  }, [])

  useEffect(() => {
    if (module !== 'settings' || setSection !== 'general') return
    window.desktopApi?.collections?.paths().then(setCollectionPaths).catch((error: Error) => {
      console.warn('[settings] failed to load collection paths:', error.message)
    })
  }, [module, setSection])

  function reloadInspirations() {
    const api = window.desktopApi
    if (!api) return
    insOffsetRef.current = 0
    api.inspirations.list(undefined, { limit: insPageSize, offset: 0 }).then((rows) => {
      setInsRows(rows)
      insOffsetRef.current = rows.length
      setInsHasMore(rows.length === insPageSize)
      /* 跨项目拉取被关联需求的标题 */
      const projectIds = [...new Set(rows.filter((r) => r.requirementId).map((r) => r.projectId).filter(Boolean))]
      if (projectIds.length === 0) { setRequirementNames({}); return }
      Promise.all(projectIds.map((pid) => api.requirements.list(pid).catch(() => [])))
        .then((lists) => {
          const map: Record<string, string> = {}
          for (const list of lists) for (const req of list) map[req.id] = req.title
          setRequirementNames(map)
        })
        .catch(() => undefined)
    }).catch(() => undefined)
  }

  /** 灵感滚动触底：追加下一页 */
  function loadMoreInspirations() {
    const api = window.desktopApi
    if (!api || insLoadingMore || !insHasMore) return
    setInsLoadingMore(true)
    api.inspirations.list(undefined, { limit: insPageSize, offset: insOffsetRef.current })
      .then((rows) => {
        insOffsetRef.current += rows.length
        setInsRows((prev) => [...prev, ...rows.filter((r) => !prev.some((p) => p.id === r.id))])
        setInsHasMore(rows.length === insPageSize)
        /* 新页里的需求标题补充 */
        const projectIds = [...new Set(rows.filter((r) => r.requirementId).map((r) => r.projectId).filter(Boolean))]
        if (projectIds.length) {
          Promise.all(projectIds.map((pid) => api.requirements.list(pid).catch(() => [])))
            .then((lists) => {
              setRequirementNames((prev) => {
                const map = { ...prev }
                for (const list of lists) for (const req of list) map[req.id] = req.title
                return map
              })
            })
            .catch(() => undefined)
        }
      })
      .catch(() => undefined)
      .finally(() => setInsLoadingMore(false))
  }

  const [setSearch, setSetSearch] = useState('')
  const [searchOpen, setSearchOpen] = useState(false)
  const [globalSearchOpen, setGlobalSearchOpen] = useState(false)
  const [docFocus, setDocFocus] = useState<KnowledgeFocus | null>(null)
  const beforeSearchLeaveRef = useRef<(() => Promise<boolean>) | null>(null)
  const searchChoiceRef = useRef(0)
  const consumeDocFocus = React.useCallback((focus: KnowledgeFocus) => {
    setDocFocus((current) => current === focus ? null : current)
  }, [])
  /** 窗口重新获得焦点时递增：知识库面板据此静默重载（编辑中且未保存则跳过） */
  const [knowledgeRefreshTick, setKnowledgeRefreshTick] = useState(0)
  /* 趋势图图例：两张图各自记关掉的序列（点图例开关，重启不保留） */
  const [trendHidden, setTrendHidden] = useState<readonly string[]>([])
  const [doneHidden, setDoneHidden] = useState<readonly string[]>([])
  /* 发版时间线看哪类发布记录（正式 / 公测 / 内测） */
  const [timelineKind, setTimelineKind] = useState<TimelineKind>('production')
  const toggleHidden = (setter: Dispatch<SetStateAction<readonly string[]>>) => (key: string) =>
    setter((prev) => (prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]))
  /** 后台写入后的全局信号：给「自有一份数据加载」的页面（控制舱）用来重拉 */
  const [dataChangeTick, setDataChangeTick] = useState(0)
  /** 项目概况「知识库」卡片：文档数与文件夹数；null = 尚未绑定知识库 */
  const [vaultStatsByProject, setVaultStatsByProject] = useState(() => new Map<string, {
    root: string; refreshTick: number; docs: number; folders: number
  }>())
  const lastFocusRefreshRef = useRef(0)
  const [projectQuery, setProjectQuery] = useState('')
  const [appearance, setAppearance] = useState<'system' | 'light' | 'dark'>(
    () => {
      const saved = localStorage.getItem('fb.appearance')
      return saved === 'light' || saved === 'dark' ? saved : 'system'
    },
  )
  const [isDark, setIsDark] = useState<boolean>(() =>
    window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false,
  )
  const nameRef = useRef<HTMLInputElement>(null)
  const projectsRef = useRef<Project[]>([])
  const activeRef = useRef<string | null>(null)

  useEffect(() => { if (modalMode) nameRef.current?.focus() }, [modalMode])

  /* 主题：写入 data-theme，并同步系统外观（影响原生玻璃与窗口） */
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const resolved = appearance === 'system' ? mq.matches : appearance === 'dark'
    setIsDark(resolved)
    document.documentElement.dataset.theme = resolved ? 'dark' : 'light'
    localStorage.setItem('fb.appearance', appearance)
    window.desktopApi?.app.setAppearance(appearance).catch(() => undefined)
    const onChange = (e: MediaQueryListEvent) => {
      if (appearance !== 'system') return
      setIsDark(e.matches)
      document.documentElement.dataset.theme = e.matches ? 'dark' : 'light'
    }
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [appearance])

  /* ⌘N 新建项目 / Esc 关闭项目搜索 */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault()
        openCreate()
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setGlobalSearchOpen(true)
      } else if (e.key === 'Escape' && searchOpen) {
        setSearchOpen(false)
        setProjectQuery('')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [searchOpen, defaultDir, categoryFilter])

  const active = projects.find((p) => p.id === activeProject) ?? null
  /* 最近同步时刻：进代码页签时从快照库取各仓 updatedAt 最大值 */
  useEffect(() => {
    if (homeTab !== 'code' || !active) { setLastSyncAt(null); return }
    let alive = true
    window.desktopApi?.git.summary((active.gitRepos ?? []).filter((r) => (r.kind ?? 'git') === 'git').map((r) => r.path))
      .then((snap) => {
        if (!alive || !snap.summary) return
        const times = snap.summary.repos.map((r) => r.updatedAt).filter((t) => t > 0)
        if (times.length > 0) setLastSyncAt(Math.max(...times))
      })
      .catch(() => undefined)
    return () => { alive = false }
  }, [homeTab, active, codeSyncTick])
  const activeVaultRoot = active?.vaultRoot ?? ''
  /* 切项目后旧计数立即失效，避免先闪一下上一个项目的文档数 */
  const cachedVaultStats = activeProject ? vaultStatsByProject.get(activeProject) : undefined
  const activeVaultStats = cachedVaultStats?.root === activeVaultRoot ? cachedVaultStats : undefined
  projectsRef.current = projects
  activeRef.current = activeProject

  useEffect(() => {
    window.desktopApi?.projectCategories?.list().then(setCategories).catch(() => undefined)
    window.desktopApi?.projects.list().then((list) => {
      setProjects(list)
      if (list.length > 0) {
        setActiveProject(list[0].id)
        setExpanded(list[0].id)
      }
    }).catch(() => undefined)
    window.desktopApi?.fs.defaultDir().then(setDefaultDir).catch(() => undefined)
    window.desktopApi?.app.info().then(setInfo).catch(() => undefined)
  }, [])

  useEffect(() => {
    let alive = true
    window.desktopApi?.updater.get()
      .then((next) => { if (alive) setUpdateChannel(next.channel) })
      // 读取失败时按商店版保守隐藏，避免 MAS 审核包意外出现更新入口
      .catch(() => { if (alive) setUpdateChannel('app-store') })
    return () => { alive = false }
  }, [])

  const hideUpdateModule = updateChannel === null || updateChannel === 'app-store'

  useEffect(() => {
    if (hideUpdateModule && setSection === 'update') setSetSection('general')
  }, [hideUpdateModule, setSection])

  /* 选中项目时检查项目文件夹是否还在：
     只在「切换项目」时检查一次（O(1) 次 stat），项目数量多少都不影响开销；
     快速连点切换时用 cancelled 标记丢弃过期结果，避免弹窗错配。
     右上角关闭即「稍后处理」：本次会话内不再提示该项目。 */
  useEffect(() => {
    if (!activeProject) { setFolderIssue(null); return }
    const target = projectsRef.current.find((p) => p.id === activeProject)
    if (!target) { setFolderIssue(null); return }
    const dismissed = dismissedFolders.current.has(target.id)
    if (!target.directory) {
      setFolderIssue(dismissed ? null : { project: target, status: 'unset' })
      return
    }
    let cancelled = false
    window.desktopApi?.fs.inspectProjectFolder(target.directory).then((res) => {
      if (cancelled || activeRef.current !== target.id) return
      if (res.status === 'missing') setFolderIssue(dismissed ? null : { project: target, status: 'missing' })
      else if (res.status === 'incomplete') setFolderIssue(dismissed ? null : { project: target, status: 'incomplete' })
      else if (res.status === 'unreadable') setFolderIssue(dismissed ? null : { project: target, status: 'unreadable' })
      else setFolderIssue(null)
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [activeProject])

  useEffect(() => {
    if (!activeProject) return
    const api = window.desktopApi
    if (!api) return
    /* 项目概况页：加载当前项目灵感 */
    api.inspirations.list(activeProject, { limit: 200, offset: 0 })
      .then((rows) => setProjectIns(rows))
      .catch(() => undefined)
    Promise.all([
      api.requirements.list(activeProject).catch(() => []),
      api.bugs.list(activeProject).catch(() => []),
      api.versions.list(activeProject).catch(() => []),
    ]).then(([r, b, v]) => {
      const rows = r as WorkRow[]
      setReqs(rows); setBugs(b as WorkRow[]); setVers(v)
      setReqJump((jump) => {
        if (!jump || jump.projectId !== activeProject) return jump
        const target = rows.find((row) => row.id === jump.requirementId)
        if (target) setTaskEditor({ kind: 'requirements', row: target as TaskRow })
        return null
      })
    })
  }, [activeProject])

  /* 项目往返时复用计数。访问知识库、变更绑定或窗口聚焦后按需重读。 */
  useEffect(() => {
    if (!activeProject) return
    const clearStats = () => setVaultStatsByProject((previous) => {
      if (!previous.has(activeProject)) return previous
      const next = new Map(previous)
      next.delete(activeProject)
      return next
    })
    if (module === 'knowledge' || !activeVaultRoot) {
      clearStats()
      return
    }
    const api = window.desktopApi
    if (!api || module !== 'home' || activeVaultStats?.refreshTick === knowledgeRefreshTick) return
    let cancelled = false
    api.vault.stats(activeProject).then(({ docs, folders }) => {
      if (cancelled) return
      setVaultStatsByProject((previous) => new Map(previous).set(activeProject, {
        root: activeVaultRoot, refreshTick: knowledgeRefreshTick, docs, folders,
      }))
    }).catch(() => undefined) // 保留上次成功计数，下一次进入首页时再试。
    return () => { cancelled = true }
  }, [activeProject, activeVaultRoot, activeVaultStats?.refreshTick, module, knowledgeRefreshTick])

  /* 窗口重新获得焦点时同步外部写入（MCP 是独立进程，写库不会触发渲染层事件）：
     项目列表、当前项目的任务/版本/灵感、知识库目录与文档。 */
  function refreshProjectsFromDisk() {
    const api = window.desktopApi
    if (!api) return
    api.projects.list().then((list) => {
      const current = activeRef.current
      setProjects(list)
      if (current && list.some((p) => p.id === current)) return
      const next = list[0]?.id ?? null
      setActiveProject(next)
      if (next) setExpanded(next)
    }).catch(() => undefined)
  }

  function refreshActiveProjectFromDisk() {
    const api = window.desktopApi
    const projectId = activeRef.current
    if (!api) return
    if (projectId) {
      reloadAll(projectId)
      api.inspirations.list(projectId, { limit: 200, offset: 0 })
        .then((rows) => setProjectIns(rows))
        .catch(() => undefined)
    }
    reloadInspirations()
    setKnowledgeRefreshTick((tick) => tick + 1)
  }

  /**
   * 后台写入（MCP / Agent）后按域重拉。
   *
   * 只刷列表与文件树，不碰正在编辑的内容：知识库编辑器由 KnowledgeWorkspace
   * 的 `mode === 'edit' && dirty` 守卫跳过，任务编辑器用的是挂载时的
   * useState 初值，重拉列表不会重置草稿。
   */
  useEffect(() => {
    return window.desktopApi?.dataChange.onChanged((event) => {
      const domains = new Set(event.domains)
      setDataChangeTick((tick) => tick + 1)
      if (domains.has('projects')) refreshProjectsFromDisk()
      const projectId = activeRef.current
      if (projectId && domains.has('tasks')) loadTasks(projectId)
      if (projectId && domains.has('versions')) {
        window.desktopApi?.versions.list(projectId).then((list) => setVers(list)).catch(() => undefined)
      }
      if (projectId && domains.has('inspirations')) {
        window.desktopApi?.inspirations.list(projectId, { limit: 200, offset: 0 })
          .then((rows) => setProjectIns(rows))
          .catch(() => undefined)
        reloadInspirations()
      }
      /* 知识库只递增信号量：文件树重拉，打开中的正文交给 KnowledgeWorkspace 自己判断 */
      if (domains.has('knowledge')) setKnowledgeRefreshTick((tick) => tick + 1)
    })
  }, [])

  /**
   * 切换项目时关闭所有「属于某个项目」的抽屉。
   * 任务 / 版本 / 灵感抽屉里的内容是特定项目的：切到别的项目还开着，
   * 会显示上一项目的数据（抽屉内容跟着旧 projectId），看起来像串数据。
   * 用 effect 而不是在每个切项目的入口里逐个清，是为了不漏（切入口有
   * selectProject / revealProject / 甘特图 / MCP 跳转 / 刷新兜底等多处）。
   */
  const activeProjectForDrawerRef = useRef(activeProject)
  useEffect(() => {
    if (activeProjectForDrawerRef.current === activeProject) return
    activeProjectForDrawerRef.current = activeProject
    setTaskEditor(null)
    setSelectedVersionId(null)
    setInsDrawerOpen(false)
    setProjectMemoryMode('preview')
    /* pendingTaskOpen（甘特图跳转暂存）不清：它的消费 effect 在 reqs 加载后
     * 才开抽屉，先清掉会打断跨项目跳转；taskEditor 已在上面关闭，
     * 消费 effect 之后会重新打开目标条目 */
    setMenuFor(null)
  }, [activeProject])

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'hidden') return
      const now = Date.now()
      if (now - lastFocusRefreshRef.current < 1500) return
      lastFocusRefreshRef.current = now
      refreshProjectsFromDisk()
      refreshActiveProjectFromDisk()
    }
    const onVisibility = () => { if (document.visibilityState === 'visible') refresh() }
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [])

  function revealProject(id: string) {
    if (categoryFilter !== null && !categoryProjects.some(p => p.id === id)) setCategoryFilter(null)
    setActiveProject(id)
    setExpanded(id)
  }

  /** 设置「进入项目」：选中项目时默认跳的界面（home / knowledge / tasks / versions） */
  const enterModuleOf = (): ModuleId => {
    const saved = localStorage.getItem('fb.startModule')
    return saved === 'knowledge' || saved === 'tasks' || saved === 'versions' ? saved : 'home'
  }

  function selectProject(id: string) {
    if (activeProject === id && expanded === id) { setExpanded(null); return }
    const switching = activeProject !== null && activeProject !== id
    setActiveProject(id)
    setExpanded(id)
    /* 标签筛选属于项目内的素材，切项目一并清掉 */
    if (switching) setCollectionTag(null)
    /* 点击项目 = 回上次停留的板块（缓存）；从项目 A 切到项目 B = 按「进入项目」设置跳转 */
    setModule(switching ? enterModuleOf() : lastProjectModuleRef.current)
  }

  function loadTasks(projectId: string) {
    const api = window.desktopApi
    if (!api) return
    api.requirements.list(projectId).then((rows) => setReqs(rows as unknown as WorkRow[])).catch(() => undefined)
    api.bugs.list(projectId).then((rows) => setBugs(rows as unknown as WorkRow[])).catch(() => undefined)
  }

  /** 版本/范围变化后：版本、需求、BUG 三者一起刷新（范围计数与未分配池联动） */
  function reloadAll(projectId: string) {
    loadTasks(projectId)
    const api = window.desktopApi
    api?.versions.list(projectId).then((list) => setVers(list)).catch(() => undefined)
  }

  /* 项目概况的「最新版本」按版本号取最大：版本列表按手动位次排，首行不一定是版本号最大的 */
  const latestVersion = useMemo(
    () => vers.reduce<ReleaseVersionWithBuilds | null>(
      (latest, item) => (!latest || compareVersionNumbers(item.version, latest.version) > 0 ? item : latest),
      null,
    ),
    [vers],
  )

  /* ── 项目概况：分析数据 ── */
  const homeStats = useMemo(() => {
    const reqDone = reqs.filter((r) => r.status === 'done').length
    const bugFixed = bugs.filter((b) => b.status === 'verified').length
    const insAdopted = projectIns.filter((i) => i.status === 'adopted').length
    /* 需求状态推进管道（全枚举含 0） */
    const reqPipeline = REQUIREMENT_STATUS.map(([value, label]) => ({
      key: value, label, count: reqs.filter((r) => r.status === value).length,
    }))
    /* BUG 状态推进管道 */
    const bugPipeline = BUG_STATUS.map(([value, label]) => ({
      key: value, label, count: bugs.filter((b) => b.status === value).length,
    }))
    /* 需求状态分布 */
    const reqStatus = REQUIREMENT_STATUS.map(([value, label]) => ({
      label, count: reqs.filter((r) => r.status === value).length,
    })).filter((item) => item.count > 0)
    /* 需求优先级 */
    const priorities = ['P0', 'P1', 'P2', 'P3'].map((p) => ({
      label: p, count: reqs.filter((r) => r.priority === p).length,
    }))
    /* BUG 状态 */
    const bugStatus = BUG_STATUS.map(([value, label]) => ({
      label, count: bugs.filter((b) => b.status === value).length,
    })).filter((item) => item.count > 0)
    /* BUG 严重度 */
    const severities = BUG_SEVERITY_OPTIONS.map(([value, label]) => ({
      label, count: bugs.filter((b) => b.severity === value).length,
    }))
    /* 趋势按所选时间窗聚合；KPI 迷你柱固定近 7 天。
     * 新增看创建时间；完成看推进到闭环的那一刻（updateTime），不是创建时间——
     * 一条上月建、今天做完的需求算在今天的完成里 */
    const windowDays = Number(trendRange)
    const { trend, spark7 } = buildTrendSeries({
      series: {
        req: reqs.map((r) => r.createTime),
        bug: bugs.map((b) => b.createTime),
        ins: projectIns.map((x) => x.createdAt),
      },
      windowDays,
    })
    const { trend: doneTrend } = buildTrendSeries({
      series: {
        req: reqs.filter((r) => r.status === 'done').map((r) => r.updateTime),
        bug: bugs.filter((b) => b.status === 'verified').map((b) => b.updateTime),
      },
      windowDays,
    })

    return {
      reqPipeline, bugPipeline,
      spark7,
      reqTotal: reqs.length, reqDone,
      bugTotal: bugs.length, bugFixed,
      insTotal: projectIns.length, insAdopted,
      reqStatus, priorities, bugStatus, severities, trend,
      doneTrend,
      reqRate: reqs.length ? Math.round((reqDone / reqs.length) * 100) : 0,
      bugRate: bugs.length ? Math.round((bugFixed / bugs.length) * 100) : 0,
      insRate: projectIns.length ? Math.round((insAdopted / projectIns.length) * 100) : 0,
    }
  }, [reqs, bugs, projectIns, trendRange, language.locale])

  /* 甘特数据：月 / 季窗口（跨窗口任务两端加延续标记） */
  const ganttData = useMemo(() => {
    const base = ganttAnchor
    let winStart: Date
    let winEnd: Date
    let rangeLabel: string
    if (ganttRange === 'year') {
      winStart = new Date(base.getFullYear(), 0, 1)
      winEnd = new Date(base.getFullYear() + 1, 0, 1)
      rangeLabel = shellT('yearLabel', { year: base.getFullYear() })
    } else if (ganttRange === 'quarter') {
      const quarter = Math.floor(base.getMonth() / 3)
      winStart = new Date(base.getFullYear(), quarter * 3, 1)
      winEnd = new Date(base.getFullYear(), quarter * 3 + 3, 1)
      rangeLabel = shellT('quarterRange', { year: base.getFullYear(), quarter: quarter + 1, start: quarter * 3 + 1, end: quarter * 3 + 3 })
    } else {
      winStart = new Date(base.getFullYear(), base.getMonth(), 1)
      winEnd = new Date(base.getFullYear(), base.getMonth() + 1, 1)
      rangeLabel = shellT('monthRange', { year: base.getFullYear(), month: monthName(base.getMonth() + 1) })
    }
    const startMs = winStart.getTime()
    const endMs = winEnd.getTime()
    const spanMs = Math.max(1, endMs - startMs)
    const days = Math.round(spanMs / 86400000)
    const today = Date.now()
    const barOf = (startIso?: string, endIso?: string) => {
      const rawStartFull = startIso ? new Date(startIso).getTime() : NaN
      if (Number.isNaN(rawStartFull)) return null
      /* 归一到当天 0 点：条形从日期格的左边缘起算，CSS 再右移半格 → 正好落在格子中心 */
      const startDay = new Date(rawStartFull)
      startDay.setHours(0, 0, 0, 0)
      const rawStart = startDay.getTime()
      const rawEndFull = endIso ? new Date(endIso).getTime() : today
      const endDay = new Date(rawEndFull)
      endDay.setHours(0, 0, 0, 0)
      /* 结束取结束日 0 点：跨天任务宽度=天数差，当天任务至少 1 格（今天中心→明天中心） */
      const rawEnd = Math.max(endDay.getTime(), rawStart)
      const start = Math.max(startMs, Math.min(rawStart, endMs))
      const end = Math.max(start + 3600000, Math.min(rawEnd, endMs))
      const spanDays = (end - start) / 86400000
      const span = Math.max((end - start) / spanMs, 1 / days)
      return {
        spanDays,
        left: ((start - startMs) / spanMs) * 100,
        /* 起止两端都落在日期中心竖线上；当天任务占 1 整格 */
        width: span * 100,
        clippedStart: rawStart < startMs,
        clippedEnd: rawEnd > endMs,
      }
    }
    /* 月份分组：按窗口内各月天数（供表头最上方月度行） */
    const monthGroups: Array<{ label: string; days: number }> = []
    {
      let cursor = new Date(startMs)
      while (cursor.getTime() < endMs) {
        const m = cursor.getMonth()
        const segEnd = Math.min(new Date(cursor.getFullYear(), m + 1, 1).getTime(), endMs)
        const segDays = Math.round((segEnd - cursor.getTime()) / 86400000)
        monthGroups.push({ label: shellT('monthLabel', { month: monthName(m + 1) }), days: segDays })
        cursor = new Date(segEnd)
      }
    }
    /* 日期头：每列 = 周几 + 日号，今天高亮 */
    const todayDate = new Date()
    const isSameDay = (d: Date) =>
      d.getFullYear() === todayDate.getFullYear()
      && d.getMonth() === todayDate.getMonth()
      && d.getDate() === todayDate.getDate()
    const weekdays = shellT('weekdays').split(' ')
    const dayCells = Array.from({ length: days }, (_, i) => {
      // 按本地日历递增，跨夏令时仍然每天一格。
      const d = new Date(startMs)
      d.setDate(d.getDate() + i)
      return {
        dayNum: d.getDate(),
        weekday: weekdays[d.getDay()],
        dateLabel: `${d.getMonth() + 1}-${String(d.getDate()).padStart(2, '0')}`,
        isToday: isSameDay(d),
      }
    })
    return {
      rangeLabel,
      days,
      dayCells,
      monthGroups,
      vers: vers.map((v) => ({
        id: v.id,
        version: v.version,
        released: Boolean(v.releaseAt),
        bar: barOf(v.plannedAt ?? v.createdAt, v.releaseAt),
      })).filter((item) => item.bar !== null) as Array<{ id: string; version: string; released: boolean; bar: NonNullable<ReturnType<typeof barOf>> }>,
      reqRows: [...reqs]
        .sort((a, b) => (a.status === 'done' ? 1 : 0) - (b.status === 'done' ? 1 : 0))
        .map((row) => ({
          id: row.id,
          title: row.title,
          status: row.status,
          bar: barOf(row.createTime, row.status === 'done' ? row.updateTime : undefined),
        })),
      bugRows: [...bugs]
        .sort((a, b) => (a.status === 'verified' ? 1 : 0) - (b.status === 'verified' ? 1 : 0))
        .map((row) => ({
          id: row.id,
          title: row.title,
          status: row.status,
          bar: barOf(row.createTime, row.status === 'verified' ? row.updateTime : undefined),
        })),
    }
  }, [ganttRange, ganttAnchor, reqs, bugs, vers, language.locale])

  /** 甘特状态过滤：空 = 全部 */
  const toggleFilterValue = (current: string[], setter: (v: string[]) => void, value: string) => {
    setter(current.includes(value) ? current.filter((item) => item !== value) : [...current, value])
  }
  const visibleGanttReqs = useMemo(
    () => ganttData.reqRows.filter((row) => ganttReqFilter.length === 0 || ganttReqFilter.includes(row.status ?? '')),
    [ganttData.reqRows, ganttReqFilter],
  )
  const visibleGanttBugs = useMemo(
    () => ganttData.bugRows.filter((row) => ganttBugFilter.length === 0 || ganttBugFilter.includes(row.status ?? '')),
    [ganttData.bugRows, ganttBugFilter],
  )
  const visibleGanttVers = useMemo(
    () => ganttData.vers.filter((v) => ganttVerFilter.length === 0 || ganttVerFilter.includes(v.released ? 'released' : 'planned')),
    [ganttData.vers, ganttVerFilter],
  )

  /** 甘特条点击：只打开该条目的详情抽屉，停留在项目概况（不切页） */
  function openGanttItem(kind: TaskKind | 'versions', id: string) {
    if (kind === 'versions') {
      setGanttTaskDrawer(null)
      setGanttVersionDrawer(id)
      setGanttVersionFocus(id)
      return
    }
    const target = (kind === 'requirements' ? reqs : bugs).find((item) => item.id === id)
    if (!target) return
    setGanttVersionDrawer(null)
    setGanttTaskDrawer({ kind, row: target as TaskRow })
  }

  function saveTask(
    kind: TaskKind,
    row: TaskRow | null,
    input: Parameters<NonNullable<React.ComponentProps<typeof TaskEditor>['onSubmit']>>[0],
    linkedInspirationIds: string[] = [],
    pendingAttachments: PendingAttachment[] = [],
  ) {
    const projectId = activeProject
    const api = window.desktopApi
    if (!projectId || !api) return
    setTaskBusy(true)
    const action = row
      ? (kind === 'bugs' ? api.bugs.update(row.id, input) : api.requirements.update(row.id, input))
      : (kind === 'bugs' ? api.bugs.create(projectId, input) : api.requirements.create(projectId, input))
    action
      .then(async (savedRow) => {
        const saved = savedRow as TaskRow
        /* 新建时暂存的附件：记录已落库，逐个落盘后回写附件列表 */
        if (pendingAttachments.length > 0) {
          const uploaded: TaskAttachment[] = []
          for (const file of pendingAttachments) {
            const result = await api.tasks.addAttachment({
              projectId: saved.projectId,
              taskId: saved.id,
              fileName: file.name,
              dataBase64: file.dataBase64,
            }).catch((err: Error) => ({ ok: false as const, error: err.message }))
            if (result.ok) uploaded.push(result.attachment)
            else toast(shellT('attachmentError', { name: file.name ?? '', reason: result.error ?? '' }))
          }
          if (uploaded.length > 0) {
            const nextInput = { ...input, attachments: [...(input.attachments ?? []), ...uploaded] }
            await (kind === 'bugs'
              ? api.bugs.update(saved.id, nextInput)
              : api.requirements.update(saved.id, nextInput)
            ).catch((err: Error) => {
              toast(shellT('attachmentLinkError', { reason: err.message }))
            })
          }
        }
        /* 关联灵感：把选中的灵感标记为已采纳并写入 requirementId；取消关联的清空 */
        if (kind === 'requirements') {
          const requirementId = saved.id
          const prevLinked = insRows.filter((ins) => ins.requirementId === requirementId).map((ins) => ins.id)
          const toLink = linkedInspirationIds.filter((id) => !prevLinked.includes(id))
          const toUnlink = prevLinked.filter((id) => !linkedInspirationIds.includes(id))
          for (const id of toLink) {
            const ins = insRows.find((item) => item.id === id)
            if (!ins) continue
            await api.inspirations.update(id, {
              content: ins.content ?? '', tags: ins.tags ?? [], projectId: ins.projectId ?? projectId,
              status: 'adopted', attachments: ins.attachments, requirementId, icon: ins.icon,
            }).catch(() => undefined)
          }
          for (const id of toUnlink) {
            const ins = insRows.find((item) => item.id === id)
            if (!ins) continue
            await api.inspirations.update(id, {
              content: ins.content ?? '', tags: ins.tags ?? [], projectId: ins.projectId ?? '',
              status: ins.status, attachments: ins.attachments, requirementId: null as unknown as string, icon: ins.icon,
            }).catch(() => undefined)
          }
          if (toLink.length || toUnlink.length) reloadInspirations()
        }
        setTaskEditor(null)
        setGanttTaskDrawer(null)
        loadTasks(projectId)
      })
      .catch((err: Error) => toast(err.message || shellT('saveFailed')))
      .finally(() => setTaskBusy(false))
  }

  function removeTask(kind: TaskKind, row: TaskRow) {
    const projectId = activeProject
    const api = window.desktopApi
    if (!projectId || !api) return
    const action = kind === 'bugs' ? api.bugs.remove(row.id) : api.requirements.remove(row.id)
    action
      .then(() => { setTaskEditor(null); loadTasks(projectId) })
      .catch((err: Error) => toast(err.message || shellT('deleteFailed')))
  }

  /** Windows 11 窗口材质：写入主进程并同步 data-material（CSS 据此恢复玻璃分层） */
  async function changeWindowMaterial(value: WindowMaterial) {
    const api = window.desktopApi
    if (!api) return
    const result = await api.app.setWindowMaterial(value).catch(() => null)
    if (!result) return
    setWindowMaterial(result.value)
    if (result.value === 'none') delete document.documentElement.dataset.material
    else document.documentElement.dataset.material = result.value
  }

  async function changeDefaultDir() {
    const api = window.desktopApi
    if (!api) return
    const picked = await api.dialog.pickDirectory().catch(() => null)
    if (!picked) return
    const result: { path: string } | { error: string } = await api.fs.setDefaultDir(picked)
      .catch((error: Error) => ({ error: error.message }))
    if ('error' in result) {
      toast(shellT('defaultFolderError', { reason: result.error }))
      return
    }
    setDefaultDir(result.path)
    /* 默认目录改变后，未显式迁移的两个收藏目录也会跟随，立即刷新设置页显示。 */
    const nextCollections = await api.collections?.paths().catch(() => null)
    if (nextCollections) setCollectionPaths(nextCollections)
  }

  /** 选择收藏目录并由主进程持久化；素材目录还会同步搬运已有文件。 */
  async function changeCollectionPath(kind: 'materials' | 'discovery') {
    const api = window.desktopApi
    if (!api?.collections || collectionPathMoving) return
    setCollectionPathMoving(kind)
    try {
      const current = collectionPaths?.[kind]
      const picked = await api.dialog.pickDirectory(current).catch(() => null)
      if (!picked) return
      const result = await api.collections.setPath(kind, picked).catch((error: Error) => ({ ok: false as const, error: error.message }))
      if (!result.ok) {
        toast(shellT('collectionPathMoveError', { reason: result.error }))
        return
      }
      setCollectionPaths(result.paths)
      toast(shellT('collectionPathMoved'))
    } finally {
      setCollectionPathMoving(null)
    }
  }

  function openCreate() {
    setForm({ name: '', category: categoryFilter ?? '', iconImage: '', desc: '', directory: defaultDir, types: [], languages: [], metaGroups: metaToGroups({}), gitRepos: [] })
    setMetaFocus(null)
    setIconTouched(false)
    setFormError('')
    setEditingId(null)
    setProjectModalTab('basic')
    setModalMode('create')
  }

  async function openEdit(p: Project, tab: 'basic' | 'platform' | 'meta' | 'dev' = 'basic') {
    /* Project.icon 对外是 URL（图标不走 IPC 传 650KB），表单要的是原始 data URL。
     * 先开弹窗补文字字段，图标异步取回来再填，避免点编辑要等一下才响应。 */
    setForm({
      name: p.name,
      category: p.category ?? '',
      iconImage: p.icon?.startsWith('data:') ? p.icon : '',
      desc: p.description ?? '',
      directory: p.directory ?? '',
      types: p.types ?? [],
      languages: p.languages ?? [],
      metaGroups: metaToGroups(p.meta),
      gitRepos: (p.gitRepos ?? []).map((repo) => ({ ...repo })),
    })
    setFormError('')
    setMetaFocus(null)
    setIconTouched(false)
    setProjectModalTab(tab)
    setEditingId(p.id)
    setModalMode('edit')
    if (p.icon?.startsWith('data:')) return
    const raw = await window.desktopApi?.projects.iconData(p.id).catch(() => undefined)
    /* 取回来时用户可能已经关掉弹窗：只在「仍是这个项目且还没填图标」时补上 */
    if (raw) setForm((f) => (f.iconImage === '' ? { ...f, iconImage: raw } : f))
  }

  function changeMetaGroups(groups: MetaGroup[], focus?: MetaFocus) {
    setForm(f => ({ ...f, metaGroups: groups }))
    setMetaFocus(focus ?? null)
  }

  function addMetaGroup() {
    const names = new Set(form.metaGroups.flatMap(group => group.name.trim() ? [group.name.trim()] : group.rows.map(row => row.key.trim())))
    const base = projectsT('newGroup')
    let name = base
    let suffix = 2
    while (names.has(name)) name = `${base} ${suffix++}`
    changeMetaGroups([...form.metaGroups, { name, rows: [{ key: '', value: '' }] }], { group: form.metaGroups.length })
  }

  async function submitForm() {
    const api = window.desktopApi
    const name = form.name.trim()
    if (!api || !name || !modalMode || projectSubmittingRef.current) return
    /* 新建项目必须选类型：类型决定版本迭代里可选的设备类型 */
    if (modalMode === 'create' && form.types.length === 0) {
      setProjectModalTab('platform')
      setFormError(shellT('chooseDevice'))
      return
    }
    const metaError = validateMetaGroups(form.metaGroups)
    if (metaError) {
      setProjectModalTab('meta')
      setMetaFocus(metaError.focus)
      setFormError('')
      return
    }

    projectSubmittingRef.current = true
    setProjectSubmitting(true)
    setFormError('')
    try {
      const explicit = form.directory.trim()
      const usesDefault = !explicit || explicit === defaultDir.trim()
      const mode = modalMode === 'create' ? (usesDefault ? 'create-default' : 'create-explicit') : undefined
      const result = await api.fs.ensureProjectFolder(explicit || defaultDir, name, mode)
      if ('canceled' in result) return
      if ('error' in result) {
        setFormError(result.error)
        return
      }
      const { path: directory, selectedBase } = result
      /* 只在用户真的动过图标时才碰磁盘，避免「图标还没异步取回」被当成清除 */
      if (iconTouched) {
        const icon = form.iconImage
        if (icon.startsWith('data:')) api.fs.saveProjectIcon(directory, icon).catch(() => undefined)
        else api.fs.removeProjectIcon(directory).catch(() => undefined)
      }
      if (await finishSubmit(name, directory) && mode === 'create-default') {
        await rememberSelectedDefault(selectedBase, directory)
      }
    } catch (error) {
      setFormError((error as Error).message)
    } finally {
      projectSubmittingRef.current = false
      setProjectSubmitting(false)
    }
  }

  /** 写入数据库（新建或更新）：同一文件夹只允许一个项目 */
  async function finishSubmit(name: string, directory: string): Promise<boolean> {
    const api = window.desktopApi
    const payload = {
      name,
      category: form.category.trim(),
      description: form.desc.trim(),
      /* undefined = 保持不变；'' = 清除；data:... = 换成新图标 */
      icon: iconTouched ? form.iconImage : undefined,
      directory: directory || undefined,
      types: form.types,
      languages: form.languages,
      /* 整对象替换；空键 / 空值由数据层清理 */
      meta: groupsToMeta(form.metaGroups),
      /* 多仓整组替换；空数组 = 清空绑定 */
      gitRepos: form.gitRepos,
    }
    if (directory) {
      const result = await api.projects.checkDirectory(directory, editingId ?? undefined).catch(() => null)
      if (result?.ok === false) {
        setFormError(shellT('duplicateDirectory', { name: result.name }))
        return false
      }
    }

    if (modalMode === 'edit' && editingId) {
      const updated = await api.projects.update(editingId, payload)
      if (updated) {
        setProjects((all) => all.map((x) => (x.id === updated.id ? updated : x)))
        if (categoryFilter !== null && categoryFilter !== (updated.category || '')) {
          const remaining = categoryProjects.filter(p => p.id !== updated.id)
          if (!remaining.length) setCategoryFilter(null)
          else if (activeProject === updated.id) selectProject(remaining[0].id)
        }
        writeManifest(updated)
        syncNewlyBoundRepos(updated.gitRepos, projectsRef.current.find((p) => p.id === editingId)?.gitRepos)
      }
    } else {
      const project = await api.projects.create(payload)
      if (categoryFilter !== null) setCategoryFilter(project.category || '')
      setProjects((all) => [project, ...all])
      setActiveProject(project.id)
      setExpanded(project.id)
      setModule('home')
      writeManifest(project)
      syncNewlyBoundRepos(project.gitRepos, undefined)
    }
    setModalMode(null)
    return true
  }

  /** 保存时把新绑定的 git 仓库立即采一次快照（与添加时触发的那个轮次主进程会合并），
   * 代码页直接读库就有数据，不用先看到「仓库数据还没采集完成」再等自动补扎 */
  function syncNewlyBoundRepos(nextRepos: Project['gitRepos'], prevRepos: Project['gitRepos']) {
    const gitPaths = (repos: Project['gitRepos']) =>
      (repos ?? []).filter((repo) => (repo.kind ?? 'git') === 'git').map((repo) => repo.path)
    const before = new Set(gitPaths(prevRepos))
    const newly = gitPaths(nextRepos).filter((repoPath) => !before.has(repoPath))
    if (newly.length > 0) window.desktopApi?.git.snapshotNow(newly).catch(() => undefined)
  }

  function pickIcon() {
    window.desktopApi?.dialog.pickImage().then((res) => {
      if (!res) return
      if ('error' in res && res.error) { setFormError(res.error); return }
      if ('dataUrl' in res && res.dataUrl) {
        setForm((f) => ({ ...f, iconImage: res.dataUrl! }))
        setIconTouched(true)
        setFormError('')
      }
    }).catch(() => undefined)
  }

  function dropIcon(file: File | undefined) {
    if (!file) return
    if (!file.type.startsWith('image/')) { setFormError(shellT('dropImage')); return }
    if (file.size > 512 * 1024) { setFormError(shellT('imageTooLarge')); return }
    const reader = new FileReader()
    reader.onload = () => {
      setForm((f) => ({ ...f, iconImage: String(reader.result) }))
      setIconTouched(true)
      setFormError('')
    }
    reader.readAsDataURL(file)
  }

  /** 写入项目配置文件（.fishbone/project.json），作为「这是一个 FishBone 项目文件夹」的标记 */
  function writeManifest(p: Project) {
    if (!p.directory) return
    window.desktopApi?.fs.writeProjectManifest(p.directory, { id: p.id, name: p.name, types: p.types })
      .catch(() => undefined)
  }

  /** 文件夹存在但缺少配置：写入配置纳入管理 */
  function initProjectFolder(p: Project) {
    writeManifest(p)
    setFolderIssue(null)
  }

  /** 重新选择文件夹：选目录后按项目名创建/复用，并写回数据库 */
  function relocateProjectFolder(p: Project) {
    const api = window.desktopApi
    if (!api) return
    api.dialog.pickDirectory().then((base) => {
      if (!base) return
      api.fs.ensureProjectFolder(base, p.name).then((res) => {
        if ('canceled' in res) return
        if ('error' in res) { toast(res.error || shellT('createFolderError')); return }
        const directory = res.path
        api.projects.checkDirectory(directory, p.id).then((check) => {
          if (check && 'ok' in check && check.ok === false) {
            toast(shellT('folderInUse', { name: check.name }))
            return
          }
          bindProjectFolder(p, directory)
        }).catch(() => bindProjectFolder(p, directory))
      }).catch((error: Error) => toast(error.message || shellT('createFolderError')))
    }).catch(() => undefined)
  }

  async function rememberSelectedDefault(selectedBase: string | undefined, directory: string) {
    // 若选中的是项目文件夹本身，不将它设为以后项目的默认父目录。
    if (!selectedBase || selectedBase === directory) return
    const saved = await window.desktopApi.fs.setDefaultDir(selectedBase).catch(() => null)
    if (saved && 'path' in saved) setDefaultDir(saved.path)
  }

  /** 未设置目录的项目：在默认存储目录下创建项目文件夹（MAS 首次走到这里也会先引导选目录） */
  async function createDefaultFolder(p: Project) {
    const api = window.desktopApi
    if (!api) return
    try {
      const result = await api.fs.ensureProjectFolder('', p.name, 'create-default')
      if ('canceled' in result) return
      if ('error' in result) { toast(result.error); return }
      const updated = await api.projects.update(p.id, { directory: result.path })
      if (updated) {
        setProjects((all) => all.map((x) => (x.id === updated.id ? updated : x)))
        writeManifest(updated)
        await rememberSelectedDefault(result.selectedBase, result.path)
      }
      setFolderIssue(null)
    } catch (error) {
      toast((error as Error).message)
    }
  }

  /** 稍后处理：本次会话内不再提示该项目 */
  function dismissFolderIssue(p: Project) {
    dismissedFolders.current.add(p.id)
    setFolderIssue(null)
  }

  /** 绑定文件夹：写回数据库、写配置文件并关闭提示 */
  function bindProjectFolder(p: Project, directory: string) {
    const api = window.desktopApi
    if (!api) return
    api.projects.update(p.id, { directory }).then((updated) => {
      if (!updated) { toast(shellT('saveFolderRetry')); return }
      setProjects((all) => all.map((x) => (x.id === updated.id ? updated : x)))
      writeManifest(updated)
      setFolderIssue(null)
    }).catch((error: Error) => toast(error.message || shellT('saveFolderError')))
  }

  /** 原地重建：在丢失路径上重新创建文件夹（失败时保留弹窗并提示，不再静默吞掉） */
  function recreateProjectFolder(p: Project) {
    const api = window.desktopApi
    if (!api) return
    const dir = p.directory ?? ''
    const idx = Math.max(dir.lastIndexOf('/'), dir.lastIndexOf('\\'))
    const parent = idx > 0 ? dir.slice(0, idx) : dir
    api.fs.ensureProjectFolder(parent, p.name).then((res) => {
      if ('canceled' in res) return
      if ('error' in res) { toast(res.error || shellT('rebuildError')); return }
      // 项目名里的非法字符会被过滤，实际路径可能和原路径不同，一律以结果为准
      bindProjectFolder(p, res.path)
    }).catch((error: Error) => toast(error.message || shellT('rebuildError')))
  }

  async function removeProject(id: string, skipConfirm = false) {
    const target = projects.find((p) => p.id === id)
    if (!skipConfirm && !await confirmDialog({
      title: shellT('deleteProject'),
      message: shellT('deleteProjectWarning', { name: target?.name ?? '' }),
      confirmLabel: shellT('delete'),
      danger: true,
    })) return
    window.desktopApi?.projects.remove(id).then(() => {
      const next = projects.filter((p) => p.id !== id)
      const matches = next.filter(p => categoryFilter === null || (p.category || '') === categoryFilter)
      if (!matches.length) setCategoryFilter(null)
      setProjects(next)
      if (activeProject === id) {
        const first = matches[0] ?? next[0] ?? null
        setActiveProject(first?.id ?? null)
        setExpanded(first?.id ?? null)
        // 全局灵感页与项目无关，删除项目不把用户从这里拽走
        setModule((m) => (m === 'inspirations' ? m : 'home'))
        if (!first) { setReqs([]); setBugs([]); setVers([]) }
      }
    }).catch(() => undefined)
    setMenuFor(null)
  }

  function goHome() {
    const first = categoryProjects[0]
    setActiveProject(first?.id ?? null)
    setExpanded(first?.id ?? null)
    setModule('home')
  }

  useEffect(() => {
    if (!pendingTaskOpen) return
    const list = pendingTaskOpen.kind === 'requirements' ? reqs : bugs
    const target = list.find((row) => row.id === pendingTaskOpen.id)
    if (!target) return
    setTaskEditor({ kind: pendingTaskOpen.kind, row: target as TaskRow })
    setPendingTaskOpen(null)
  }, [pendingTaskOpen, reqs, bugs])


  const dirBase = (form.directory || defaultDir).replace(/[\\/]+$/, '')
  const dirName = form.name.trim().replace(/[\\/:*?"<>|]/g, '-').trim()
  const dirPreview = !dirBase
    ? ''
    : (!dirName || dirBase.split(/[\\/]/).pop() === dirName)
      ? dirBase
      : `${dirBase}/${dirName}`

  /* 弹窗中展示的路径：已设置显示当前路径，未设置显示将创建的默认路径 */
  const folderIssuePath = folderIssue
    ? (folderIssue.status === 'unset'
        ? (defaultDir ? `${defaultDir.replace(/[\\/]+$/, '')}/${folderIssue.project.name}` : '')
        : (folderIssue.project.directory ?? ''))
    : ''

  /* 灵感是全局模块（不依赖当前项目），收藏按项目归属但有自己的第二栏，都不属于项目工作区 */
  const isProjectWorkspace = PROJECT_MODULES.has(module)
  const needProject = active == null && isProjectWorkspace
  /* 项目栏宽度独立于模块切换，只有主动收展侧栏才会改变动画属性。 */
  const projectRailWidth = sidebarCollapsed ? 64 : railWidth
  /* 首页也有第二栏（视图列表），宽度是固定窄栏；其余模块的 --rail-w 仍由上面几条决定 */
  const railW = module === 'cockpit' ? `${COCKPIT_RAIL_WIDTH}px`
    : module === 'discovery' ? '238px'
    : module === 'inspirations' || module === 'collections' ? '268px'
      : module === 'settings' ? `${railWidth}px`
        : 'var(--project-rail-width)'
  /* 灵感编辑抽屉会挤压内容区：全局灵感页整页是池子，项目级灵感池已并入项目概况「灵感」页签 */
  const insDrawerActive = insDrawerOpen
    && (module === 'inspirations' || (module === 'home' && homeTab === 'inspiration'))

  const projectSortLabels: Record<ProjectSort, string> = {
    updated: projectsT('projectSortUpdated'),
    created: projectsT('projectSortCreated'),
    name: projectsT('projectSortName'),
  }
  const orderedCategoryProjects = sortProjects(
    categoryProjects.filter((project) => !projectQuery || project.name.toLowerCase().includes(projectQuery.toLowerCase())),
    projectSort,
    language.locale,
  )

  return <DrawerTabContext.Provider
    value={{ tab: drawerTab, setTab: setDrawerTab, width: drawerTabWidth, setWidth: setDrawerTabWidth }}
  >
  <div
    className={`app-shell${sidebarCollapsed && isProjectWorkspace ? ' sidebar-collapsed' : ''}${railDragging ? ' rail-dragging' : ''}`}
    style={{ '--rail-w': railW, '--project-rail-width': `${projectRailWidth}px` } as React.CSSProperties}
  >
    {/* 顶部通条：玻璃材质，左侧收缩按钮 + 分割线 + 当前项目名称 */}
    {/* 局部落点优先，未处理的 FBS 文件和项目目录在窗口级分发。 */}
    <FolderDropZone
      enabled={module !== 'collections' && module !== 'discovery'}
      ruleArea={module === 'discovery' || (module === 'settings' && setSection === 'discovery-rules')}
      onRuleDrop={async files => {
        if (settingsRuleDrop.current) return settingsRuleDrop.current(files)
        const beforeLeave = beforeSearchLeaveRef.current
        if (beforeLeave && !await beforeLeave()) return
        discovery.openRuleImport(files)
        setModule('discovery')
      }}
      onImported={({ project }) => {
        setProjects((all) => all.some((p) => p.id === project.id) ? all.map((p) => p.id === project.id ? project : p) : [project, ...all])
        if (categoryFilter !== null) setCategoryFilter(project.category || '')
        setActiveProject(project.id)
        setExpanded(project.id)
        setModule('home')
      }}
    />
    <header
      className="topbar"
      style={{ '--task-drawer-w': `${drawerTabWidth}px` } as React.CSSProperties}
    >
      {/* 灵感/设置页：按钮占位隐藏（visibility）——顶栏标题的流式定位依赖此占位，不可移除节点 */}
      {isProjectWorkspace ? (
        <button
          className="collapse-btn"
          title={sidebarCollapsed ? shellT('expandSidebar') : shellT('collapseSidebar')}
          onClick={() => setSidebarCollapsed((v) => {
            localStorage.setItem('fb.sidebarCollapsed', v ? '0' : '1')
            return !v
          })}
        ><Icon name="panel" size={17} /></button>
      ) : (
        <span className="collapse-btn" style={{ visibility: 'hidden' }} aria-hidden="true" />
      )}
      {module !== 'settings' && (
        <>
          <span className="topbar-divider" aria-hidden="true" />
          <span className="topbar-project">{module === 'cockpit' ? shellT('home') : module === 'inspirations' ? shellT('ideas') : module === 'discovery' ? shellT('discovery') : module === 'collections' ? VIEW_LABEL[collectionView] : (active?.name ?? 'FishBone')}</span>
        </>
      )}
      <TopbarDrawerTab variant="chip" />
      {module === 'cockpit' && projects.length === 0 && (
        <button type="button" className="set-btn start-project" onClick={openCreate}>
          <Icon name="plus" size={14} />{shellT('newProject')}
        </button>
      )}
      {sidebarCollapsed && active && isProjectWorkspace && (
        <nav className="topbar-tabs">
          {/* 侧栏收起后模块入口移到顶栏：灵感并入项目概况，跨项目全局收集池仍从左侧灯泡进入 */}
          {([
            ['home', shellT('home'), 'house'],
            ['knowledge', shellT('knowledge'), 'compass'],
            ['tasks', shellT('tasks'), 'check'],
            ['versions', shellT('versions'), 'tag'],
          ] as const).map(([id, label, icon]) => (
            <button
              key={id}
              className={`topbar-tab${module === id ? ' active' : ''}`}
              onClick={() => setModule(id)}
            >
              {module === id && <Icon name={icon} size={14} />}
              {label}
            </button>
          ))}
        </nav>
      )}
    </header>

    {/* ── 功能栏：Logo + 功能图标 + 头像 ── */}
    <aside className="function-rail">
      <button className="fn-logo" onClick={() => setModule('cockpit')} title={shellT('dashboard')}><Logo /></button>
      <div className="fn-group">
        <button
          className={`fn-btn fn-cockpit${module === 'cockpit' ? ' active' : ''}`}
          aria-label={shellT('home')}
          aria-current={module === 'cockpit' ? 'page' : undefined}
          title={shellT('dashboard')}
          onClick={() => setModule('cockpit')}
        >
          <ProjectHomeMark size={37.5} active={module === 'cockpit'} />
        </button>
        <button
          className={`fn-btn fn-home${isProjectWorkspace ? ' active' : ''}`}
          aria-current={isProjectWorkspace ? 'page' : undefined}
          title={shellT('projects')}
          onClick={() => { if (active) setModule(lastProjectModuleRef.current); else goHome() }}
        >
          {isProjectWorkspace
            ? <ProjectGlyphActive size={18} />
            : <ProjectGlyphIdle size={18} />}
        </button>
        <button
          className={`fn-btn fn-inspirations${module === 'inspirations' ? ' active' : ''}`}
          aria-label={shellT('ideas')}
          aria-current={module === 'inspirations' ? 'page' : undefined}
          title={shellT('ideaPool')}
          onClick={() => setModule('inspirations')}
        >
          <span className="fn-inspirations-icon" aria-hidden="true" />
        </button>
        <button
          className={`fn-btn fn-collections${module === 'collections' ? ' active' : ''}`}
          aria-label={shellT('collections')}
          aria-current={module === 'collections' ? 'page' : undefined}
          title={shellT('savedItems')}
          onClick={() => setModule('collections')}
        >
          <CollectionsGlyph size={18} active={module === 'collections'} />
        </button>
        <button
          className={`fn-btn fn-discovery${module === 'discovery' ? ' active' : ''}`}
          aria-label={shellT('discovery')} title={shellT('discovery')}
          aria-current={module === 'discovery' ? 'page' : undefined}
          onClick={() => setModule('discovery')}
        >
          <DiscoveryMark size={21} active={module === 'discovery'} />
        </button>

      </div>
      <button className={`fn-btn fn-settings${module === 'settings' ? ' active' : ''}`} aria-label={shellT('settings')} aria-current={module === 'settings' ? 'page' : undefined} title={shellT(mcpSettings.notice ? 'skillAttention' : 'settings')} onClick={() => setModule('settings')}>
        <span className="fn-settings-icon" aria-hidden="true" />
        {mcpSettings.notice && <span className="skill-notice-dot" aria-hidden="true" />}
      </button>
    </aside>

    {/* ── 工作区：第二栏 + 内容区，一张四角圆角的白色面板 ── */}
    <div className="work-area">
      {!sidebarCollapsed && isProjectWorkspace && (
        <Splitter
          width={railWidth}
          min={165}
          max={460}
          onChange={setRailWidth}
          onDragStart={() => setRailDragging(true)}
          onDragEnd={() => setRailDragging(false)}
          onCommit={(w) => localStorage.setItem('fb.railWidth', String(w))}
          left={railWidth - 4}
          className="splitter-rail"
        />
      )}
      {module === 'cockpit' ? (
        <CockpitRail view={cockpitView} onSelectView={setCockpitView} />
      ) : module === 'inspirations' ? (
        <InspirationSidebar
          rows={insRows}
          extraTags={insExtraTags}
          selectedDate={insDate}
          selectedTag={insTag}
          onSelectDate={setInsDate}
          onSelectTag={setInsTag}
        />
      ) : module === 'discovery' ? discovery.sidebar : module === 'collections' ? (
        <CollectionsSidebar
          view={collectionView}
          onView={view => {
            if (view === 'projects') { discovery.openApple(); setModule('discovery') }
            else setCollectionView(view)
          }}
          folders={collectionLibrary.folders}
          materials={collectionLibrary.materials}
          activeFolder={collectionFolder}
          onFolder={setCollectionFolder}
        />
      ) : module === 'settings' ? (
        <aside className="settings-rail">
          <h3>{shellT('settings')}</h3>
          <div className="set-search">
            <Icon name="search" size={15} />
            <input placeholder={shellT('search')} value={setSearch} onChange={(e) => setSetSearch(e.target.value)} />
          </div>
          {SET_NAV_GROUPS.map((group) => {
            const items = group.items.filter(([id, label]) =>
              (!hideUpdateModule || id !== 'update') && (!setSearch || label.toLowerCase().includes(setSearch.toLowerCase())
                || (id === 'mcp' && cliT('title').toLowerCase().includes(setSearch.toLowerCase()))),
            )
            if (items.length === 0) return null
            return (
              <React.Fragment key={group.label}>
                <div className="rail-nav-label">{group.label}</div>
                {items.map(([id, label, icon]) => (
                  <button
                    key={id}
                    className={`rail-nav-item${setSection === id ? ' active' : ''}`}
                    onClick={() => setSetSection(id)}
                  >
                    <Icon name={icon} size={16} />
                    <span>{label}</span>
                    {id === 'mcp' && mcpSettings.notice && <span className="skill-notice-dot" title={shellT('skillAttention')} />}
                  </button>
                ))}
              </React.Fragment>
            )
          })}
        </aside>
      ) : (
        <aside className="project-rail">
        <div className="rail-actions">
          <button className="new-project" onClick={openCreate} title={shellT('newProjectShortcut')}>
            <Icon name="plus" size={16} />
            {!sidebarCollapsed && <span>{railWidth >= 190 ? shellT('newProject') : shellT('new')}</span>}
            {!sidebarCollapsed && railWidth >= 190 && (
              <span className={`kbd-group${railWidth < 250 ? ' compact' : ''}`}>
                <kbd>⌘</kbd><i>+</i><kbd>N</kbd>
              </span>
            )}
          </button>
          <button
            className={`rail-search${globalSearchOpen ? ' active' : ''}`}
            title={shellT('searchShortcut')}
            onClick={() => setGlobalSearchOpen(true)}
          ><Icon name="search" size={16} /></button>
        </div>
        {!sidebarCollapsed && categoryProjects.length === 0 && (
          <div className="project-empty-card">
            <img className="project-empty-art" src="./branding/project-empty-guide.webp" width={60} height={104} alt="" draggable={false} />
            <div className="project-empty-copy">
              <strong>{shellT('noProjects')}</strong>
              <p>{shellT('newProjectHint')}</p>
            </div>
          </div>
        )}
        {searchOpen && (
          <div className="rail-filter">
            <Icon name="search" size={14} />
            <input autoFocus placeholder={shellT('searchProjects')} value={projectQuery} onChange={(e) => setProjectQuery(e.target.value)} />
          </div>
        )}
      {categoryProjects.length > 0 && (
        <div className="rail-label-row">
          <div className="rail-label">{shellT('projects')}</div>
          <Dropdown
            triggerClassName="rail-sort-wrap"
            align="right"
            width={164}
            trigger={
              <button
                type="button"
                className="rail-sort"
                aria-label={projectsT('projectSort')}
                title={projectsT('projectSort')}
              >
                <span>{projectSortLabels[projectSort]}</span>
                <Icon name="chev" size={12} />
              </button>
            }
            items={PROJECT_SORTS.map((sort) => ({
              key: sort,
              label: `${projectSort === sort ? '✓ ' : ''}${projectSortLabels[sort]}`,
              checked: projectSort === sort,
              onSelect: () => {
                setProjectSort(sort)
                saveProjectSort(sort)
              },
            }))}
          />
        </div>
      )}
      <div className="project-list">
        {orderedCategoryProjects.map((p) => (
          <div key={p.id} className="project-node">
            {sidebarCollapsed ? (
              <button
                className={`rail-proj${activeProject === p.id ? ' active' : ''}`}
                title={p.name}
                onClick={() => selectProject(p.id)}
              >
                {isProjectIconUrl(p.icon)
                  ? <img src={p.icon} alt="" />
                  : ((p.icon?.trim() || p.name.slice(0, 1)) || shellT('projectInitial'))}
              </button>
            ) : (
            <div className="project-row-wrap">
              <button
                className={`project-row${activeProject === p.id ? ' active' : ''}`}
                onClick={() => selectProject(p.id)}
              >
                <span className="p-icon">
                  {isProjectIconUrl(p.icon)
                    ? <img src={p.icon} alt="" />
                    : ((p.icon?.trim() || p.name.slice(0, 1)) || shellT('projectInitial'))}
                </span>
                <span className="p-text">
                  <span className="p-name">{p.name}</span>
                  <span className="p-cat">{(p.category ?? '').trim() || shellT('uncategorized')}</span>
                </span>
                <span className={`chev${expanded === p.id ? ' open' : ''}`}><Icon name="chev" size={14} /></span>
              </button>
              <Dropdown
                triggerClassName="project-row-more"
                trigger={<button
                  type="button"
                  className={`row-more${menuFor === p.id ? ' active' : ''}`}
                  title={shellT('more')}
                  onMouseDown={(e) => e.stopPropagation()}
                ><Icon name="dots" size={16} /></button>}
                open={menuFor === p.id}
                onOpenChange={(next) => setMenuFor(next ? p.id : null)}
                align="left"
                width={168}
                items={[
                  {
                    key: 'edit',
                    label: shellT('editProject'),
                    icon: <Icon name="sliders" size={15} />,
                    onSelect: () => openEdit(p),
                  },
                  p.directory
                    ? null
                    : {
                        key: 'folder',
                        label: shellT('setFolder'),
                        icon: <Icon name="folder" size={15} />,
                        onSelect: () => relocateProjectFolder(p),
                      },
                  {
                    key: 'activate',
                    label: shellT('makeCurrent'),
                    icon: <Icon name="check" size={15} />,
                    onSelect: () => { setActiveProject(p.id); setExpanded(p.id); setModule('home') },
                  },
                  {
                    key: 'reveal',
                    label: shellT('showInFolder'),
                    icon: <Icon name="folder" size={15} />,
                    onSelect: () => {
                      const api = window.desktopApi
                      if (!api) return
                      if (p.directory) {
                        api.fs.openPath(p.directory).then((res) => {
                          if ('error' in res) api.app.openDataFolder().catch(() => undefined)
                        }).catch(() => undefined)
                      } else {
                        api.app.openDataFolder().catch(() => undefined)
                      }
                    },
                  },
                  {
                    key: 'delete',
                    label: shellT('deleteProject'),
                    confirmLabel: shellT('confirmDelete'),
                    dividerBefore: true,
                    danger: true,
                    icon: <Icon name="trash" size={15} />,
                    onSelect: () => removeProject(p.id, true),
                  },
                ]}
              />
            </div>
            )}
            {!sidebarCollapsed && expanded === p.id && (
              <div className="module-tree">
                <button className={`tree-row${module === 'home' ? ' active' : ''}`} onClick={() => setModule('home')}>{shellT('overview')}</button>
                <button className={`tree-row${module === 'knowledge' ? ' active' : ''}`} onClick={() => setModule('knowledge')}>{shellT('knowledge')}</button>
                <button className={`tree-row${module === 'tasks' ? ' active' : ''}`} onClick={() => setModule('tasks')}>{shellT('tasks')}</button>
                <button className={`tree-row${module === 'versions' ? ' active' : ''}`} onClick={() => setModule('versions')}>{shellT('versions')}</button>
              </div>
            )}
          </div>
        ))}
      </div>
        <Dropdown
          triggerClassName="kb-vault-bar project-category-bar"
          trigger={<button type="button" className="kb-vault-switch" aria-label={shellT('categoryCurrent', { label: filterLabel })} title={shellT('changeCategory', { label: filterLabel })}>
            <span className="kb-vault-switch-glyph">{chevronGlyph}</span>
            {!sidebarCollapsed && <span className="kb-vault-switch-name">{filterLabel}</span>}
          </button>}
          width={sidebarCollapsed ? 176 : railWidth - 24}
          items={[null, '', ...categories].map(category => ({
            key: category === null ? 'all' : `category:${category}`,
            label: category === null ? shellT('allProjects') : category || shellT('uncategorized'),
            count: category === null ? projects.length : projects.filter(p => (p.category || '') === category).length,
            checked: category === categoryFilter,
            onSelect: () => changeCategory(category),
          }))}
        />
        </aside>
      )}

    {/* ── 模块内容 ── */}
    <main className="content-area">
      <div
        className={`module-body${(taskEditor && module === 'tasks') || (module === 'versions' && selectedVersionId) || insDrawerActive || (module === 'settings' && drawerTab?.pushContent === true) ? ' body-pushed' : ''}`}
        style={
          taskEditor && module === 'tasks'
            ? { paddingRight: drawerTabWidth + 30 }
            : module === 'versions' && selectedVersionId
              /* 版本抽屉：列表同步收窄，避免右侧列被抽屉盖住（首帧宽度未知时用默认 620 兜底） */
              ? { paddingRight: (drawerTabWidth || 620) + 30 }
              : insDrawerActive
              /* 抽屉宽度 + 抽屉左间隙 5 + 内容区右内边距 30：抽屉拖宽/收窄时列表同步重排。
                 抽屉挂载首帧上报宽度前用默认 480 兜底，避免先闪一帧 35px（全局灵感池 / 项目概况灵感共用） */
              ? { paddingRight: (drawerTabWidth || 480) + 35 }
              : module === 'settings' && drawerTab?.pushContent
                /* 模型渠道编辑抽屉：列表同步收窄；首帧宽度未知时用抽屉默认 680 兜底 */
                ? { paddingRight: (drawerTabWidth || 680) + 35 }
              : undefined
        }
        onClick={(event) => {
          // 点击内容区空白处关闭右侧详情面板（任务清单 / 项目概况甘特抽屉共用）
          const target = event.target as HTMLElement
          if (target.closest('.task-row, .menu, .popover-layer, .task-drawer, .task-create, button, input, textarea, select, a, [role="button"]')) return
          if (taskEditor && module === 'tasks') setTaskEditor(null)
          if (ganttTaskDrawer && module === 'home') setGanttTaskDrawer(null)
        }}
      >
        {module === 'settings' ? (
            <div className="settings-content">
              {setSection === 'general' && (
                <>
                  <h4>{shellT('general')}</h4>
                  <div className="set-caption">{shellT('startup')}</div>
                  <div className="set-group">
                    <div className="set-item">
                      <div><div className="t">{shellT('startPage')}</div><div className="d">{shellT('startHint')}</div></div>
                      <Select
                        value={startModulePref}
                        options={[
                          { value: 'home', label: shellT('overview') },
                          { value: 'knowledge', label: shellT('knowledge') },
                          { value: 'tasks', label: shellT('tasks') },
                          { value: 'versions', label: shellT('versions') },
                        ]}
                        onChange={(next) => {
                          const value = next
                          localStorage.setItem('fb.startModule', value)
                          setStartModulePref(value as typeof startModulePref)
                        }}
                      />
                    </div>
                    <div className="set-item">
                      <div><div className="t">{shellT('language')}</div><div className="d">{shellT('languageHint')}</div></div>
                      <Select id="app-language" value={language.preference} title={shellT('language')} menuWidth={210}
                        options={[
                          { value: 'system', label: shellT('followSystem', { language: language.systemLocale === 'zh-CN' ? shellT('languageChinese') : 'English' }) },
                          { value: 'zh-CN', label: shellT('languageChinese') },
                          { value: 'en', label: 'English' },
                        ]}
                        onChange={next => {
                          if (isPreference(next)) void window.desktopApi.setLanguage(next)
                            .then(acceptLanguage).catch(() => toast(shellT('preferenceError')))
                        }}
                      />
                    </div>
                  </div>

                  <CaptureSetting />

                  <div className="set-caption">{shellT('projects')}</div>
                  <div className="set-group">
                    <div className="set-item set-item-path">
                      <div className="set-item-path-main">
                        <div className="t">{shellT('defaultFolder')}</div>
                        <div className="d">{shellT('defaultFolderHint')}</div>
                        <code className="set-path set-path-inline" title={defaultDir}>{defaultDir || shellT('reading')}</code>
                      </div>
                      <button className="set-btn" onClick={() => void changeDefaultDir()}>{shellT('change')}</button>
                    </div>
                    <div className="set-item set-item-path">
                      <div className="set-item-path-main">
                        <div className="t">{shellT('assetCollectionPath')}</div>
                        <div className="d">{shellT('assetCollectionPathHint')}</div>
                        <code className="set-path set-path-inline" title={collectionPaths?.materials}>{collectionPaths?.materials || shellT('reading')}</code>
                      </div>
                      <button
                        className="set-btn"
                        disabled={collectionPathMoving !== null}
                        onClick={() => void changeCollectionPath('materials')}
                      >{collectionPathMoving === 'materials' ? shellT('collectionPathMoving') : shellT('collectionPathMove')}</button>
                    </div>
                    <div className="set-item set-item-path">
                      <div className="set-item-path-main">
                        <div className="t">{shellT('discoveryCollectionPath')}</div>
                        <div className="d">{shellT('discoveryCollectionPathHint')}</div>
                        <code className="set-path set-path-inline" title={collectionPaths?.discovery}>{collectionPaths?.discovery || shellT('reading')}</code>
                      </div>
                      <button
                        className="set-btn"
                        disabled={collectionPathMoving !== null}
                        onClick={() => void changeCollectionPath('discovery')}
                      >{collectionPathMoving === 'discovery' ? shellT('collectionPathMoving') : shellT('collectionPathMove')}</button>
                    </div>
                  </div>

                  <PetSetting />
                </>
              )}
              {setSection === 'categories' && (
                <ProjectCategorySettings categories={categories} projects={projects}
                  onCreate={async name => setCategories(await categoryApi().create(name))}
                  onRename={(name, replacement) => updateCategory(name, replacement.trim())}
                  onRemove={name => updateCategory(name, null)} />
              )}
              {setSection === 'appearance' && (
                <>
                  <h4>{shellT('appearance')}</h4>
                  <div className="set-caption">{shellT('style')}</div>
                  <div className="set-group">
                    <div className="set-item">
                      <div><div className="t">{shellT('mode')}</div></div>
                      <div className="task-tabs" role="group" aria-label={shellT('colorMode')}>
                        {([['system', shellT('system')], ['light', shellT('light')], ['dark', shellT('dark')]] as const).map(([id, label]) => (
                          <button
                            key={id}
                            type="button"
                            className={appearance === id ? 'active' : undefined}
                            aria-pressed={appearance === id}
                            onClick={() => setAppearance(id)}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {runtimePlatform === 'win32' && !windowMaterialAvailable && (
                    <>
                      <div className="set-caption">{shellT('window')}</div>
                      <div className="set-group">
                        <div className="set-item">
                          <div>
                            <div className="t">{shellT('material')}</div>
                            <div className="d">
                              {materialBuild > 0
                                ? shellT('unsupportedBuild', { build: materialBuild })
                                : shellT('unsupportedMaterial')}
                            </div>
                          </div>
                          <span className="set-value">{shellT('unavailable')}</span>
                        </div>
                      </div>
                    </>
                  )}

                  {windowMaterialAvailable && (
                    <>
                      <div className="set-caption">{shellT('window')}</div>
                      <div className="set-group">
                        <div className="set-item">
                          <div>
                            <div className="t">{shellT('material')}</div>
                            <div className="d">{shellT('materialHint')}</div>
                          </div>
                          <Select
                            value={windowMaterial}
                            options={[
                              { value: 'mica', label: 'Mica' },
                              { value: 'acrylic', label: shellT('acrylic') },
                              { value: 'none', label: shellT('solid') },
                            ]}
                            onChange={(value) => { void changeWindowMaterial(value as WindowMaterial) }}
                          />
                        </div>
                      </div>
                    </>
                  )}

                  <div className="set-caption">{shellT('theme')}</div>
                  <div className="set-group">
                    <div className="set-item">
                      <div><div className="t">{shellT('theme')}</div></div>
                      <Select value="builtin" options={[{ value: 'builtin', label: shellT('builtIn') }]} disabled />
                    </div>
                    <div className="set-item">
                      <div><div className="t">{shellT('accent')}</div></div>
                      <span className="set-value"><i className="swatch" style={{ background: 'var(--ink)' }} />{shellT('default')}</span>
                    </div>
                    <div className="set-item">
                      <div><div className="t">{shellT('background')}</div></div>
                      <span className="set-value">
                        <i className="swatch" style={{ background: 'var(--surface)' }} />
                        {isDark ? '#232325' : '#FFFFFF'}
                      </span>
                    </div>
                    <div className="set-item">
                      <div><div className="t">{shellT('foreground')}</div></div>
                      <span className="set-value">
                        <i className="swatch" style={{ background: 'var(--ink)' }} />
                        {isDark ? '#F2F2F2' : '#1A1C1F'}
                      </span>
                    </div>
                    <div className="set-item">
                      <div><div className="t">{shellT('font')}</div></div>
                      <Select value="system" options={[{ value: 'system', label: shellT('systemFont') }]} disabled />
                    </div>
                  </div>
                </>
              )}
              {setSection === 'storage' && (
                <>
                  <h4>{shellT('storage')}</h4>
                  <div className="set-caption">{shellT('localData')}</div>
                  <div className="set-group">
                    <div className="set-item">
                      <div><div className="t">{shellT('engine')}</div><div className="d">{shellT('persistence')}</div></div>
                      <strong className="v">{info?.storage === 'memory' ? shellT('memory') : shellT('sqlite')}</strong>
                    </div>
                    <div className="set-item set-item-path">
                      <div className="set-item-path-main">
                        <div className="t">{shellT('dbPath')}</div>
                        <code className="set-path set-path-inline" title={info?.dbPath}>{info?.dbPath ?? '—'}</code>
                      </div>
                      <button
                        className="set-btn"
                        onClick={() => window.desktopApi?.app.revealDataFile().catch(() => undefined)}
                      >{shellT('showInFolder')}</button>
                    </div>
                    <div className="set-item">
                      <div><div className="t">{shellT('dataFolder')}</div><div className="d">{shellT('showData')}</div></div>
                      <button className="set-btn" onClick={() => window.desktopApi?.app.openDataFolder().catch(() => undefined)}>{shellT('open')}</button>
                    </div>
                  </div>
                  <ProjectStorageList
                    projects={projects}
                    onMoved={(moved) => setProjects((all) => all.map((item) => (item.id === moved.id ? moved : item)))}
                  />
                </>
              )}
              {setSection === 'mcp' && (
                <>
                  <h4>{shellT('mcpSkills')}</h4>
                  <p className="set-hint">
                    {shellT('mcpInfo')}
                  </p>

                  <div className="set-tabs-row">
                    <div className="set-tabs">
                      <button
                        className={`set-tab${mcpTab === 'overview' ? ' active' : ''}`}
                        onClick={() => setMcpTab('overview')}
                      >{shellT('summary')}</button>
                      <button
                        className={`set-tab${mcpTab === 'keys' ? ' active' : ''}`}
                        onClick={() => setMcpTab('keys')}
                      >{shellT('credentials')}{mcpInfo?.http.keys.length ? ` · ${mcpInfo.http.keys.length}` : ''}</button>
                      <button
                        className={`set-tab${mcpTab === 'tools' ? ' active' : ''}`}
                        onClick={() => setMcpTab('tools')}
                      >{shellT('tools')}{mcpInfo?.tools.length ? ` · ${mcpInfo.tools.length}` : ''}</button>
                    </div>
                  {mcpInfo?.enabled && (
                    <button
                      className="set-btn"
                      onClick={() => setKeyDialogOpen(true)}
                    >{shellT('add')}</button>
                  )}
                  </div>

                  {mcpTab === 'overview' && (<>
                  <div className="set-caption">{shellT('switches')}</div>
                  <div className="set-group">
                    <div className="set-item">
                      <div>
                        <div className="t">{shellT('enableMcp')}</div>
                        <div className="d">{shellT('disableMcpHint')}</div>
                      </div>
                      <Switch
                        checked={mcpInfo?.enabled ?? false}
                        onChange={(next) => {
                          window.desktopApi?.mcp.setConfig({ enabled: next }).then(loadMcp)
                        }}
                      />
                    </div>
                    <div className="set-item">
                      <div>
                        <div className="t">{shellT('allowWrite')}</div>
                        <div className="d">{shellT('writeHint')}</div>
                      </div>
                      <Switch
                        checked={mcpInfo?.allowWrite ?? false}
                        disabled={!mcpInfo?.enabled}
                        onChange={(next) => {
                          window.desktopApi?.mcp.setConfig({ allowWrite: next }).then(loadMcp)
                        }}
                      />
                    </div>
                  </div>

                  <SkillCompatibility model={mcpSettings} />
                  <CliSettings mcpInfo={mcpInfo} loadMcp={loadMcp} />

                  <div className="set-caption">{shellT('connection')}</div>
                  <div className="set-group">
                    <div className="set-item set-item-path">
                      <div className="set-item-path-main">
                        <div className="t">{mcpInfo?.http.running ? shellT('endpoint') : shellT('stopped')}</div>
                        <code className="set-path set-path-inline" title={mcpInfo?.http.url ?? undefined}>
                          {mcpInfo?.http.url ?? mcpInfo?.http.error ?? '—'}
                        </code>
                        {mcpInfo?.http.running && <div className="d">{shellT('skillReload')}</div>}
                      </div>
                    </div>
                  </div>

                  <div className="set-caption">{shellT('bundledSkills')}</div>
                  <div className="set-group">
                    {(mcpInfo?.skills ?? []).length > 0 ? (mcpInfo?.skills ?? []).map((skill) => (
                      <div className="set-item" key={skill.name}>
                        <div>
                          <div className="t">{skill.name}<span className="d"> v{skill.version}</span></div>
                          <div className="d">{skill.description || shellT('skillsHint')}</div>
                          <code className="set-path set-path-inline">{`fishbone://skills/${skill.name}`}</code>
                        </div>
                      </div>
                    )) : (
                      <div className="set-item"><div className="d">{shellT('noSkills')}</div></div>
                    )}
                  </div>

                  </>)}

                  {mcpTab === 'keys' && (<>
                  <div className="set-caption">{shellT('clientCredentials')}</div>
                  <div className="set-group">
                    {mcpInfo?.enabled ? (
                      <>
                        {(mcpInfo?.http.keys ?? []).map((key) => (
                          <div className="set-item set-item-path" key={key.id}>
                            <div className="set-item-path-main">
                              <div className="t">{key.name}</div>
                              <code className="set-path set-path-inline" title={key.preview}>{key.preview}</code>
                              <div className="d" style={{ marginTop: 2 }}>
                                {key.profile === 'core'
                                  ? shellT('coreCount', { count: (mcpInfo?.coreToolNames ?? []).length })
                                  : shellT('fullCount', { count: (mcpInfo?.tools ?? []).length })}
                                {key.lastUsedAt ? shellT('lastUsed', { date: new Date(key.lastUsedAt).toLocaleString(language.locale) }) : shellT('neverUsed')}
                              </div>
                              <div className="set-item-actions d">
                                <Switch checked={!key.allowWrite} aria-labelledby={`readonly-${key.id}`} onChange={(readOnly) => {
                                  window.desktopApi?.mcp.setKeyWrite(key.id, !readOnly).then((result) => {
                                    if (result.error) { toast(result.error); return }
                                    loadMcp()
                                  }).catch((error: Error) => toast(error.message || shellT('permissionError')))
                                }} />
                                <span id={`readonly-${key.id}`}>{shellT('readOnlyOnly')}{!key.allowWrite || mcpInfo.allowWrite ? '' : shellT('writesDisabled')}</span>
                              </div>
                            </div>
                            <div className="set-item-actions">
                              <Select
                                value={key.profile}
                                options={[{ value: 'core', label: shellT('core') }, { value: 'full', label: shellT('full') }]}
                                title={shellT('changeAccess')}
                                onChange={(next) => {
                                  window.desktopApi?.mcp.setKeyProfile(key.id, next as McpToolProfile)
                                    .then((result) => {
                                      if ('error' in result && result.error) { toast(result.error); return }
                                      toast(next === 'core'
                                        ? shellT('switchedCore')
                                        : shellT('switchedFull'))
                                      loadMcp()
                                    })
                                    .catch((error: Error) => toast(error.message || shellT('switchError')))
                                }}
                              />
                              <button
                                className="set-btn"
                                onClick={() => setCopyTarget({ id: key.id, name: key.name, profile: key.profile })}
                              >{shellT('copyCommand')}</button>
                              <button
                                className="set-btn"
                                onClick={() => {
                                  window.desktopApi?.mcp.rotateKey(key.id)
                                    .then((result) => {
                                      if ('error' in result && result.error) { toast(result.error); return }
                                      toast(shellT('tokenReset'))
                                      return loadMcp()
                                    })
                                    .catch((error: Error) => toast(error.message || shellT('resetError')))
                                }}
                              >{shellT('reset')}</button>
                              <button
                                className="set-btn"
                                disabled={(mcpInfo?.http.keys.length ?? 0) <= 1}
                                onClick={() => { window.desktopApi?.mcp.deleteKey(key.id).then(loadMcp).catch(() => undefined) }}
                              >{shellT('delete')}</button>
                            </div>
                          </div>
                        ))}
                      </>
                    ) : (
                      <div className="set-item">
                        <div>
                          <div className="t">{shellT('disabled')}</div>
                          <div className="d">{shellT('enableFirst')}</div>
                        </div>
                      </div>
                    )}
                  </div>
                  </>)}

                  {mcpTab === 'tools' && (<>
                  <div className="set-caption">{shellT('toolsAvailable', { count: mcpInfo?.tools.length ?? 0 })}</div>
                  <div className="mcp-group-tabs">
                    <button
                      className={`mcp-group-tab${mcpGroup === 'all' ? ' active' : ''}`}
                      onClick={() => setMcpGroup('all')}
                    >
                      {shellT('all')}<span>{mcpInfo?.tools.length ?? 0}</span>
                    </button>
                    {(mcpInfo?.groups ?? []).map((group) => {
                      const count = (mcpInfo?.tools ?? []).filter((tool) => tool.group === group.id).length
                      if (count === 0) return null
                      return (
                        <button
                          key={group.id}
                          className={`mcp-group-tab${mcpGroup === group.id ? ' active' : ''}`}
                          onClick={() => setMcpGroup(group.id)}
                        >
                          {mcpGroupLabel(group.id, group.label)}<span>{count}</span>
                        </button>
                      )
                    })}
                  </div>
                  {(mcpInfo?.groups ?? []).map((group) => {
                    if (mcpGroup !== 'all' && mcpGroup !== group.id) return null
                    const tools = (mcpInfo?.tools ?? []).filter((tool) => tool.group === group.id)
                    if (tools.length === 0) return null
                    return (
                      <div className="mcp-tool-group" key={group.id}>
                        <div className="mcp-group-head">
                          <span>{mcpGroupLabel(group.id, group.label)}</span>
                          <span className="mcp-group-count">{tools.length}</span>
                        </div>
                        <div className="mcp-group-box">
                        {tools.map((tool) => {
                          const expanded = mcpToolOpen === tool.name
                          return (
                            <div key={tool.name} className="set-item mcp-tool">
                              <div
                                className="mcp-tool-head"
                                role="button"
                                tabIndex={0}
                                onClick={() => setMcpToolOpen(expanded ? null : tool.name)}
                                onKeyDown={(event) => { if (event.key === 'Enter') setMcpToolOpen(expanded ? null : tool.name) }}
                              >
                                <div>
                                  <div className="t">{tool.name}</div>
                                  <div className="d">{mcpToolSummary(tool.name, tool.description)}</div>
                                </div>
                                <span className={`mcp-tag${tool.write ? ' write' : ''}`}>{tool.write ? shellT('write') : shellT('readOnly')}</span>
                              </div>
                              {expanded && (
                                <div className="mcp-tool-detail">
                                  <div className="mcp-tool-detail-row">
                                    <span className="k">{shellT('permission')}</span>
                                    <span>{tool.write ? shellT('writePermission') : shellT('readPermission')}</span>
                                  </div>
                                  <div className="mcp-tool-detail-row">
                                    <span className="k">{shellT('parameters')}</span>
                                    {(tool.params?.length ?? 0) === 0
                                      ? <span>{shellT('noParameters')}</span>
                                      : (
                                        <div className="mcp-tool-params">
                                          {tool.params!.map((param) => (
                                            <div key={param.name} className="mcp-tool-param">
                                              <code>{param.name}{param.required ? ' *' : ''}</code>
                                              <span>{mcpParamHelp(tool.name, param.name, param.description)}</span>
                                            </div>
                                          ))}
                                        </div>
                                      )}
                                  </div>
                                </div>
                              )}
                            </div>
                          )
                        })}
                        </div>
                      </div>
                    )
                    })}

                  </>)}

                  <NewCredentialDialog
                    open={keyDialogOpen}
                    onClose={() => setKeyDialogOpen(false)}
                    onCreate={createAccessKey}
                  />
                  <CopyCommandDialog
                    open={copyTarget !== null}
                    onClose={() => setCopyTarget(null)}
                    keyId={copyTarget?.id ?? ''}
                    keyName={copyTarget?.name ?? ''}
                    url={mcpInfo?.http?.url ?? ''}
                    skills={mcpInfo?.skills ?? []}
                    profile={copyTarget?.profile ?? 'core'}
                    allowWrite={Boolean(mcpInfo?.allowWrite && mcpInfo.http.keys.find(key => key.id === copyTarget?.id)?.allowWrite)}
                    coreToolNames={mcpInfo?.coreToolNames ?? []}
                  />
                </>
              )}

              {setSection === 'vault-permissions' && (
                <VaultPermissionSettings projects={projects} />
              )}

              {setSection === 'discovery-rules' && <DiscoveryRulesSettings dropRef={settingsRuleDrop} />}
              {setSection === 'ai-channels' && <AiChannelsSettings />}

              {setSection === 'update' && !hideUpdateModule && <UpdateSettings />}
              {setSection === 'about' && (
                <>
                  <h4>{shellT('about')}</h4>
                  <div className="set-caption">{shellT('appInfo')}</div>
                  <div className="set-group">
                    <div className="set-item">
                      <div><div className="t">{shellT('app')}</div><div className="d">{shellT('appDescription')}</div></div>
                      <strong className="v">v{info?.version ?? '0.1.0'}{info?.testBuildNumber && `（${info.testBuildNumber}）`}</strong>
                    </div>
                    <div className="set-item">
                      <div><div className="t">{shellT('runtime')}</div><div className="d">Electron + React</div></div>
                      <strong className="v">Electron {info?.electron ?? '—'}</strong>
                    </div>
                    <ObsidianStatusRow />
                    <OfficialWebsite />
                  </div>

                  <TaokoPlaySettings />
                  <div className="set-caption">{shellT('sourceInfo')}</div>
                  <div className="set-group">
                    <div className="set-item">
                      <div>
                        <div className="t">{shellT('license')}</div>
                        <div className="d">{shellT('licenseTerms')}</div>
                      </div>
                      <button
                        className="set-btn"
                        onClick={() => window.desktopApi?.app.openUrl('https://github.com/taokoplay/FishBone/blob/main/LICENSE').catch(() => undefined)}
                      >{shellT('viewLicense')}</button>
                    </div>
                    <div className="set-item">
                      <div>
                        <div className="t">{shellT('repository')}</div>
                        <div className="d">github.com/taokoplay/FishBone</div>
                      </div>
                      <button
                        className="set-btn"
                        onClick={() => window.desktopApi?.app.openUrl('https://github.com/taokoplay/FishBone').catch(() => undefined)}
                      >{shellT('openRepository')}</button>
                    </div>
                  </div>
                  <p className="set-hint set-about-footer">{shellT('statsNotice')}</p>
                </>
              )}
            </div>
        ) : needProject ? (
          <Empty title={categoryFilter === null ? shellT('emptyProjects') : shellT('emptyCategory')} hint={shellT('getStarted')} />
        ) : module === 'cockpit' && cockpitView === 'calls' ? (
          <CallRecordsSettings projects={projects} />
        ) : module === 'cockpit' && cockpitView === 'code' ? (
          <CockpitCodePage projects={projects} />
        ) : module === 'cockpit' ? (
          <CockpitPage
            projects={projects}
            refreshSignal={dataChangeTick}
            onOpenTask={(projectId, kind, row) => {
              setActiveProject(projectId)
              setExpanded(projectId)
              setTaskTab(kind)
              setPendingTaskOpen({ kind, id: row.id })
              setModule('tasks')
            }}
            onOpenProject={(projectId) => {
              setActiveProject(projectId)
              setExpanded(projectId)
              setModule('home')
            }}
            onOpenTaskList={(projectId) => {
              setActiveProject(projectId)
              setExpanded(projectId)
              setModule('tasks')
            }}
          />
        ) : module === 'home' ? (
          <>
          <div className={`home dash${homeTab === 'inspiration' ? ' dash--pool' : ''}`}>
            {/* HERO：项目身份 + 关键元信息 */}
            <header className="dash-hero">
              <div className="dash-identity">
                <div className="dash-logo">
                  {isProjectIconUrl(active?.icon)
                    ? <img src={active?.icon} alt="" />
                    : ((active?.icon?.trim() || active?.name.slice(0, 1)) || shellT('projectInitial'))}
                </div>
                <div className="dash-title">
                  <h2>{active?.name}</h2>
                  <p className="dash-path" title={active?.directory || shellT('noPath')}>{active?.directory || shellT('noPath')}</p>
                </div>
              </div>
            </header>

            {/* 视图切换 Tabs：右侧「编辑项目」与 tabs 垂直居中，只在资料页签显示 */}
            <div className="dash-bar">
              <div className="dash-tabs">
                <button type="button" className={homeTab === 'data' ? 'active' : ''} onClick={() => setHomeTab('data')}>{shellT('data')}</button>
                <button type="button" className={homeTab === 'inspiration' ? 'active' : ''} onClick={() => setHomeTab('inspiration')}>
                  {shellT('ideas')}
                </button>
                <button type="button" className={homeTab === 'gantt' ? 'active' : ''} onClick={() => setHomeTab('gantt')}>{shellT('gantt')}</button>
                <button type="button" className={homeTab === 'code' ? 'active' : ''} onClick={() => setHomeTab('code')}>{shellT('code')}</button>
                <button type="button" className={homeTab === 'meta' ? 'active' : ''} onClick={() => setHomeTab('meta')}>{shellT('details')}</button>
                <button type="button" className={homeTab === 'memory' ? 'active' : ''} onClick={() => { setHomeTab('memory'); setProjectMemoryMode('preview') }}>{shellT('memoryTab')}</button>
              </div>
              {homeTab === 'memory' && active && (
                <div className="seg-tabs dash-memory-tabs" role="group" aria-label={projectsT('projectMemoryTitle')}>
                  <button
                    type="button"
                    className={projectMemoryMode === 'preview' ? 'active' : ''}
                    onClick={() => setProjectMemoryMode('preview')}
                  >{projectsT('preview')}</button>
                  <button
                    type="button"
                    className={projectMemoryMode === 'edit' ? 'active' : ''}
                    onClick={() => setProjectMemoryMode('edit')}
                  >{projectsT('edit')}</button>
                </div>
              )}
              {homeTab === 'meta' && active && (
                <button type="button" className="task-create" onClick={() => { void openEdit(active, 'meta') }}>
                  <Icon name="sliders" size={14} />{shellT('editProject')}
                </button>
              )}
              {homeTab === 'code' && active && (
                <div className="dash-bar-actions">
                  {lastSyncLabel && <span className="dash-sync-time" title={shellT('lastSync')}>{lastSyncLabel}</span>}
                  <button
                    type="button"
                    className="task-create"
                    disabled={codeSyncing}
                    title={codeSyncing && codeSyncProgress?.current
                      ? shellT('collecting', { name: codeSyncProgress.current.split('/').pop() ?? '' })
                      : shellT('syncHint')}
                    onClick={runCodeSync}
                  >
                    <IconCloudDownload size={14} />{codeSyncing
                      ? (codeSyncProgress && codeSyncProgress.total > 0 ? shellT('syncProgress', { done: codeSyncProgress.done, total: codeSyncProgress.total }) : shellT('syncing'))
                      : shellT('sync')}
                  </button>
                  <button type="button" className="task-create" onClick={() => { void openEdit(active, 'dev') }}>
                    <Icon name="mcp" size={14} />{active.gitRepos?.some((r) => (r.kind ?? 'git') === 'git') ? shellT('manageRepos') : shellT('linkRepos')}
                  </button>
                </div>
              )}
            </div>

            {homeTab === 'data' && (
              <>
            {/* KPI 行：大数字 + 副文案 + 7 天迷你柱（公共 StatCards，与调用/代码页同卡） */}
            <StatCards ariaLabel={shellT('metrics')} items={[
              /* 需求 / BUG / 灵感：大数字是「还要动手的」，总数放小字——用户关心的是没做完多少，不是一共多少 */
              { key: 'req', label: shellT('requirements'), value: String(homeStats.reqTotal - homeStats.reqDone), sub: shellT('reqTotal', { count: homeStats.reqTotal }), spark: homeStats.spark7.req, sparkTone: 'req', onClick: () => { setModule('tasks'); setTaskTab('requirements') } },
              { key: 'bug', label: shellT('bugs'), value: String(homeStats.bugTotal - homeStats.bugFixed), sub: shellT('bugTotal', { count: homeStats.bugTotal }), spark: homeStats.spark7.bug, sparkTone: 'bug', onClick: () => { setModule('tasks'); setTaskTab('bugs') } },
              { key: 'ver', label: shellT('version'), value: String(vers.length), sub: latestVersion ? shellT('latestVersion', { version: latestVersion.version }) : shellT('noVersions'), onClick: () => setModule('versions') },
              { key: 'ins', label: shellT('ideas'), value: String(homeStats.insTotal - homeStats.insAdopted), sub: shellT('ideaTotal', { count: homeStats.insTotal }), spark: homeStats.spark7.ins, sparkTone: 'ins', onClick: () => setHomeTab('inspiration') },
              { key: 'kb', label: shellT('knowledge'), value: String(activeVaultStats?.docs ?? 0), sub: activeVaultStats ? shellT('folderCount', { count: activeVaultStats.folders }) : activeVaultRoot ? shellT('vaultBound') : shellT('vaultMissing'), onClick: () => setModule('knowledge') },
            ]} />

            {/* 主工作面：新增 / 完成两张趋势图共用一个时间窗；时间窗切换放在第一张的头部 */}
            <section className="dash-main">
              <div className="dash-panel dash-panel--wide">
                <div className="dash-panel-head">
                  <span className="dash-panel-title">
                    {shellT('createdTrend')}
                    {trendRange === '90' && <em className="dash-panel-note">{shellT('weekly')}</em>}
                  </span>
                  <span className="dash-panel-tools">
                    <span className="dash-range" role="group" aria-label={shellT('trendRange')}>
                      {([['7', shellT('week')], ['14', shellT('twoWeeks')], ['30', shellT('thirtyDays')], ['90', shellT('ninetyDays')]] as const).map(([value, label]) => (
                        <button
                          type="button"
                          key={value}
                          className={trendRange === value ? 'active' : ''}
                          aria-pressed={trendRange === value}
                          onClick={() => setTrendRange(value)}
                        >{label}</button>
                      ))}
                    </span>
                  </span>
                </div>
                <HomeTrendChart
                  days={homeStats.trend}
                  rangeLabel={shellT('recentDays', { count: trendRange })}
                  weekly={trendRange === '90'}
                  hiddenKeys={trendHidden}
                  onToggleKey={toggleHidden(setTrendHidden)}
                />
              </div>

              <div className="dash-panel dash-panel--wide">
                <div className="dash-panel-head">
                  <span className="dash-panel-title">
                    {shellT('completedTrend')}
                    {trendRange === '90' && <em className="dash-panel-note">{shellT('weekly')}</em>}
                  </span>
                </div>
                <HomeTrendChart
                  days={homeStats.doneTrend}
                  series={TREND_SERIES_DONE}
                  noun={shellT('completed')}
                  emptyHint={shellT('completedHint')}
                  rangeLabel={shellT('recentDays', { count: trendRange })}
                  weekly={trendRange === '90'}
                  hiddenKeys={doneHidden}
                  onToggleKey={toggleHidden(setDoneHidden)}
                />
              </div>
            </section>

            {/* 发版时间线（竖排，最新在上）| 最近更新的知识库文档 */}
            <section className="dash-side">
              <div className="dash-panel dash-side-panel">
                <div className="dash-panel-head">
                  <span className="dash-panel-title">{shellT('timeline')}</span>
                  <span className="dash-panel-tools">
                    <span className="dash-range" role="group" aria-label={shellT('releaseType')}>
                      {TIMELINE_KINDS.map(([value, label]) => (
                        <button
                          type="button"
                          key={value}
                          className={timelineKind === value ? 'active' : ''}
                          aria-pressed={timelineKind === value}
                          onClick={() => setTimelineKind(value)}
                        >{enumLabel(value, label)}</button>
                      ))}
                    </span>
                  </span>
                </div>
                <ReleaseTimeline
                  versions={vers}
                  kind={timelineKind}
                  onSelect={(id) => { setSelectedVersionId(id); setModule('versions') }}
                />
              </div>

              {/* 只有绑定了知识库才显示这一栏 */}
              {active && activeVaultRoot && (
                <div className="dash-panel dash-side-panel">
                  <div className="dash-panel-head">
                    <span className="dash-panel-title">{shellT('recentlyUpdated')}</span>
                    <span className="dash-panel-tools">
                      <button
                        type="button"
                        className="dash-link"
                        onClick={() => setModule('knowledge')}
                      >{shellT('documents')}</button>
                    </span>
                  </div>
                  <RecentDocs
                    projectId={active.id}
                    refreshTick={knowledgeRefreshTick}
                    onOpen={(doc) => { setDocFocus({ projectId: active.id, vaultRoot: activeVaultRoot, path: doc.path }); setModule('knowledge') }}
                  />
                </div>
              )}
            </section>
              </>
            )}

            {/* 甘特图：顶部日期 + 每条需求/BUG 行 + 竖向分割线（参考图样式） */}
            {homeTab === 'gantt' && (
            <section className="g2-list">
              <div className="g2-toolbar">
                <div className="g2-toolbar-left">
                  <div className="dash-gantt-range">
                    <button type="button" className={ganttRange === 'month' ? 'active' : ''} onClick={() => setGanttRange('month')}>{shellT('month')}</button>
                    <button type="button" className={ganttRange === 'quarter' ? 'active' : ''} onClick={() => setGanttRange('quarter')}>{shellT('quarter')}</button>
                    <button type="button" className={ganttRange === 'year' ? 'active' : ''} onClick={() => setGanttRange('year')}>{shellT('year')}</button>
                  </div>
                  {(() => {
                    const year = ganttAnchor.getFullYear()
                    const month = ganttAnchor.getMonth()
                    const monthOptions = Array.from({ length: 12 }, (_, i) => {
                      const d = new Date(year, month - 11 + i, 1)
                      return { value: `${d.getFullYear()}-${d.getMonth() + 1}`, label: shellT('dateMonth', { year: d.getFullYear(), month: monthName(d.getMonth() + 1) }) }
                    })
                    const quarterOptions = Array.from({ length: 8 }, (_, i) => {
                      const q = Math.floor(month / 3) - 7 + i
                      const y = year + Math.floor(q / 4)
                      const qq = ((q % 4) + 4) % 4
                      return { value: `${y}-Q${qq + 1}`, label: shellT('dateQuarter', { year: y, quarter: qq + 1 }) }
                    })
                    const yearOptions = Array.from({ length: 5 }, (_, i) => {
                      const y = year - 4 + i
                      return { value: `${y}`, label: shellT('dateYear', { year: y }) }
                    })
                    const options = ganttRange === 'year' ? yearOptions : ganttRange === 'month' ? monthOptions : quarterOptions
                    const currentValue = ganttRange === 'year'
                      ? `${year}`
                      : ganttRange === 'month'
                        ? `${year}-${month + 1}`
                        : `${year}-Q${Math.floor(month / 3) + 1}`
                    return (
                      <span className="g2-period-select">
                      <Select
                        value={currentValue}
                        options={options}
                        align="left"
                        menuMaxWidth={200}
                        onChange={(v) => {
                          if (ganttRange === 'year') {
                            const y = Number(v)
                            setGanttAnchor(new Date(y, 0, 1))
                          } else if (ganttRange === 'month') {
                            const [y, m] = v.split('-').map(Number)
                            setGanttAnchor(new Date(y, m - 1, 1))
                          } else {
                            const [ys, qs] = v.split('-Q')
                            const y = Number(ys)
                            const q = Number(qs)
                            setGanttAnchor(new Date(y, (q - 1) * 3, 1))
                          }
                        }}
                      />
                      </span>
                    )
                  })()}
                  <Dropdown
                    trigger={<button type="button" className={`g2-filter-btn${ganttReqFilter.length > 0 ? ' active' : ''}`}><i className="req" />{shellT('requirements')}{ganttReqFilter.length > 0 ? `(${ganttReqFilter.length})` : ''}<span className="g2-filter-caret"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6" /></svg></span></button>}
                    width={172}
                    maxHeight={280}
                    items={REQUIREMENT_STATUS.map(([value, label]) => ({
                      key: value,
                      label: `${ganttReqFilter.includes(value) ? '✓ ' : ''}${enumLabel(value, label)}`,
                      checked: ganttReqFilter.includes(value),
                      keepOpen: true,
                      onSelect: () => toggleFilterValue(ganttReqFilter, setGanttReqFilter, value),
                    }))}
                  />
                  <Dropdown
                    trigger={<button type="button" className={`g2-filter-btn${ganttBugFilter.length > 0 ? ' active' : ''}`}><i className="bug" />{shellT('bugs')}{ganttBugFilter.length > 0 ? `(${ganttBugFilter.length})` : ''}<span className="g2-filter-caret"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6" /></svg></span></button>}
                    width={172}
                    maxHeight={280}
                    items={BUG_STATUS.map(([value, label]) => ({
                      key: value,
                      label: `${ganttBugFilter.includes(value) ? '✓ ' : ''}${enumLabel(value, label)}`,
                      checked: ganttBugFilter.includes(value),
                      keepOpen: true,
                      onSelect: () => toggleFilterValue(ganttBugFilter, setGanttBugFilter, value),
                    }))}
                  />
                  <Dropdown
                    trigger={<button type="button" className={`g2-filter-btn${ganttVerFilter.length > 0 ? ' active' : ''}`}><i className="ver" />{shellT('version')}{ganttVerFilter.length > 0 ? `(${ganttVerFilter.length})` : ''}<span className="g2-filter-caret"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6" /></svg></span></button>}
                    width={150}
                    items={[
                      { key: 'planned', label: shellT('planned', { mark: ganttVerFilter.includes('planned') ? '✓ ' : '' }), checked: ganttVerFilter.includes('planned'), keepOpen: true, onSelect: () => toggleFilterValue(ganttVerFilter, setGanttVerFilter, 'planned') },
                      { key: 'released', label: shellT('released', { mark: ganttVerFilter.includes('released') ? '✓ ' : '' }), checked: ganttVerFilter.includes('released'), keepOpen: true, onSelect: () => toggleFilterValue(ganttVerFilter, setGanttVerFilter, 'released') },
                    ]}
                  />

                </div>
                <div className="g2-toolbar-right">
                  <button
                    type="button"
                    className="g2-today-btn"
                    onClick={scrollGanttToToday}
                  >{shellT('backToToday')}</button>
                </div>
              </div>

              <div
                ref={g2ScrollRef}
                className="g2-scroll"
                style={{ '--g2-days': String(ganttData.dayCells.length) } as React.CSSProperties}
              >
                <div className="g2-board" data-range={ganttRange}>
                  {/* 顶部日期行 */}
                  <div className="g2-head">
                    {ganttData.dayCells.map((cell, idx) => (
                      <div className={`g2-day${cell.isToday ? ' today' : ''}`} key={idx}>
                        <span className="g2-day-week">{cell.isToday ? shellT('today') : (ganttRange === 'year' ? '' : shellT('weekday', { day: cell.weekday }))}</span>
                        <span className="g2-day-date">{cell.dateLabel}</span>
                      </div>
                    ))}
                  </div>

                  {/* 甘特行：版本 / 需求 / BUG */}
                  <div className="g2-rows">
                    {visibleGanttVers.map((v) => (
                      <div className="g2-row" key={v.id}>
                        {v.bar && (
                          <button
                            type="button"
                            className={`g2-bar ver${v.released ? ' released' : ''}${v.bar.clippedStart ? ' clip-start' : ''}${v.bar.clippedEnd ? ' clip-end' : ''}`}
                            style={{ left: `${v.bar.left}%`, width: `${v.bar.width}%` }}
                            title={`v${v.version}`}
                            onClick={() => openGanttItem('versions', v.id)}
                          >
                            <span className="g2-bar-label">v{v.version}</span>
                          </button>
                        )}
                      </div>
                    ))}
                    {visibleGanttReqs.map((row) => (
                      <div className="g2-row" key={row.id}>
                        {row.bar && (
                          <button
                            type="button"
                            className={`g2-bar req req-${row.status}${row.bar.clippedStart ? ' clip-start' : ''}${row.bar.clippedEnd ? ' clip-end' : ''}`}
                            style={{ left: `${row.bar.left}%`, width: `${row.bar.width}%` }}
                            title={row.title}
                            onClick={() => openGanttItem('requirements', row.id)}
                          >
                            <span className="g2-bar-label">{row.title}</span>
                          </button>
                        )}
                      </div>
                    ))}
                    {visibleGanttBugs.map((row) => (
                      <div className="g2-row" key={row.id}>
                        {row.bar && (
                          <button
                            type="button"
                            className={`g2-bar bug bug-${row.status}${row.bar.clippedStart ? ' clip-start' : ''}${row.bar.clippedEnd ? ' clip-end' : ''}`}
                            style={{ left: `${row.bar.left}%`, width: `${row.bar.width}%` }}
                            title={row.title}
                            onClick={() => openGanttItem('bugs', row.id)}
                          >
                            <span className="g2-bar-label">{row.title}</span>
                          </button>
                        )}
                      </div>
                    ))}
                    {visibleGanttVers.length === 0 && visibleGanttReqs.length === 0 && visibleGanttBugs.length === 0 && (
                      <div className="g2-empty">{shellT('nothingScheduled')}</div>
                    )}
                  </div>
                </div>
              </div>
            </section>
            )}

            {/* 代码页签：git 仓库统计（与数据模块同构布局），放在资料前；绑定入口在 dash-bar 右侧 */}
            {homeTab === 'code' && active && (
              <CodeStatsPage repos={active.gitRepos ?? []} syncSignal={codeSyncTick} />
            )}

            {/* 项目资料：官网 / Bundle ID / 包名 / 仓库这类常量，Agent 也能通过 MCP 读写；独立页签，不占数据视图的首屏 */}
            {homeTab === 'meta' && active && (
              <ProjectMetaCard
                meta={active.meta}
                description={active.description}
                types={active.types}
                languages={active.languages}
                onEdit={() => openEdit(active, 'meta')}
              />
            )}

            {/* 项目记忆：每个项目独立的 Markdown 约定，随 get_project_context 一起传给 AI */}
            {homeTab === 'memory' && active && (
              <ProjectMemoryCard
                key={active.id}
                projectId={active.id}
                memory={active.memory}
                mode={projectMemoryMode}
                onModeChange={setProjectMemoryMode}
                onSaved={(updated) => setProjects((all) => all.map((p) => (p.id === updated.id ? updated : p)))}
              />
            )}

            {/* 灵感：原独立「灵感池」并入概况页签——左栏日历/标签 + 随手记 + 状态 tabs + 全量卡片流 */}
            {homeTab === 'inspiration' && activeProject && active && (
              <div className="home-pool">
                <InspirationPool
                  projectId={activeProject}
                  projectName={active.name}
                  projects={projects}
                  requirementTitleOf={(id) => requirementNames[id] ?? ''}
                  onOpenRequirement={(pid, rid) => {
                    revealProject(pid)
                    setModule('tasks')
                    setTaskTab('requirements')
                    setTaskEditor(null)
                    setReqJump({ projectId: pid, requirementId: rid })
                  }}
                  onDrawerChange={setInsDrawerOpen}
                  onChanged={() => {
                    const pid = activeProject
                    if (pid) {
                      window.desktopApi?.inspirations.list(pid, { limit: 200, offset: 0 })
                        .then(setProjectIns)
                        .catch(() => undefined)
                    }
                    reloadInspirations()
                  }}
                />
              </div>
            )}
          </div>
          {ganttTaskDrawer && activeProject && (
            <TaskEditor
              key={`gantt-${ganttTaskDrawer.kind}-${ganttTaskDrawer.row.id}`}
              open
              kind={ganttTaskDrawer.kind}
              meta={taskMeta}
              onMetaChange={(next) => {
                setTaskMeta(next)
                if (activeProject) saveTaskMeta(activeProject, next)
              }}
              row={ganttTaskDrawer.row}
              versions={vers.map((v) => ({ id: v.id, version: v.version, statusLabel: enumLabel(v.status, VERSION_STATUS_LABELS[v.status]) }))}
              projectTypes={active?.types ?? []}
              busy={taskBusy}
              inspirations={insRows}
              onClose={() => setGanttTaskDrawer(null)}
              onSubmit={(input, linkedIds, pendingAttachments) => saveTask(ganttTaskDrawer.kind, ganttTaskDrawer.row, input, linkedIds, pendingAttachments)}
            />
          )}
          {ganttVersionDrawer && activeProject && (
            <VersionPanel
              drawerOnly
              projectId={activeProject}
              projectTypes={active?.types ?? []}
              reqs={reqs}
              bugs={bugs}
              selectedId={ganttVersionDrawer}
              onSelect={() => undefined}
              focusVersionId={ganttVersionFocus}
              onFocusConsumed={() => setGanttVersionFocus(null)}
              onDrawerClosed={() => setGanttVersionDrawer(null)}
              onChanged={() => reloadAll(activeProject)}
              refreshTick={dataChangeTick}
              projectLanguages={active?.languages ?? []}
            />
          )}
          </>
        ) : module === 'knowledge' ? (
          active ? (
            <KnowledgePanel
              project={active}
              refreshSignal={knowledgeRefreshTick}
              onProjectPatch={(patch) => {
                setProjects((all) => all.map((p) => (p.id === active.id ? { ...p, ...patch } : p)))
              }}
              onSetupFolder={(target) => relocateProjectFolder(target)}
              focus={docFocus}
              onFocusConsumed={consumeDocFocus}
              beforeSearchLeaveRef={beforeSearchLeaveRef}
            />
          ) : <Empty title={shellT('selectProject')} hint={shellT('vaultPerProject')} />
        ) : module === 'tasks' ? (
          <>
            <div className="task-bar">
              <div className="task-tabs">
                <button
                  className={taskTab === 'requirements' ? 'active' : ''}
                  onClick={() => { setTaskTab('requirements'); setTaskEditor(null) }}
                >{shellT('requirements')}<span className="tab-count">{reqs.filter((row) => row.status !== 'done' && row.status !== 'dropped').length}</span></button>
                <button
                  className={taskTab === 'bugs' ? 'active' : ''}
                  onClick={() => { setTaskTab('bugs'); setTaskEditor(null) }}
                >{shellT('bugs')}<span className="tab-count">{bugs.filter((row) => row.status !== 'verified' && row.status !== 'cannot_repro' && row.status !== 'wontfix').length}</span></button>
              </div>
              <button
                className="task-create"
                onClick={() => setTaskEditor({ kind: taskTab, row: null })}
              >
                {shellT(taskTab === 'bugs' ? 'addBug' : 'addRequirement')}
              </button>
            </div>
            <WorkList
              projectId={activeProject ?? ''}
              rows={taskTab === 'requirements' ? reqs : bugs}
              kind={taskTab}
              selectedId={taskEditor?.row?.id ?? null}
            inspirationCountOf={(rid) => insRows.filter((item) => item.requirementId === rid).length}
            inspirationsOf={(rid) => insRows.filter((item) => item.requirementId === rid)}
              owner={localUser?.name}
              ownerInitial={localUser?.initial}
              onEdit={(row) => setTaskEditor({ kind: taskTab, row: row as TaskRow })}
              onDelete={(row) => removeTask(taskTab, row as TaskRow)}
            />
            {taskEditor && activeProject && (
              <TaskEditor
                key={`${taskEditor.kind}-${taskEditor.row?.id ?? 'new'}`}
                open
                kind={taskEditor.kind}
                meta={taskMeta}
                onMetaChange={(next) => {
                  setTaskMeta(next)
                  if (activeProject) saveTaskMeta(activeProject, next)
                }}
                row={taskEditor.row}
                versions={vers.map((v) => ({ id: v.id, version: v.version, statusLabel: enumLabel(v.status, VERSION_STATUS_LABELS[v.status]) }))}
                projectTypes={active?.types ?? []}
                busy={taskBusy}
                onClose={() => setTaskEditor(null)}
                onSubmit={(input, linkedIds, pendingAttachments) => saveTask(taskEditor.kind, taskEditor.row, input, linkedIds, pendingAttachments)}
              inspirations={insRows}
              />
            )}
          </>
        ) : module === 'versions' ? (
          activeProject && (
            <VersionPanel
              projectId={activeProject}
              projectTypes={active?.types ?? []}
              reqs={reqs}
              bugs={bugs}
              selectedId={selectedVersionId}
              onSelect={setSelectedVersionId}
              onChanged={() => reloadAll(activeProject)}
              refreshTick={dataChangeTick}
              projectLanguages={active?.languages ?? []}
            />
          )
        ) : module === 'discovery' ? discovery.content : module === 'collections' ? (
          <CollectionsPanel
            view={collectionView}
            tag={collectionTag}
            onTag={setCollectionTag}
            activeFolder={collectionFolder}
            onFolder={setCollectionFolder}
            folders={collectionLibrary.folders}
            materials={collectionLibrary.materials}
          />
        ) : module === 'inspirations' ? (
          <InspirationPanel
            projects={projects}
            rows={insRows}
            dateFilter={insDate}
            tagFilter={insTag}
            extraTags={insExtraTags}
            hasMore={insHasMore}
            loadingMore={insLoadingMore}
            onLoadMore={loadMoreInspirations}
            onDrawerChange={setInsDrawerOpen}
            onOpenProject={(pid) => { revealProject(pid); setModule('home') }}
            requirementTitleOf={(id) => requirementNames[id] ?? ''}
            onOpenRequirement={(pid, rid) => {
              revealProject(pid)
              setModule('tasks')
              setTaskTab('requirements')
              setTaskEditor(null)
              setReqJump({ projectId: pid, requirementId: rid })
            }}
            onChanged={() => {
              window.desktopApi?.inspirations.list().then(setInsRows).catch(() => undefined)
              if (activeProject) loadTasks(activeProject)
            }}
          />
        ) : (
          (() => {
            const items: Array<{ type: string; title?: string; date?: string; status?: string }> = [
              ...reqs.map((r) => ({ type: shellT('requirements'), title: r.title, date: r.updateTime ?? r.createTime, status: r.status })),
              ...bugs.map((b) => ({ type: shellT('bug'), title: b.title, date: b.updateTime ?? b.createTime, status: b.status })),
              ...vers.map((v) => ({ type: shellT('version'), title: `v${v.version}`, date: v.updatedAt ?? v.createdAt, status: VERSION_STATUS_LABELS[v.status] })),
            ].sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''))
            return items.length === 0
              ? <Empty title={shellT('noActivity')} hint={shellT('activityHint')} />
              : <div className="row-list">{items.map((it, i) => (
                <article key={i} className="work-row slim">
                  <div className="work-top"><span className="work-title"><span className="tag-type">{it.type}</span>{it.title ?? '—'}</span><span className="meta">{day(it.date)}</span></div>
                </article>
              ))}</div>
          })()
        )}
      </div>
    </main>
    </div>

    {/* ── 项目文件夹状态提示（未设置 / 丢失 / 无法访问 / 缺少配置文件） ── */}
    <Modal
      open={folderIssue !== null}
      className="folder-issue-modal"
      title={
        folderIssue?.status === 'unset'
          ? shellT('missingFolder')
          : folderIssue?.status === 'missing'
            ? shellT('notFoundFolder')
            : folderIssue?.status === 'unreadable'
              ? shellT('inaccessibleFolder')
              : shellT('missingConfig')
      }
      onClose={() => folderIssue && dismissFolderIssue(folderIssue.project)}
      footer={<>
        {folderIssue?.status === 'missing' && (
          <button className="btn-soft" onClick={() => folderIssue && recreateProjectFolder(folderIssue.project)}>{shellT('rebuild')}</button>
        )}
        {folderIssue?.status === 'incomplete' && (
          <button className="btn-soft" onClick={() => folderIssue && initProjectFolder(folderIssue.project)}>{shellT('writeConfig')}</button>
        )}
        {folderIssue?.status === 'unset' && (
          <button className="btn-soft" onClick={() => folderIssue && createDefaultFolder(folderIssue.project)}>{shellT('createDefaultFolder')}</button>
        )}
        <button className="btn-primary" onClick={() => folderIssue && relocateProjectFolder(folderIssue.project)}>{shellT('selectFolder')}</button>
      </>}
    >
      <p className="modal-text">
        {shellT(folderIssue?.status === 'unset' ? 'folderDefault' : 'folderPath', { name: folderIssue?.project.name ?? '' })}
      </p>
      <code className="modal-path">{folderIssuePath || shellT('readingDocuments')}</code>
      <p className="modal-text muted">
        {folderIssue?.status === 'unset'
          ? shellT('folderDescription')
          : folderIssue?.status === 'missing'
            ? shellT('folderDeleted')
            : folderIssue?.status === 'unreadable'
              ? shellT('folderUnavailable')
              : shellT('configMissing')}
      </p>
    </Modal>

    <GlobalSearch
      open={globalSearchOpen}
      project={active}
      onClose={() => setGlobalSearchOpen(false)}
      onOpen={async (target) => {
        const choice = ++searchChoiceRef.current
        setGlobalSearchOpen(false)
        if (!active) return
        if (target.scope === 'knowledge') {
          const hit = target.hit
          setDocFocus({
            projectId: active.id, vaultRoot: active.vaultRoot, path: target.id,
            location: hit && { headingId: hit.headingId, matchLine: hit.matchLine, revision: hit.revision },
          })
          setModule('knowledge')
          return
        }
        setDocFocus(null)
        const beforeLeave = beforeSearchLeaveRef.current
        if (beforeLeave && !(await beforeLeave())) return
        if (choice !== searchChoiceRef.current || activeRef.current !== active.id) return
        if (target.scope === 'versions') { setSelectedVersionId(target.id); setModule('versions'); return }
        setTaskTab(target.scope === 'bugs' ? 'bugs' : 'requirements')
        setModule('tasks')
      }}
    />

    {/* ── 项目弹窗（公共 Modal 组件） ── */}
    <Modal
      open={modalMode !== null}
      title={modalMode === 'edit' ? shellT('editProject') : shellT('newProject')}
      width={640}
      fixedHeight={700}
      className="project-modal"
      onClose={() => { if (!projectSubmittingRef.current) setModalMode(null) }}
      footer={<>
        <button className="btn-ghost" disabled={projectSubmitting} onClick={() => setModalMode(null)}>{shellT('cancel')}</button>
        <button className="btn-primary" disabled={projectSubmitting || !form.name.trim()} onClick={submitForm}>
          {modalMode === 'edit' ? shellT('save') : shellT('createProject')}
        </button>
      </>}
    >
      <div className="project-modal-bar">
        <div className="task-tabs project-modal-tabs" role="tablist" aria-label={shellT('projectInfo')}>
          <button type="button" role="tab" aria-selected={projectModalTab === 'basic'} className={projectModalTab === 'basic' ? 'active' : ''} onClick={() => setProjectModalTab('basic')}>{shellT('basicInfo')}</button>
          <button type="button" role="tab" aria-selected={projectModalTab === 'platform'} className={projectModalTab === 'platform' ? 'active' : ''} onClick={() => setProjectModalTab('platform')}>{shellT('deviceAndLanguage')}</button>
          <button type="button" role="tab" aria-selected={projectModalTab === 'meta'} className={projectModalTab === 'meta' ? 'active' : ''} onClick={() => setProjectModalTab('meta')}>{shellT('extraInfo')}</button>
          <button type="button" role="tab" aria-selected={projectModalTab === 'dev'} className={projectModalTab === 'dev' ? 'active' : ''} onClick={() => setProjectModalTab('dev')}>{shellT('development')}</button>
        </div>
        {projectModalTab === 'meta' && (
          <button type="button" className="task-create" onClick={addMetaGroup}>
            <Icon name="plus" size={14} />{projectsT('addGroup')}
          </button>
        )}
        {projectModalTab === 'dev' && <div ref={setDevActionSlot} className="project-modal-bar-slot" />}
      </div>

      {projectModalTab === 'basic' ? (<>
      <div className="form-row form-row-2">
        <div className="field">
          <label>{shellT('projectName')}</label>
          <input
            ref={nameRef}
            value={form.name}
            placeholder={shellT('projectExample')}
            onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) submitForm() }}
          />
        </div>

        <ProjectCategoryField value={form.category} categories={categories} onChange={category => setForm(f => ({ ...f, category }))} />
      </div>

      <div className="field">
        <label>{shellT('saveTo')}</label>
        <div className="dir-row">
          <input readOnly value={form.directory} placeholder={shellT('defaultLocation')} />
          <button className="btn-soft" onClick={() => {
            window.desktopApi?.dialog.pickDirectory().then((dir) => {
              if (dir) setForm((f) => ({ ...f, directory: dir }))
            }).catch(() => undefined)
          }}>{shellT('choose')}</button>
          {form.directory && (
            <button className="btn-soft" onClick={() => setForm((f) => ({ ...f, directory: '' }))}>{shellT('clear')}</button>
          )}
        </div>
        <span className="hint">
          {dirPreview
            ? shellT('folderPreview', { path: dirPreview }) + (form.name.trim() ? shellT('createdAutomatically') : '')
            : shellT('defaultDocuments')}
        </span>
      </div>

      <div className="field">
        <label>{shellT('projectIcon')}</label>
        <div className="icon-drop-row">
          <div
            className={`icon-drop${dragOver ? ' over' : ''}`}
            role="button"
            tabIndex={0}
            onClick={pickIcon}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pickIcon() } }}
            onDragOver={(e) => { e.preventDefault(); setDragOver(true) }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => { e.preventDefault(); setDragOver(false); dropIcon(e.dataTransfer.files?.[0]) }}
          >
            {form.iconImage
              ? <img src={form.iconImage} alt="" />
              : <span className="icon-char">{form.name.trim().slice(0, 1) || shellT('projectInitial')}</span>}
          </div>
          <div className="icon-drop-hint">
            <strong>{shellT('dropOrClick')}</strong>
            <span>{shellT('imageFormats')}</span>
            <span>{shellT('iconFallback')}</span>
            {form.iconImage && (
              <button
                className="btn-soft"
                onClick={(e) => { e.stopPropagation(); setForm((f) => ({ ...f, iconImage: '' })); setIconTouched(true) }}
              >{shellT('removeImage')}</button>
            )}
          </div>
        </div>
      </div>

      <div className="field">
        <label>{shellT('description')}</label>
        <textarea
          className="project-desc-textarea"
          rows={3}
          value={form.desc}
          placeholder={shellT('describeProject')}
          onChange={(e) => setForm((f) => ({ ...f, desc: e.target.value }))}
        />
      </div>


      </>) : projectModalTab === 'platform' ? (
        <>
      <div className="field">
        <label>{shellT(modalMode === 'create' ? 'deviceRequired' : 'deviceOptional')}</label>
        <div className="seg-tabs ver-device-tabs project-types" role="group" aria-label={shellT('devices')}>
          {PROJECT_TYPES.map((type) => {
            const on = form.types.includes(type)
            const Icon = DEVICE_TYPE_ICONS[type]
            return (
              <button
                key={type}
                type="button"
                className={on ? 'active' : ''}
                aria-pressed={on}
                title={deviceLabel(type)}
                onClick={() => {
                  setFormError('')
                  setForm((f) => ({
                    ...f,
                    types: on ? f.types.filter((x) => x !== type) : [...f.types, type],
                  }))
                }}
              >
                <Icon size={16} stroke={1.8} aria-hidden="true" />
                <span className="ver-device-label">{deviceLabel(type)}</span>
              </button>
            )
          })}
        </div>
      </div>


          <ProjectLanguagesField value={form.languages} types={form.types} onChange={(languages) => setForm((f) => ({ ...f, languages }))} />
        </>
      ) : projectModalTab === 'meta' ? (
        <MetaGroupsEditor
          types={form.types}
          groups={form.metaGroups}
          onChange={changeMetaGroups}
          focus={metaFocus}
          onFocusHandled={() => setMetaFocus(null)}
        />
      ) : (
        <ProjectReposEditor
          repos={form.gitRepos}
          onChange={(repos) => setForm((f) => ({ ...f, gitRepos: repos }))}
          toolbarSlot={devActionSlot}
          defaultDir={form.directory || undefined}
        />
      )}

      {formError && <div className="form-error">{formError}</div>}
    </Modal>
  </div>
  </DrawerTabContext.Provider>
}

/* 没有硬件加速时降级毛玻璃：backdrop-filter 在软件渲染下每次重绘要几十到上百毫秒 */
if (window.desktopApi?.perf.hardwareAcceleration === false) {
  document.body.classList.add('reduce-effects')
}

createRoot(document.getElementById('root')!).render(<><App /><ToastHost /><ConfirmHost /><UpdateToast /></>)
