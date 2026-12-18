import { t, versionError } from '../../messages/versions'
import { getLocale, deviceLabel, enumLabel } from '../../i18n'
import { useLocale } from '../../use-locale'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { ProjectType, ReleaseVersionWithBuilds, VersionBuild, VersionBuildKind } from '../../../shared/models'
import { APP_STORE_SOURCE_LOCALE, appStoreCopyChars, appStoreCopyOverallState } from '../../../shared/appstore-copy'
import type { AppStoreCopyState, VersionAppStoreCopyView } from '../../../shared/appstore-copy'
import { APPLE_STORE_LANGUAGES, appleStoreLanguageName } from '../../../shared/apple-store-languages'
import { VERSION_BUILD_KIND_LABELS, VERSION_STATUS_LABELS, buildDisplayName } from '../../../shared/models'
import type { ReleaseVersionStatus } from '../../../shared/models'
import { pageWindow, type VersionListEntry } from '../../../shared/version-tab-scope'
import { REQUIREMENT_STATUS, BUG_STATUS } from '../tasks/TaskEditor'
import { InspirationCalendar } from '../inspirations/InspirationCalendar'
import { Popover } from '../common/Popover'
import type { TaskInput } from '../../../shared/desktop-api'
import { Modal } from '../Modal'
import { toast } from '../common/Toast'
import { Select } from '../common/Select'
import { DEVICE_TYPE_ICONS } from '../common/deviceTypeIcons'
import { Dropdown } from '../common/Dropdown'
import { useDrawerResize } from '../common/useDrawerResize'
import { DrawerShell } from '../common/DrawerShell'
import { useDrawerTabReporter } from '../common/DrawerTabContext'
import { renderMarkdown } from '../markdown'
import { summarizeVersionNotes } from '../../../shared/version-notes'
import { compareVersionNumbers } from '../../../shared/version-order'
import { Empty, type WorkRow } from '../common/ui'
import { useTableSort } from '../common/Table'
import { DataTable, TableSearch, type DataTableColumn } from '../common/DataTable'
import { RowMenu, type RowMenuItem } from '../common/RowMenu'
import type { VersionFilterOptions, VersionPageCounts, VersionPageTab } from '../../../shared/version-page'

/**
 * 版本迭代 · 两层模型界面
 * 列表 = 分组式（组头 = 正式版本；组内表格 = 内测/公测记录）。
 * 点击组头 / 子行统一打开右侧抽屉（任务清单同款）：抽屉内是「当前对象自己的字段内容」，
 * 版本抽屉再往下才是子版本（发布记录）清单。规则见 04-development/版本迭代-数据字典.md。
 */

export interface VersionOption {
  id: string
  version: string
  statusLabel: string
}

interface Props {
  projectId: string
  projectTypes: readonly ProjectType[]
  reqs: WorkRow[]
  bugs: WorkRow[]
  selectedId: string | null
  onSelect: (id: string | null) => void
  /** 指定版本时展开该版本抽屉（一次性请求） */
  focusVersionId?: string | null
  onFocusConsumed?: () => void
  /** 任何数据变更后由父级重新加载（版本 + 需求 + BUG） */
  onChanged: () => void
  /** 只渲染详情抽屉、不渲染版本列表页（项目概况甘特图点条直接看详情用） */
  drawerOnly?: boolean
  /** drawerOnly 模式下抽屉被关掉时通知父级卸载自身 */
  onDrawerClosed?: () => void
  /** 父级数据变更计数（MCP / Agent 写入后由 data:changed 递增）：版本面板据此重拉列表与文案状态 */
  refreshTick?: number
  /** 项目支持语言（Project.languages）：编辑项目里改了它，要重拉文案视图（目标语言下拉随之变化） */
  projectLanguages?: readonly string[]
}

/** 读取时查找状态标签，避免静态快照固化其他组件提供的译名。 */
const statusLabelOf = (value?: string): string => {
  if (!value) return ''
  const label = [...REQUIREMENT_STATUS, ...BUG_STATUS].find(([key]) => key === value)?.[1] ?? value
  return enumLabel(value, label)
}

/* 测试包类型：正式包即版本本身，不在发布记录里创建 */
const KIND_OPTIONS: Array<[VersionBuildKind, 'internal' | 'beta']> = [
  ['internal', 'internal'],
  ['beta', 'beta'],
]

const api = () => window.desktopApi

/** 容器是否还允许改动范围 / 追加发布记录 */
const TABS: Array<[string, 'all' | 'inProgress' | 'released' | 'deprecated']> = [
  ['all', 'all'],
  ['open', 'inProgress'],
  ['released', 'released'],
  ['deprecated', 'deprecated'],
] as const

/** 每页行数候选：默认 30 行（版本行 + 内测/公测行合计）。一屏只放得下十几行，
    一次挂 50 行会让排序/切页这类整表重排变慢，30 行是「能连续读」与「换得快」的折中 */
const PAGE_SIZE_OPTIONS = [30, 50, 100]

/** 格式化展示日期；入参为原始 ISO 日期，缺失或非法时返回占位符。 */
function versionDate(value?: string | null): string {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? date.toLocaleDateString(getLocale()) : '—'
}

const nowIso = () => new Date().toISOString()

/** 设备筛选里「未设置」的哨兵值（空值不能直接作为 Select 的选中值） */
const EMPTY_FILTER = '__empty__'

/** 版本及其测试包出现过的设备类型（内测已由数据层继承正式版本） */
function deviceValuesOf(container: ReleaseVersionWithBuilds): ProjectType[] {
  const values = [...(container.deviceTypes ?? []), ...container.builds.flatMap((build) => build.deviceTypes ?? [])]
  return [...new Set(values)]
}

/** 版本及其测试包出现过的渠道（内测已由数据层继承正式版本） */
function channelValuesOf(container: ReleaseVersionWithBuilds): Array<string | undefined> {
  return [container.channelType, ...container.builds.map((build) => build.channelType)]
}

/** 实际发布时间：优先取正式包的发布时间，其次用容器自己的 releaseAt（未发布为空） */
function releaseIsoOf(container: ReleaseVersionWithBuilds): string {
  return container.builds.find((build) => build.kind === 'production')?.releasedAt || container.releaseAt || ''
}

type VersionSortKey = 'version' | 'created' | 'released'

/**
 * 渠道：可输入的下拉建议（自动完成）。点输入框弹出项目用过的渠道，选一个就填进输入框；
 * 也可以直接输入任意新渠道——输入框里的内容就是保存值，保存后自动成为下一次的候选。
 */
function ChannelField({ value, options, onChange }: { value: string; options: string[]; onChange: (value: string) => void }) {
  const [open, setOpen] = useState(false)
  /* 点开时先给全量候选；开始打字才按输入内容过滤（否则已填的渠道会把列表压成一条） */
  const [filtering, setFiltering] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const keyword = value.trim().toLowerCase()
  const candidates = filtering && keyword
    ? options.filter((channel) => channel.toLowerCase().includes(keyword))
    : options

  const showOptions = () => { setFiltering(false); setOpen(true) }

  return (
    <label className="field">
      <span>{t('channel')}</span>
      <input
        ref={inputRef}
        value={value}
        placeholder={t('channelPlaceholder')}
        onChange={(event) => { onChange(event.target.value); setFiltering(true); setOpen(true) }}
        onClick={() => { if (!open) showOptions() }}
        onFocus={() => { if (!open) showOptions() }}
        onKeyDown={(event) => {
          if (event.key === 'Escape' || event.key === 'Enter') setOpen(false)
        }}
      />
      <Popover
        open={open}
        anchor={inputRef.current}
        minWidth={180}
        estimatedHeight={220}
        maxHeight={240}
        className="tag-picker-popover"
        onOutsideClick={() => setOpen(false)}
      >
        <div className="tag-picker-list">
          {candidates.map((channel) => (
            <button
              key={channel}
              type="button"
              className={`tag-picker-item${channel === value ? ' selected' : ''}`}
              onClick={() => { onChange(channel); setOpen(false) }}
            >
              {channel === value ? '✓ ' : ''}{channel}
            </button>
          ))}
          {candidates.length === 0 && (
            <div className="tag-picker-empty">
              {value.trim() ? t('createChannel', { p0: value.trim() }) : t('noChannels')}
            </div>
          )}
        </div>
      </Popover>
    </label>
  )
}

type DeviceSelection = ProjectType[]

function DeviceField({ value, projectTypes, onChange }: { value: DeviceSelection; projectTypes: readonly ProjectType[]; onChange: (value: DeviceSelection) => void }) {
  const labelId = useId()
  /** 历史值可能已不在项目的支持设备里：仍展示出来并保留，避免悄悄丢数据 */
  const historical = value.filter((type) => !projectTypes.includes(type))
  const options = [...projectTypes, ...historical]
  const toggle = (type: ProjectType) =>
    onChange(value.includes(type) ? value.filter((item) => item !== type) : [...value, type])
  return (
    <div className="field">
      <span id={labelId}>{t('deviceTypes')}<em className="ver-required" aria-hidden="true">*</em></span>
      {options.length > 0 && (
        <div className="seg-tabs ver-device-tabs" role="group" aria-labelledby={labelId}>
          {options.map((type) => {
            const Icon = DEVICE_TYPE_ICONS[type]
            const active = value.includes(type)
            return (
              <button
                key={type}
                type="button"
                className={active ? 'active' : ''}
                aria-label={deviceLabel(type)}
                aria-pressed={active}
                title={deviceLabel(type)}
                onClick={() => toggle(type)}
              >
                <Icon size={16} stroke={1.8} aria-hidden="true" />
                <span className="ver-device-label">{deviceLabel(type)}</span>
              </button>
            )
          })}
        </div>
      )}
      {historical.length > 0 && <div className="ver-hint">{historical.map(deviceLabel).join(', ')}{t('removedFromProject')}</div>}
      {value.length === 0 && <div className="ver-hint ver-hint-required">{t('selectDevices')}</div>}
      {!projectTypes.length && historical.length === 0 && <div className="ver-hint">{t('noProjectDevices')}</div>}
    </div>
  )
}

/** 列表里的设备类型只显示图标（灰底托，最多四个 + 「+n」），名称放到悬停提示里；单元格外壳由 DataTable 提供 */
const DEVICE_ICON_INLINE_LIMIT = 4

function DeviceIcons({ value }: { value?: ProjectType[] }) {
  if (!value || value.length === 0) return <>—</>
  const shown = value.slice(0, DEVICE_ICON_INLINE_LIMIT)
  const rest = value.length - shown.length
  return (
    <>
      {shown.map((type) => {
        const Icon = DEVICE_TYPE_ICONS[type]
        return (
          <span key={type} className="ver-device-icon">
            <Icon size={22} stroke={1.6} aria-hidden="true" />
          </span>
        )
      })}
      {rest > 0 && <span className="ver-device-icon ver-device-more">+{rest}</span>}
    </>
  )
}

/**
 * 版本内容：中文源（版本 notes）+ iOS 版本的 App Store「版本新增内容」译文。
 * 语言是同一块内容的下拉：选项 = 简体中文（原文）+ 项目「支持语言」去掉中文源的目标语言。
 * 中文按 Markdown 预览/编辑；译文是纯文本（可直接粘贴 App Store Connect）。
 */
const contentLocaleLabel = (code: string): string => {
  if (code === APP_STORE_SOURCE_LOCALE) return t('contentLocaleZh')
  const item = APPLE_STORE_LANGUAGES.find((lang) => lang.code === code)
  return item ? appleStoreLanguageName(item, getLocale()) : code
}

const copyStateLabel = (state: AppStoreCopyState): string => {
  if (state === 'pending') return t('copyStatePending')
  if (state === 'ready') return t('copyStateReady')
  if (state === 'needs-update') return t('copyStateNeedsUpdate')
  return t('copyStateEmpty')
}

const appStoreCopyBadgeLabel = (view: VersionAppStoreCopyView): string => {
  const overall = appStoreCopyOverallState(view)
  if (overall === 'ready') return t('copyBadgeReady')
  if (overall === 'needs-update') return t('copyBadgeNeedsUpdate')
  if (overall === 'partial') {
    return t('copyBadgeProgress', {
      ready: view.translations.filter((item) => item.state === 'ready').length,
      total: view.translations.length,
    })
  }
  if (overall === 'pending') return t('copyBadgePending')
  return ''
}

const appStoreCopyBadgeTitle = (view: VersionAppStoreCopyView): string => {
  const detail = view.translations.map((item) => `${contentLocaleLabel(item.locale)} ${copyStateLabel(item.state)}`).join(' · ')
  return `${t('copyBadgeTitlePrefix')}${detail}`
}

function VersionContentField({
  value, onChange, placeholder, copyView, onReload, title, onCopyTextChange,
}: {
  value: string
  onChange: (next: string) => void
  placeholder: string
  /** null = 非 iOS 版本（只有中文，无语言切换）。iOS 版本 = 文案视图（可能还没译文） */
  copyView: VersionAppStoreCopyView | null
  onReload: () => void
  /** 区块标题默认「版本内容」；测试包抽屉沿用「内容介绍」 */
  title?: string
  /** 当前是否有一份可复制的译文（非中文、预览态、有译文）：底部「复制」按钮据此显隐 */
  onCopyTextChange?: (text: string | null) => void
}) {
  const [tab, setTab] = useState<string>(APP_STORE_SOURCE_LOCALE)
  const [mode, setMode] = useState<'preview' | 'edit'>(value.trim() ? 'preview' : 'edit')
  /* 译文草稿只在非中文的编辑态里用：null = 用已保存的译文 */
  const [draft, setDraft] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const hasChinese = value.trim().length > 0
  const translation = copyView?.translations.find((item) => item.locale === tab) ?? null
  const copy = translation?.copy ?? null
  const state: AppStoreCopyState = translation?.state ?? 'empty'
  const text = draft ?? copy?.text ?? ''
  const chars = appStoreCopyChars(text)

  /* 中文内容被清空时回到编辑，避免停在空白预览 */
  useEffect(() => {
    if (tab === APP_STORE_SOURCE_LOCALE && !value.trim()) setMode('edit')
  }, [value, tab])

  /* 项目支持语言改了、当前选中的目标语言不在列表里：回中文原文 */
  useEffect(() => {
    if (!copyView || tab === APP_STORE_SOURCE_LOCALE) return
    if (!copyView.translations.some((item) => item.locale === tab)) {
      setTab(APP_STORE_SOURCE_LOCALE)
      setDraft(null)
      setError('')
    }
  }, [copyView, tab])

  /* 切语言只换内容，不改布局：语言下拉在标题右侧，预览 / 编辑固定在同一行最右 */
  const switchTab = (next: string) => {
    setTab(next)
    setDraft(null)
    setError('')
  }

  /* 底部「复制」总是显示：预览态复制当前语言内容（中文原文或译文）；编辑态 / 没有内容时按钮置灰 */
  useEffect(() => {
    if (mode !== 'preview') { onCopyTextChange?.(null); return }
    if (tab === APP_STORE_SOURCE_LOCALE) onCopyTextChange?.(value.trim() ? value : null)
    else onCopyTextChange?.(copy?.text ?? null)
  }, [onCopyTextChange, tab, mode, copy, value])

  const saveTranslation = () => {
    if (!copyView || busy) return
    if (chars > copyView.limit) {
      setError(t('englishTooLong', { count: chars, limit: copyView.limit }))
      return
    }
    if (!text.trim()) {
      setError(t('englishEmptyValue'))
      return
    }
    setBusy(true)
    api().versions.saveAppStoreCopy({
      versionId: copyView.versionId,
      locale: tab,
      field: copyView.field,
      text,
      sourceHash: copyView.sourceHash,
      edited: true,
    })
      .then(() => {
        setDraft(null)
        setError('')
        setMode('preview')
        toast(t('englishSaved'))
        onReload()
      })
      .catch((failure: Error) => setError(failure.message))
      .finally(() => setBusy(false))
  }

  const previewDisabled = tab === APP_STORE_SOURCE_LOCALE ? !hasChinese : false
  const localeOptions = copyView
    ? [APP_STORE_SOURCE_LOCALE, ...copyView.locales].map((code) => ({ value: code, label: contentLocaleLabel(code) }))
    : []

  return (
    <div className="field ver-notes-field ver-content-field">
      <div className="ver-notes-head">
        <div className="ver-content-heading">
          <span>{title ?? t('versionContent')}</span>
          {copyView && (
            <Select
              value={tab}
              options={localeOptions}
              onChange={switchTab}
              title={t('contentLanguages')}
              menuWidth={200}
              align="left"
            />
          )}
        </div>
        <div className="seg-tabs ver-notes-tabs" role="group" aria-label={t('notesDisplay')}>
          <button type="button" className={mode === 'preview' ? 'active' : ''} disabled={previewDisabled} onClick={() => setMode('preview')}>{t('preview')}</button>
          <button type="button" className={mode === 'edit' ? 'active' : ''} onClick={() => setMode('edit')}>{t('edit')}</button>
        </div>
      </div>

      {tab === APP_STORE_SOURCE_LOCALE ? (
        <>
          {mode === 'preview' ? (
            <div
              className="md-body ver-notes-preview"
              /* 链接用系统浏览器打开：渲染器里 window.open 会另开 Electron 窗口 */
              onClickCapture={(event) => {
                const anchor = (event.target as HTMLElement).closest('a.md-link')
                const href = anchor?.getAttribute('href')
                if (!href) return
                event.preventDefault()
                event.stopPropagation()
                void api().app.openUrl(href)
              }}
            >{renderMarkdown(value)}</div>
          ) : (
            <textarea
              className="ver-notes-textarea"
              rows={5}
              value={value}
              onChange={(event) => onChange(event.target.value)}
              placeholder={placeholder}
            />
          )}
          {copyView && <p className="ver-content-hint">{t('translateOnSaveHint')}</p>}
        </>
      ) : copyView ? (
        mode === 'edit' ? (
          <>
            <textarea
              className="ver-notes-textarea"
              rows={5}
              value={text}
              onChange={(event) => setDraft(event.target.value)}
              placeholder={t('englishEditPlaceholder')}
              disabled={busy}
              aria-label={t('englishEditor')}
            />
            {chars > copyView.limit && <p className="form-error">{t('englishTooLong', { count: chars, limit: copyView.limit })}</p>}
            {error && <p className="form-error">{error}</p>}
            <div className="ver-en-actions">
              <button type="button" className="btn-primary" disabled={busy || chars > copyView.limit || !text.trim()} onClick={saveTranslation}>{t('englishSave')}</button>
              <button type="button" className="btn-soft" disabled={busy} onClick={() => { setDraft(null); setError(''); setMode('preview') }}>{t('englishCancel')}</button>
            </div>
          </>
        ) : (
          <>
            {state === 'empty' ? (
              <p className="ver-content-hint">{t('englishEmptyHint')}</p>
            ) : copy && state !== 'pending' ? (
              <div className={`md-body ver-notes-preview ver-copy-preview${state === 'needs-update' ? ' is-stale' : ''}`}>{copy.text}</div>
            ) : (
              <p className="ver-content-hint">{t('englishPendingHint')}</p>
            )}
            {state === 'needs-update' && (
              <p className="ver-en-hint warn">{copy?.origin === 'user' ? t('englishUserEditedHint') : t('englishOutdatedHint')}</p>
            )}
          </>
        )
      ) : null}
    </div>
  )
}

type Drawer =
  | { kind: 'version'; containerId: string; creating?: boolean }
  | { kind: 'build'; versionId: string; build: VersionBuild | null }

export function VersionPanel({ projectId, projectTypes, reqs, bugs, selectedId, onSelect, focusVersionId, onFocusConsumed, onChanged, drawerOnly, onDrawerClosed, refreshTick, projectLanguages }: Props) {
  /** 语言变化仅刷新派生文案，不触发版本查询或重置抽屉草稿。 */
  const locale = useLocale()
  const [tab, setTab] = useState<string>('all')
  const [search, setSearch] = useState('')
  const [reqFilter, setReqFilter] = useState('')
  const [bugFilter, setBugFilter] = useState('')
  /** 设备类型 / 渠道筛选：值取自版本行自身（内测行跟随正式版本） */
  const [deviceFilter, setDeviceFilter] = useState('')
  const [channelFilter, setChannelFilter] = useState('')
  /** 类型筛选：区分正式版与测试版（内测 / 公测），测试版仍按所属正式版分组展示 */
  const [typeFilter, setTypeFilter] = useState<'' | 'formal' | 'internal' | 'beta'>('')
  /** 分页：按「行」（版本行 + 内测/公测行）分页，一次只渲染一页，避免几百行同屏卡顿 */
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(PAGE_SIZE_OPTIONS[0])
  /** 版本列表排序：手动顺序（默认，可拖拽调整） / 创建时间 / 发布时间（与任务清单共用同一套表头） */
  const [sort, toggleSort] = useTableSort<VersionSortKey>('version')

  /** 抽屉：kind=version 看版本自身内容；kind=build 看某个测试包 */
  const [drawer, setDrawer] = useState<Drawer | null>(null)
  // 版本草稿
  const [vVersion, setVVersion] = useState('')
  /** 发布日期草稿：已发布/已废弃 = 实际发布时间（保存写 releaseAt，有正式包时连包一起改）；未发布 = 计划发布日期（保存写 plannedAt） */
  const [vRelease, setVRelease] = useState('')
  const [vStatus, setVStatus] = useState<ReleaseVersionStatus>('planning')
  /* 应用内确认弹窗（替代系统 confirm） */
  const [confirmState, setConfirmState] = useState<{
    title: () => string
    message: () => string
    danger?: boolean
    onConfirm: () => void
  } | null>(null)
  const [vUrl, setVUrl] = useState('')
  const [vChannel, setVChannel] = useState('')
  const [vDevice, setVDevice] = useState<DeviceSelection>([])
  const [vError, setVError] = useState<string | (() => string)>('')
  const [vBusy, setVBusy] = useState(false)
  // 发布记录草稿（内测/公测的类型、Build、发布时间可修正）
  const [bKind, setBKind] = useState<VersionBuildKind>('internal')
  /* 该测试包归属的正式版本（可改：测试包挂错版本时直接换过去） */
  const [bVersionId, setBVersionId] = useState('')
  const [bNumber, setBNumber] = useState('1')
  const [bDate, setBDate] = useState('')
  const [bUrl, setBUrl] = useState('')
  const [bChannel, setBChannel] = useState('')
  const [bDevice, setBDevice] = useState<DeviceSelection>([])
  const [bNotes, setBNotes] = useState('')
  /* 日期选择：项目同款自绘月历弹层 */
  const [bDateOpen, setBDateOpen] = useState(false)
  const [bStatus, setBStatus] = useState<ReleaseVersionStatus>('testing')
  const bDateBtnRef = useRef<HTMLButtonElement>(null)
  const [vReleaseOpen, setVReleaseOpen] = useState(false)
  const vReleaseBtnRef = useRef<HTMLButtonElement>(null)
  const [bBusy, setBBusy] = useState(false)

  const [notesDraft, setNotesDraft] = useState<string | null>(null)
  const [scopeOpen, setScopeOpen] = useState(false)
  /* 添加范围来源（需求 / BUG）：弹窗只显示对应类型的未分配项 */
  const [scopeKind, setScopeKind] = useState<'reqs' | 'bugs'>('reqs')
  const [scopeQuery, setScopeQuery] = useState('')
  const [scopePicked, setScopePicked] = useState<Set<string>>(new Set())
  /* 抽屉宽度：可拖拽调整并持久化 */
  /* 抽屉宽度：公共 hook（拖拽 + localStorage 持久化） */
  const { width: drawerWidth, resizing, startResize } = useDrawerResize({
    storageKey: 'fb.versionDrawerWidth',
    defaultWidth: 620,
  })


  /* 筛选候选 / 设备列宽 / 版本下拉的聚合值：由数据层一次查出，不再读全量容器 */
  const [filterOptions, setFilterOptions] = useState<VersionFilterOptions>({
    devices: [], channels: [], maxDeviceCount: 0, hasEmptyDevice: false, versions: [],
  })
  /** 容器缓存：当前页的行 + 按 id 拉取的单个容器（抽屉与聚焦用） */
  const [containerCache, setContainerCache] = useState<Record<string, ReleaseVersionWithBuilds>>({})
  /** 版本级 App Store 文案（只含勾了 iOS 的版本）：语言 tab、EN 徽标与英文摘要的数据来源 */
  const [copyViews, setCopyViews] = useState<Record<string, VersionAppStoreCopyView>>({})
  /** 从版本内容区回传的当前可复制译文；底部「复制」按钮在最左 */
  const [drawerCopyText, setDrawerCopyText] = useState<string | null>(null)
  /** 数据变更计数：增删改后重新拉当前页与聚合值 */
  const [dataVersion, setDataVersion] = useState(0)
  const reload = () => { setDataVersion((value) => value + 1); onChanged() }

  useEffect(() => {
    let cancelled = false
    void api().versions.options(projectId).then((result) => {
      if (!cancelled) setFilterOptions(result)
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [projectId, dataVersion])

  useEffect(() => {
    let cancelled = false
    void api().versions.appStoreCopy(projectId).then((views) => {
      if (!cancelled) setCopyViews(Object.fromEntries(views.map((view) => [view.versionId, view])))
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [projectId, dataVersion])

  /* 焦点刷新 / Agent 经 MCP 写入后 data:changed 递增 refreshTick：重拉分页、文案视图与筛选项 */
  useEffect(() => {
    if (refreshTick === undefined) return
    setDataVersion((value) => value + 1)
  }, [refreshTick])

  /* 编辑项目里改了「支持语言」：文案视图的目标语言要重算 */
  const projectLanguagesKey = (projectLanguages ?? []).join('|')
  useEffect(() => {
    setDataVersion((value) => value + 1)
  }, [projectLanguagesKey])

  const alertRef = useRef<(message: string) => void>(() => undefined)
  alertRef.current = (message: string) => toast(message)

  /* 抽屉指向的容器（创建中为空） */
  const drawerContainerId = drawer ? (drawer.kind === 'version' ? drawer.containerId : drawer.versionId) : ''
  const drawerContainer = drawerContainerId ? containerCache[drawerContainerId] ?? null : null
  const drawerCopyView = drawerContainerId ? copyViews[drawerContainerId] ?? null : null
  const drawerBuild = drawer?.kind === 'build' && drawer.build
    ? drawerContainer?.builds.find((build) => build.id === drawer.build!.id) ?? drawer.build
    : null

  /**
   * 「复制」写出来的版本信息：版本号、Build 号、版本类型、发布时间、内容、下载地址。
   * 不带关联需求 / 关联 BUG。内容取当前语言的预览文案（drawerCopyText）。
   */
  const drawerCopyPayload = (): string | null => {
    if (!drawer || !drawerContainer || !drawerCopyText) return null
    const colon = getLocale() === 'en' ? ': ' : '：'
    const value = (text?: string | null): string => (text && text.trim() ? text.trim() : '—')
    if (drawer.kind === 'version') {
      const production = drawerContainer.builds.find((build) => build.kind === 'production')
      return [
        `${t('versionNumber')}${colon}${value(vVersion || drawerContainer.version)}`,
        `${t('buildNumber')}${colon}${value(production?.buildNumber)}`,
        `${t('versionTypeLabel')}${colon}${t('productionVersion')}`,
        `${t('releasedAt')}${colon}${value((releaseIsoOf(drawerContainer) || '').slice(0, 10))}`,
        `${t('copyContentLabel')}${colon}${drawerCopyText.trim()}`,
        `${t('downloadUrl')}${colon}${value(vUrl || drawerContainer.downloadUrl || production?.downloadUrl)}`,
      ].join('\n')
    }
    const build = drawerBuild
    if (!build) return null
    const version = filterOptions.versions.find((item) => item.id === bVersionId)?.version ?? drawerContainer.version
    return [
      `${t('versionNumber')}${colon}${value(version)}`,
      `${t('buildNumber')}${colon}${value(bNumber)}`,
      `${t('versionTypeLabel')}${colon}${enumLabel(bKind, VERSION_BUILD_KIND_LABELS[bKind])}`,
      `${t('releasedAt')}${colon}${value(bDate)}`,
      `${t('copyContentLabel')}${colon}${drawerCopyText.trim()}`,
      `${t('downloadUrl')}${colon}${value(bUrl || build.downloadUrl)}`,
    ].join('\n')
  }

  /* 抽屉指向的容器不在缓存里（如从甘特图跳进来）：按 id 补拉一次 */
  useEffect(() => {
    if (!drawerContainerId || containerCache[drawerContainerId]) return
    let cancelled = false
    void api().versions.get(drawerContainerId).then((container) => {
      if (cancelled || !container) return
      setContainerCache((cache) => ({ ...cache, [container.id]: container }))
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [drawerContainerId, containerCache])

  /* 顶栏抽屉标签（公共 context）：测试包显示 0.1.0-b1，版本显示 v0.1.0 */
  const drawerTabLabel = drawer
    ? drawer.kind === 'build' && drawerBuild && drawerContainer
      ? buildDisplayName(drawerContainer.version, drawerBuild.kind, drawerBuild.buildNumber)
      : drawer.kind === 'build'
        ? t('newVersionBuild', { p0: drawerContainer?.version ?? '' })
        : drawer.kind === 'version' && drawer.creating
          ? t('newVersion')
          : `v${drawerContainer?.version ?? ''}`
    : null
  useDrawerTabReporter(
    drawerTabLabel ? { label: drawerTabLabel, close: () => setDrawer(null) } : null,
    drawerWidth,
  )

  /* 点击抽屉外部关闭（豁免抽屉内 / 弹层 / 弹窗 / 按钮） */
  useEffect(() => {
    if (!drawer) return
    const onDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement
      if (target.closest('.task-drawer')) return
      if (target.closest('.popover-layer') || target.closest('[data-popover]')) return
      if (target.closest('.modal') || target.closest('.modal-mask')) return
      /* 列表行/操作按钮点击不关闭（避免误关：新建版本、添加范围等） */
      if (target.closest('button') && target.closest('.task-bar')) return
      setDrawer(null)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [drawer])

  /* 容器被删除后自动关抽屉 */
  useEffect(() => {
    if (drawer && !drawerContainer && !(drawer.kind === 'version' && drawer.creating)) setDrawer(null)
  }, [drawer, drawerContainer])

  /* 抽屉关闭后清空选中：父级用 selectedVersionId 判断内容区是否给抽屉让位，
     不清空会让列表一直保持收窄（右侧列被抽屉盖住）的状态 */
  useEffect(() => {
    if (drawerOnly) return
    if (!drawer && selectedId) onSelect(null)
  }, [drawer, selectedId, onSelect, drawerOnly])

  /* drawerOnly：抽屉被关掉（点外部 / 顶栏关闭 / 删除）后通知父级卸载，避免甘特图上方留空壳；
     版本在打开前被删掉（聚焦请求已消费但没有抽屉）时同样通知父级，避免挂着一个空组件 */
  const openedOnceRef = useRef(false)
  useEffect(() => {
    if (!drawerOnly) return
    if (drawer) { openedOnceRef.current = true; return }
    if (openedOnceRef.current) { onDrawerClosed?.(); return }
    if (!focusVersionId) onDrawerClosed?.()
  }, [drawerOnly, drawer, focusVersionId, onDrawerClosed])

  const run = (action: Promise<unknown>, done?: () => void) => {
    action.then(() => { done?.(); reload() }).catch((error: Error) => alertRef.current(versionError(error.message, 'actionFailed')))
  }

  /** 应用内二次确认（替代系统 confirm） */
  const ask = (message: () => string, onConfirm: () => void, options?: { title?: () => string; danger?: boolean }) => {
    setConfirmState({ title: options?.title ?? (() => t('confirmAction')), message, danger: options?.danger, onConfirm })
  }

  /* ── 抽屉开关 ── */
  const openVersion = (container: ReleaseVersionWithBuilds) => {
    onSelect(container.id)
    setVVersion(container.version)
    /* 发布时间优先显示实际发布时间（正式包 releasedAt 优先于容器 releaseAt，与列表同源）；没发布过才回落到计划发布日期 */
    setVRelease((releaseIsoOf(container) || container.plannedAt || '').slice(0, 10))
    setVStatus(container.status)
    setVUrl(container.downloadUrl ?? '')
    setVChannel(container.channelType ?? '')
    setVDevice(container.deviceTypes ?? [])
    setVError('')
    setNotesDraft(container.notes ?? '')
    setDrawer({ kind: 'version', containerId: container.id })
  }

  /* 项目概况甘特图点版本条：进入本页后一次性展开目标版本抽屉 */
  useEffect(() => {
    if (!focusVersionId) return
    let cancelled = false
    void api().versions.get(focusVersionId).then((target) => {
      if (cancelled) return
      if (target) {
        setContainerCache((cache) => ({ ...cache, [target.id]: target }))
        openVersion(target)
      }
      onFocusConsumed?.()
    }).catch(() => { if (!cancelled) onFocusConsumed?.() })
    return () => { cancelled = true }
  }, [focusVersionId])

  const openCreate = () => {
    setNotesDraft('')
    setVStatus('planning')
    setVUrl('')
    setVChannel('')
    setVDevice([])
    setVVersion('')
    setVRelease('')
    setVError('')
    setNotesDraft(null)
    setDrawer({ kind: 'version', containerId: '', creating: true })
  }

  const openBuild = (versionId: string, build: VersionBuild | null) => {
    onSelect(versionId)
    setBKind(build?.kind ?? 'internal')
    /* 新建时建议下一个未占用的 Build 号 */
    let nextNumber = '1'
    if (!build) {
      const container = containerCache[versionId]
      const used = new Set((container?.builds ?? []).map((item) => item.buildNumber))
      let candidate = 1
      while (used.has(String(candidate))) candidate += 1
      nextNumber = String(candidate)
    }
    setBNumber(build?.buildNumber ? String(build.buildNumber) : nextNumber)
    setBVersionId(versionId)
    setBUrl(build?.downloadUrl ?? '')
    setBChannel(build?.kind === 'internal' ? '' : build?.channelType ?? '')
    setBDevice(build?.kind === 'internal' ? [] : build?.deviceTypes ?? [])
    setBNotes(build?.notes ?? '')
    setBDate((build?.releasedAt ?? nowIso()).slice(0, 10))
    setBStatus(build?.status ?? (build?.kind === 'production' ? 'released' : 'testing'))
    setDrawer({ kind: 'build', versionId, build })
  }

  /** 设备列宽度：表头与行是两个独立网格，必须用同一个像素值，否则 max-content 会各算各的导致错位 */
  const deviceColumnWidth = useMemo(() => {
    const maxCount = filterOptions.maxDeviceCount
    if (maxCount === 0) return 36
    const shown = Math.min(maxCount, DEVICE_ICON_INLINE_LIMIT)
    const tiles = shown * 34 + (shown - 1) * 6
    const more = maxCount > shown ? 40 : 0
    return tiles + more + 8
  }, [filterOptions])

  const usedChannels = filterOptions.channels

  /** 设备筛选项：项目类型 + 「未设置」，只列当前版本里实际出现的值 */
  const deviceFilterOptions = useMemo(() => [
    ...projectTypes.filter((type) => filterOptions.devices.includes(type)).map((type) => ({ value: type, label: deviceLabel(type) })),
    ...(filterOptions.hasEmptyDevice ? [{ value: EMPTY_FILTER, label: t('notSet') }] : []),
  ], [filterOptions, projectTypes, locale])

  /** 渠道筛选项：只列当前版本里实际出现过的渠道值 */
  const channelFilterOptions = useMemo(
    () => usedChannels.map((channel) => ({ value: channel, label: channel })),
    [usedChannels],
  )

  /* 需求 / BUG 筛选项：列出全部条目；尚未归属版本的会标注「未关联」 */
  const requirementFilterOptions = useMemo(() => [
    ...reqs.map((row) => ({
      value: row.id,
      label: t('requirementFilter', { p0: row.title, p1: row.versionId || row.buildId ? '' : t('unlinked') }),
    })),
  ], [reqs, locale])

  const bugFilterOptions = useMemo(() => [
    ...bugs.map((row) => ({
      value: row.id,
      label: t('bugFilter', { p0: row.title, p1: row.versionId || row.buildId ? '' : t('unlinked') }),
    })),
  ], [bugs, locale])

  /* 条目可能被删除或切换项目：失效的筛选自动清空 */
  useEffect(() => {
    if (reqFilter && !reqs.some((row) => row.id === reqFilter)) setReqFilter('')
    if (bugFilter && !bugs.some((row) => row.id === bugFilter)) setBugFilter('')
  }, [reqs, bugs, reqFilter, bugFilter])

  /* 设备 / 渠道筛选值不再存在时同样自动清空，避免列表被隐形条件卡住 */
  useEffect(() => {
    if (deviceFilter && !deviceFilterOptions.some((option) => option.value === deviceFilter)) setDeviceFilter('')
  }, [deviceFilterOptions, deviceFilter])
  useEffect(() => {
    if (channelFilter && !channelFilterOptions.some((option) => option.value === channelFilter)) setChannelFilter('')
  }, [channelFilterOptions, channelFilter])

  /** 测试包展示名：v2.7.0-15 / v2.7.0（正式不使用） */
  const buildLabelOf = (container: ReleaseVersionWithBuilds, build: VersionBuild) =>
    buildDisplayName(container.version, build.kind, build.buildNumber)

  /* ── 列表：排序 / 筛选 / 分页 / 状态页计数全部由数据层完成（见 shared/version-page.ts） ── */
  const [pageRows, setPageRows] = useState<VersionListEntry[]>([])
  const [totalRows, setTotalRows] = useState(0)
  const [counts, setCounts] = useState<VersionPageCounts>({ all: 0, open: 0, released: 0, deprecated: 0 })
  const [listLoading, setListLoading] = useState(true)

  const hasFilter = Boolean(search.trim() || reqFilter || bugFilter || deviceFilter || channelFilter || typeFilter)

  /* 筛选 / 排序 / 翻页任一变化都重新问数据层要当前页；容器数据变化（增删改后父级重载）也顺带刷新 */
  useEffect(() => {
    let cancelled = false
    setListLoading(true)
    void api().versions.page(projectId, {
      tab: tab as VersionPageTab,
      sortKey: sort.key,
      sortDir: sort.dir,
      limit: pageSize,
      offset: (page - 1) * pageSize,
      search: search.trim() || undefined,
      type: typeFilter,
      requirementId: reqFilter || undefined,
      bugId: bugFilter || undefined,
      device: deviceFilter || undefined,
      channel: channelFilter || undefined,
    }).then((result) => {
      if (cancelled) return
      setPageRows(result.rows)
      setTotalRows(result.total)
      setCounts(result.counts)
      /* 缓存只留当前页 + 抽屉在用的容器，翻页再久也不会攒成整库 */
      setContainerCache((cache) => {
        const next: Record<string, ReleaseVersionWithBuilds> = {}
        if (drawerContainerId && cache[drawerContainerId]) next[drawerContainerId] = cache[drawerContainerId]
        for (const row of result.rows) next[row.container.id] = row.container
        return next
      })
    }).catch(() => {
      if (cancelled) return
      setPageRows([])
      setTotalRows(0)
    }).finally(() => {
      if (!cancelled) setListLoading(false)
    })
    return () => { cancelled = true }
  }, [projectId, tab, sort.key, sort.dir, pageSize, page, search, typeFilter, reqFilter, bugFilter, deviceFilter, channelFilter, dataVersion])

  /* 删除 / 筛选后页码可能越界：pageWindow 直接收敛到有效范围，不额外触发一次渲染 */
  const { totalPages, currentPage } = useMemo(
    () => pageWindow(totalRows, pageSize, page),
    [totalRows, pageSize, page],
  )

  /** 本页里出现过版本行的容器：其余包子行用版本设备图标占位（跨页时分组头不重复出现） */
  const containersWithHeader = useMemo(
    () => new Set(pageRows.filter((entry) => entry.kind === 'version').map((entry) => entry.container.id)),
    [pageRows],
  )

  /* 切状态页 / 改筛选 / 改排序 / 改每页行数后回到第一页 */
  useEffect(() => {
    setPage(1)
  }, [tab, search, reqFilter, bugFilter, deviceFilter, channelFilter, typeFilter, sort.key, sort.dir, pageSize])

  /** 列表滚动锚点：翻页后回到列表顶部，避免停在页尾 */
  const listRef = useRef<HTMLDivElement>(null)
  const goToPage = (next: number) => {
    setPage(Math.min(Math.max(1, next), totalPages))
    listRef.current?.scrollIntoView({ block: 'start' })
  }

  /** 内测/公测数量（版本行徽标用）：每个版本只数一次，不在渲染里反复 filter */
  const testCountByContainer = useMemo(() => {
    const counts = new Map<string, { total: number; internal: number; beta: number }>()
    for (const container of Object.values(containerCache)) {
      const testBuilds = container.builds.filter((build) => build.kind !== 'production')
      counts.set(container.id, {
        total: testBuilds.length,
        internal: testBuilds.filter((build) => build.kind === 'internal').length,
        beta: testBuilds.filter((build) => build.kind === 'beta').length,
      })
    }
    return counts
  }, [containerCache])

  /** 测试包行的「需求 / BUG」计数：按 buildId 聚合一次，避免每行 filter 全量需求与 BUG */
  const scopeCountByBuild = useMemo(() => {
    const counts = new Map<string, { req: number; bug: number }>()
    const bump = (buildId: string | undefined, key: 'req' | 'bug') => {
      if (!buildId) return
      const current = counts.get(buildId) ?? { req: 0, bug: 0 }
      current[key] += 1
      counts.set(buildId, current)
    }
    for (const row of reqs) bump(row.buildId, 'req')
    for (const row of bugs) bump(row.buildId, 'bug')
    return counts
  }, [reqs, bugs])

  /** 内容介绍摘要：解析长文本有成本，按 id 缓存，列表重渲染不再逐行重算 */
  const summaryById = useMemo(() => {
    const summaries = new Map<string, string>()
    for (const container of Object.values(containerCache)) {
      if (container.notes) summaries.set(container.id, summarizeVersionNotes(container.notes))
      for (const build of container.builds) {
        if (build.notes) summaries.set(build.id, summarizeVersionNotes(build.notes))
      }
    }
    return summaries
  }, [containerCache])

  /** 列表为空时的文案：搜索 / 需求 / BUG / 设备 / 渠道 / 类型筛选优先，其次按当前状态页说明 */
  const emptyCopy = search.trim()
    ? { title: t('noMatchingVersions'), hint: t('trySearch') }
    : reqFilter || bugFilter || deviceFilter || channelFilter || typeFilter
      ? { title: t('noFilteredVersions'), hint: t('adjustFilters') }
      : tab === 'open'
        ? { title: t('noOpenVersions'), hint: t('openVersionsHint') }
        : tab === 'released'
          ? { title: t('noReleasedVersions'), hint: t('releasedVersionsHint') }
          : tab === 'deprecated'
            ? { title: t('noDeprecatedVersions'), hint: t('deprecatedVersionsHint') }
            : { title: t('noVersions'), hint: t('createVersionHint') }

  /* ── 版本：创建 / 保存 / 状态 / 删除 ── */
  const submitVersion = () => {
    if (!vVersion.trim()) { setVError(() => () => t('versionRequired')); return }
    if (vDevice.length === 0) {
      setVError(() => () => projectTypes.length ? t('selectDevices') : t('configureDevices'))
      return
    }
    if (drawer?.kind !== 'version') return
    setVBusy(true)
    if (drawer.creating) {
      api().versions.createContainer(projectId, { version: vVersion.trim(), notes: (notesDraft ?? '').trim() || undefined, plannedAt: vRelease || undefined, downloadUrl: vUrl.trim() || undefined, channelType: vChannel, deviceTypes: vDevice })
        .then((container) => {
          setDrawer({ kind: 'version', containerId: container.id })
          onSelect(container.id)
          setVError('')
          reload()
        })
        .catch((error: Error) => setVError(() => () => versionError(error.message, 'createFailed')))
        .finally(() => setVBusy(false))
      return
    }
    const current = drawerContainer
    if (!current) { setVBusy(false); return }
    /* 发布日期按状态分流：已发布/已废弃写实际发布时间 releaseAt，未发布写计划发布日期 plannedAt（releaseAt 不动）。
       已发布但字段留空时不传 releaseAt，数据层会保留已有时间或按「已发布」自动补当前时间。
       日期直接存 YYYY-MM-DD（MCP dateField 同款约定）：转 toISOString 会在东八区回退一天。 */
    const releasedLike = vStatus === 'released' || vStatus === 'deprecated'
    const releaseDate = vRelease || undefined
    /* 有正式包时列表与时间线优先显示包的 releasedAt：容器与正式包要一起改，改完才会生效 */
    const productionBuild = releasedLike ? current.builds.find((build) => build.kind === 'production') : undefined
    api().versions.updateContainer(current.id, {
      version: vVersion.trim(),
      plannedAt: releasedLike ? undefined : vRelease || undefined,
      releaseAt: releasedLike ? releaseDate : undefined,
      status: vStatus,
      notes: (notesDraft ?? '').trim(),
      downloadUrl: vUrl.trim(),
      channelType: vChannel,
      deviceTypes: vDevice,
    })
      .then(() => (productionBuild && releaseDate ? api().versions.updateBuild(productionBuild.id, { releasedAt: releaseDate }) : undefined))
      .then(() => { setDrawer(null); reload() })
      .catch((error: Error) => setVError(() => () => versionError(error.message, 'saveFailed')))
      .finally(() => setVBusy(false))
  }

  const markReleased = (container: ReleaseVersionWithBuilds) => {
    ask(() => t('confirmReleaseVersion', { p0: container.version }), () => {
      run(api().versions.updateContainer(container.id, { status: 'released', releaseAt: container.releaseAt ?? nowIso() }))
    })
  }

  const deprecate = (container: ReleaseVersionWithBuilds) => {
    ask(() => t('confirmDeprecateVersion', { p0: container.version }), () => {
      run(api().versions.updateContainer(container.id, { status: 'deprecated' }))
    }, { danger: true })
  }

  const removeContainer = (container: ReleaseVersionWithBuilds) => {
    ask(() => t('confirmDeleteVersion', { p0: container.version }), () => {
      run(api().versions.removeContainer(container.id), () => {
        if (drawer && drawer.kind === 'version' && drawer.containerId === container.id) setDrawer(null)
        if (selectedId === container.id) onSelect(null)
      })
    }, { title: () => t('deleteVersion'), danger: true })
  }

  const onRowAction = (container: ReleaseVersionWithBuilds, action: 'edit' | 'release' | 'deprecate' | 'delete') => {
    if (action === 'edit') openVersion(container)
    else if (action === 'release') markReleased(container)
    else if (action === 'deprecate') deprecate(container)
    else removeContainer(container)
  }

  /* ── 发布记录 ── */
  const submitBuild = () => {
    if (drawer?.kind !== 'build') return
    /* 内测跟随正式版本；公测需要自己指定设备类型 */
    if (bKind !== 'internal' && bDevice.length === 0) {
      alertRef.current(projectTypes.length ? t('selectDevices') : t('configureDevices'))
      return
    }
    /* 直接存 YYYY-MM-DD：toISOString 转换在 GMT+8 会把日期退回一天 */
    const releasedAt = bDate || undefined
    setBBusy(true)
    if (drawer.build) {
      api().versions.updateBuild(drawer.build.id, {
        /* 换所属正式版：只有真正变化时才传，避免无意义的更新 */
        versionId: bVersionId && bVersionId !== drawer.versionId ? bVersionId : undefined,
        kind: bKind,
        buildNumber: bNumber.trim() || '1',
        releasedAt: bDate || undefined,
        downloadUrl: bUrl.trim() || undefined,
        channelType: bKind === 'internal' ? undefined : bChannel,
        deviceTypes: bKind === 'internal' ? undefined : bDevice,
        notes: bNotes.trim() || undefined,
        status: bStatus,
      })
        .then(() => { setDrawer(null); reload() })
        .catch((error: Error) => alertRef.current(versionError(error.message, 'saveFailed')))
        .finally(() => setBBusy(false))
      return
    }
    api().versions.addBuild({
      versionId: bVersionId || drawer.versionId,
      kind: bKind,
      buildNumber: bNumber.trim() || undefined,
      downloadUrl: bUrl.trim() || undefined,
      channelType: bKind === 'internal' ? undefined : bChannel,
      deviceTypes: bKind === 'internal' ? undefined : bDevice,
      notes: bNotes.trim() || undefined,
      status: bStatus,
      releasedAt,
    })
      .then(() => { setDrawer(null); reload() })
      .catch((error: Error) => alertRef.current(versionError(error.message, 'releaseFailed')))
      .finally(() => setBBusy(false))
  }

  /** 测试包状态快捷切换（标记已发布 / 废弃） */
  const markBuildStatus = (container: ReleaseVersionWithBuilds, build: VersionBuild, status: ReleaseVersionStatus) => {
    const name = buildDisplayName(container.version, build.kind, build.buildNumber)
    ask(() => t('confirmBuildStatus', { p0: name, p1: status === 'released' ? t('markReleased') : t('deprecate') }), () => {
      run(api().versions.updateBuild(build.id, { status }))
    }, { danger: status === 'deprecated' })
  }

  const removeBuild = (container: ReleaseVersionWithBuilds, build: VersionBuild) => {
    const name = buildDisplayName(container.version, build.kind, build.buildNumber)
    ask(() => t('confirmDeleteBuild', { p0: name }), () => {
      run(api().versions.removeBuild(build.id), () => {
        if (drawer?.kind === 'build' && drawer.build?.id === build.id) setDrawer(null)
      })
    }, { title: () => t('deleteRelease'), danger: true })
  }

  /* ── 范围：添加 / 结转 / 验证 ── */
  const unassignedReqs = useMemo(() => reqs.filter((row) => !row.buildId), [reqs])
  const unassignedBugs = useMemo(() => bugs.filter((row) => !row.buildId), [bugs])
  const scopeMatches = (row: WorkRow) => !scopeQuery.trim() || row.title.toLowerCase().includes(scopeQuery.trim().toLowerCase())

  const openScopePicker = (kind: 'reqs' | 'bugs') => {
    setScopeKind(kind)
    setScopeQuery('')
    setScopePicked(new Set())
    setScopeOpen(true)
  }

  const togglePicked = (id: string) => {
    setScopePicked((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const submitScope = () => {
    /* 范围挂在测试包（发布记录）上：从测试包抽屉打开时目标为当前包 */
    const buildId = drawer?.kind === 'build' ? drawer.build?.id ?? null : null
    if (!buildId) { setScopeOpen(false); return }
    const requirementIds = scopeKind === 'reqs'
      ? unassignedReqs.filter((row) => scopePicked.has(row.id)).map((row) => row.id)
      : []
    const bugIds = scopeKind === 'bugs'
      ? unassignedBugs.filter((row) => scopePicked.has(row.id)).map((row) => row.id)
      : []
    if (requirementIds.length === 0 && bugIds.length === 0) { setScopeOpen(false); return }
    run(api().versions.linkBuildItems({ buildId, requirementIds, bugIds }), () => setScopeOpen(false))
  }

  /** 直接更新范围行状态（update 为全量覆盖，需带上整行字段） */
  const updateScopeStatus = (row: WorkRow, kind: 'reqs' | 'bugs', status: string) => {
    if (!status || status === row.status) return
    const input = { ...(row as unknown as TaskInput), status }
    const action = kind === 'bugs'
      ? api().bugs.update(row.id, input)
      : api().requirements.update(row.id, input)
    run(action)
  }

  /** 取消关联：二次确认后从测试包及所属正式版中断开（退回未分配池） */
  const unlinkScopeRow = (row: WorkRow, kind: 'reqs' | 'bugs') => {
    ask(() => t('confirmUnlink', { p0: row.title }), () => {
      const isBug = kind === 'bugs'
      run(api().versions.linkBuildItems({
        buildId: null,
        requirementIds: isBug ? [] : [row.id],
        bugIds: isBug ? [row.id] : [],
      }))
    }, { title: () => t('unlink'), danger: true })
  }

  const reqScopeRows = drawerContainer ? reqs.filter((row) => row.versionId === drawerContainer.id) : []
  const bugScopeRows = drawerContainer ? bugs.filter((row) => row.versionId === drawerContainer.id) : []

  /** 范围行状态按钮：点击弹出状态菜单直接修改 */
  const renderScopeStatus = (row: WorkRow, kind: 'reqs' | 'bugs') => {
    const statusOptions = kind === 'bugs' ? BUG_STATUS : REQUIREMENT_STATUS
    return (
      <Dropdown
        trigger={<button type="button" className="ver-scope-status">{statusLabelOf(row.status)}</button>}
        width={140}
        align="right"
        items={statusOptions.map(([value, label]) => ({
          key: value,
          label: enumLabel(value, label),
          hidden: value === row.status,
          onSelect: () => updateScopeStatus(row, kind, value),
        }))}
      />
    )
  }

  /** 范围列表行（需求 / BUG 共用）：状态按钮 + 操作菜单 */
  const buildNameOf = (buildId?: string): string => {
    if (!buildId) return ''
    const container = drawerContainer
    const build = container?.builds.find((item) => item.id === buildId)
    if (!container || !build) return ''
    return buildDisplayName(container.version, build.kind, build.buildNumber)
  }

  const renderScopeRow = (row: WorkRow, kind: 'reqs' | 'bugs') => (
    <div key={row.id} className="ver-scope-row">
      <span className="ver-scope-title">{row.title}</span>
      {row.buildId && <span className="ver-scope-build">{buildNameOf(row.buildId)}</span>}
      <div className="ver-scope-actions">{renderScopeStatus(row, kind)}</div>
      <Dropdown
        trigger={<button type="button" className="ver-scope-more" title={t('actions')}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
            <circle cx="5" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="19" cy="12" r="1.6" />
          </svg>
        </button>}
        width={140}
        align="right"
        items={[{
          key: 'unlink',
          label: t('unlink'),
          danger: true,
          onSelect: () => unlinkScopeRow(row, kind),
        }]}
      />
    </div>
  )


  /** 行菜单项：版本行与测试包行共用一套动作（编辑 / 标记已发布 / 废弃 / 删除） */
  const versionMenuItems = (container: ReleaseVersionWithBuilds): RowMenuItem[] => {
    const items: RowMenuItem[] = [{ label: t('edit'), onSelect: () => onRowAction(container, 'edit') }]
    if (container.status !== 'released' && container.status !== 'deprecated') {
      items.push({ label: t('markReleasedShort'), onSelect: () => onRowAction(container, 'release') })
    }
    if (container.status !== 'deprecated') {
      items.push({ label: t('deprecate'), onSelect: () => onRowAction(container, 'deprecate') })
    }
    items.push({
      label: t('deleteVersion'),
      confirmLabel: t('deleteVersionAgain'),
      danger: true,
      separatorBefore: true,
      onSelect: () => onRowAction(container, 'delete'),
    })
    return items
  }

  const buildMenuItems = (container: ReleaseVersionWithBuilds, build: VersionBuild): RowMenuItem[] => {
    const items: RowMenuItem[] = [{ label: t('edit'), onSelect: () => openBuild(container.id, build) }]
    if (build.status !== 'released' && build.status !== 'deprecated') {
      items.push({ label: t('markReleasedShort'), onSelect: () => markBuildStatus(container, build, 'released') })
    }
    if (build.status !== 'deprecated') {
      items.push({ label: t('deprecate'), onSelect: () => markBuildStatus(container, build, 'deprecated') })
    }
    items.push({
      label: t('deleteVersion'),
      confirmLabel: t('deleteVersionAgain'),
      danger: true,
      separatorBefore: true,
      onSelect: () => removeBuild(container, build),
    })
    return items
  }

  /** 本页没有分组头的测试包行：设备列留空，避免跨页时重复出现版本图标 */
  const devicePlaceholder = (entry: VersionListEntry) =>
    entry.kind === 'build' && containersWithHeader.has(entry.container.id)

  /** 渠道：内测包跟随所属正式版的渠道，公测包用自己的 */
  const channelOf = (entry: VersionListEntry): string | undefined => (
    entry.kind === 'build' && entry.build.kind !== 'internal'
      ? entry.build.channelType
      : entry.container.channelType
  )

  /**
   * 行是否处于选中态：点哪一行就高亮哪一行。
   * 抽屉打开某个测试包时只有那一行亮，所属的正式版行不亮；
   * 抽屉关掉后（drawer 为 null）沿用 selectedId 标记当前版本。
   */
  const rowActiveOf = (entry: VersionListEntry): boolean => {
    if (entry.kind === 'version') {
      if (drawer?.kind === 'build') return false
      if (drawer?.kind === 'version') return drawer.containerId === entry.container.id
      return selectedId === entry.container.id
    }
    return drawer?.kind === 'build' && drawer.build?.id === entry.build.id
  }

  /** 行修饰类：选中行带 is-active */
  const rowClassOf = (entry: VersionListEntry) => (
    `${entry.kind === 'version' ? 'ver-row' : 'ver-build-row'}${rowActiveOf(entry) ? ' is-active' : ''}`
  )

  const rowPropsOf = (entry: VersionListEntry) => (
    entry.kind === 'version'
      ? { 'aria-pressed': rowActiveOf(entry) }
      : { title: t('buildOwner', { p0: entry.container.version, p1: enumLabel(entry.build.kind, VERSION_BUILD_KIND_LABELS[entry.build.kind]) }) }
  )

  const openEntry = (entry: VersionListEntry) => {
    if (entry.kind === 'version') openVersion(entry.container)
    else openBuild(entry.container.id, entry.build)
  }

  /** 列定义同时驱动表头与行；列宽仍由 .task-table.ver-table 的 --table-cols 决定 */
  const columns: DataTableColumn<VersionListEntry, VersionSortKey>[] = [
    {
      className: 'ver-col-device',
      label: t('devices'),
      render: (entry) => (devicePlaceholder(entry) ? null : <DeviceIcons value={entry.container.deviceTypes} />),
      cellTitle: (entry) => {
        if (devicePlaceholder(entry)) return undefined
        return entry.container.deviceTypes?.length ? entry.container.deviceTypes.map(deviceLabel).join(', ') : t('noDeviceTypes')
      },
      cellAriaLabel: (entry) => (
        !devicePlaceholder(entry) && entry.container.deviceTypes?.length
          ? entry.container.deviceTypes.map(deviceLabel).join(', ')
          : undefined
      ),
    },
    {
      className: 'task-col-title',
      label: t('version'),
      sortKey: 'version',
      render: (entry) => {
        if (entry.kind === 'version') {
          const container = entry.container
          const counts = testCountByContainer.get(container.id) ?? { total: 0, internal: 0, beta: 0 }
          const copyView = copyViews[container.id]
          const copyOverall = copyView ? appStoreCopyOverallState(copyView) : 'empty'
          const readyCopy = copyView?.translations.find((item) => item.state === 'ready' && item.copy)
          return (
            <div className="task-title-main">
              <div className="task-title-line ver-group-line">
                <span className="task-title">v{container.version}</span>
                <span className="ver-build-tag production">{t('productionVersion')}</span>
                {counts.internal > 0 && <span className="ver-test-count internal">{t('internal')}{counts.internal}</span>}
                {counts.beta > 0 && <span className="ver-test-count beta">{t('beta')}{counts.beta}</span>}
                {copyView && copyOverall !== 'empty' && (
                  <span className={`ver-en-badge ${copyOverall}`} title={appStoreCopyBadgeTitle(copyView)}>
                    {appStoreCopyBadgeLabel(copyView)}
                  </span>
                )}
              </div>
              {container.notes && (
                <div className="task-desc" title={container.notes}>
                  {summaryById.get(container.id)}
                </div>
              )}
              {readyCopy?.copy && (
                <div className="task-desc ver-en-summary" title={readyCopy.copy.text}>
                  <span className="ver-en-prefix">{readyCopy.locale}</span>{summarizeVersionNotes(readyCopy.copy.text)}
                </div>
              )}
            </div>
          )
        }
        const { container, build } = entry
        return (
          <div className="task-title-main">
            <div className="task-title-line ver-build-line">
              <span className="task-title">{buildLabelOf(container, build)}</span>
              <span className={`ver-build-tag ${build.kind}`}>{enumLabel(build.kind, VERSION_BUILD_KIND_LABELS[build.kind])}</span>
              <span className="ver-build-parent" title={t('ownerVersion', { p0: container.version })}>{t('belongsToVersion')}{container.version}</span>
            </div>
            <div className="task-desc ver-build-desc" title={build.notes ?? build.downloadUrl ?? ''}>
              {build.notes
                ? summaryById.get(build.id)
                : build.downloadUrl
                  ? build.downloadUrl
                  : t('testBuildMeta', { p0: enumLabel(build.kind, VERSION_BUILD_KIND_LABELS[build.kind]), p1: versionDate(build.createdAt) })}
            </div>
          </div>
        )
      },
    },
    {
      className: 'ver-col-channel',
      label: t('channel'),
      render: (entry) => channelOf(entry) || '—',
      cellTitle: (entry) => channelOf(entry),
    },
    {
      className: 'task-col-assoc',
      label: t('links'),
      render: (entry) => {
        if (entry.kind === 'version') {
          const container = entry.container
          const counts = testCountByContainer.get(container.id) ?? { total: 0, internal: 0, beta: 0 }
          return (
            <span
              className="task-chip"
              title={t('scopeCounts', { p0: container.requirementCount, p1: container.bugCount, p2: counts.total > 0 ? t('buildCountSuffix', { p0: counts.total }) : '' })}
            >
              {t('taskCounts', { p0: container.requirementCount, p1: container.bugCount })}
            </span>
          )
        }
        const assoc = scopeCountByBuild.get(entry.build.id) ?? { req: 0, bug: 0 }
        return (
          <span className="task-chip" title={t('taskCounts', { p0: assoc.req, p1: assoc.bug })}>
            {t('taskCounts', { p0: assoc.req, p1: assoc.bug })}
          </span>
        )
      },
    },
    {
      className: 'task-col-status',
      label: t('status'),
      render: (entry) => (
        entry.kind === 'version'
          ? <span className="task-status">{enumLabel(entry.container.status, VERSION_STATUS_LABELS[entry.container.status])}</span>
          : <span className="task-status ver-build-status">{entry.build.status ? enumLabel(entry.build.status, VERSION_STATUS_LABELS[entry.build.status]) : t('testBuilds')}</span>
      ),
    },
    {
      className: 'task-col-created',
      label: t('createdAt'),
      sortKey: 'created',
      render: (entry) => versionDate(entry.kind === 'version' ? entry.container.createdAt : entry.build.createdAt),
    },
    {
      className: 'task-col-access',
      label: t('releasedAt'),
      sortKey: 'released',
      render: (entry) => versionDate(entry.kind === 'version' ? releaseIsoOf(entry.container) : entry.build.releasedAt),
    },
    /* 空白列：把左侧列收紧后多出来的宽度吃掉，操作按钮仍贴右边 */
    { className: 'ver-col-spacer', label: '', ariaHidden: true, render: () => null },
    {
      className: 'task-col-actions',
      label: '',
      render: (entry) => {
        if (entry.kind === 'build') return <RowMenu items={buildMenuItems(entry.container, entry.build)} />
        return (
          <>
            <button
              type="button"
              className="ver-build-edit"
              title={t('addTestBuild')}
              onClick={(event) => { event.stopPropagation(); openBuild(entry.container.id, null) }}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 5v14M5 12h14" />
              </svg>
            </button>
            <RowMenu items={versionMenuItems(entry.container)} />
          </>
        )
      },
    },
  ]

  return (
    <>
      {!drawerOnly && (
        <>
      {/* ── 顶栏：标签页 + 新建版本 ── */}
      <div className="task-bar">
        <div className="task-tabs">
          {TABS.map(([value, label]) => (
            <button
              key={value}
              className={tab === value ? 'active' : ''}
              title={t('rowCountHint', { p0: t(label), p1: counts[value as keyof typeof counts] })}
              onClick={() => setTab(value)}
            >
              {t(label)}<span className="tab-count">{counts[value as keyof typeof counts]}</span>
            </button>
          ))}
        </div>
        <button className="task-create" onClick={openCreate}>{t('addVersion')}</button>
      </div>

      {/* ── 版本列表：任务清单同款表格；版本行首带状态圈，下方为关联的内测/公测子行 ── */}
      {!hasFilter && !listLoading && counts.all === 0 ? (
        <Empty title={t('noVersions')} hint={t('createVersionHint')} />
      ) : (
        <div className="ver-list">
        <DataTable
          columns={columns}
          rows={pageRows}
          rowKey={(entry) => entry.key}
          sort={sort}
          onToggleSort={toggleSort}
          onRowOpen={openEntry}
          rowClassName={rowClassOf}
          rowProps={rowPropsOf}
          className="ver-table"
          style={{ '--ver-device-width': `${deviceColumnWidth}px` } as React.CSSProperties}
          listRef={listRef}
          toolbar={<>
            <TableSearch value={search} onChange={setSearch} placeholder={t('searchVersions')} />
            <Select
              value={reqFilter}
              options={requirementFilterOptions}
              onChange={setReqFilter}
              align="left"
              clearable
              showClearAlways
              searchable
              menuWidth={300}
              menuClassName="ver-filter-menu"
              placeholder={t('filterRequirements')}
              title={t('filterVersionsByRequirement')}
            />
            <Select
              value={bugFilter}
              options={bugFilterOptions}
              onChange={setBugFilter}
              align="left"
              clearable
              showClearAlways
              searchable
              menuWidth={300}
              menuClassName="ver-filter-menu"
              placeholder={t('filterBugs')}
              title={t('filterVersionsByBug')}
            />
            <Select
              value={deviceFilter}
              options={deviceFilterOptions}
              onChange={setDeviceFilter}
              align="left"
              clearable
              showClearAlways
              menuWidth={160}
              menuClassName="ver-filter-menu"
              placeholder={t('filterDevices')}
              title={t('filterVersionsByDevice')}
            />
            <Select
              value={channelFilter}
              options={channelFilterOptions}
              onChange={setChannelFilter}
              align="left"
              clearable
              showClearAlways
              searchable
              menuWidth={200}
              menuClassName="ver-filter-menu"
              placeholder={t('filterChannels')}
              title={t('filterVersionsByChannel')}
            />
            <Select
              value={typeFilter}
              options={[
                { value: '', label: t('allTypes') },
                { value: 'formal', label: t('productionVersion') },
                { value: 'internal', label: t('internal') },
                { value: 'beta', label: t('beta') },
              ]}
              onChange={(value) => setTypeFilter(value as '' | 'formal' | 'internal' | 'beta')}
              align="left"
              menuWidth={160}
              menuClassName="ver-filter-menu"
              placeholder={t('allTypes')}
              title={t('versionTypeHint')}
            />
            {hasFilter && (
              <button
                type="button"
                className="task-filter-clear"
                onClick={() => {
                  setSearch('')
                  setReqFilter('')
                  setBugFilter('')
                  setDeviceFilter('')
                  setChannelFilter('')
                  setTypeFilter('')
                }}
              >{t('clearFilters')}</button>
            )}
          </>}
        />
        {!listLoading && totalRows === 0 && <Empty title={emptyCopy.title} hint={emptyCopy.hint} />}
        {totalRows > 0 && (
          <div className="ver-pager">
            <span className="ver-pager-total">{t('totalRows', { count: totalRows })}</span>
            <Select
              value={String(pageSize)}
              options={PAGE_SIZE_OPTIONS.map((size) => ({ value: String(size), label: t('rowsPerPage', { p0: size }) }))}
              onChange={(value) => setPageSize(Number(value) || PAGE_SIZE_OPTIONS[0])}
              align="left"
              menuWidth={112}
              title={t('pageSizeHint')}
            />
            {totalPages > 1 && (
              <>
                <span className="ver-pager-spacer" />
                <button
                  type="button"
                  className="ver-page-btn"
                  disabled={currentPage <= 1}
                  onClick={() => goToPage(currentPage - 1)}
                >{t('previousPage')}</button>
                <span className="ver-pager-page">{t('pageCount', { page: currentPage, total: totalPages })}</span>
                <button
                  type="button"
                  className="ver-page-btn"
                  disabled={currentPage >= totalPages}
                  onClick={() => goToPage(currentPage + 1)}
                >{t('nextPage')}</button>
              </>
            )}
          </div>
        )}
        </div>
      )}

        </>
      )}

      {/* ── 统一详情抽屉（任务清单同款）：版本内容 / 发布记录内容 ── */}
      {drawer && (drawerContainer || (drawer.kind === 'version' && drawer.creating)) && (
        <>
        <DrawerShell width={drawerWidth} resizing={resizing} onResizeStart={startResize} className="ver-drawer">
          <div className="task-drawer-body">
            {drawer.kind === 'version' ? (
              /* ═══ 版本抽屉：当前版本自身内容（与测试包抽屉同款式） ═══ */
              <>
                <div className="task-form">
                  <div className="task-form-row ver-metadata-fields">
                    <label className="field">
                      <span>{t('versionNumber')}</span>
                      <input
                        value={vVersion}
                        onChange={(event) => setVVersion(event.target.value)}
                        placeholder={t('versionPlaceholder')}
                      />
                    </label>
                    <ChannelField value={vChannel} options={usedChannels} onChange={setVChannel} />
                    <label className="field">
                      {/* 已发布/已废弃显示实际发布时间，未发布是排期，写入字段不同 */}
                      <span>{vStatus === 'released' || vStatus === 'deprecated' ? t('releasedAt') : t('plannedRelease')}</span>
                      <button
                        type="button"
                        ref={vReleaseBtnRef}
                        className={`date-pick-btn${vRelease ? '' : ' is-empty'}`}
                        onClick={() => setVReleaseOpen((v) => !v)}
                      ><span>{vRelease || t('chooseDate')}</span><svg className="date-pick-chev" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6" /></svg></button>
                      <Popover
                        open={vReleaseOpen}
                        anchor={vReleaseBtnRef.current}
                        width={304}
                        estimatedHeight={330}
                        maxHeight={360}
                        onOutsideClick={() => setVReleaseOpen(false)}
                      >
                        <div className="date-pick-cal">
                          <InspirationCalendar
                            counts={{}}
                            selectedDate={vRelease || null}
                            onSelectDate={(value) => {
                              if (value) setVRelease(value)
                              setVReleaseOpen(false)
                            }}
                          />
                        </div>
                      </Popover>
                    </label>
                    <label className="field">
                      <span>{t('status')}</span>
                      <Select
                        value={vStatus}
                        options={(Object.entries(VERSION_STATUS_LABELS) as Array<[ReleaseVersionStatus, string]>).map(([value, label]) => ({ value, label: enumLabel(value, label) }))}
                        onChange={(value) => setVStatus(value as ReleaseVersionStatus)}
                      />
                    </label>
                  </div>
                  <DeviceField value={vDevice} projectTypes={projectTypes} onChange={setVDevice} />
                  <VersionContentField
                    key={`version-${drawer.containerId || 'new'}`}
                    value={notesDraft ?? drawerContainer?.notes ?? ''}
                    onChange={setNotesDraft}
                    placeholder={t('versionNotesPlaceholder')}
                    copyView={drawerCopyView}
                    onReload={reload}
                    onCopyTextChange={setDrawerCopyText}
                  />
                  <label className="field">
                    <span>{t('downloadUrl')}</span>
                    <input value={vUrl} onChange={(event) => setVUrl(event.target.value)} placeholder={t('downloadPlaceholder')} />
                  </label>
                  {vError && <p className="form-error">{typeof vError === 'function' ? vError() : vError}</p>}
                </div>

                {!drawer.creating && drawerContainer ? (
                  <>
                    {/* 关联需求（汇总自全部测试包，不可添加） */}
                    <div className="ver-scope-block">
                      <div className="ver-section-head">
                        <div className="ver-scope-heading">{t('linkedRequirements')}{reqScopeRows.length}）</div>
                      </div>
                      {reqScopeRows.length === 0 ? (
                        <div className="ver-scope-card">
                          <p className="ver-hint ver-scope-empty-pad">{t('noLinkedRequirements')}</p>
                        </div>
                      ) : (
                        <div className="ver-scope-card">
                          <div className="ver-scope-list">
                            {reqScopeRows.map((row) => renderScopeRow(row, 'reqs'))}
                          </div>
                        </div>
                      )}
                    </div>

                    {/* 关联 BUG（汇总自全部测试包，不可添加） */}
                    <div className="ver-scope-block">
                      <div className="ver-section-head">
                        <div className="ver-scope-heading">{t('linkedBugs')}{bugScopeRows.length}）</div>
                      </div>
                      {bugScopeRows.length === 0 ? (
                        <div className="ver-scope-card">
                          <p className="ver-hint ver-scope-empty-pad">{t('noLinkedBugs')}</p>
                        </div>
                      ) : (
                        <div className="ver-scope-card">
                          <div className="ver-scope-list">
                            {bugScopeRows.map((row) => renderScopeRow(row, 'bugs'))}
                          </div>
                        </div>
                      )}
                    </div>

                  </>
                ) : (
                  <p className="ver-hint" style={{ marginTop: 14 }}>
                    {t('linkAfterCreation')}</p>
                )}
              </>
            ) : (
              /* ═══ 发布记录抽屉：当前包自身内容（与版本抽屉同一套样式） ═══ */
              (() => {
                const build = drawerBuild
                const parent = drawerContainer
                if (!parent) return null
                /* 支持新建测试包（build 为空） */
                const isProd = build ? build.kind === 'production' : false
                const buildReqRows = build ? (isProd ? reqs.filter((row) => row.versionId === parent.id) : reqs.filter((row) => row.buildId === build.id)) : []
                const buildBugRows = build ? (isProd ? bugs.filter((row) => row.versionId === parent.id) : bugs.filter((row) => row.buildId === build.id)) : []
                const emptyReqHint = build ? (isProd ? t('versionHasNoRequirements') : t('addRequirementsHint')) : t('linkRequirementsAfterSave')
                const emptyBugHint = build ? (isProd ? t('versionHasNoBugs') : t('addBugsHint')) : t('linkBugsAfterSave')
                return (
                  <>
                    <div className="task-form">
                      <div className="task-form-row ver-metadata-fields" style={{ '--ver-meta-cols': 5 } as React.CSSProperties}>
                        <label className="field">
                          <span>{t('releaseVersion')}</span>
                          <Select
                            value={bVersionId || parent.id}
                            options={filterOptions.versions.map((item) => ({ value: item.id, label: `v${item.version}` }))}
                            onChange={setBVersionId}
                            searchable
                            menuWidth={220}
                            align="left"
                            title={t('moveBuildHint')}
                          />
                        </label>
                        <div className="field">
                          <span>{t('type')}</span>
                          <div className="seg-tabs ver-build-kind-tabs" role="group" aria-label={t('testVersionType')}>
                            {KIND_OPTIONS.map(([value, label]) => (
                              <button
                                type="button"
                                key={value}
                                className={bKind === value ? 'active' : ''}
                                aria-pressed={bKind === value}
                                onClick={() => setBKind(value)}
                              >{t(label)}</button>
                            ))}
                          </div>
                        </div>
                        <label className="field">
                          <span>{t('buildNumber')}</span>
                          <input value={bNumber} onChange={(event) => setBNumber(event.target.value)} placeholder={t('buildPlaceholder')} />
                        </label>
                        <label className="field">
                          <span>{t('releasedAt')}</span>
                          <button
                            type="button"
                            ref={bDateBtnRef}
                            className={`date-pick-btn${bDate ? '' : ' is-empty'}`}
                            onClick={() => setBDateOpen((v) => !v)}
                          ><span>{bDate || t('chooseDate')}</span><svg className="date-pick-chev" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6" /></svg></button>
                          <Popover
                            open={bDateOpen}
                            anchor={bDateBtnRef.current}
                            width={304}
                            estimatedHeight={330}
                            maxHeight={360}
                            onOutsideClick={() => setBDateOpen(false)}
                          >
                            <div className="date-pick-cal">
                              <InspirationCalendar
                                counts={{}}
                                selectedDate={bDate || null}
                                onSelectDate={(value) => {
                                  if (value) setBDate(value)
                                  setBDateOpen(false)
                                }}
                              />
                            </div>
                          </Popover>
                        </label>
                        <label className="field">
                          <span>{t('status')}</span>
                          <Select
                            value={bStatus}
                            options={(Object.entries(VERSION_STATUS_LABELS) as Array<[ReleaseVersionStatus, string]>).map(([value, label]) => ({ value, label: enumLabel(value, label) }))}
                            onChange={(value) => setBStatus(value as ReleaseVersionStatus)}
                          />
                        </label>
                      </div>
                      {bVersionId && bVersionId !== parent.id && (
                        <p className="ver-hint ver-move-hint">
                          {t('moveBuild', { build: build ? buildLabelOf(parent, build) : t('thisBuild'), version: filterOptions.versions.find((item) => item.id === bVersionId)?.version ?? bVersionId })}</p>
                      )}
                      {bKind !== 'internal' && (
                        <div className="task-form-row">
                          <ChannelField value={bChannel} options={usedChannels} onChange={setBChannel} />
                          <DeviceField value={bDevice} projectTypes={projectTypes} onChange={setBDevice} />
                        </div>
                      )}
                      <VersionContentField
                        key={`build-${build?.id ?? 'new'}`}
                        value={bNotes}
                        onChange={setBNotes}
                        placeholder={t('buildNotesPlaceholder')}
                        copyView={null}
                        onReload={reload}
                        title={t('releaseNotes')}
                        onCopyTextChange={setDrawerCopyText}
                      />
                      <label className="field">
                        <span>{t('downloadUrl')}</span>
                        <input value={bUrl} onChange={(event) => setBUrl(event.target.value)} placeholder={t('downloadPlaceholder')} />
                      </label>
                    </div>
                    {/* 关联需求 / BUG：正式包为只读汇总；内测/公测包可添加 */}
                    <div className="ver-scope-block">
                      <div className="ver-section-head">
                        <div className="ver-scope-heading">
                          {t('linkedRequirements')}{buildReqRows.length}）{isProd ? t('aggregatedFromBuilds') : ''}
                        </div>
                        {build && !isProd && (
                          <button className="btn-soft" onClick={() => openScopePicker('reqs')}>{t('addItem')}</button>
                        )}
                      </div>
                      {buildReqRows.length === 0 ? (
                        <div className="ver-scope-card">
                          <p className="ver-hint ver-scope-empty-pad">{emptyReqHint}</p>
                        </div>
                      ) : (
                        <div className="ver-scope-card">
                          <div className="ver-scope-list">
                            {buildReqRows.map((row) => renderScopeRow(row, 'reqs'))}
                          </div>
                        </div>
                      )}
                    </div>
                    <div className="ver-scope-block">
                      <div className="ver-section-head">
                        <div className="ver-scope-heading">
                          {t('linkedBugs')}{buildBugRows.length}）{isProd ? t('aggregatedFromBuilds') : ''}
                        </div>
                        {build && !isProd && (
                          <button className="btn-soft" onClick={() => openScopePicker('bugs')}>{t('addItem')}</button>
                        )}
                      </div>
                      {buildBugRows.length === 0 ? (
                        <div className="ver-scope-card">
                          <p className="ver-hint ver-scope-empty-pad">{emptyBugHint}</p>
                        </div>
                      ) : (
                        <div className="ver-scope-card">
                          <div className="ver-scope-list">
                            {buildBugRows.map((row) => renderScopeRow(row, 'bugs'))}
                          </div>
                        </div>
                      )}
                    </div>
                  </>
                )
              })()
            )}
          </div>
          <footer className="task-drawer-foot">
            <button
              type="button"
              className="btn-soft ver-copy-foot"
              disabled={!drawerCopyPayload()}
              onClick={() => { const payload = drawerCopyPayload(); if (payload) void api().copyText(payload).then(() => toast(t('englishCopied'))).catch(() => undefined) }}
            >{t('englishCopy')}</button>
            {drawer.kind === 'version' ? (
              <>
                <button className="btn-ghost" onClick={() => setDrawer(null)}>{t('cancel')}</button>
                <button className="btn-primary" onClick={submitVersion} disabled={vBusy}>
                  {drawer.creating ? (vBusy ? t('creating') : t('create')) : (vBusy ? t('saving') : t('save'))}
                </button>
              </>
            ) : (
              <>
                <button className="btn-ghost" onClick={() => setDrawer(null)}>{t('cancel')}</button>
                <button className="btn-primary" onClick={submitBuild} disabled={bBusy}>{bBusy ? t('saving') : t('save')}</button>
              </>
            )}
          </footer>
        </DrawerShell>
        </>
      )}

      {/* ── 应用内确认弹窗 ── */}
      <Modal
        open={Boolean(confirmState)}
        title={confirmState?.title() ?? t('confirmAction')}
        onClose={() => setConfirmState(null)}
        width={420}
        footer={<>
          <button className="btn-ghost" onClick={() => setConfirmState(null)}>{t('cancel')}</button>
          <button
            className={`btn-primary${confirmState?.danger ? ' ver-danger-solid' : ''}`}
            onClick={() => {
              const action = confirmState?.onConfirm
              setConfirmState(null)
              action?.()
            }}
          >{t('confirm')}</button>
        </>}>
        <p className="confirm-message">{confirmState?.message()}</p>
      </Modal>

      {/* ── 添加范围（选择器，保持弹窗） ── */}
      <Modal
        open={scopeOpen}
        title={scopeKind === 'reqs' ? t('addRequirement') : t('addBug')}
        onClose={() => setScopeOpen(false)}
        width={560}
        footer={<>
          <button className="btn-ghost" onClick={() => setScopeOpen(false)}>{t('cancel')}</button>
          <button className="btn-primary" onClick={submitScope}>{t('add')}{scopePicked.size > 0 ? `（${scopePicked.size}）` : ''}</button>
        </>}>
        <input
          className="ver-scope-search"
          value={scopeQuery}
          onChange={(event) => setScopeQuery(event.target.value)}
          placeholder={t('searchTitles')}
        />
        <div className="ver-scope-picker">
          {scopeKind === 'reqs' ? (
            <>
              {unassignedReqs.filter(scopeMatches).map((row) => (
                <button key={row.id} type="button" className={`ver-pick${scopePicked.has(row.id) ? ' active' : ''}`} onClick={() => togglePicked(row.id)}>
                  <span>{scopePicked.has(row.id) ? '✓ ' : ''}{row.title}</span>
                  <small>{statusLabelOf(row.status)}</small>
                </button>
              ))}
              {unassignedReqs.filter(scopeMatches).length === 0 && <p className="ver-hint">{t('noUnlinkedRequirements')}</p>}
            </>
          ) : (
            <>
              {unassignedBugs.filter(scopeMatches).map((row) => (
                <button key={row.id} type="button" className={`ver-pick${scopePicked.has(row.id) ? ' active' : ''}`} onClick={() => togglePicked(row.id)}>
                  <span>{scopePicked.has(row.id) ? '✓ ' : ''}{row.title}</span>
                  <small>{statusLabelOf(row.status)}</small>
                </button>
              ))}
              {unassignedBugs.filter(scopeMatches).length === 0 && <p className="ver-hint">{t('noUnlinkedBugs')}</p>}
            </>
          )}
        </div>
      </Modal>
    </>
  )
}
