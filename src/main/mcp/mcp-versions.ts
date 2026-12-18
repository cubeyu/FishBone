import type { ProjectDatabase } from '../db/project-database'
import type { VersionBuildInput, VersionContainerInput } from '../../shared/desktop-api'
import { PROJECT_TYPES, VERSION_BUILD_KIND_LABELS, VERSION_STATUS_LABELS, type ReleaseVersionStatus, type VersionBuildKind } from '../../shared/models'
import { resolveDomainProject } from './mcp-domain'
import type { DomainTool } from './mcp-domain'
import { APP_STORE_WHATS_NEW_FIELD, APP_STORE_WHATS_NEW_LIMIT } from '../../shared/appstore-copy'
import {
  buildVersionAppStoreCopyView,
  listVersionAppStoreCopyTasks,
  saveVersionAppStoreCopy,
} from '../appstore-copy'

type Args = Record<string, unknown>
type ScopeItem = { id: string; projectId: string; versionId?: string; buildId?: string }

const projectProp = { type: 'string', minLength: 1, description: '项目名称或 ID' }
/**
 * 供 Server instructions 追加的版本管理摘要。
 * 核心是「先查后建」：Agent 容易一有改动就 create_version，把同一次开发
 * 散成多个版本号，发版时对不上。
 */
export const VERSION_GUIDE_SUMMARY = [
  '## 版本号与版本记录',
  '- 版本号取项目自己的真相，不要自己编：FishBone 自己的版本以本段第一行的「当前 FishBone x.y.z」为准（即 desktop-client/package.json 与 git tag）；其他项目读该项目 package.json / 构建脚本里的 version。',
  '- 写任何版本相关内容前先 list_versions：`已有这个版本号 → 复用`（update_version 追加 notes、link_build_items 关联需求与 BUG、add_version_build 加测试包 / 正式包）；`没有 → create_version 建一次，把说明一起带上`，之后一直往同一个版本里加。',
  '- 只有 package.json 的 version 真的升了（开新一版）才 create_version。同一次开发里反复创建会把改动散到多个版本，发版时对不上。',
  '- create_version 报「该项目已有版本 vX」是在提醒复用，不是让你换个版本号再建。',
  '- 状态按事实推进，不要提前标已发布：planning 规划中 → developing 开发中 → testing 出测试包 → released 对外可用 → deprecated 废弃。只有用户说「发了 / 上线了 / 已发布」或存在对应正式包时，才把 status 传 released。',
  '- 发布时间：`plannedAt` 是排期（可能变），`releaseAt` 是实际发布。用户说「已经发布了」时把 `releaseAt` 与 `status: released` 一起传（不传 releaseAt 会自动填当前时间）；已有 releaseAt 不会被覆盖，要补历史时间就显式传。有正式包时 `add_version_build` 的 `releasedAt` 也要一起填，别只改状态。',
  '- **版本要挂条目才算数**。建版本、发版、写发版说明之前，先查有哪些条目该挂进来：`list_tasks`（可按 status / versionId 筛，`versionId: null` 看未分配池）→ 挑出属于这版的已完成需求与已修 BUG → `link_build_items` 挂到对应发布记录（只传版本容器时先用 `list_versions` 拿 buildId）。空版本发出去，之后没人知道这一版到底改了什么。',
].join('\n')

const versionIdProp = { type: 'string', minLength: 1, description: '版本容器 ID（通过 list_versions 获取）' }
const buildIdProp = { type: 'string', minLength: 1, description: '发布记录 ID（通过 list_versions 或 get_version 获取）' }
const nullableId = (description: string) => ({ anyOf: [{ type: 'string', minLength: 1 }, { type: 'null' }], description })
const statusProp = {
  type: 'string',
  enum: Object.keys(VERSION_STATUS_LABELS),
  description: '版本状态：planning 规划中（还没开工）/ developing 开发中 / testing 测试中（已出测试包）/ released 已发布（对外可用）/ deprecated 已废弃。只有用户确认已发布才传 released',
}
const kindProp = { type: 'string', enum: Object.keys(VERSION_BUILD_KIND_LABELS), description: '发布类型：internal（内测）、beta（公测）、production（正式）' }
const versionProp = { type: 'string', minLength: 1, description: '三段数字版本号，例如 0.2.0，可带 v 前缀' }
const plannedAtProp = { type: 'string', description: '计划发布日期（ISO 8601）。排期时填，实际发布后不回填到 releaseAt' }
const releaseAtProp = { type: 'string', description: '实际发布日期（ISO 8601）。用户说「已经发布了」时传；同一次调用把 status 一并传 released，不传则自动填当前时间。已有值不会被覆盖，要改历史时间就显式传' }
const notesProp = {
  type: 'string',
  description: '版本内容介绍（Markdown，写给人看）：一句话概述 + 新增/优化/修复要点；不要把 Obsidian 原文、Build 表、HTML、审核核对过程整段粘进来；可传空字符串清空',
}
const downloadUrlProp = { type: 'string', description: '下载地址或本地文件路径，可传空字符串清空' }
const channelTypeProp = { type: 'string', description: '分发渠道，例如 App Store、TestFlight、官网直装；可传空字符串清空' }
const deviceTypesProp = { type: 'array', items: { type: 'string', enum: [...PROJECT_TYPES] }, description: '设备类型（可多选），取当前项目「支持设备」的子集；传 [] 清空' }
/* 兼容旧调用：单值 deviceType，内部按一项数组处理 */
const deviceTypeProp = { type: 'string', enum: ['', ...PROJECT_TYPES], description: '（兼容参数，建议改用 deviceTypes）单个设备类型；空字符串清空' }
const buildNumberProp = { type: 'string', minLength: 1, description: 'Build 号，同一版本内唯一' }
const scopeProps = {
  requirementIds: { type: 'array', items: { type: 'string', minLength: 1 }, description: '要操作的需求 ID（list_tasks 可查）' },
  bugIds: { type: 'array', items: { type: 'string', minLength: 1 }, description: '要操作的 BUG ID（list_tasks 可查）' },
}

function schema(properties: DomainTool['inputSchema']['properties'], required: string[] = []): DomainTool['inputSchema'] {
  return { type: 'object', properties: { project: projectProp, ...properties }, required: ['project', ...required], additionalProperties: false }
}

function requireVersion(db: ProjectDatabase, projectId: string, versionId: string) {
  const version = db.getReleaseVersion(versionId)
  if (!version || version.projectId !== projectId) throw new Error('在该项目中找不到版本，请使用 list_versions 核对版本 ID')
  return version
}

function versionDetails(db: ProjectDatabase, projectId: string, versionId: string) {
  const version = db.listVersions(projectId).find((entry) => entry.id === versionId && entry.projectId === projectId)
  if (!version) throw new Error('在该项目中找不到版本，请使用 list_versions 核对版本 ID')
  return version
}

/**
 * 版本写入后顺手把 App Store 文案状态带出去：勾了 iOS 且中文 notes 有内容时，
 * 某个项目支持语言缺译文 / 过期会返回 appStoreCopyHint，Agent 同一轮就能接着翻译。
 */
function withAppStoreCopyNotice<T extends Parameters<typeof buildVersionAppStoreCopyView>[1]>(db: ProjectDatabase, version: T) {
  const appStoreCopy = buildVersionAppStoreCopyView(db, version)
  if (!appStoreCopy) return version
  const pending = appStoreCopy.translations.filter((item) => item.state === 'pending' || item.state === 'needs-update')
  if (pending.length === 0) return { ...version, appStoreCopy }
  const autoLocales = pending
    .filter((item) => item.state === 'pending' || item.copy?.origin !== 'user')
    .map((item) => item.locale)
  const blocked = pending.filter((item) => item.state === 'needs-update' && item.copy?.origin === 'user').map((item) => item.locale)
  const hints: string[] = []
  if (autoLocales.length) {
    hints.push(`本版勾选了 iOS：项目支持语言里这些目标语言缺译文或已过期：${autoLocales.join('、')}。按 fishbone-skills 的 app-store-copy 规则翻译中文「版本新增内容」（纯文本、≤4000 字符），用 save_version_copy 逐个交稿：locale 传对应语言、sourceHash 用 appStoreCopy.sourceHash。`)
  }
  if (blocked.length) {
    hints.push(`${blocked.join('、')} 的译文被人工改过且中文已更新：不要自动覆盖，等用户要求重译时再交。`)
  }
  return { ...version, appStoreCopy, appStoreCopyHint: hints.join(' ') }
}

function requireBuild(db: ProjectDatabase, projectId: string, buildId: string) {
  for (const version of db.listVersions(projectId)) {
    const build = version.builds.find((entry) => entry.id === buildId && entry.projectId === projectId && entry.versionId === version.id)
    if (build) return build
  }
  throw new Error('在该项目中找不到发布记录，请使用 list_versions 核对发布记录 ID')
}

function requireScopeItems(db: ProjectDatabase, projectId: string, args: Args) {
  const requirementIds = [...new Set((args.requirementIds as string[] | undefined) ?? [])]
  const bugIds = [...new Set((args.bugIds as string[] | undefined) ?? [])]
  if (requirementIds.length === 0 && bugIds.length === 0) throw new Error('请至少提供一个 requirementIds 或 bugIds 条目')

  const check = (rows: ScopeItem[], ids: string[], label: string) => {
    const owned = new Set(rows.filter((row) => row.projectId === projectId).map((row) => row.id))
    const missing = ids.find((id) => !owned.has(id))
    if (missing !== undefined) throw new Error(`在该项目中找不到${label} ${missing}，请使用 list_tasks 核对任务 ID`)
  }
  if (requirementIds.length) check(db.listRequirements(projectId), requirementIds, '需求')
  if (bugIds.length) check(db.listBugs(projectId), bugIds, 'BUG')
  return { requirementIds, bugIds }
}

function dateField(value: unknown, field: string): string | undefined {
  if (value === undefined || value === '') return value
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/.test(value) && Number.isFinite(Date.parse(value))) {
    const day = value.slice(0, 10)
    if (new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) === day) return value
  }
  throw new Error(`${field} 必须是有效的 ISO 8601 日期或时间`)
}

function deviceTypesArg(args: Args): VersionBuildInput['deviceTypes'] {
  if (Array.isArray(args.deviceTypes)) return args.deviceTypes as VersionBuildInput['deviceTypes']
  const single = args.deviceType as string | undefined
  if (single === undefined) return undefined
  return single === '' ? [] : [single] as VersionBuildInput['deviceTypes']
}

function buildFields(args: Args): Partial<Omit<VersionBuildInput, 'versionId'>> {
  return {
    kind: args.kind as VersionBuildKind | undefined,
    buildNumber: (args.buildNumber as string | undefined)?.trim(),
    releasedAt: dateField(args.releasedAt, 'releasedAt'),
    downloadUrl: args.downloadUrl as string | undefined,
    channelType: args.channelType as string | undefined,
    deviceTypes: deviceTypesArg(args),
    notes: args.notes as string | undefined,
    status: args.status as ReleaseVersionStatus | undefined,
  }
}

export const versionTools: DomainTool[] = [
  {
    name: 'list_versions', description: '用户问版本进度、上线没、「上次那个版本」时使用。列出项目版本，含发布记录、更新内容及关联需求与 BUG 数量。', group: 'versions', write: false,
    inputSchema: schema({
      tab: { type: 'string', enum: ['all', 'open', 'released', 'deprecated'], description: '状态标签：全部、进行中、已发布、已废弃' },
      status: statusProp,
      query: { type: 'string', description: '按版本号或更新内容搜索' },
      requirementId: { type: 'string', minLength: 1, description: '仅查看关联此需求 ID 的版本' },
      bugId: { type: 'string', minLength: 1, description: '仅查看关联此 BUG ID 的版本' },
      sort: { type: 'string', enum: ['version', 'created_desc', 'created_asc'], description: '排序：version（默认，按版本号从大到小）、created_desc（最新创建在前）、created_asc（最早创建在前）' },
    }),
    run(db, args) {
      const project = resolveDomainProject(db, args.project)
      const versions = db.listVersions(project.id)
      const query = (args.query as string | undefined)?.trim().toLowerCase()
      const linkedVersion = (row: ScopeItem | undefined) => row?.versionId ?? versions.find((version) => row?.buildId && version.builds.some((build) => build.id === row.buildId))?.id
      const requirements = args.requirementId === undefined ? [] : db.listRequirements(project.id)
      const bugs = args.bugId === undefined ? [] : db.listBugs(project.id)
      const reqVersion = linkedVersion(requirements.find((row) => row.id === args.requirementId))
      const bugVersion = linkedVersion(bugs.find((row) => row.id === args.bugId))
      const filtered = versions.filter((version) => {
        if (args.tab === 'open' && !['planning', 'developing', 'testing'].includes(version.status)) return false
        if ((args.tab === 'released' || args.tab === 'deprecated') && version.status !== args.tab) return false
        if (args.status !== undefined && version.status !== args.status) return false
        if (query && !`v${version.version} ${version.notes ?? ''}`.toLowerCase().includes(query)) return false
        if (args.requirementId !== undefined && version.id !== reqVersion) return false
        if (args.bugId !== undefined && version.id !== bugVersion) return false
        return true
      })
      /* 默认沿用 db.listVersions 的版本号顺序；created_*：按创建时间 */
      if (args.sort === 'created_desc' || args.sort === 'created_asc') {
        const direction = args.sort === 'created_asc' ? 1 : -1
        filtered.sort((a, b) => direction * a.createdAt.localeCompare(b.createdAt))
      }
      return { project: { id: project.id, name: project.name }, versions: filtered }
    },
  },
  {
    name: 'get_version', description: '判断某版本是否已发布、发了什么、挂了哪些条目时使用。读取单个版本的详情、更新内容和发布记录。', group: 'versions', write: false,
    inputSchema: schema({ versionId: versionIdProp }, ['versionId']),
    run(db, args) {
      const project = resolveDomainProject(db, args.project)
      return versionDetails(db, project.id, args.versionId as string)
    },
  },
  {
    name: 'create_version',
    description: '用户要开新版本、或版本号真的升了时才用。新建正式版本容器，初始状态为规划中；可同时带上版本说明。调用前必须先 list_versions：同一版本号已存在就复用它（update_version 追加说明 / link_build_items 关联条目 / add_version_build 加发布记录），不要重复创建。建完记得 list_tasks 看有哪些已完成的需求与 BUG 属于这版，用 link_build_items 挂进来，空版本没有意义。测试包用 add_version_build。',
    group: 'versions', write: true,
    inputSchema: schema({ version: versionProp, notes: notesProp, plannedAt: plannedAtProp, downloadUrl: downloadUrlProp, channelType: channelTypeProp, deviceTypes: deviceTypesProp, deviceType: deviceTypeProp }, ['version']),
    run(db, args) {
      const project = resolveDomainProject(db, args.project)
      const created = db.createVersionContainer(project.id, { version: args.version as string, notes: args.notes as string | undefined, plannedAt: dateField(args.plannedAt, 'plannedAt'), downloadUrl: args.downloadUrl as string | undefined, channelType: args.channelType as string | undefined, deviceTypes: deviceTypesArg(args) })
      return withAppStoreCopyNotice(db, versionDetails(db, project.id, created.id))
    },
  },
  {
    name: 'update_version',
    description: '改版本号、状态、日期、下载地址或更新内容时使用；只更新传入的字段。用户说「已经发布了 / 上线了」时传 status=released，并一并传 releaseAt（实际发布时间，不传则自动填当前时间；已有值不会被覆盖）。只推进状态而不填发布时间，发布记录会缺时间。',
    group: 'versions', write: true,
    inputSchema: schema({ versionId: versionIdProp, version: versionProp, status: statusProp, plannedAt: plannedAtProp, releaseAt: releaseAtProp, notes: notesProp, downloadUrl: downloadUrlProp, channelType: channelTypeProp, deviceTypes: deviceTypesProp, deviceType: deviceTypeProp }, ['versionId']),
    run(db, args) {
      const project = resolveDomainProject(db, args.project)
      const current = requireVersion(db, project.id, args.versionId as string)
      const patch = {
        version: args.version as string | undefined,
        status: args.status as ReleaseVersionStatus | undefined,
        plannedAt: dateField(args.plannedAt, 'plannedAt'),
        releaseAt: dateField(args.releaseAt, 'releaseAt'),
        notes: args.notes as string | undefined,
        downloadUrl: args.downloadUrl as string | undefined,
        channelType: args.channelType as string | undefined,
        deviceTypes: deviceTypesArg(args),
      }
      if (Object.values(patch).every((value) => value === undefined)) throw new Error('请传入至少一个需要修改的版本字段')
      /* 「标 released 自动补发布时间」已下沉到数据层（桌面端与 MCP 共用），这里不再重复实现 */
      const updated = db.updateVersionContainer(current.id, patch)
      if (!updated) throw new Error('版本已被删除')
      return withAppStoreCopyNotice(db, versionDetails(db, project.id, updated.id))
    },
  },
  {
    name: 'delete_version', description: '删除一个版本及其发布记录，关联需求和 BUG 退回未分配池', group: 'versions', write: true,
    inputSchema: schema({ versionId: versionIdProp }, ['versionId']),
    run(db, args) {
      const project = resolveDomainProject(db, args.project)
      const version = requireVersion(db, project.id, args.versionId as string)
      db.removeVersionContainer(version.id)
      return { deleted: true, versionId: version.id }
    },
  },
  {
    name: 'add_version_build',
    description: '用户说「发个测试包 / 上线了」时使用。为版本新增内测、公测或正式发布记录，可填更新内容和下载地址。发布记录的时间传 releasedAt（实际发布时间）；发正式包时通常还要 update_version 把版本 status 推到 released 并填 releaseAt。发完用 list_tasks 找出属于这次发布的已完成需求与已修 BUG，link_build_items 挂到这条 buildId 上。',
    group: 'versions', write: true,
    inputSchema: schema({ versionId: versionIdProp, kind: kindProp, buildNumber: buildNumberProp, releasedAt: { ...releaseAtProp, description: '实际发布时间（ISO 8601）。发测试包 / 正式包时填；不传则用当前时间' }, status: statusProp, notes: notesProp, downloadUrl: downloadUrlProp, channelType: channelTypeProp, deviceTypes: deviceTypesProp, deviceType: deviceTypeProp }, ['versionId', 'kind']),
    run(db, args) {
      const project = resolveDomainProject(db, args.project)
      const version = requireVersion(db, project.id, args.versionId as string)
      const created = db.addVersionBuild({ ...buildFields(args), versionId: version.id, kind: args.kind as VersionBuildKind })
      return requireBuild(db, project.id, created.id)
    },
  },
  {
    name: 'update_version_build', description: '修改发布记录的类型、Build 号、状态、时间、更新内容、下载地址或所属正式版（versionId，测试包可换版本）', group: 'versions', write: true,
    inputSchema: schema({ buildId: buildIdProp, versionId: versionIdProp, kind: kindProp, buildNumber: buildNumberProp, releasedAt: releaseAtProp, status: statusProp, notes: notesProp, downloadUrl: downloadUrlProp, channelType: channelTypeProp, deviceTypes: deviceTypesProp, deviceType: deviceTypeProp }, ['buildId']),
    run(db, args) {
      const project = resolveDomainProject(db, args.project)
      const build = requireBuild(db, project.id, args.buildId as string)
      const patch = { ...buildFields(args), versionId: args.versionId as string | undefined }
      if (Object.values(patch).every((value) => value === undefined)) throw new Error('请传入至少一个需要修改的发布字段')
      if (!db.updateVersionBuild(build.id, patch)) throw new Error('发布记录已被删除')
      return requireBuild(db, project.id, build.id)
    },
  },
  {
    name: 'delete_version_build', description: '删除版本下的一条发布记录', group: 'versions', write: true,
    inputSchema: schema({ buildId: buildIdProp }, ['buildId']),
    run(db, args) {
      const project = resolveDomainProject(db, args.project)
      const build = requireBuild(db, project.id, args.buildId as string)
      db.removeVersionBuild(build.id)
      return { deleted: true, versionId: build.versionId, buildId: build.id }
    },
  },
  {
    name: 'list_version_scope', description: '推进发版状态前先调用：列出版本范围内的需求和 BUG，可限定为版本下的一条发布记录。', group: 'versions', write: false,
    inputSchema: schema({ versionId: versionIdProp, buildId: buildIdProp }, ['versionId']),
    run(db, args) {
      const project = resolveDomainProject(db, args.project)
      const version = requireVersion(db, project.id, args.versionId as string)
      const build = args.buildId === undefined ? undefined : requireBuild(db, project.id, args.buildId as string)
      if (build && build.versionId !== version.id) throw new Error('该发布记录不属于指定版本')
      const inScope = (row: ScopeItem) => row.projectId === project.id && row.versionId === version.id && (!build || row.buildId === build.id)
      return {
        versionId: version.id,
        buildId: build?.id,
        requirements: db.listRequirements(project.id).filter(inScope),
        bugs: db.listBugs(project.id).filter(inScope),
      }
    },
  },
  {
    name: 'link_build_items', description: '用户说「这条挂到 0.9.2 / 这个版本带了什么」时使用。把同一项目的需求和 BUG 关联到发布记录及其版本；buildId 为 null 时取消关联并退回未分配池。', group: 'versions', write: true,
    inputSchema: schema({ buildId: nullableId('发布记录 ID；null 取消发布记录与版本关联'), ...scopeProps }, ['buildId']),
    run(db, args) {
      const project = resolveDomainProject(db, args.project)
      const build = args.buildId === null ? null : requireBuild(db, project.id, args.buildId as string)
      const items = requireScopeItems(db, project.id, args)
      const buildId = build?.id ?? null
      db.linkBuildItems({ buildId, ...items })
      return { updated: true, buildId, versionId: build?.versionId ?? null, ...items }
    },
  },
  {
    name: 'transfer_version_items', description: '版本延期或拆版本时使用：将同一项目的需求和 BUG 结转到目标版本；targetVersionId 为 null 时退回未分配池。', group: 'versions', write: true,
    inputSchema: schema({ targetVersionId: nullableId('目标版本容器 ID；null 退回未分配池'), ...scopeProps }, ['targetVersionId']),
    run(db, args) {
      const project = resolveDomainProject(db, args.project)
      const target = args.targetVersionId === null ? null : requireVersion(db, project.id, args.targetVersionId as string)
      const items = requireScopeItems(db, project.id, args)
      const targetVersionId = target?.id ?? null
      db.transferVersionItems({ targetVersionId, ...items })
      return { updated: true, targetVersionId, ...items }
    },
  },
  {
    name: 'generate_version_changelog', description: '用户要写发版说明时使用。根据版本范围生成新增、优化、修复三段草稿，可用 update_version 保存。', group: 'versions', write: false,
    inputSchema: schema({ versionId: versionIdProp }, ['versionId']),
    run(db, args) {
      const project = resolveDomainProject(db, args.project)
      const version = requireVersion(db, project.id, args.versionId as string)
      const draft = db.generateVersionChangelog(version.id)
      const sections: Array<[string, string[]]> = [['新增', draft.added], ['优化', draft.improved], ['修复', draft.fixed]]
      const notes = sections.filter(([, items]) => items.length > 0)
        .map(([title, items]) => [title, ...items.map((item) => `- ${item}`)].join('\n'))
        .join('\n\n')
      return { versionId: version.id, ...draft, notes: notes || '暂无可生成的条目' }
    },
  },
  {
    name: 'get_version_copy',
    description: '读取某个版本的 App Store 文案：中文源（版本内容介绍的 notes）+ 项目支持语言里每个目标语言的译文与状态（appStoreCopy.locales 是目标语言列表，translations 每项 { locale, state, copy }，state 为 empty / pending / ready / needs-update）。只有勾了 iOS 的版本才有；翻译前先调用它拿 sourceHash 与要翻的 locale，交稿时原样带回。',
    group: 'versions', write: false,
    inputSchema: schema({ versionId: versionIdProp }, ['versionId']),
    run(db, args) {
      const project = resolveDomainProject(db, args.project)
      const version = requireVersion(db, project.id, args.versionId as string)
      const appStoreCopy = buildVersionAppStoreCopyView(db, version)
      return {
        project: { id: project.id, name: project.name },
        versionId: version.id,
        version: version.version,
        appStoreCopy,
        ...(appStoreCopy ? {} : { note: '这个版本没有勾选 iOS，不维护 App Store 文案' }),
      }
    },
  },
  {
    name: 'list_version_copy_tasks',
    description: '列出需要翻译的版本级 App Store 文案任务（一个 版本×目标语言 一条）：勾了 iOS、中文内容介绍有内容、但项目支持语言里这个语言缺译文或已过期。每条含 versionId / locale / state / sourceText / sourceHash / 上限 / auto。auto=true 可按 app-store-copy 规则翻译并用 save_version_copy（带这条的 locale）交稿；auto=false 表示该语言译文被人改过，不要自动覆盖，只在用户明确要求时重译。',
    group: 'versions', write: false,
    inputSchema: schema({}, []),
    run(db, args) {
      const project = resolveDomainProject(db, args.project)
      const tasks = listVersionAppStoreCopyTasks(db, project.id)
      return {
        project: { id: project.id, name: project.name },
        tasks,
        locales: [...new Set(tasks.map((task) => task.locale))],
        rules: {
          field: APP_STORE_WHATS_NEW_FIELD,
          limit: APP_STORE_WHATS_NEW_LIMIT,
          text: '目标语言 = 每条任务的 locale（来自项目「支持语言」去掉中文原文）。按 fishbone-skills 的 appstore-copy 规则翻译：自然、事实一致、不编造、纯文本可粘贴 App Store Connect（不要 Markdown 标题）、≤4000 字符；超过就改写精简。交稿用 save_version_copy，原样带 sourceHash 与该任务的 locale。',
        },
      }
    },
  },
  {
    name: 'save_version_copy',
    description: '交版本级 App Store 译文（field 首期只支持 whatsNew；locale 必填：必须是这个项目「支持语言」里的一个目标语言 shortcode，如 en-US / ja / zh-Hant，不能是中文源 zh-Hans）。先用 get_version_copy 或 list_version_copy_tasks 拿该语言的 locale、sourceHash 与中文源；翻译成自然表达、纯文本、≤4000 字符后调用。中文源变了会被拒（重新读取再交）；超过上限会被拒（改写后再交）；locale 不在项目支持语言里会被拒。edited=true 表示人工改写（以后中文变了不自动覆盖）；只是正常翻译别传。',
    group: 'versions', write: true,
    inputSchema: schema({
      versionId: versionIdProp,
      text: { type: 'string', minLength: 1, description: '英文译文（App Store 可粘贴纯文本；不带 Markdown 标题；≤4000 字符）' },
      sourceHash: { type: 'string', minLength: 1, description: 'get_version_copy / list_version_copy_tasks 返回的当前中文 sourceHash；原样带回' },
      edited: { type: 'boolean', description: '只有人工改写英文时才传 true：之后中文再变不自动覆盖' },
      locale: { type: 'string', description: '目标语言 shortcode（必填，如 en-US / ja / zh-Hant）：必须是该项目「支持语言」里、且 get_version_copy/list_version_copy_tasks 给出的目标语言；不能传中文源 zh-Hans' },
      field: { type: 'string', description: '文案字段，首期只接受 whatsNew（可省略）' },
    }, ['versionId', 'text', 'sourceHash', 'locale']),
    run(db, args) {
      const project = resolveDomainProject(db, args.project)
      const version = requireVersion(db, project.id, args.versionId as string)
      const view = saveVersionAppStoreCopy(db, {
        versionId: version.id,
        locale: args.locale as string,
        field: (args.field as string | undefined) ?? APP_STORE_WHATS_NEW_FIELD,
        text: args.text as string,
        sourceHash: args.sourceHash as string,
        edited: args.edited === true,
      })
      return {
        saved: true,
        project: { id: project.id, name: project.name },
        versionId: version.id,
        version: version.version,
        appStoreCopy: view,
      }
    },
  },
]
