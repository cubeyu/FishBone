import { PROJECT_TYPES } from '../../shared/models'
import { APPLE_STORE_LANGUAGES } from '../../shared/apple-store-languages'
import type { Bug, ProjectType, Requirement } from '../../shared/models'

/**
 * 任务清单（需求 / BUG）写入字段的校验与归一化，MCP 与任务服务共用。
 * 枚举与渲染层 TaskEditor 保持一致（models.ts 中的旧注释枚举已废弃，以 TaskEditor 为准）：
 * - 需求状态：inbox / evaluating / planned / doing / verifying / done / dropped
 * - BUG 状态：open / in_progress / pending_verify / verified / cannot_repro / wontfix
 * 本模块保持纯数据、零 Electron 依赖，可被 ELECTRON_RUN_AS_NODE 冒烟脚本直接加载。
 */

/* 枚举值与显示标签统一放在 shared/task-enums：渲染层直接复用，避免标签在两处各写一遍 */
export type { TaskKind, TaskOption } from '../../shared/task-enums'
export {
  REQUIREMENT_STATUS_OPTIONS, BUG_STATUS_OPTIONS, REQUIREMENT_PRIORITY_OPTIONS,
  BUG_SEVERITY_OPTIONS, REPRO_RATE_OPTIONS, optionLabel,
} from '../../shared/task-enums'
import type { TaskKind } from '../../shared/task-enums'
import {
  REQUIREMENT_STATUS_OPTIONS, BUG_STATUS_OPTIONS, REQUIREMENT_PRIORITY_OPTIONS,
  BUG_SEVERITY_OPTIONS, REPRO_RATE_OPTIONS, PRIORITY_ALIASES, SEVERITY_ALIASES,
} from '../../shared/task-enums'

/** 项目类型子集校验：不在 PROJECT_TYPES 内即拒绝 */
export function validateProjectTypes(raw: unknown): { ok: true; types: ProjectType[] } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, types: [] }
  if (!Array.isArray(raw)) return { ok: false, error: 'types 应为字符串数组' }
  if (raw.some((item) => typeof item !== 'string')) return { ok: false, error: 'types 应为字符串数组' }
  const types = [...new Set(raw)] as ProjectType[]
  const invalid = types.filter((item) => !(PROJECT_TYPES as readonly string[]).includes(item))
  if (invalid.length > 0) {
    return { ok: false, error: `项目类型不支持：${invalid.join('、')}（可选：${PROJECT_TYPES.join('、')}）` }
  }
  return { ok: true, types }
}

/** 项目支持语言校验：Apple App Store 本地化语言 shortcode 子集（见 shared/apple-store-languages） */
export function validateProjectLanguages(raw: unknown): { ok: true; languages: string[] } | { ok: false; error: string } {
  if (raw === undefined) return { ok: true, languages: [] }
  if (!Array.isArray(raw) || raw.some((item) => typeof item !== 'string')) {
    return { ok: false, error: 'languages 应为字符串数组（Apple App Store 本地化语言 shortcode，如 zh-Hans / en-US）' }
  }
  const languages = [...new Set(raw as string[])]
  const known = new Set(APPLE_STORE_LANGUAGES.map((item) => item.code))
  const invalid = languages.filter((code) => !known.has(code))
  if (invalid.length > 0) {
    return { ok: false, error: `不支持的语言：${invalid.join('、')}（用 Apple App Store locale shortcode，如 zh-Hans、en-US、ja；可从 编辑项目 → 设备与语言 里选）` }
  }
  return { ok: true, languages }
}

/** kind 归一化：requirement(s)/需求 → requirements；bug(s)/BUG/缺陷 → bugs */
export function normalizeTaskKind(raw: unknown): TaskKind | null {
  const value = String(raw ?? '').trim().toLowerCase()
  if (['requirement', 'requirements', '需求'].includes(value)) return 'requirements'
  if (['bug', 'bugs', '缺陷'].includes(value)) return 'bugs'
  return null
}

const statusIndex = (options: ReadonlyArray<readonly [string, string]>) => {
  const byValue = new Map<string, string>()
  const byLabel = new Map<string, string>()
  for (const [value, label] of options) {
    byValue.set(value.toLowerCase(), value)
    byLabel.set(label, value)
  }
  return { byValue, byLabel }
}

const STATUS_INDEX = {
  requirements: statusIndex(REQUIREMENT_STATUS_OPTIONS),
  bugs: statusIndex(BUG_STATUS_OPTIONS),
} as const

const PRIORITY_INDEX = statusIndex(REQUIREMENT_PRIORITY_OPTIONS)
const SEVERITY_INDEX = statusIndex(BUG_SEVERITY_OPTIONS)
const REPRO_RATE_INDEX = statusIndex(REPRO_RATE_OPTIONS)

/** 中文旧值兼容：与 TaskEditor 的旧值映射一致 */


export function resolveStatus(kind: TaskKind, raw: string): string | null {
  const value = raw.trim()
  if (!value) return null
  const { byValue, byLabel } = STATUS_INDEX[kind]
  return byValue.get(value.toLowerCase()) ?? byLabel.get(value) ?? null
}

function resolvePriority(raw: string): string | null {
  const value = raw.trim()
  if (!value) return null
  return PRIORITY_INDEX.byValue.get(value.toLowerCase()) ?? PRIORITY_INDEX.byLabel.get(value) ?? (Object.hasOwn(PRIORITY_ALIASES, value) ? PRIORITY_ALIASES[value] : null)
}

function resolveSeverity(raw: string): string | null {
  const value = raw.trim()
  if (!value) return null
  return SEVERITY_INDEX.byValue.get(value.toLowerCase()) ?? SEVERITY_INDEX.byLabel.get(value) ?? (Object.hasOwn(SEVERITY_ALIASES, value) ? SEVERITY_ALIASES[value] : null)
}

function resolveReproRate(raw: string): string | null {
  const value = raw.trim()
  if (!value) return null
  return REPRO_RATE_INDEX.byValue.get(value.toLowerCase()) ?? REPRO_RATE_INDEX.byLabel.get(value) ?? null
}

/** MCP 写入的任务字段补丁（全部可选；update 时只合并出现的字段） */
export interface TaskPatch {
  title?: string
  source?: string
  contact?: string
  description?: string
  priority?: string
  severity?: string
  status?: string
  category?: string
  tags?: string[]
  acceptance?: string
  projectTypes?: string[]
  fixVersion?: string
  reproRate?: string
  environment?: string
  reproSteps?: string
  expected?: string
  actual?: string
  closeReason?: string
  /** 版本文本（归一化去 v 前缀）：'' = 退回未分配池，'0.2.0' = 按文本关联版本容器 */
  version?: string
  versionId?: string | null
  buildId?: string | null
  inspirationIds?: string[]
}

export type TaskPatchResult = { ok: true; patch: TaskPatch } | { ok: false; error: string }

const COMMON_STRING_FIELDS = ['source', 'contact', 'description', 'category', 'acceptance'] as const
const BUG_ONLY_STRING_FIELDS = ['fixVersion', 'environment', 'reproSteps', 'expected', 'actual', 'closeReason'] as const

/**
 * 解析并校验任务写入字段。
 * - create（partial=false）：title 必填，状态/优先级缺省由调用方按 kind 补默认值
 * - update（partial=true）：只解析出现的字段，未出现的由调用方保留现值
 */
export function parseTaskPatch(
  args: Record<string, unknown>,
  kind: TaskKind,
  opts: { partial: boolean },
): TaskPatchResult {
  const isBug = kind === 'bugs'
  const patch: TaskPatch = {}

  const titleRaw = args.title
  if (titleRaw !== undefined) {
    if (typeof titleRaw !== 'string') return { ok: false, error: 'title 应为字符串' }
    const title = titleRaw.trim()
    if (!title) return { ok: false, error: 'title 不能为空' }
    patch.title = title
  } else if (!opts.partial) {
    return { ok: false, error: '请提供 title' }
  }

  for (const field of COMMON_STRING_FIELDS) {
    const raw = args[field]
    if (raw === undefined) continue
    if (typeof raw !== 'string') return { ok: false, error: `${field} 应为字符串` }
    patch[field] = raw
  }
  for (const field of BUG_ONLY_STRING_FIELDS) {
    const raw = args[field]
    if (raw === undefined) continue
    if (!isBug) return { ok: false, error: `需求不支持字段「${field}」（仅 BUG 可用）` }
    if (typeof raw !== 'string') return { ok: false, error: `${field} 应为字符串` }
    patch[field] = raw
  }

  if (args.status !== undefined) {
    if (typeof args.status !== 'string') return { ok: false, error: 'status 应为字符串' }
    const status = resolveStatus(kind, String(args.status))
    if (!status) {
      const allowed = (isBug ? BUG_STATUS_OPTIONS : REQUIREMENT_STATUS_OPTIONS)
        .map(([value, label]) => `${value}(${label})`)
        .join('、')
      return { ok: false, error: `status 不支持：${args.status}（可选：${allowed}）` }
    }
    patch.status = status
  }

  if (args.priority !== undefined) {
    if (typeof args.priority !== 'string') return { ok: false, error: 'priority 应为字符串' }
    if (isBug) return { ok: false, error: 'BUG 没有 priority，请改用 severity（blocker/critical/major/minor）' }
    const priority = resolvePriority(String(args.priority))
    if (!priority) return { ok: false, error: `priority 不支持：${args.priority}（可选 P0-P3，兼容 紧急/高/中/低）` }
    patch.priority = priority
  }

  if (args.severity !== undefined) {
    if (typeof args.severity !== 'string') return { ok: false, error: 'severity 应为字符串' }
    if (!isBug) return { ok: false, error: '需求没有 severity，请改用 priority（P0-P3）' }
    const severity = resolveSeverity(String(args.severity))
    if (!severity) return { ok: false, error: `severity 不支持：${args.severity}（可选 blocker/critical/major/minor，兼容 致命/严重/一般/轻微）` }
    patch.severity = severity
  }

  if (args.reproRate !== undefined) {
    if (typeof args.reproRate !== 'string') return { ok: false, error: 'reproRate 应为字符串' }
    if (!isBug) return { ok: false, error: '需求不支持字段「reproRate」（仅 BUG 可用）' }
    const rate = args.reproRate === '' ? '' : resolveReproRate(args.reproRate)
    if (rate === null) return { ok: false, error: `reproRate 不支持：${args.reproRate}（可选 always/high/low/once，兼容 必现 100%/高频 >50%/偶现 <50%/仅出现一次）` }
    patch.reproRate = rate
  }

  if (args.tags !== undefined) {
    if (!isStringArray(args.tags)) return { ok: false, error: 'tags 应为字符串数组' }
    patch.tags = [...new Set(args.tags.map((item) => item.trim()).filter(Boolean))]
  }

  if (args.projectTypes !== undefined) {
    const checked = validateProjectTypes(args.projectTypes)
    if (!checked.ok) return checked
    patch.projectTypes = checked.types
  }

  if (args.version !== undefined) {
    // 容忍 v 前缀；空串表示退回未分配池（清空版本关联）
    if (typeof args.version !== 'string') return { ok: false, error: 'version 应为字符串' }
    patch.version = normalizeTaskVersion(args.version)
  }

  if (args.version !== undefined && args.versionId !== undefined) {
    return { ok: false, error: 'version 与 versionId 只能提供一个' }
  }
  for (const field of ['versionId', 'buildId'] as const) {
    const raw = args[field]
    if (raw === undefined) continue
    if (raw !== null && typeof raw !== 'string') return { ok: false, error: `${field} 应为字符串或 null` }
    patch[field] = raw?.trim() || null
  }
  if (args.inspirationIds !== undefined) {
    if (isBug) return { ok: false, error: 'inspirationIds 仅需求可用' }
    if (!isStringArray(args.inspirationIds) || args.inspirationIds.some((id) => !id.trim())) {
      return { ok: false, error: 'inspirationIds 应为非空灵感 ID 字符串组成的数组' }
    }
    patch.inspirationIds = [...new Set(args.inspirationIds.map((id) => id.trim()))]
  }

  return { ok: true, patch }
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

export function normalizeTaskVersion(value: string) {
  return value.trim().replace(/^v(?=\d)/i, '')
}

/** 与任务清单使用相同的标题、分类、标签和版本筛选规则。 */
export function matchesTaskFilters(
  row: Requirement | Bug,
  kind: TaskKind,
  args: Record<string, unknown>,
  linkedInspirationCount: number,
  version: string | undefined = row.version,
): boolean {
  const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : ''
  if (query && !row.title.toLowerCase().includes(query)) return false
  if (typeof args.status === 'string') {
    const expected = resolveStatus(kind, args.status) ?? args.status.trim()
    if ((resolveStatus(kind, row.status) ?? row.status) !== expected) return false
  }
  if (typeof args.version === 'string') {
    const expected = normalizeTaskVersion(args.version).toLowerCase()
    const versions = [version, 'severity' in row ? row.fixVersion : undefined]
    if (!versions.some((value) => value && normalizeTaskVersion(value).toLowerCase() === expected)) return false
  }
  if (args.versionId !== undefined && (row.versionId || null) !== (args.versionId || null)) return false
  if (args.buildId !== undefined && (row.buildId || null) !== (args.buildId || null)) return false
  if (typeof args.category === 'string' && row.category !== args.category.trim()) return false
  if (typeof args.tag === 'string' && !row.tags?.includes(args.tag.trim())) return false
  if (typeof args.projectType === 'string' && !row.projectTypes?.includes(args.projectType)) return false
  if (typeof args.priority === 'string' && (!('priority' in row) || resolvePriority(row.priority) !== resolvePriority(args.priority))) return false
  if (typeof args.severity === 'string' && (!('severity' in row) || resolveSeverity(row.severity) !== resolveSeverity(args.severity))) return false
  if (typeof args.hasInspiration === 'boolean' && (kind !== 'requirements' || (linkedInspirationCount > 0) !== args.hasInspiration)) return false
  return true
}
