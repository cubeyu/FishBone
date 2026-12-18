import { createHash } from 'node:crypto'
import type { ProjectDatabase } from './db/project-database'
import type { ReleaseVersion } from '../shared/models'
import {
  APP_STORE_SOURCE_LOCALE,
  APP_STORE_TARGET_LOCALE,
  APP_STORE_WHATS_NEW_FIELD,
  APP_STORE_WHATS_NEW_LIMIT,
  appStoreCopyChars,
  appStoreCopyEnabled,
  appStoreCopyState,
  appStoreCopyStateNeedsTranslation,
  appStoreCopyTargetLocales,
  normalizeAppStoreSource,
  type AppStoreCopyOrigin,
  type SaveVersionAppStoreCopyInput,
  type VersionAppStoreCopy,
  type VersionAppStoreCopyTranslation,
  type VersionAppStoreCopyView,
} from '../shared/appstore-copy'

/** 中文源指纹：换行规范化 + trim 后 sha256；和当前 notes 比对判断译文是否过期 */
export function hashAppStoreSource(text: string | null | undefined): string {
  const source = normalizeAppStoreSource(text)
  if (!source) return ''
  return createHash('sha256').update(source, 'utf8').digest('hex')
}

type ViewCopy = NonNullable<VersionAppStoreCopyTranslation['copy']>

function viewCopyOf(copy: VersionAppStoreCopy | null): ViewCopy | null {
  if (!copy) return null
  return {
    text: copy.text,
    chars: appStoreCopyChars(copy.text),
    sourceHash: copy.sourceHash,
    origin: copy.origin,
    updatedAt: copy.updatedAt,
  }
}

/**
 * 版本 → App Store 文案视图。未勾 iOS 的版本返回 null：调用方据此决定是否出现语言下拉。
 * 中文源永远是 db_versions.notes（不存副本）。目标语言取项目「支持语言」去掉中文源。
 */
export function buildVersionAppStoreCopyView(
  db: ProjectDatabase,
  version: Pick<ReleaseVersion, 'id' | 'projectId' | 'notes' | 'deviceTypes'>,
): VersionAppStoreCopyView | null {
  if (!appStoreCopyEnabled(version.deviceTypes)) return null
  const project = db.getProject(version.projectId)
  const locales = appStoreCopyTargetLocales(project?.languages)
  const sourceText = normalizeAppStoreSource(version.notes)
  const sourceHash = hashAppStoreSource(version.notes)
  const copies = db.listVersionCopies(version.id)
  const translations: VersionAppStoreCopyTranslation[] = locales.map((locale) => {
    const copy = copies.find((row) => row.locale === locale && row.field === APP_STORE_WHATS_NEW_FIELD) ?? null
    return { locale, state: appStoreCopyState(sourceText, sourceHash, copy), copy: viewCopyOf(copy) }
  })
  return {
    versionId: version.id,
    enabled: true,
    field: APP_STORE_WHATS_NEW_FIELD,
    sourceText,
    sourceHash,
    sourceChars: appStoreCopyChars(sourceText),
    limit: APP_STORE_WHATS_NEW_LIMIT,
    locales,
    translations,
  }
}

/** 项目下所有勾了 iOS 的版本的文案视图（版本列表 / 抽屉一次性取，用于语言下拉与徽标） */
export function listVersionAppStoreCopyViews(db: ProjectDatabase, projectId: string): VersionAppStoreCopyView[] {
  const views: VersionAppStoreCopyView[] = []
  for (const version of db.listVersions(projectId)) {
    const view = buildVersionAppStoreCopyView(db, version)
    if (view) views.push(view)
  }
  return views
}

export interface VersionAppStoreCopyTask {
  versionId: string
  version: string
  /** 需要翻译的目标语言 */
  locale: string
  state: 'pending' | 'needs-update'
  field: string
  sourceText: string
  sourceChars: number
  sourceHash: string
  limit: number
  /** false = 这个语言的译文被人工改过，别自动覆盖；只在用户明确要求按新中文重译时再交稿 */
  auto: boolean
  currentCopy: { text: string; chars: number; origin: AppStoreCopyOrigin; updatedAt: string } | null
}

/**
 * 待翻译任务 = 勾了 iOS、中文 notes 有内容、某个项目支持语言缺译文（pending）或过期（needs-update）。
 * 一个版本有几个语言要翻就有几条任务。没有独立任务表：状态由 notes 哈希与译文比对即时推导。
 */
export function listVersionAppStoreCopyTasks(db: ProjectDatabase, projectId: string): VersionAppStoreCopyTask[] {
  const tasks: VersionAppStoreCopyTask[] = []
  for (const version of db.listVersions(projectId)) {
    const view = buildVersionAppStoreCopyView(db, version)
    if (!view) continue
    for (const translation of view.translations) {
      if (!appStoreCopyStateNeedsTranslation(translation.state)) continue
      tasks.push({
        versionId: view.versionId,
        version: version.version,
        locale: translation.locale,
        state: translation.state as 'pending' | 'needs-update',
        field: view.field,
        sourceText: view.sourceText,
        sourceChars: view.sourceChars,
        sourceHash: view.sourceHash,
        limit: view.limit,
        auto: translation.state === 'pending' || translation.copy?.origin !== 'user',
        currentCopy: translation.copy ? { ...translation.copy } : null,
      })
    }
  }
  return tasks
}

/** 交稿（MCP / IPC 共用）。所有校验在写库前一起做，拒绝时不改旧译文。 */
export function saveVersionAppStoreCopy(db: ProjectDatabase, input: SaveVersionAppStoreCopyInput): VersionAppStoreCopyView {
  const version = db.getReleaseVersion(input.versionId)
  if (!version) throw new Error('版本不存在或已被删除')
  if (!appStoreCopyEnabled(version.deviceTypes)) throw new Error('该版本未勾选 iOS，不维护 App Store 文案')
  if ((input.field ?? APP_STORE_WHATS_NEW_FIELD) !== APP_STORE_WHATS_NEW_FIELD) throw new Error('目前只支持「版本新增内容」字段')
  const project = db.getProject(version.projectId)
  const targets = appStoreCopyTargetLocales(project?.languages)
  const locale = input.locale ?? targets[0] ?? APP_STORE_TARGET_LOCALE
  if (locale === APP_STORE_SOURCE_LOCALE) throw new Error('zh-Hans 是中文原文（版本内容介绍），译文请交到具体目标语言')
  if (!targets.includes(locale)) {
    throw new Error(`「${locale}」不在这个项目的支持语言里（当前译文语言：${targets.join(' / ') || '无'}）；先在 编辑项目 → 设备与语言 → 支持语言 勾选`)
  }
  const sourceText = normalizeAppStoreSource(version.notes)
  if (!sourceText) throw new Error('这个版本还没有中文内容介绍，先写中文再翻译')
  const sourceHash = hashAppStoreSource(version.notes)
  if (input.sourceHash !== sourceHash) throw new Error('中文内容已更新，请重新读取版本文案后再交稿')
  const text = String(input.text ?? '').replace(/\r\n?/g, '\n').trim()
  if (!text) throw new Error('译文不能为空')
  const chars = appStoreCopyChars(text)
  if (chars > APP_STORE_WHATS_NEW_LIMIT) {
    throw new Error(`译文 ${chars} 字符，超过 ${APP_STORE_WHATS_NEW_LIMIT} 上限，请改写后再交稿`)
  }
  const now = new Date().toISOString()
  const existing = db.listVersionCopies(version.id).find(
    (row) => row.locale === locale && row.field === APP_STORE_WHATS_NEW_FIELD,
  )
  db.putVersionCopy({
    versionId: version.id,
    projectId: version.projectId,
    locale,
    field: APP_STORE_WHATS_NEW_FIELD,
    text,
    sourceHash,
    origin: input.edited ? 'user' : 'agent',
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  })
  const view = buildVersionAppStoreCopyView(db, version)
  if (!view) throw new Error('保存后读取文案失败')
  return view
}

export { APP_STORE_SOURCE_LOCALE }
