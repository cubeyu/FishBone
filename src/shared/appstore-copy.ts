import type { ProjectType } from './models'

/**
 * 版本级 App Store 文案（对应 iOS 版本的「版本新增内容」，按项目支持语言逐语言存译文）。
 *
 * 中文源就是 db_versions.notes（不另存副本）；各语言译文 + 中文源哈希存 db_version_copy。
 * 目标语言来自项目「支持语言」(Project.languages，Apple App Store locale shortcode)：
 * - 支持语言里去掉中文源（zh-Hans），其余按项目顺序作为译文语言；
 * - 项目没配置支持语言（undefined / []）时兜底 en-US，兼容首期只有英文的行为；
 * - 项目只选了中文（没有其它语言）→ 没有译文语言，下拉里只有中文原文。
 *
 * 纯函数与类型放这里，主进程、渲染层、MCP 与验证脚本共用。
 */

export const APP_STORE_SOURCE_LOCALE = 'zh-Hans'
/** 兜底的目标语言：项目没有配置支持语言时仍只译英文 */
export const APP_STORE_TARGET_LOCALE = 'en-US'
export const APP_STORE_WHATS_NEW_FIELD = 'whatsNew'
/** App Store「版本新增内容」上限：与 app-store-copy skill 的 4000 字符一致 */
export const APP_STORE_WHATS_NEW_LIMIT = 4000

export type AppStoreCopyOrigin = 'agent' | 'model' | 'user'
export type AppStoreCopyState = 'empty' | 'pending' | 'ready' | 'needs-update'

/** 一条译文（db_version_copy 的一行） */
export interface VersionAppStoreCopy {
  versionId: string
  projectId: string
  locale: string
  field: string
  text: string
  /** 译文对应的中文源哈希：和当前 notes 的哈希比对，判断是否过期 */
  sourceHash: string
  origin: AppStoreCopyOrigin
  createdAt: string
  updatedAt: string
}

/** 某个语言的译文状态 + 内容（没有译文时 copy 为 null） */
export interface VersionAppStoreCopyTranslation {
  locale: string
  state: AppStoreCopyState
  copy: {
    text: string
    chars: number
    sourceHash: string
    origin: AppStoreCopyOrigin
    updatedAt: string
  } | null
}

/** 排版/状态需要的整份视图：中文源 + 每个目标语言一份译文状态 */
export interface VersionAppStoreCopyView {
  versionId: string
  enabled: boolean
  field: typeof APP_STORE_WHATS_NEW_FIELD
  sourceText: string
  sourceHash: string
  sourceChars: number
  limit: number
  /** 项目支持语言去掉中文源后的目标语言（按项目顺序）；空 = 没有译文语言 */
  locales: string[]
  translations: VersionAppStoreCopyTranslation[]
}

export interface SaveVersionAppStoreCopyInput {
  versionId: string
  /** 目标语言（项目支持语言里的一个）；省略时沿用兜底 en-US */
  locale?: string
  field?: string
  text: string
  /** 交稿时拿到的中文源哈希：中文在交稿前被改过就拒绝（防止写回过期译文） */
  sourceHash: string
  /** 人工改译文 / 用户要求改写时传 true：之后中文再变不自动覆盖 */
  edited?: boolean
}

export type AppStoreCopyOverallState = 'empty' | 'pending' | 'partial' | 'needs-update' | 'ready'

/** 版本是否启用 App Store 文案：按版本容器自身勾选的设备判断（内测包不单独判定） */
export function appStoreCopyEnabled(deviceTypes?: readonly ProjectType[] | null): boolean {
  return Boolean(deviceTypes?.includes('iOS'))
}

/** 项目支持语言 → 译文目标语言。未配置支持语言时兜底 en-US；只选中文时无译文语言。 */
export function appStoreCopyTargetLocales(languages?: readonly string[] | null): string[] {
  if (!languages || languages.length === 0) return [APP_STORE_TARGET_LOCALE]
  const seen = new Set<string>()
  const result: string[] = []
  for (const locale of languages) {
    if (locale === APP_STORE_SOURCE_LOCALE || seen.has(locale)) continue
    seen.add(locale)
    result.push(locale)
  }
  return result
}

/** 按 Unicode 码点计数：与 app-store-copy skill 的 Python len(text) 同口径 */
export function appStoreCopyChars(text: string): number {
  return Array.from(text).length
}

/** 判断源是否变化的规范化：统一换行、去首尾空白（不影响显示用原文） */
export function normalizeAppStoreSource(text?: string | null): string {
  return (text ?? '').replace(/\r\n?/g, '\n').trim()
}

/** 译文与当前中文源的状态：保存时拿当前源哈希，展示时拿同一规则重算 */
export function appStoreCopyState(
  source: string,
  sourceHash: string,
  copy: Pick<VersionAppStoreCopy, 'sourceHash'> | null | undefined,
): AppStoreCopyState {
  if (!source) return 'empty'
  if (!copy) return 'pending'
  return copy.sourceHash === sourceHash ? 'ready' : 'needs-update'
}

/**
 * 列表徽标 / 任务描述的聚合状态：
 * 全部 ready → ready；有 needs-update → needs-update；有部分 ready、部分 pending → partial；
 * 全 pending → pending；中文源空 / 没有目标语言 → empty。
 */
export function appStoreCopyOverallState(
  view: Pick<VersionAppStoreCopyView, 'sourceChars' | 'translations'>,
): AppStoreCopyOverallState {
  if (view.sourceChars === 0 || view.translations.length === 0) return 'empty'
  const states = view.translations.map((item) => item.state)
  if (states.every((state) => state === 'ready')) return 'ready'
  if (states.some((state) => state === 'needs-update')) return 'needs-update'
  if (states.some((state) => state === 'ready')) return 'partial'
  return 'pending'
}

/** 需要翻译（新增或过期）的单个语言状态 */
export function appStoreCopyStateNeedsTranslation(state: AppStoreCopyState): boolean {
  return state === 'pending' || state === 'needs-update'
}
