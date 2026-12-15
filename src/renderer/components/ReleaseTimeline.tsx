import { t } from '../messages/versions'
import { getLocale, deviceLabel } from '../i18n'
import { useMemo } from 'react'
import { compareVersionNumbers } from '../../shared/version-order'
import { buildDisplayName, type ProjectType, type ReleaseVersionWithBuilds, type VersionBuildKind } from '../../shared/models'
import { DEVICE_TYPE_ICONS } from './common/deviceTypeIcons'

export type TimelineKind = VersionBuildKind
/** 保留外部使用的二元组接口；标签每次读取按当前语言生成。 */
function timelineKindOption(kind: TimelineKind): [TimelineKind, string] {
  const option: [TimelineKind, string] = [kind, '']
  Object.defineProperty(option, 1, { get: () => t(kind), enumerable: true })
  return option
}
export const TIMELINE_KINDS: ReadonlyArray<[TimelineKind, string]> = [
  timelineKindOption('production'), timelineKindOption('beta'), timelineKindOption('internal'),
]

interface Props {
  versions: ReleaseVersionWithBuilds[]
  /** 当前看哪类发布记录；由调用方持有，tabs 画在面板头部 */
  kind: TimelineKind
  /** 点某条：跳版本迭代页并选中该版本；null 只跳页不选中 */
  onSelect: (versionId: string | null) => void
  /** 最多列几条，默认 5 */
  limit?: number
}

/** 时间线上的一行：一条发布记录（正式 / 公测 / 内测），或只标了已发布没挂包的版本 */
interface Entry {
  key: string
  versionId: string
  name: string
  kind: VersionBuildKind
  at: number
  notes?: string
  channel?: string
  deviceTypes?: ProjectType[]
  /** 这个版本一共发过几个内测包 / 公测包（只在「全部 / 正式」视图显示） */
  internalCount: number
  betaCount: number
}

const timeOf = (iso?: string | null) => (iso ? new Date(iso).getTime() : NaN)

/**
 * 把版本列表摊平成时间线行，顺序与版本迭代页默认排序一致：版本号降序；
 * 同一版本内正式 → 公测 → 内测（正式是这一版的结果，放最前），同类型按时间倒序。
 * 没有任何时间的行不进时间线——还没发，没有「什么时候」可画。
 */
export function timelineEntries(versions: ReleaseVersionWithBuilds[], kind: TimelineKind): Entry[] {
  const sorted = [...versions].sort((a, b) => {
    const byVersion = compareVersionNumbers(b.version, a.version)
    if (byVersion !== 0) return byVersion
    return b.createdAt.localeCompare(a.createdAt)
  })

  const RANK: Record<VersionBuildKind, number> = { production: 0, beta: 1, internal: 2 }
  const entries: Entry[] = []
  for (const item of sorted) {
    if (item.status === 'deprecated') continue
    const internalCount = item.builds.filter((build) => build.kind === 'internal').length
    const betaCount = item.builds.filter((build) => build.kind === 'beta').length
    const base = { versionId: item.id, internalCount, betaCount }

    const builds = item.builds
      .filter((build) => build.kind === kind)
      .map((build) => ({ build, at: timeOf(build.releasedAt) }))
      .filter((row) => Number.isFinite(row.at))
      .sort((a, b) => RANK[a.build.kind] - RANK[b.build.kind] || b.at - a.at)

    for (const { build, at } of builds) {
      entries.push({
        ...base,
        key: build.id,
        name: buildDisplayName(item.version, build.kind, build.buildNumber),
        kind: build.kind,
        at,
        notes: build.notes?.trim() || item.notes,
        channel: build.channelType,
        deviceTypes: build.deviceTypes?.length ? build.deviceTypes : item.deviceTypes,
      })
    }

    /* 正式视图：只标了已发布、没挂正式包的（补录的历史版本都是这样）用版本的发布时间补一条 */
    if (kind === 'production' && builds.length === 0 && item.status === 'released') {
      const at = timeOf(item.releaseAt)
      if (!Number.isFinite(at)) continue
      entries.push({
        ...base,
        key: item.id,
        name: `v${item.version}`,
        kind: 'production',
        at,
        notes: item.notes,
        channel: item.channelType,
        deviceTypes: item.deviceTypes,
      })
    }
  }
  return entries
}

/** 更新说明压成纯文本：去掉 Markdown 标题井号、列表符号，行与行用「·」接起来 */
export function notesSummary(notes?: string): string {
  if (!notes) return ''
  return notes
    .split('\n')
    .map((line) => line.replace(/^#+\s*/, '').replace(/^[-*+]\s+/, '').replace(/^\d+\.\s+/, '').trim())
    .filter(Boolean)
    .join(' · ')
}

const DAY = 86_400_000

/** 头行右侧的设备类型只放图标（最多四个 + 「+n」），名称放悬停提示；与版本列表同一套 */
const DEVICE_ICON_LIMIT = 4

function DeviceIcons({ value }: { value?: ProjectType[] }) {
  if (!value || value.length === 0) return null
  const shown = value.slice(0, DEVICE_ICON_LIMIT)
  const rest = value.length - shown.length
  return (
    <span className="release-timeline-devices" title={value.map(deviceLabel).join(', ')}>
      {shown.map((type) => {
        const Icon = DEVICE_TYPE_ICONS[type]
        return <Icon key={type} size={15} stroke={1.7} aria-hidden="true" />
      })}
      {rest > 0 && <em>+{rest}</em>}
    </span>
  )
}

/**
 * 首页发版时间线：按「全部 / 正式 / 公测 / 内测」筛选，默认最新 5 条。
 * 每条：上方发版时间 + 间隔 + 设备图标一行，下方灰底卡放版本号 + 渠道 + 更新说明（最多 3 行）；左侧虚线轴串圆点。
 */
export function ReleaseTimeline({ versions, kind, onSelect, limit = 5 }: Props) {
  const rows = useMemo(() => timelineEntries(versions, kind), [versions, kind])

  return (
    <>
      {rows.length === 0 ? (
        <div className="release-timeline-empty">
          <p>{t('noKindRecords', { kind: t(kind) })}</p>
          <span>{t('timelineHint')}</span>
        </div>
      ) : (
        <ol className="release-timeline" aria-label={t('releaseTimeline')}>
          {rows.slice(0, limit).map((entry, index) => {
            const date = new Date(entry.at)
            const dateLabel = date.toLocaleDateString(getLocale())
            const weekday = date.toLocaleDateString(getLocale(), { weekday: 'short' })
            const summary = notesSummary(entry.notes)
            /* 距上一条隔了多少天：按当前视图的完整列表算；最早一条没有上一条 */
            const previous = rows[index + 1]
            const gapDays = previous ? Math.round((entry.at - previous.at) / DAY) : null
            /* 「内测 N · 公测 N」只在正式视图有意义（内测视图里再说发过几个内测是废话） */
            const stages = kind === 'production'
              ? [
                  entry.internalCount > 0 ? t('internalCount', { p0: entry.internalCount }) : '',
                  entry.betaCount > 0 ? t('betaCount', { p0: entry.betaCount }) : '',
                ].filter(Boolean).join(' · ')
              : ''
            return (
              <li key={entry.key} className="release-timeline-item">
                <span className="release-timeline-dot" />
                <button
                  type="button"
                  className="release-timeline-entry"
                  title={entry.notes || entry.name}
                  onClick={() => onSelect(entry.versionId)}
                >
                  <span className="release-timeline-head">
                    <time className="release-timeline-date" dateTime={new Date(entry.at).toISOString()}>
                      {dateLabel}
                      <em>{weekday}</em>
                      {gapDays !== null && <span className="release-timeline-gap" title={t('gapHint')}>{t(gapDays === 1 ? 'gapDay' : 'gapDays', { count: gapDays })}</span>}
                      {stages && <span className="release-timeline-stages">{stages}</span>}
                    </time>
                    <DeviceIcons value={entry.deviceTypes} />
                  </span>
                  <span className="release-timeline-card">
                    <span className="release-timeline-name">
                      {entry.name}
                      {entry.channel && <i>{entry.channel}</i>}
                    </span>
                    {summary
                      ? <span className="release-timeline-notes">{summary}</span>
                      : <span className="release-timeline-notes is-empty">{t('noNotes')}</span>}
                  </span>
                </button>
              </li>
            )
          })}
          {rows.length > limit && (
            <li className="release-timeline-item is-more">
              <span className="release-timeline-dot" />
              <button type="button" className="release-timeline-more" onClick={() => onSelect(null)}>
                {t('viewAllCount', { count: rows.length })}</button>
            </li>
          )}
        </ol>
      )}
    </>
  )
}
